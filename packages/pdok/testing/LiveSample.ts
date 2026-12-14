/**
 * For the provider live tests only (`packages/<provider>/test/live.test.ts`):
 * random addresses from PDOK's register, the number of samples asked for
 * (`KLIKO_LIVE_SAMPLES`) and the counts report (`KLIKO_LIVE_REPORT`).
 *
 * Imported as `@kliko/pdok/testing`. It lives outside `src`, so it is never
 * built into `dist` and nothing in the Worker can reach it.
 *
 * Privacy: a sampled address is returned, never logged, and a failed draw
 * fails with the upstream error's tag alone (`SampleFailed`), because a
 * decode error can quote PDOK's response, which holds addresses. Each test
 * reduces what it learns about an address to counts before it reports.
 */
import { appendFileSync } from "node:fs"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import { BASE_URL } from "../src/Pdok.ts"

/** Where to sample: a municipality (CBS code), or part of it through one more PDOK filter (`fq`). */
export interface Area {
  readonly code: string
  /** A Solr filter on PDOK's address documents, e.g. `woonplaatsnaam:"Testdorp"` or `wijknaam:"Wijk 01 Test"`. */
  readonly filter?: string
}

/** One town in a municipality: a former municipality's main town, say. */
export const inTown = (code: string, town: string): Area => ({ code, filter: `woonplaatsnaam:"${town}"` })

/** A sampled address: never print it, never write it to a file. */
export interface Sampled {
  readonly input: {
    readonly postCode: string
    readonly houseNumber: number
    readonly houseLetter: string
    readonly addition: string
  }
  /** Whether the address has a house letter or addition: counted apart, never printed. */
  readonly hasSuffix: boolean
}

/** A draw failed; `reason` is the upstream error's tag, nothing from the response. */
export class SampleFailed extends Schema.TaggedError<SampleFailed>()("SampleFailed", {
  reason: Schema.String
}) {}

const AddressDocs = Schema.Struct({
  response: Schema.Struct({
    numFound: Schema.Number,
    docs: Schema.Array(Schema.Struct({
      postcode: Schema.optionalKey(Schema.String),
      huisnummer: Schema.optionalKey(Schema.Number),
      huisletter: Schema.optionalKey(Schema.String),
      huisnummertoevoeging: Schema.optionalKey(Schema.String)
    }))
  })
})

const addressSearch = (area: Area, rows: number, start: number) =>
  HttpClientRequest.get(BASE_URL).pipe(
    HttpClientRequest.setUrlParams({
      q: "*",
      fq: ["type:adres", `gemeentecode:${area.code}`, ...(area.filter === undefined ? [] : [area.filter])],
      fl: "postcode,huisnummer,huisletter,huisnummertoevoeging",
      rows: String(rows),
      start: String(start)
    })
  )

/** PDOK pages stop at 10,000: a draw picks among the first 10,000 matches. */
export const MAX_START = 10_000

/**
 * One random address in the area, from PDOK: two requests, the count and then
 * one row at a random offset. None when the area has no addresses (one request)
 * or the row lacks a postcode or number.
 */
export const randomAddress = Effect.fn("LiveSample.randomAddress")(function*(area: Area) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
  const read = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AddressDocs)),
      Effect.mapError((error) => new SampleFailed({ reason: error._tag }))
    )
  const total = (yield* read(addressSearch(area, 0, 0))).response.numFound
  if (total === 0) return Option.none<Sampled>()
  const start = yield* Random.nextIntBetween(0, Math.min(total, MAX_START), { halfOpen: true })
  const [doc] = (yield* read(addressSearch(area, 1, start))).response.docs
  if (doc?.postcode === undefined || doc.huisnummer === undefined) return Option.none<Sampled>()
  return Option.some<Sampled>({
    input: {
      postCode: doc.postcode,
      houseNumber: doc.huisnummer,
      houseLetter: doc.huisletter ?? "",
      addition: doc.huisnummertoevoeging ?? ""
    },
    hasSuffix: (doc.huisletter ?? "") !== "" || (doc.huisnummertoevoeging ?? "") !== ""
  })
})

/** `samples` draws in the area, one after another; a failed or empty draw is skipped. */
export const randomAddresses = Effect.fn("LiveSample.randomAddresses")(function*(area: Area, samples: number) {
  const drawn = yield* Effect.forEach(Arr.makeBy(samples, () => area), (a) =>
    randomAddress(a).pipe(Effect.orElseSucceed(() => Option.none<Sampled>())))
  return Arr.getSomes(drawn)
})

/** One address in the area, drawn again up to three times when a draw fails or comes back empty. */
export const someAddress = (area: Area): Effect.Effect<Sampled, SampleFailed, HttpClient.HttpClient> =>
  randomAddress(area).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.fail(new SampleFailed({ reason: "NoAddress" })),
      onSome: Effect.succeed
    })),
    Effect.retry({ times: 3 })
  )

/** How many addresses each live test samples per municipality or stratum: `KLIKO_LIVE_SAMPLES`, 4 by default. */
export const samplesWanted: Config.Config<number> = Config.Int("KLIKO_LIVE_SAMPLES").pipe(Config.withDefault(4))

/**
 * Counts only: appends `line` as one JSON line to `KLIKO_LIVE_REPORT`, when set,
 * for VERIFICATION.md and the nightly summary (`scripts/live-summary.ts`). The
 * keys keep the order given.
 */
export const report = (line: Record<string, unknown>): void => {
  const file = process.env["KLIKO_LIVE_REPORT"]
  if (file !== undefined) appendFileSync(file, `${JSON.stringify(line)}\n`)
}
