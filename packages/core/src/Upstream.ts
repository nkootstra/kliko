/**
 * What every provider SDK does the same way when it calls its upstream, kept
 * in one place so the safeguards cannot drift apart:
 *
 * - three failures (`UpstreamHttpError`, `UpstreamDecodeError`,
 *   `TransportError`) that never carry a body, a URL or an address, and which
 *   of them asking again may help (`isTransient`, `isRetryable`);
 * - the retry policy (`defaultPolicy`): jittered exponential backoff, at most
 *   three retries, never shorter than a `Retry-After` upstream sent (as
 *   delay-seconds or an HTTP-date, `retryAfterSeconds`);
 * - `guard`, which narrows an `HttpClient` to one fixed host with the SDK's
 *   headers, never follows a redirect and records no client span (its
 *   attributes would hold the URL, often the address);
 * - `readText`/`readJson`, which read a body only up to a size cap and stop
 *   downloading past it.
 *
 * What an answer means (which statuses are answers, how "unknown address"
 * looks) stays in each SDK: upstreams differ there, and it is what their
 * tests pin.
 */
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import * as Stream from "effect/Stream"

/**
 * An HTTP status the SDK does not expect, including any redirect (an SDK never
 * follows one). No body is kept: it can echo the request (an address).
 * `retryAfterSeconds` is the `Retry-After` header as seconds to wait, from
 * delay-seconds or an HTTP-date ({@link retryAfterSeconds}).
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
 * A `Retry-After` header as whole seconds to wait ({@link retryAfterSecondsAt}),
 * with "now" from the `Clock` of the fiber reading the response, so a test's
 * `TestClock` governs it. It stays a plain function because every SDK builds
 * its `UpstreamHttpError` synchronously. Outside a fiber an HTTP-date is null
 * (there is no clock to measure it by); delay-seconds never need one.
 */
export const retryAfterSeconds = (value: string | undefined): number | null => {
  if (value === undefined) return null
  if (/^\d+$/.test(value.trim())) return retryAfterSecondsAt(value, EPOCH)
  const fiber = Fiber.getCurrent()
  return fiber === undefined
    ? null
    : retryAfterSecondsAt(value, DateTime.makeUnsafe(fiber.getRef(Clock.Clock).currentTimeMillisUnsafe()))
}

/** Delay-seconds need no "now"; any instant serves. */
const EPOCH: DateTime.Utc = DateTime.makeUnsafe(0)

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
 * retries; never shorter than the `Retry-After` upstream sent.
 */
export const defaultPolicy: Policy = Schedule.exponential("250 millis").pipe(
  Schedule.jittered,
  Schedule.upTo({ times: 3 }),
  Schedule.modifyDelay(({ input, duration }) =>
    Effect.succeed(
      Option.match(retryAfter(input), {
        onNone: () => duration,
        onSome: (wait) => Duration.max(duration, wait)
      })
    )
  )
)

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
