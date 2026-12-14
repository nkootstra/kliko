/**
 * What every provider SDK does the same way when it calls its upstream, kept
 * in one place so the safeguards cannot drift apart:
 *
 * - three failures (`UpstreamHttpError`, `UpstreamDecodeError`,
 *   `TransportError`) that never carry a body, a URL or an address, and which
 *   of them asking again may help (`isTransient`, `isRetryable`);
 * - the retry policy (`defaultPolicy`): jittered exponential backoff, at most
 *   three retries, never shorter than a `Retry-After` upstream sent (as
 *   delay-seconds or an HTTP-date, read by `httpError`);
 * - `guard`, which narrows an `HttpClient` to one fixed host with the SDK's
 *   headers, never follows a redirect and records no client span (its
 *   attributes would hold the URL, often the address);
 * - `readText`/`readJson`, which read a body only up to a size cap and stop
 *   downloading past it;
 * - `send`, the request pipeline (transport failures typed, a timeout per
 *   attempt, a debug log per failed attempt, transient failures retried, an
 *   optional span), with `makePolicy`, `makeRetry`, `clientConfig` and
 *   `toUnavailable` around it.
 *
 * What an answer means (which statuses are answers, how "unknown address"
 * looks) stays in each SDK: upstreams differ there, and it is what their
 * tests pin.
 */
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import * as Stream from "effect/Stream"
import { CollectorUnavailable } from "./errors.ts"

/**
 * An HTTP status the SDK does not expect, including any redirect (an SDK never
 * follows one). No body is kept: it can echo the request (an address).
 * `retryAfterSeconds` is the `Retry-After` header as seconds to wait, from
 * delay-seconds or an HTTP-date ({@link retryAfterSecondsAt}). Build it with
 * {@link httpError}, which reads "now" from `Clock`.
 */
export class UpstreamHttpError extends Schema.TaggedError<UpstreamHttpError>()("UpstreamHttpError", {
  operation: Schema.String,
  status: Schema.Number,
  retryAfterSeconds: Schema.NullOr(Schema.Number)
}) {
  override get message(): string {
    return `${this.operation} failed with HTTP ${this.status}`
  }
}

/**
 * The response was not what the SDK knows: not the expected format, a field
 * missing, a value it could not read, too large. `issue` says where without
 * quoting values; there is no payload, because a response belongs to an address.
 */
export class UpstreamDecodeError extends Schema.TaggedError<UpstreamDecodeError>()("UpstreamDecodeError", {
  operation: Schema.String,
  issue: Schema.String
}) {
  override get message(): string {
    return `${this.operation} returned a response the SDK could not read: ${this.issue}`
  }
}

/** The request never produced a (whole) response: network failure or timeout. */
export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {
  operation: Schema.String,
  reason: Schema.Literals(["network", "timeout"]),
  detail: Schema.String
}) {
  override get message(): string {
    return `${this.operation} got no response (${this.reason}): ${this.detail}`
  }
}

/** Failures of any upstream call. */
export type UpstreamError = UpstreamHttpError | UpstreamDecodeError | TransportError

/** The longest `Retry-After` an SDK waits for: a Worker request should not hang. */
export const MAX_RETRY_AFTER: Duration.Duration = Duration.seconds(3)

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const MONTH = MONTHS.join("|")
const DAY = "Mon|Tue|Wed|Thu|Fri|Sat|Sun"
const TIME = "(\\d{2}):(\\d{2}):(\\d{2})"
/** `Sun, 06 Nov 1994 08:49:37 GMT` (RFC 9110 §5.6.7, the preferred form). */
const IMF_FIXDATE = new RegExp(`^(?:${DAY}), (\\d{2}) (${MONTH}) (\\d{4}) ${TIME} GMT$`)
/** `Sunday, 06-Nov-94 08:49:37 GMT` (obsolete RFC 850 form). */
const RFC_850 = new RegExp(`^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\\d{2})-(${MONTH})-(\\d{2}) ${TIME} GMT$`)
/** `Sun Nov  6 08:49:37 1994` (obsolete asctime form, always UTC). */
const ASCTIME = new RegExp(`^(?:${DAY}) (${MONTH}) ( \\d|\\d{2}) ${TIME} (\\d{4})$`)

/** The largest delay a header can ask for here: far past {@link MAX_RETRY_AFTER}, and still finite. */
const SATURATED = Number.MAX_SAFE_INTEGER

/**
 * An RFC 850 two-digit year: in the current century, unless that is more than
 * 50 years ahead of now, then the century before (RFC 9110 §5.6.7).
 */
const fullYear = (twoDigits: number, nowYear: number): number => {
  const sameCentury = Math.floor(nowYear / 100) * 100 + twoDigits
  return sameCentury > nowYear + 50 ? sameCentury - 100 : sameCentury
}

/** The instant of a UTC calendar date and time, unless a part is out of range (31 February, 24:00). */
const instant = (parts: DateTime.DateTime.Parts): Option.Option<DateTime.Utc> =>
  DateTime.make(parts).pipe(
    Option.map(DateTime.toUtc),
    Option.filter((utc) => {
      const read = DateTime.toPartsUtc(utc)
      return read.year === parts.year && read.month === parts.month && read.day === parts.day &&
        read.hour === parts.hour && read.minute === parts.minute && read.second === parts.second
    })
  )

const at = (year: number, month: string, day: string, hour: string, minute: string, second: string) =>
  instant({
    year,
    month: MONTHS.indexOf(month) + 1,
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
    millisecond: 0
  })

/** The instant an HTTP-date names, in any of its three forms; anything else is none. */
const httpDate = (value: string, now: DateTime.Utc): Option.Option<DateTime.Utc> => {
  const imf = IMF_FIXDATE.exec(value)
  if (imf !== null) {
    const [, day = "", month = "", year = "", hour = "", minute = "", second = ""] = imf
    return at(Number(year), month, day, hour, minute, second)
  }
  const rfc850 = RFC_850.exec(value)
  if (rfc850 !== null) {
    const [, day = "", month = "", year = "", hour = "", minute = "", second = ""] = rfc850
    return at(fullYear(Number(year), DateTime.toPartsUtc(now).year), month, day, hour, minute, second)
  }
  const asctime = ASCTIME.exec(value)
  if (asctime !== null) {
    const [, month = "", day = "", hour = "", minute = "", second = "", year = ""] = asctime
    return at(Number(year), month, day.trim(), hour, minute, second)
  }
  return Option.none()
}

/**
 * A `Retry-After` header as whole seconds to wait from `now` (RFC 9110
 * §10.2.3): delay-seconds as given (saturated far past
 * {@link MAX_RETRY_AFTER}, so a huge one is never retried early), or an
 * HTTP-date as the seconds until it, rounded up and 0 once it has passed.
 * Anything else (a sign, a fraction, a bad date) is null: no `Retry-After`.
 */
export const retryAfterSecondsAt = (value: string | undefined, now: DateTime.Utc): number | null => {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed), SATURATED)
  return Option.match(httpDate(trimmed, now), {
    onNone: () => null,
    onSome: (date) => Math.max(0, Math.ceil((DateTime.toEpochMillis(date) - DateTime.toEpochMillis(now)) / 1000))
  })
}

/**
 * The {@link UpstreamHttpError} for a response the SDK does not accept, with
 * its `Retry-After` read against "now" from `Clock` (an HTTP-date needs it;
 * under `TestClock` that is the test's time). Every SDK builds its HTTP
 * error here.
 */
export const httpError = Effect.fn("Upstream.httpError")(function*(
  operation: string,
  response: HttpClientResponse.HttpClientResponse
) {
  const now = yield* DateTime.now
  return new UpstreamHttpError({
    operation,
    status: response.status,
    retryAfterSeconds: retryAfterSecondsAt(response.headers["retry-after"], now)
  })
})

/** How long upstream asked to wait, if it did. */
export const retryAfter = (error: UpstreamError): Option.Option<Duration.Duration> =>
  Match.valueTags(error, {
    UpstreamHttpError: ({ retryAfterSeconds }) =>
      retryAfterSeconds === null ? Option.none() : Option.some(Duration.seconds(retryAfterSeconds)),
    UpstreamDecodeError: () => Option.none(),
    TransportError: () => Option.none()
  })

/** Failures where asking again may succeed: network errors, timeouts, 5xx, 408 and 429. */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: () => true,
    UpstreamHttpError: ({ status }) => status >= 500 || status === 408 || status === 429,
    UpstreamDecodeError: () => false
  })

/** Whether to retry now: transient, and upstream did not ask to wait longer than {@link MAX_RETRY_AFTER}. */
export const isRetryable = (error: UpstreamError): boolean =>
  isTransient(error) &&
  Option.match(retryAfter(error), {
    onNone: () => true,
    onSome: (wait) => Duration.isLessThanOrEqualTo(wait, MAX_RETRY_AFTER)
  })

/** A retry policy over an SDK's failures. */
export type Policy<E = UpstreamError> = Schedule.Schedule<unknown, E>

/**
 * Exponential backoff from 250 ms (×2), jittered to 80–120 %, at most three
 * retries; never shorter than the wait `waitOf` reads from the failure (the
 * `Retry-After` upstream sent). An SDK whose failures add tags of its own
 * passes its own `waitOf`, so its policy is typed over exactly its failures.
 */
export const makePolicy = <E>(waitOf: (error: E) => Option.Option<Duration.Duration>): Policy<E> =>
  Schedule.exponential("250 millis").pipe(
    Schedule.jittered,
    Schedule.upTo({ times: 3 }),
    Schedule.modifyDelay(({ input, duration }: { readonly input: E; readonly duration: Duration.Duration }) =>
      Effect.succeed(
        Option.match(waitOf(input), {
          onNone: () => duration,
          onSome: (wait) => Duration.max(duration, wait)
        })
      )
    )
  )

/** {@link makePolicy} over the shared failures: the policy every SDK uses unless it says otherwise. */
export const defaultPolicy: Policy = makePolicy(retryAfter)

/** Never retry. */
export const noRetries: Policy<unknown> = Schedule.recurs(0)

/**
 * Where a decoded response broke the schema, without any value from it: the
 * schema's own messages quote the input.
 */
const describeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "failed a check"
})

/** `path: issue` for each place a response broke the schema, never quoting a value. */
export const issueOf = (error: Schema.SchemaError): string =>
  Arr.map(describeIssue(error.issue).issues, (i) => `${(i.path ?? []).map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ")

/**
 * The client an SDK talks through: every request goes to `host` with
 * `headers`, a redirect is returned as is (never followed: a 307/308 would
 * re-send the address to whatever host it names), and the client records no
 * span of its own.
 */
export const guard = (
  client: HttpClient.HttpClient,
  options: { readonly host: string; readonly headers: Readonly<Record<string, string>> }
): HttpClient.HttpClient =>
  client.pipe(
    HttpClient.mapRequest(Function.flow(
      HttpClientRequest.prependUrl(options.host),
      HttpClientRequest.setHeaders(options.headers)
    )),
    HttpClient.transformResponse(Function.flow(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
    ))
  )

/** Two MiB: far above any calendar answer seen, far below what would strain a Worker. */
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024

/**
 * A body as text, read only up to `maxBytes`: past it the download stops and
 * the read fails (asking again gets the same body). A connection that breaks
 * mid-body is a transient `TransportError`.
 */
export const readText = (
  operation: string,
  response: HttpClientResponse.HttpClientResponse,
  maxBytes: number = DEFAULT_MAX_BYTES
): Effect.Effect<string, UpstreamDecodeError | TransportError> =>
  response.stream.pipe(
    Stream.mapError(() => new TransportError({ operation, reason: "network", detail: "the body broke off" })),
    Stream.mapAccum(
      () => 0,
      (size, chunk: Uint8Array) => [size + chunk.length, [{ chunk, over: size + chunk.length > maxBytes }]]
    ),
    Stream.mapEffect((part) =>
      part.over
        ? Effect.fail(new UpstreamDecodeError({ operation, issue: `the body is larger than ${maxBytes} bytes` }))
        : Effect.succeed(part.chunk)
    ),
    Stream.decodeText,
    Stream.mkString
  )

/** A body as JSON, read with {@link readText}'s cap. */
export const readJson = (
  operation: string,
  response: HttpClientResponse.HttpClientResponse,
  maxBytes: number = DEFAULT_MAX_BYTES
): Effect.Effect<unknown, UpstreamDecodeError | TransportError> =>
  readText(operation, response, maxBytes).pipe(
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
        Effect.mapError(() => new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
      )
    )
  )

/**
 * How an SDK's requests are sent: the user agent upstream sees, and how long
 * one attempt may take (retries get their own).
 */
export interface ClientOptions {
  /** Sent on every request, so upstream can tell who is calling. */
  readonly userAgent: string
  /** Per attempt; retries get their own timeout. */
  readonly requestTimeout: Duration.Duration
}

/**
 * {@link ClientOptions} from `<PREFIX>_USER_AGENT` and `<PREFIX>_REQUEST_TIMEOUT`
 * in the current `ConfigProvider`, each falling back to `defaults`. A value
 * that is set but malformed fails with a `ConfigError`.
 */
export const clientConfig = (prefix: string, defaults: ClientOptions): Config.Config<ClientOptions> =>
  Config.all({
    userAgent: Config.NonEmptyString(`${prefix}_USER_AGENT`).pipe(Config.withDefault(defaults.userAgent)),
    requestTimeout: Config.Duration(`${prefix}_REQUEST_TIMEOUT`).pipe(Config.withDefault(defaults.requestTimeout))
  })

/**
 * An SDK's retry policy as a `Context.Reference` under the SDK's own `key`,
 * defaulting to `policy`, and the layer that replaces it. It is read when the
 * SDK's layer is built, so replace it under that layer.
 */
export const makeRetry = <E = UpstreamError>(key: string, policy: Policy<E>) => {
  const Retry = Context.Reference<Policy<E>>(key, { defaultValue: () => policy })
  return {
    Retry,
    /** Replaces the retry policy for everything below it. */
    layer: (replacement: Policy<E>): Layer.Layer<never> => Layer.succeed(Retry, replacement)
  }
}

/** How {@link send} runs one request. */
export interface SendOptions<E extends { readonly _tag: string }> {
  /** The label on errors, logs and the span, e.g. `findAddresses`. Never an address. */
  readonly operation: string
  /** Per attempt: past it the attempt fails with a `timeout` {@link TransportError}. */
  readonly timeout: Duration.Duration
  /** The SDK's retry policy, from its `Retry` reference. */
  readonly policy: Policy<E | TransportError>
  /** Which failures to retry: {@link isRetryable}, or the SDK's own when its failures add tags. */
  readonly retryable: (error: E | TransportError) => boolean
  /** The debug message logged on each failed attempt, e.g. `rova request failed`. */
  readonly log: string
  /** The span around every attempt, e.g. `Rova.http.findAddresses`; none if left out. */
  readonly span?: string
}

/**
 * One request to upstream, end to end, the way every SDK sends it: a transport
 * failure becomes a `network` {@link TransportError}; `read` turns the
 * response into an answer or the SDK's failure; the attempt (request and
 * `read`) runs under `timeout`, past which it fails as a `timeout`
 * `TransportError`; each failed attempt is logged at debug level with the
 * operation and the failure's tag only; the failures `retryable` accepts are
 * retried by `policy`, each retry a whole new attempt; and the lot runs in
 * `span` when one is given.
 *
 * `request` is the SDK's call through its {@link guard}ed client. It may also
 * fail with the SDK's own failures (`E`), which pass through unchanged.
 */
export const send = <A, E extends { readonly _tag: string }, R, R2>(
  request: Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError | NoInfer<E>, R>,
  read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, E, R2>,
  options: SendOptions<NoInfer<E>>
): Effect.Effect<A, E | TransportError, R | R2> => {
  const { operation, timeout } = options
  const attempts: Effect.Effect<A, E | TransportError, R | R2> = request.pipe(
    Effect.catchIf(HttpClientError.isHttpClientError, (error) =>
      Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
    Effect.flatMap(read),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () =>
        Effect.fail(new TransportError({ operation, reason: "timeout", detail: `no response within ${timeout.toString()}` }))
    }),
    Effect.tapError((error) =>
      Effect.logDebug(options.log).pipe(
        Effect.annotateLogs({ operation, error: error._tag })
      )
    ),
    Effect.retry({ schedule: options.policy, while: options.retryable })
  )
  return options.span === undefined ? attempts : Effect.withSpan(attempts, options.span)
}

/**
 * A shared failure as the `CollectorUnavailable` a `WasteCollector` answers
 * with: transient when asking again may help, and a detail that names the
 * operation and what went wrong, never a body, URL or address. `unreadable`
 * is how a response the SDK could not read is described.
 */
export const toUnavailable = (
  collector: string,
  error: UpstreamError,
  unreadable = "unreadable response"
): CollectorUnavailable =>
  new CollectorUnavailable({
    collector,
    transient: isTransient(error),
    detail: Match.valueTags(error, {
      TransportError: (e) => `${e.operation}: ${e.reason}`,
      UpstreamHttpError: (e) => `${e.operation}: HTTP ${e.status}`,
      UpstreamDecodeError: (e) => `${e.operation}: ${unreadable}`
    })
  })
