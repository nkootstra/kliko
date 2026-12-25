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
 *
 * Seeded: every draw comes from a run seed (`KLIKO_LIVE_SEED`, else one drawn at
 * random for the process), the area and the draw's index in that area, so a run's
 * homes are reproducible from the seed alone, without recording any address.
 */
import { appendFileSync } from "node:fs"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Random from "effect/Random"
import * as Ref from "effect/Ref"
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

/**
 * A draw failed; `reason` is the upstream error's tag, nothing from the response, and `status` PDOK's HTTP status
 * when it answered with one (a number alone, never the URL, which can name a town or a stratum).
 */
export class SampleFailed extends Schema.TaggedError<SampleFailed>()("SampleFailed", {
  reason: Schema.String,
  status: Schema.optionalKey(Schema.Number)
}) {
  /** Fixed words: a refusal's status (`refusedWording`), else nothing, so a failing test's message names no address. */
  override get message(): string {
    return refusedWording(this)
  }
}

/** PDOK's answers that restrict us: forbidden and too many requests. We stop at them, never draw again around them. */
export const REFUSED_STATUSES: ReadonlyArray<number> = [403, 429]

/**
 * PDOK's status when `failure` is its refusal (`REFUSED_STATUSES`): a `SampleFailed` with that status, or a
 * `SampleShort` that stopped at one. Anything else, a 5xx included, is no refusal.
 */
export const refusedStatus = (failure: unknown): number | undefined => {
  if (typeof failure !== "object" || failure === null || !("_tag" in failure)) return undefined
  const status = failure._tag === "SampleFailed" && "status" in failure
    ? failure.status
    : failure._tag === "SampleShort" && "refused" in failure
    ? failure.refused
    : undefined
  return typeof status === "number" && REFUSED_STATUSES.includes(status) ? status : undefined
}

/** Whether `failure` is PDOK refusing us (`refusedStatus`): the sample ends there, at once, and so does every later draw. */
export const isRefused = (failure: unknown): boolean => refusedStatus(failure) !== undefined

/**
 * A refusal in fixed words, `refused by PDOK: HTTP 429`, else empty. The status stays readable where the nightly
 * summary scrubs numbers (it keeps `HTTP <status>`); the summary reads a failing test's message for it.
 */
export const refusedWording = (failure: unknown): string => {
  const status = refusedStatus(failure)
  return status === undefined ? "" : `refused by PDOK: HTTP ${status}`
}

/**
 * An error as a tag for a count, never its message: `SampleShort HTTP 429` for a refusal (the status kept, so the
 * nightly summary and its signals see a refusal), else the tag alone.
 */
export const failureTag = (error: unknown): string => {
  const tag = typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "error"
  const status = refusedStatus(error)
  return status === undefined ? tag : `${tag} HTTP ${status}`
}

/**
 * The first refusal met in this test file (`isRefused`): once PDOK refused one request, every later request of
 * every draw in the file fails at once with that status and asks nothing. Per test file only: Vitest loads this
 * module afresh for each test file, so each live test file (a package's `live.test.ts`) can meet one refusal of its
 * own before it stops; nothing is shared between files or processes. `resetRefusal` clears it, for tests.
 */
const refusal: Ref.Ref<Option.Option<number>> = Effect.runSync(Ref.make(Option.none<number>()))

/** Forgets the test file's refusal (`refusal`): for tests only. */
export const resetRefusal: Effect.Effect<void> = Ref.set(refusal, Option.none())

const Doc = Schema.Struct({
  postcode: Schema.optionalKey(Schema.String),
  huisnummer: Schema.optionalKey(Schema.Number),
  huisletter: Schema.optionalKey(Schema.String),
  huisnummertoevoeging: Schema.optionalKey(Schema.String)
})
type Doc = typeof Doc.Type

const AddressDocs = Schema.Struct({
  response: Schema.Struct({
    numFound: Schema.Number,
    docs: Schema.Array(Doc)
  })
})

/**
 * Only addresses with a postcode: Kliko looks every address up by its postcode, so one without can never be asked
 * about. In some unit strata most PDOK rows have none (IJsselstein's additions, December 2026), and drawing them
 * spent every draw as empty.
 */
export const WITH_POSTCODE = "postcode:[* TO *]"

const addressSearch = (area: Area, rows: number, start: number, more: ReadonlyArray<string> = []) =>
  HttpClientRequest.get(BASE_URL).pipe(
    HttpClientRequest.setUrlParams({
      q: "*",
      fq: ["type:adres", `gemeentecode:${area.code}`, WITH_POSTCODE, ...(area.filter === undefined ? [] : [area.filter]), ...more],
      fl: "postcode,huisnummer,huisletter,huisnummertoevoeging",
      rows: String(rows),
      start: String(start)
    })
  )

/** `KLIKO_LIVE_SEED` was set to something that is not a positive integer up to `MAX_SEED`: nothing of the value is echoed. */
export class BadSeed extends Schema.TaggedError<BadSeed>()("BadSeed", {}) {
  override get message(): string {
    return `KLIKO_LIVE_SEED must be a positive integer up to ${MAX_SEED}`
  }
}

/** The largest run seed: 32 bits, so it is short enough to read out and type. */
export const MAX_SEED = 4_294_967_295

/** A run seed from text: a positive decimal integer up to `MAX_SEED`, otherwise none. */
export const parseSeed = (raw: string): Option.Option<number> => {
  const seed = /^[0-9]{1,10}$/.test(raw) ? Number(raw) : 0
  return seed >= 1 && seed <= MAX_SEED ? Option.some(seed) : Option.none()
}

/**
 * The run's seed: `KLIKO_LIVE_SEED` when set (a bad value fails with `BadSeed`, which names no value), otherwise one
 * drawn at random. Left alone, a seed is drawn once per process and printed to stderr (the seed only), so a local
 * run can be repeated; the nightly workflow draws one for the whole run and passes it in.
 */
export const runSeed: Effect.Effect<number, BadSeed> = Config.String("KLIKO_LIVE_SEED").pipe(
  Config.option,
  Effect.orElseSucceed(() => Option.none<string>()),
  Effect.flatMap(Option.match({
    onSome: (raw) => Option.match(parseSeed(raw), { onNone: () => Effect.fail(new BadSeed()), onSome: Effect.succeed }),
    onNone: () => Effect.map(Random.nextIntBetween(1, MAX_SEED), (seed) => seed)
  }))
)

/** cyrb53: a 53-bit string hash, well mixed, with no dependency. */
const hash53 = (text: string): number => {
  const [h1, h2] = Arr.reduce(Arr.makeBy(text.length, (i) => text.charCodeAt(i)), [0xdeadbeef, 0x41c6ce57] as readonly [number, number], ([a, b], c): readonly [number, number] =>
    [Math.imul(a ^ c, 2654435761), Math.imul(b ^ c, 1597334677)])
  const x = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  const y = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & y) + (x >>> 0)
}

/** The draw at `index` of `key`'s sequence under `seed`, in [0, 1): a pure function of the three, never of timing or other keys. */
export const unitInterval = (seed: number, key: string, index: number): number =>
  hash53(`${seed}\u0000${key}\u0000${index}`) / 9007199254740992

/**
 * The draws of one run: for each key (an area, or a test's own named choice) a sequence of integers fixed by the
 * run seed and the key alone. Each call takes the key's next index, so retries and later calls continue the same
 * sequence; keys never influence each other, however they are scheduled. Draws within one key should be sequential:
 * two concurrent calls on one key get indexes in arrival order.
 */
export interface Draws {
  /** An integer in [min, max): the key's next draw. */
  readonly nextInt: (key: string, min: number, max: number) => Effect.Effect<number>
  /** How many draws the key has taken so far: its next index. */
  readonly drawn: (key: string) => Effect.Effect<number>
  /** The prefix every key gets, when the draws are namespaced (`namespaced`). */
  readonly namespace?: string
}

/** A fresh set of sequences under `seed`, all at index 0. */
export const makeDraws = (seed: number): Effect.Effect<Draws> =>
  Effect.map(Ref.make<Readonly<Record<string, number>>>({}), (indexes) => ({
    nextInt: (key, min, max) =>
      Ref.modify(indexes, (all) => {
        const index = all[key] ?? 0
        return [min + Math.floor(unitInterval(seed, key, index) * Math.max(0, max - min)), { ...all, [key]: index + 1 }]
      }),
    drawn: (key) => Effect.map(Ref.get(indexes), (all) => all[key] ?? 0)
  }))

/**
 * The same draws under their own keys: each key gets `namespace` in front. For two tests in one file that sample the
 * same area and may run at the same time (Opzet's Middelburg, served by two deployments on two hosts whose blocks run
 * side by side): on one key, which test takes which index would depend on timing; namespaced, each has its own
 * sequence. Every other test keeps its plain key, so the homes of earlier runs are drawn again from their seeds.
 */
export const namespaced = (source: Draws, namespace: string): Draws => ({
  nextInt: (key, min, max) => source.nextInt(`${namespace}|${key}`, min, max),
  drawn: (key) => source.drawn(`${namespace}|${key}`),
  namespace: source.namespace === undefined ? namespace : `${source.namespace}|${namespace}`
})

/** The process's draws, under `runSeed`: made at first use, so a bad seed fails the first draw, clearly. */
const shared: Effect.Effect<Draws, BadSeed> = Effect.runSync(
  Effect.cached(Effect.flatMap(runSeed, (seed) =>
    Effect.andThen(
      // A seed nobody set: printed once (the seed only), so the run can be repeated with KLIKO_LIVE_SEED.
      Config.String("KLIKO_LIVE_SEED").pipe(
        Config.option,
        Effect.orElseSucceed(() => Option.none<string>()),
        Effect.flatMap(Option.match({
          onSome: () => Effect.void,
          onNone: () => Effect.sync(() => console.error(`KLIKO_LIVE_SEED=${seed} (drawn at random for this run)`))
        }))
      ),
      makeDraws(seed)
    )))
)

/** The draws every live test uses unless a test passes its own. */
export const draws: Draws = {
  nextInt: (key, min, max) => Effect.flatMap(shared, (d) => d.nextInt(key, min, max)).pipe(Effect.orDie),
  drawn: (key) => Effect.flatMap(shared, (d) => d.drawn(key)).pipe(Effect.orDie)
}

/** An area's key in the draws: its municipality and filter, so another area never moves it. */
export const areaKey = (area: Area): string => `${area.code}|${area.filter ?? ""}`

/** PDOK pages stop at 10,000 rows: up to here a draw picks any row by its offset, past it by its id (`idDigits`). */
export const MAX_START = 10_000

/** The most addresses a cell of a larger area holds on average: well under the 100 rows one PDOK answer gives. */
const CELL = 50

/**
 * How many hex digits of PDOK's address ids split an area of `total` addresses into cells of at most `CELL` on
 * average. The ids (`adr-` and 32 hex digits) are spread evenly and say nothing about the place, so a random cell
 * is a random handful of the whole area. An offset alone never leaves the first 10,000 rows, which hold some
 * towns three times too often and most homes of a city never (Ede, 23 December 2026: 10,000 of 65,524).
 */
export const idDigits = (total: number): number => Math.max(1, Math.ceil(Math.log(total / CELL) / Math.log(16)))

const readDocs = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function*() {
    // Refused before in this test file: fail with that status, and ask PDOK nothing.
    const earlier = yield* Ref.get(refusal)
    if (Option.isSome(earlier)) return yield* Effect.fail(new SampleFailed({ reason: "RefusedBefore", status: earlier.value }))
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
    return yield* client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(AddressDocs)),
      Effect.mapError((error) => {
        const status = HttpClientError.isHttpClientError(error) ? error.response?.status : undefined
        return new SampleFailed({ reason: error._tag, ...(status === undefined ? {} : { status }) })
      }),
      Effect.tapError((failure) => {
        const status = refusedStatus(failure)
        return status === undefined ? Effect.void : Ref.update(refusal, (first) => Option.isSome(first) ? first : Option.some(status))
      })
    )
  })

/**
 * How many addresses with a postcode the area holds: one request. A live test asks before sampling a small area,
 * and skips it, with this count, when it holds fewer than it would sample (draws are with replacement, so a
 * sample bigger than the area would repeat addresses).
 */
export const available = Effect.fn("LiveSample.available")(function*(area: Area) {
  return (yield* readDocs(addressSearch(area, 0, 0))).response.numFound
})

/** Whether an area holding `holds` addresses is too small for `samples`: a test skips it, with the count, rather than repeat draws. */
export const tooFew = (holds: number, samples: number): boolean => holds < samples

/** How many cells one draw tries: up to about one in 25 is empty just past 12,800 addresses, so three in a row about never. */
const CELL_TRIES = 3

/** The steps a row's draw has: a fraction of the cell, whose size is not known yet. */
const ROWS = 2 ** 32

/**
 * An address of an area too large for an offset: a random cell of PDOK's ids, then a random row of it. An empty cell
 * is another cell's turn, up to `CELL_TRIES`, then none. A home in a crowded cell is less likely than one in a sparse
 * cell, but which cell a home is in says nothing about it, so no town or kind of home is favoured.
 */
const drawFromCell = Effect.fn("LiveSample.drawFromCell")(function*(area: Area, total: number, source: Draws) {
  const digits = idDigits(total)
  const draw = (tries: number): Effect.Effect<Option.Option<Doc>, SampleFailed, HttpClient.HttpClient> =>
    Effect.gen(function*() {
      const cell = yield* source.nextInt(areaKey(area), 0, 16 ** digits)
      // Taken before the request, under its own key: a failed request then shifts no later draw.
      const row = yield* source.nextInt(`${areaKey(area)}|row`, 0, ROWS)
      const { docs } = (yield* readDocs(addressSearch(area, 100, 0, [`id:adr-${cell.toString(16).padStart(digits, "0")}*`]))).response
      return docs.length === 0 && tries > 1 ? yield* draw(tries - 1) : Arr.get(docs, Math.floor((row / ROWS) * docs.length))
    })
  return yield* draw(CELL_TRIES)
})

/**
 * One draw: the area's count (PDOK's `numFound`, from `count`: by default asked again) and the address the draw picks,
 * if any.
 */
const drawOne = Effect.fn("LiveSample.drawOne")(function*(
  area: Area,
  source: Draws,
  count: Effect.Effect<number, SampleFailed, HttpClient.HttpClient> = available(area)
) {
  const total = yield* count
  if (total === 0) return { total, sampled: Option.none<Sampled>() }
  const doc = total <= MAX_START
    ? (yield* readDocs(addressSearch(area, 1, yield* source.nextInt(areaKey(area), 0, total)))).response.docs[0]
    : Option.getOrUndefined(yield* drawFromCell(area, total, source))
  if (doc?.postcode === undefined || doc.huisnummer === undefined) return { total, sampled: Option.none<Sampled>() }
  return { total, sampled: Option.some<Sampled>({
    input: {
      postCode: doc.postcode,
      houseNumber: doc.huisnummer,
      houseLetter: doc.huisletter ?? "",
      addition: doc.huisnummertoevoeging ?? ""
    },
    hasSuffix: (doc.huisletter ?? "") !== "" || (doc.huisnummertoevoeging ?? "") !== ""
  }) }
})

/**
 * One random address in the area, from PDOK: two requests, the count and then one row at a seeded offset (every
 * address as likely), or in an area past `MAX_START` a seeded handful of rows (`idDigits`) to pick one from (no
 * place favoured, see `drawFromCell`; up to two more requests when a handful is empty). Both are the area's next draw
 * (see `Draws`). None when the area has no addresses (one request), the handfuls are empty, or the row lacks a
 * postcode or number.
 */
export const randomAddress = (area: Area, source: Draws = draws): Effect.Effect<Option.Option<Sampled>, SampleFailed, HttpClient.HttpClient> =>
  Effect.map(drawOne(area, source), (one) => one.sampled)

/** A sample came up short: counts alone, never an address. */
export class SampleShort extends Schema.TaggedError<SampleShort>()("SampleShort", {
  /** Addresses asked for. */
  wanted: Schema.Number,
  /** Addresses drawn. */
  got: Schema.Number,
  /** Draws that failed (an upstream error). */
  failed: Schema.Number,
  /** Draws that came back empty (no addresses in the area or in any cell tried, or a row without a postcode or number). */
  empty: Schema.Number,
  /** PDOK's status (`REFUSED_STATUSES`) when it refused a draw: the sample stopped there, without drawing again. */
  refused: Schema.optionalKey(Schema.Number)
}) {
  /** Fixed words: a refusal's status (`refusedWording`), else nothing. */
  override get message(): string {
    return refusedWording(this)
  }
}

/** The most draws `randomAddresses` makes, per address asked for: a failed or empty draw is drawn again, within this. */
export const DRAWS_PER_SAMPLE = 2

/** How long `randomAddresses` waits after a failed draw before the next one (an empty draw is drawn again at once). */
export const FAILED_DRAW_PAUSE: Duration.Duration = Duration.seconds(1)

interface Drawing {
  readonly got: ReadonlyArray<Sampled>
  readonly failed: number
  readonly empty: number
  /** Whether the last draw failed: the next one waits `FAILED_DRAW_PAUSE`. */
  readonly lastFailed: boolean
}

/**
 * `samples` addresses in the area, drawn one after another. The area is counted once, by the first draw whose count
 * answers, and every later draw of the sample reads that count: one request each, up to three where cells come back
 * empty. The draws are the same as if each had counted, since a draw depends only on the seed, the key, the index and
 * the count. A draw that fails or comes back empty is drawn again, after `FAILED_DRAW_PAUSE` if it failed, up to
 * `samples × DRAWS_PER_SAMPLE` draws in all; if that still leaves fewer than `samples`, it fails with `SampleShort`
 * (counts only), so a live test never passes on fewer homes than it asked for without saying so.
 * A draw PDOK refuses (403 or 429, `isRefused`) is never drawn again: the sample fails at once with `SampleShort`,
 * its `refused` set to the status, and the draws line says so too. So does a draw after a refusal anywhere in the
 * test file (`refusal`), without asking PDOK.
 */
export const randomAddresses = Effect.fn("LiveSample.randomAddresses")(function*(area: Area, samples: number, source: Draws = draws) {
  const most = samples * DRAWS_PER_SAMPLE
  // PDOK's count of the area, once it answered: for every later draw, and for the draws line (`reportDraws`, -1 when
  // no count answered). A failed count is not kept, so the next draw counts again.
  const holds = yield* Ref.make(-1)
  const count = Effect.flatMap(Ref.get(holds), (known) =>
    known >= 0 ? Effect.succeed(known) : Effect.tap(available(area), (total) => Ref.set(holds, total)))
  const draw = (so: Drawing): Effect.Effect<ReadonlyArray<Sampled>, SampleShort, HttpClient.HttpClient> =>
    so.got.length >= samples
      ? Effect.succeed(so.got)
      : so.failed + so.empty + so.got.length >= most
      ? Effect.fail(new SampleShort({ wanted: samples, got: so.got.length, failed: so.failed, empty: so.empty }))
      // After a failed draw (a PDOK blip, a 5xx) the next one waits, so failures cannot spend the budget at once;
      // an empty draw is an answer, and the next one follows at once. No wait once the draws run out.
      : Effect.andThen(so.lastFailed ? Effect.sleep(FAILED_DRAW_PAUSE) : Effect.void, drawOne(area, source, count)).pipe(
        Effect.map(({ sampled }) =>
          Option.match(sampled, {
            onNone: (): Drawing => ({ ...so, empty: so.empty + 1, lastFailed: false }),
            onSome: (one): Drawing => ({ ...so, got: [...so.got, one], lastFailed: false })
          })),
        Effect.catchTag("SampleFailed", (failure) =>
          isRefused(failure)
            // Our rule: stop at a restriction or a rate limit, never draw around it.
            ? Effect.fail(new SampleShort({ wanted: samples, got: so.got.length, failed: so.failed + 1, empty: so.empty, ...(failure.status === undefined ? {} : { refused: failure.status }) }))
            : Effect.succeed<Drawing>({ ...so, failed: so.failed + 1, lastFailed: true })),
        Effect.flatMap(draw)
      )
  const exit = yield* Effect.exit(draw({ got: [], failed: 0, empty: 0, lastFailed: false }))
  const refused = Exit.isFailure(exit) ? Option.flatMap(Cause.findErrorOption(exit.cause), (e) => Option.fromUndefinedOr(e.refused)) : Option.none()
  yield* reportDraws(area, source, yield* Ref.get(holds), Option.getOrUndefined(refused))
  return yield* exit
})

/**
 * Counts only: one line per area sampled (`randomAddresses`), for a rerun at the run's seed to check it met the same
 * draws. `drawn` is how many draws the area's key has taken in this test file so far (failed and empty ones included),
 * `holds` PDOK's count of addresses there, read once per sample (-1 when no count answered). The draws are a function
 * of the seed, the key, the index and that count alone, so a rerun whose lines show the same `holds` and `drawn` made
 * the same draws (the same homes, unless PDOK reordered its rows). The filter is the test's own (a town or district), never an address.
 */
export const reportDraws = (area: Area, source: Draws, holds: number, refused?: number): Effect.Effect<void> =>
  Effect.flatMap(source.drawn(areaKey(area)), (drawn) =>
    Effect.sync(() =>
      report({
        draws: area.code,
        ...(area.filter === undefined ? {} : { filter: area.filter }),
        ...(source.namespace === undefined ? {} : { namespace: source.namespace }),
        holds,
        drawn,
        ...(refused === undefined ? {} : { refused })
      })
    ))

/**
 * One address in the area, drawn again up to three times when a draw fails or comes back empty, never after PDOK
 * refused one (`isRefused`): then it fails with that `SampleFailed`, and so does every later draw in the test file.
 */
export const someAddress = (area: Area, source: Draws = draws): Effect.Effect<Sampled, SampleFailed, HttpClient.HttpClient> =>
  randomAddress(area, source).pipe(
    Effect.flatMap(Option.match({
      onNone: () => Effect.fail(new SampleFailed({ reason: "NoAddress" })),
      onSome: Effect.succeed
    })),
    Effect.retry({ times: 3, while: (failure) => !isRefused(failure) })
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

/**
 * The tolerant rule for next year's calendar (MijnAfvalwijzer, DeAfvalApp,
 * Opzet's RWM and Venray, iCalendar; the owner's decisions): at most 1 in 30 sampled homes with a calendar may have
 * pickups this year but none next year.
 */
export const TOLERANCE = 30

/** Homes a recheck must judge: the tolerance needs 30 to allow one. */
export const RECHECK_HOMES = TOLERANCE

/**
 * A recheck draws `RECHECK_HOMES` addresses at a time, up to `RECHECK_ROUNDS`
 * times, until it has `RECHECK_HOMES` homes with a calendar: a draw can come
 * back empty, and a home without kerbside pickups (a shop, a container block)
 * has no calendar to judge. In some municipalities only half the addresses do.
 */
export const RECHECK_ROUNDS = 3

/** The most addresses a recheck draws, for the live tests' time limits. */
export const RECHECK_DRAWS = RECHECK_HOMES * RECHECK_ROUNDS

/**
 * The time a live test gives one address in a recheck, on top of its usual
 * limit: each test bounds its first sample by its usual limit and its recheck
 * by `RECHECK_DRAWS` times its own per-address time, so a hung lookup in a
 * night without a recheck still fails at the usual limit.
 */
export const recheckLimit = (perAddressMillis: number): number => RECHECK_DRAWS * perAddressMillis

/** The least time a first sample gets: the nightly limit of six homes, as it was before it scaled (Opzet's and Ximmio's 180 s). */
export const FIRST_LEAST = 180_000

/** The nightly run's addresses per municipality (`KLIKO_LIVE_SAMPLES` in `live.yml`): the size a first sample's least time is for. */
export const NIGHTLY_SAMPLES = 6

/** The time a first sample gets per address asked for: 30 s, so six homes keep exactly `FIRST_LEAST`. */
export const FIRST_PER_ADDRESS = FIRST_LEAST / NIGHTLY_SAMPLES

/**
 * A first sample's own time limit for `samples` addresses: never less than `least`, the nightly six homes' limit
 * (`FIRST_LEAST` unless a package's was longer: Circulus's 300 s, Afvalhulp's 900 s), and beyond six homes the time
 * each home gets in the nightly run (`least` / `NIGHTLY_SAMPLES`: 30 s for 180 s), so a larger sample is never held
 * tighter, home for home, than the nightly one. A fixed 180 s cut off every 100-home admission sample before it wrote
 * its counts (Venray and Leidschendam-Voorburg, 23 December 2026).
 */
export const firstLimit = (samples: number, least: number = FIRST_LEAST): number =>
  Math.max(least, Math.ceil((samples * least) / NIGHTLY_SAMPLES))

/**
 * Why a sample stopped before it was judged, in fixed words: `timeout` at its limit, an error's tag (with PDOK's
 * status when it refused a draw, `failureTag`), `interrupted` or `defect`; never a message or a value, which can
 * hold an address.
 */
export const stoppedWording = <E>(cause: Cause.Cause<E>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onSome: (error) => Cause.isTimeoutError(error) ? "timeout" : failureTag(error),
    onNone: () => Cause.hasInterrupts(cause) ? "interrupted" : "defect"
  })

/**
 * The line a first sample writes when it stops before it is judged. At the top it is a sample that judged nothing:
 * `tried: 0` and one failure, `stopped: <reason>` (BurgerPortaal's stopped line), so the nightly summary lists it as
 * a failure and never counts its homes, and `incomplete` names the reason. The homes judged before it stopped are
 * nested under `sofar`, which nothing that reads the counts reads: a sample cut off is never a pass and never
 * admission evidence, only a record of how far it got. No `sofar` when it stopped before it had drawn its homes.
 */
export const incompleteLine = <T extends object>(reason: string, asked: number, sofar: Option.Option<T>): Record<string, unknown> => ({
  tried: 0,
  failed: [`stopped: ${reason}`],
  incomplete: reason,
  asked,
  ...(Option.isSome(sofar) ? { sofar: sofar.value } : {})
})

/**
 * Judges sampled homes (each with its index), `concurrency` at a time (one after another by default), and after each one hands `progress`
 * the tally of the homes judged so far (`tallyOf` over their outcomes and those homes themselves, both in the homes'
 * order); before the first, the tally of none. A count of homes must read those homes, never the whole draw. Returns the tally of all of them, the outcomes in the homes' order, as `Effect.forEach` collects
 * them. A home still being judged when the sample stops is in no outcome given out; with `concurrency` above one, a
 * count `tallyOf` reads from elsewhere (a list a home's judging fills as it goes) can hold part of a home in hand.
 */
export const judgeEach = <S, O, T, E, R>(
  homes: ReadonlyArray<S>,
  judgeOne: (home: S, index: number) => Effect.Effect<O, E, R>,
  tallyOf: (outcomes: ReadonlyArray<O>, judged: ReadonlyArray<S>) => T,
  progress: (sofar: T) => void,
  concurrency = 1
): Effect.Effect<T, E, R> =>
  Effect.suspend(() => {
    const slots: Array<Option.Option<readonly [home: S, outcome: O]>> = Arr.map(homes, () => Option.none())
    const judged = () => {
      const done = Arr.getSomes(slots)
      return tallyOf(Arr.map(done, ([, outcome]) => outcome), Arr.map(done, ([home]) => home))
    }
    progress(judged())
    return Effect.forEach(homes, (home, i) =>
      Effect.flatMap(judgeOne(home, i), (outcome) =>
        Effect.sync(() => {
          slots[i] = Option.some([home, outcome])
          progress(judged())
        })), { concurrency, discard: true }).pipe(Effect.map(judged))
  })

/**
 * A first sample of `asked` addresses under one deadline, `limit` (`firstLimit`). `run` gets a `progress` callback
 * to hand the tally of the homes judged so far (`judgeEach`). If the sample stops for any reason (its limit, a
 * failure, an interruption or a defect), `write` gets `incompleteLine` with the last tally handed over, and the
 * failure goes on, so the test fails all the same. `onError` writes on an interruption too, which `tapCause` would skip.
 */
export const firstSample = <T extends object, E, R>(
  asked: number,
  limit: number,
  run: (progress: (sofar: T) => void) => Effect.Effect<T, E, R>,
  write: (line: Record<string, unknown>) => void
): Effect.Effect<T, E | Cause.TimeoutError, R> =>
  Effect.suspend(() => {
    const latest: Array<T> = []
    return run((sofar) => {
      latest[0] = sofar
    }).pipe(
      Effect.timeout(Duration.millis(limit)),
      Effect.onError((cause) => Effect.sync(() => write(incompleteLine(stoppedWording(cause), asked, Arr.head(latest)))))
    )
  })

/** Counts a verdict reads: addresses asked for (`KLIKO_LIVE_SAMPLES`), homes with next year, homes with this year only. */
export interface NextYearCounts {
  readonly asked: number
  readonly nextYear: number
  readonly thisYearOnly: number
}

/**
 * - `pass`: within 1 in 30.
 * - `recheck`: a nightly sample (fewer than 30 asked for) breaks it: judge a fresh sample from `recheckSample`.
 * - `fail`: a sample of 30 or more breaks it, or the recheck does.
 * - `tooFew`: the recheck found fewer than `RECHECK_HOMES` homes with a calendar in `RECHECK_DRAWS` addresses: not enough to judge, so it fails.
 */
export type Verdict = "pass" | "recheck" | "fail" | "tooFew"

/**
 * The owner's decision (14 December 2026): recheck before failing. A nightly
 * sample of six homes breaks 1 in 30 with a single home, so a first sample that
 * breaks it earns one recheck at 30 homes, judged on the recheck alone: the
 * first sample is rechecked because it broke the limit, so counting it again
 * would judge the luck that triggered the recheck. A first sample of 30 or more
 * asked for (a proof run, even if a draw came back empty) gets no second chance, and a recheck is never rechecked.
 */
export const nextYearVerdict = (counts: NextYearCounts, stage: "first" | "recheck"): Verdict => {
  const homes = counts.nextYear + counts.thisYearOnly
  const within = counts.thisYearOnly * TOLERANCE <= homes
  if (stage === "recheck") return homes < RECHECK_HOMES ? "tooFew" : within ? "pass" : "fail"
  return within ? "pass" : counts.asked < RECHECK_HOMES ? "recheck" : "fail"
}

/** Homes counted per type (`CoreTesting.countStopped`). */
export type CountsByType = Readonly<Record<string, number>>

/** The one tally field that may hold {@link CountsByType}. */
export const COUNTS_BY_TYPE = "stoppedTypes"

/** What a tally field may hold: a count or a list of tags and fixed wording, and counts by type in {@link COUNTS_BY_TYPE} alone. */
type TallyField<K> = K extends typeof COUNTS_BY_TYPE ? CountsByType : number | ReadonlyArray<string>

/** A live test's tally `T`: next year's counts, and every field as {@link TallyField} allows. */
export type Tally<T> = { readonly [K in keyof T]: TallyField<K> } & { readonly nextYear: number; readonly thisYearOnly: number }

/** Counts by type, added up type by type. */
const addCounts = (a: unknown, b: unknown): Record<string, number> => {
  const entries = (v: unknown): ReadonlyArray<readonly [string, unknown]> => typeof v === "object" && v !== null && !Array.isArray(v) ? Object.entries(v) : []
  const sums: Record<string, number> = {}
  for (const [key, n] of [...entries(a), ...entries(b)]) sums[key] = (sums[key] ?? 0) + (typeof n === "number" ? n : 0)
  return sums
}

/** Two tallies of one area as one: counts add up, lists (tags and fixed wording) are joined without repeats, counts by type add up. */
const combine = <T extends Tally<T>>(a: T, b: T): T => {
  const other: Readonly<Record<string, unknown>> = b
  // Both tallies come from the same `sample`, so they have the same keys and kinds.
  return Object.fromEntries(Object.entries(a).map(([key, value]: [string, unknown]) => {
    const more = other[key]
    if (key === COUNTS_BY_TYPE) return [key, addCounts(value, more)]
    if (typeof value === "number") return [key, value + (typeof more === "number" ? more : 0)]
    return [key, Arr.dedupe([...(Array.isArray(value) ? value : []), ...(Array.isArray(more) ? more : [])])]
  })) as T
}

/** The failure message for a verdict that is not `pass`; it names the verdict, never an address. */
export const verdictMessage = (verdict: Verdict): string =>
  verdict === "tooFew"
    ? `tooFew: the recheck found fewer than ${RECHECK_HOMES} homes with a calendar in ${RECHECK_DRAWS} addresses, too few to judge 1 in ${TOLERANCE}`
    : `${verdict}: next year is published for nearly every home (at most 1 in ${TOLERANCE}${verdict === "fail" ? ", rechecked at 30 homes when the first sample was smaller" : ""})`

/**
 * The recheck's fresh sample: `draw(RECHECK_HOMES)` again, combined, until it
 * holds `RECHECK_HOMES` homes with a calendar or `RECHECK_ROUNDS` rounds ran.
 */
export const recheckSample = <T extends Tally<T>, E, R>(
  draw: (samples: number) => Effect.Effect<T, E, R>,
  /** The homes a tally judges: by default those with next year or this year only; a watch counts its own. */
  judged: (tally: T) => number = (tally) => tally.nextYear + tally.thisYearOnly
): Effect.Effect<T, E, R> => {
  const round = (sofar: T, rounds: number): Effect.Effect<T, E, R> =>
    rounds >= RECHECK_ROUNDS || judged(sofar) >= RECHECK_HOMES
      ? Effect.succeed(sofar)
      : Effect.flatMap(draw(RECHECK_HOMES), (more) => round(combine(sofar, more), rounds + 1))
  return Effect.flatMap(draw(RECHECK_HOMES), (first) => round(first, 1))
}
