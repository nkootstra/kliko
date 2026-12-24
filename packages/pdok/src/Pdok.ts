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
 * - `fq=type:adres&fq=postcode:1234AB` returns one document per address under
 *   the postcode (houses, flats, shops, garages: every BAG address), with
 *   `huisnummer` (a number), `huisletter` and `huisnummertoevoeging` (absent
 *   when the address has none), `straatnaam` and `woonplaatsnaam`. At most 100
 *   rows a page; `start` pages on.
 * - The service is free and needs no key.
 */
import { AddressRegister, CallEvents, FailureReason, LocatorUnavailable, Locator, Municipality, type PostCode, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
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
  /**
   * Applied to transient failures only (network, timeout, 5xx, 408, 429), never waiting less than a `Retry-After`
   * PDOK sent, and not at all when that is over `Upstream.MAX_RETRY_AFTER`.
   */
  readonly retry: Schedule.Schedule<unknown, Failure>
  /** For a whole listing of the addresses under a postcode, every page and retry included. */
  readonly listingTimeout: Duration.Duration
}

export const defaults: Options = {
  baseUrl: BASE_URL,
  userAgent: "kliko (+https://github.com/nkootstra/kliko)",
  requestTimeout: Duration.seconds(5),
  retry: Schedule.exponential("200 millis").pipe(Schedule.jittered, Schedule.upTo({ times: 2 })),
  listingTimeout: Duration.seconds(20)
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

const AddressDoc = Schema.Struct({
  huisnummer: Schema.Int,
  huisletter: Schema.optionalKey(Schema.String),
  huisnummertoevoeging: Schema.optionalKey(Schema.String),
  straatnaam: Schema.String,
  woonplaatsnaam: Schema.String,
  gemeentecode: Municipality.MunicipalityCode
})

const AddressResponse = Schema.Struct({
  response: Schema.Struct({
    numFound: Schema.Int,
    docs: Schema.Array(AddressDoc)
  })
})

/** PDOK's page size. */
const PAGE = 100

/**
 * The most addresses read under one postcode: 50 pages. A postcode with more
 * is refused with {@link TOO_MANY}, never cut short.
 */
export const MAX_ADDRESSES = 5_000

/**
 * Pages read at once, after the first (which gives the count). Cloudflare allows
 * six open connections per invocation; three leaves room for the collector's own.
 */
const CONCURRENCY = 3

/**
 * Retries one listing may spend across all its pages (each page also keeps its
 * own `retry` limit): at most 50 + 6 requests for the largest postcode.
 */
const LISTING_RETRIES = 6

/**
 * Why a postcode with more than {@link MAX_ADDRESSES} addresses is refused. Not
 * transient: the count will not shrink if asked again. Never "not found".
 */
export const TOO_MANY = "more addresses under this postcode than Kliko reads (over 5,000); asking again will not help, check with your collector"

/** How one attempt failed, before it becomes a `LocatorUnavailable`. Never holds the postcode. */
export class Failure extends Schema.TaggedError<Failure>()("PdokFailure", {
  transient: Schema.Boolean,
  reason: FailureReason,
  detail: Schema.String,
  /** The wait PDOK asked for (`Retry-After`), in seconds, when it sent one. */
  retryAfterSeconds: Schema.optionalKey(Schema.Number)
}) {}

const failure = (transient: boolean, reason: FailureReason, detail: string): Failure =>
  new Failure({ transient, reason, detail })

/** How long PDOK asked to wait before the next attempt, if it did. */
const waitOf = (f: Failure): Option.Option<Duration.Duration> =>
  f.retryAfterSeconds === undefined ? Option.none() : Option.some(Duration.seconds(f.retryAfterSeconds))

/** Whether to ask again: transient, and PDOK did not ask to wait longer than `Upstream.MAX_RETRY_AFTER`. */
const retryable = (f: Failure): boolean =>
  f.transient && Option.match(waitOf(f), { onNone: () => true, onSome: (wait) => Duration.isLessThanOrEqualTo(wait, Upstream.MAX_RETRY_AFTER) })

/** How one request ended, for the call's count of upstream requests (`CallEvents.attempt`). */
const attemptOutcome = (f: Failure): CallEvents.AttemptOutcome =>
  f.detail === "timeout" ? "timeout"
  : f.detail === "network" ? "network"
  : f.detail.startsWith("HTTP 5") ? "http5xx"
  : f.detail.startsWith("HTTP 4") ? "http4xx"
  : f.detail.startsWith("HTTP 3") ? "http3xx"
  : "unreadable"

/** One request (a search and the reading of its answer), counted for the current call; one cut off is `interrupted`. */
const counted = <A>(request: Effect.Effect<A, Failure>): Effect.Effect<A, Failure> =>
  request.pipe(
    Effect.tap(() => CallEvents.attempt("ok")),
    Effect.tapError((f) => CallEvents.attempt(attemptOutcome(f))),
    Effect.onInterrupt(() => CallEvents.attempt("interrupted"))
  )

const build = Effect.fn("Pdok.build")(function*(options: Partial<Options> = {}) {
  const settings = { ...defaults, ...options }
  const client = yield* HttpClient.HttpClient
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(SearchResponse))
  /** `settings.retry`, never waiting less than PDOK asked (`Retry-After`), within one attempt's budget. */
  const retry = Upstream.budgeted(
    settings.retry.pipe(
      Schedule.modifyDelay(({ input, duration }: { readonly input: Failure; readonly duration: Duration.Duration }) =>
        Effect.succeed(Option.match(waitOf(input), { onNone: () => duration, onSome: (wait) => Duration.max(duration, wait) }))
      )
    ),
    settings.requestTimeout
  )

  /** One GET of the search endpoint with the given filter, fields, page and order; the body as text. */
  const search = (
    postCode: PostCode,
    type: string,
    fields: string,
    rows: number,
    start: number,
    sort: ReadonlyArray<readonly [string, string]> = []
  ): Effect.Effect<string, Failure> =>
    Effect.gen(function*() {
      const request = HttpClientRequest.get(settings.baseUrl).pipe(
        HttpClientRequest.setHeader("User-Agent", settings.userAgent),
        HttpClientRequest.acceptJson,
        HttpClientRequest.appendUrlParam("q", "*"),
        HttpClientRequest.appendUrlParam("fq", `type:${type}`),
        HttpClientRequest.appendUrlParam("fq", Redacted.make(`postcode:${postCode}`)),
        HttpClientRequest.appendUrlParam("fl", fields),
        HttpClientRequest.appendUrlParam("rows", String(rows)),
        HttpClientRequest.appendUrlParam("start", String(start)),
        HttpClientRequest.appendUrlParams(sort)
      )
      return yield* client.execute(request).pipe(
        Effect.mapError(() => failure(true, "network", "network")),
        Effect.flatMap((response) =>
          response.status < 200 || response.status >= 300
            ? Effect.flatMap(DateTime.now, (now) => {
              const retryAfterSeconds = Upstream.retryAfterSecondsAt(response.headers["retry-after"], now)
              return Effect.fail(
                new Failure({
                  transient: Upstream.isTransientStatus(response.status),
                  reason: Upstream.reasonOfStatus(response.status),
                  detail: `HTTP ${response.status}`,
                  ...(retryAfterSeconds === null ? {} : { retryAfterSeconds })
                })
              )
            })
            // One page, at most 100 addresses of a few fields: far below the cap.
            : Upstream.readText("pdok.search", response).pipe(
              Effect.mapError((error) =>
                Match.valueTags(error, {
                  TransportError: () => failure(true, "network", "network"),
                  UpstreamDecodeError: () => failure(false, "unreadable", "response too large")
                })
              )
            )
        ),
        // Never follow a redirect: the postcode goes to PDOK's host and nowhere else.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        // No client span and no `traceparent`, as `Upstream.guard` does for every SDK: the URL
        // holds the postcode, and a lookup's trace context is nothing PDOK needs.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeoutOrElse({ duration: settings.requestTimeout, orElse: () => Effect.fail(failure(true, "timeout", "timeout")) })
      )
    })

  const attempt = (postCode: PostCode): Effect.Effect<ReadonlyArray<Municipality.Municipality>, Failure> =>
    counted(Effect.gen(function*() {
      const text = yield* search(postCode, "postcode", "gemeentecode,gemeentenaam", 10, 0)
      const body = yield* decode(text).pipe(Effect.mapError(() => failure(false, "unreadable", "unreadable response")))
      return Arr.dedupeWith(
        Arr.map(body.response.docs, (doc) => Municipality.make(doc.gemeentecode, doc.gemeentenaam)),
        (a, b) => a.code === b.code
      )
    }))

  const decodeAddresses = Schema.decodeUnknownEffect(Schema.fromJsonString(AddressResponse))
  /**
   * One page, in a stable order (PDOK's own `id`), so pages never overlap or
   * skip while the register stands still. A transient failure is retried while
   * the listing's shared `retries` last.
   */
  const page = (postCode: PostCode, start: number, retries: Ref.Ref<number>) =>
    search(postCode, "adres", "huisnummer,huisletter,huisnummertoevoeging,straatnaam,woonplaatsnaam,gemeentecode", PAGE, start, [[
      "sort",
      "id asc"
    ]]).pipe(
      Effect.flatMap((text) => decodeAddresses(text).pipe(Effect.mapError(() => failure(false, "unreadable", "unreadable response")))),
      counted,
      Effect.retry({
        schedule: retry,
        // A retry PDOK asked us to put off past the limit is refused before it spends the listing's budget.
        while: (f) => retryable(f) ? Ref.modify(retries, (left) => [left > 0, Math.max(0, left - 1)]) : false
      })
    )

  const addresses = Effect.fn("Pdok.addresses")(function*(postCode: PostCode) {
    return yield* Effect.gen(function*() {
      const retries = yield* Ref.make(LISTING_RETRIES)
      const first = yield* page(postCode, 0, retries)
      const total = first.response.numFound
      if (total > MAX_ADDRESSES) return yield* failure(false, "tooManyAddresses", TOO_MANY)
      // Only the pages the count needs: one request for most postcodes, 50 at most.
      const rest = yield* Effect.forEach(
        Arr.range(1, Math.ceil(total / PAGE) - 1).filter((n) => n * PAGE < total),
        (n) => page(postCode, n * PAGE, retries),
        { concurrency: CONCURRENCY }
      )
      const docs = Arr.flatMap([first, ...rest], (body) => body.response.docs)
      // The register changed between pages: an address added or removed shifts the pages, even when
      // every page still comes back full. Any page counting otherwise than the first, or a short
      // total, would silently drop or repeat addresses. Counts alone miss a balanced change (one
      // address removed before a later page's offset and one added after it, between two reads):
      // that page shifts by a row with every count unchanged. Catching it needs each row's identity
      // across page boundaries, which offset pages of at most 100 rows do not give.
      if (Arr.some(rest, (body) => body.response.numFound !== total) || docs.length !== total) {
        return yield* failure(true, "upstreamError", "the register changed while it was read")
      }
      return Arr.map(docs, (doc): AddressRegister.RegisteredAddress => ({
        houseNumber: String(doc.huisnummer),
        houseLetter: (doc.huisletter ?? "").toUpperCase(),
        addition: (doc.huisnummertoevoeging ?? "").toUpperCase(),
        street: doc.straatnaam,
        city: doc.woonplaatsnaam,
        municipality: doc.gemeentecode
      }))
    }).pipe(
      Effect.timeoutOrElse({
        duration: settings.listingTimeout,
        orElse: () => Effect.fail(failure(true, "timeout", "the addresses under the postcode took too long to read"))
      }),
      Effect.mapError((f) => new LocatorUnavailable({ locator: NAME, transient: f.transient, reason: f.reason, detail: f.detail }))
    )
  })

  const municipalities = Effect.fn("Pdok.municipalities")(function*(postCode: PostCode) {
    return yield* attempt(postCode).pipe(
      Effect.retry({ schedule: retry, while: retryable }),
      Effect.mapError((f) => new LocatorUnavailable({ locator: NAME, transient: f.transient, reason: f.reason, detail: f.detail }))
    )
  })

  return { locator: Locator.Locator.of({ name: NAME, municipalities }), register: AddressRegister.AddressRegister.of({ name: NAME, addresses }) }
})

/** PDOK as the `Locator`. Needs an `HttpClient`. */
/** PDOK as the `Locator`, built over the `HttpClient` in context. */
export const make = (options: Partial<Options> = {}) => Effect.map(build(options), (pdok) => pdok.locator)

/** PDOK as the `AddressRegister`, built over the `HttpClient` in context. */
export const makeRegister = (options: Partial<Options> = {}) => Effect.map(build(options), (pdok) => pdok.register)

export const layer = (options: Partial<Options> = {}): Layer.Layer<Locator.Locator, never, HttpClient.HttpClient> =>
  Layer.effect(Locator.Locator, make(options))

/** PDOK as the `AddressRegister`: the addresses under a postcode, asked for by postcode alone. Needs an `HttpClient`. */
export const layerRegister = (
  options: Partial<Options> = {}
): Layer.Layer<AddressRegister.AddressRegister, never, HttpClient.HttpClient> =>
  Layer.effect(AddressRegister.AddressRegister, makeRegister(options))
