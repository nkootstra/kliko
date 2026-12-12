/**
 * PDOK's Locatieserver (the Dutch government's address register, built on
 * the BAG) as a `Locator` for `@kliko/core`: postcode in, municipality out.
 *
 * Only the postcode is sent, never the house number. It goes in a `Redacted`
 * query parameter, so it never shows up in spans, logs or error messages.
 *
 * Observed facts (live API, December 2026):
 * - `fq=type:postcode&fq=postcode:1234AB` returns one document per postcode,
 *   with `gemeentecode` (CBS code) and `gemeentenaam`; an unknown postcode
 *   returns `numFound: 0`.
 * - The service is free and needs no key.
 */
import { LocatorUnavailable, Locator, Municipality, type PostCode } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"

/** The locator's stable name: part of cache keys, so never change it. */
export const NAME = "PDOK"

export const BASE_URL = "https://api.pdok.nl/bzk/locatieserver/search/v3_1/free"

export interface Options {
  /** The `free` search endpoint. */
  readonly baseUrl: string
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
  /** Applied to transient failures only (network, timeout, 5xx, 408, 429). */
  readonly retry: Schedule.Schedule<unknown, Failure>
}

export const defaults: Options = {
  baseUrl: BASE_URL,
  userAgent: "kliko (+https://github.com/nkootstra/kliko)",
  requestTimeout: Duration.seconds(5),
  retry: Schedule.exponential("200 millis").pipe(Schedule.jittered, Schedule.upTo({ times: 2 }))
}

const Doc = Schema.Struct({
  gemeentecode: Municipality.MunicipalityCode,
  gemeentenaam: Schema.NonEmptyString
})

const SearchResponse = Schema.Struct({
  response: Schema.Struct({
    numFound: Schema.Number,
    docs: Schema.Array(Doc)
  })
})

/** How one attempt failed, before it becomes a `LocatorUnavailable`. Never holds the postcode. */
export class Failure extends Schema.TaggedError<Failure>()("PdokFailure", {
  transient: Schema.Boolean,
  detail: Schema.String
}) {}

const failure = (transient: boolean, detail: string): Failure => new Failure({ transient, detail })

const isTransientStatus = (status: number): boolean => status >= 500 || status === 408 || status === 429

export const make = (options: Partial<Options> = {}) =>
  Effect.gen(function*() {
    const settings = { ...defaults, ...options }
    const client = yield* HttpClient.HttpClient
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(SearchResponse))

    const attempt = (postCode: PostCode): Effect.Effect<ReadonlyArray<Municipality.Municipality>, Failure> =>
      Effect.gen(function*() {
        const request = HttpClientRequest.get(settings.baseUrl).pipe(
          HttpClientRequest.setHeader("User-Agent", settings.userAgent),
          HttpClientRequest.acceptJson,
          HttpClientRequest.appendUrlParam("q", "*"),
          HttpClientRequest.appendUrlParam("fq", "type:postcode"),
          HttpClientRequest.appendUrlParam("fq", Redacted.make(`postcode:${postCode}`)),
          HttpClientRequest.appendUrlParam("fl", "gemeentecode,gemeentenaam"),
          HttpClientRequest.appendUrlParam("rows", "10")
        )
        const { status, text } = yield* client.execute(request).pipe(
          Effect.flatMap((response) => Effect.map(response.text, (body) => ({ status: response.status, text: body }))),
          // Never follow a redirect: the postcode goes to PDOK's host and nowhere else.
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
          Effect.timeout(settings.requestTimeout),
          Effect.catchTags({
            HttpClientError: () => Effect.fail(failure(true, "network")),
            TimeoutError: () => Effect.fail(failure(true, "timeout"))
          })
        )
        if (status < 200 || status >= 300) return yield* failure(isTransientStatus(status), `HTTP ${status}`)
        const body = yield* decode(text).pipe(Effect.mapError(() => failure(false, "unreadable response")))
        return Arr.dedupeWith(
          Arr.map(body.response.docs, (doc) => Municipality.make(doc.gemeentecode, doc.gemeentenaam)),
          (a, b) => a.code === b.code
        )
      })

    const municipalities = Effect.fn("Pdok.municipalities")(function*(postCode: PostCode) {
      return yield* attempt(postCode).pipe(
        Effect.retry({ schedule: settings.retry, while: (f) => f.transient }),
        Effect.mapError((f) => new LocatorUnavailable({ locator: NAME, transient: f.transient, detail: f.detail }))
      )
    })

    return Locator.Locator.of({ name: NAME, municipalities })
  })

/** PDOK as the `Locator`. Needs an `HttpClient`. */
export const layer = (options: Partial<Options> = {}): Layer.Layer<Locator.Locator, never, HttpClient.HttpClient> =>
  Layer.effect(Locator.Locator, make(options))
