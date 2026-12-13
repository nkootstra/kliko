/**
 * What every provider SDK does the same way when it calls its upstream, kept
 * in one place so the safeguards cannot drift apart:
 *
 * - three failures (`UpstreamHttpError`, `UpstreamDecodeError`,
 *   `TransportError`) that never carry a body, a URL or an address, and which
 *   of them asking again may help (`isTransient`, `isRetryable`);
 * - the retry policy (`defaultPolicy`): jittered exponential backoff, at most
 *   three retries, never shorter than a `Retry-After` upstream sent;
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
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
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
 * `retryAfterSeconds` is the `Retry-After` header, when it was a number.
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

/** A `Retry-After` header in seconds, when it is a plain number (an HTTP date is ignored). */
export const retryAfterSeconds = (value: string | undefined): number | null =>
  value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : null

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
