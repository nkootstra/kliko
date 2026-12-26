/**
 * What every provider SDK does the same way when it calls its upstream, kept
 * in one place so the safeguards cannot drift apart:
 *
 * - three failures (`UpstreamHttpError`, `UpstreamDecodeError`,
 *   `TransportError`) that never carry a body, a URL or an address, and which
 *   of them asking again may help (`isTransient`, `isRetryable`);
 * - the retry policy (`defaultPolicy`): jittered exponential backoff, at most
 *   three retries, never shorter than a `Retry-After` upstream sent (as
 *   delay-seconds or an HTTP-date, read by `httpError`), and none whose wait
 *   would end one attempt's timeout or more after the first failure (`budgeted`), so a
 *   hanging host is asked twice, not four times;
 * - `guard`, which narrows an `HttpClient` to one fixed host with the SDK's
 *   headers, never follows a redirect and records no client span (its
 *   attributes would hold the URL, often the address);
 * - `readText`/`readJson`, which read a body only up to a size cap and stop
 *   downloading past it;
 * - `send`, the request pipeline (transport failures typed, a timeout per
 *   attempt, a debug log per failed attempt, transient failures retried, an
 *   optional span), with `makePolicy`, `makeRetry`, `clientConfig` and
 *   `toUnavailable` around it;
 * - `keepAnswers`, which keeps an answer for a moment so an SDK that asks the
 *   same thing twice (a lookup, then the calendar at the same URL) asks once.
 *
 * What an answer means (which statuses are answers, how "unknown address"
 * looks) stays in each SDK: upstreams differ there, and it is what their
 * tests pin.
 */
import * as Arr from "effect/Array"
import * as Cache from "effect/Cache"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Headers from "effect/http/Headers"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as SchemaAST from "effect/SchemaAST"
import * as SchemaIssue from "effect/SchemaIssue"
import * as Stream from "effect/Stream"
import * as CallEvents from "./CallEvents.ts"
import { CollectorUnavailable, type FailureReason } from "./errors.ts"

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
  issue: Schema.String,
  /**
   * What the SDK knows an answer it cannot use means, when it is not a change of the upstream's format: the address
   * is in another municipality (`outOfArea`), or the upstream no longer knows an address it found before
   * (`addressGone`). Absent: `unreadable`. Counted as an unreadable attempt like any decode failure; never retried.
   */
  reason: Schema.optionalKey(Schema.Literals(["outOfArea", "addressGone"]))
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

/** The largest delay a header can ask for here: far past {@link MAX_RETRY_AFTER}, and still finite. */
const SATURATED = Number.MAX_SAFE_INTEGER

/**
 * A `Retry-After` header as whole seconds to wait from `now` (RFC 9110
 * §10.2.3), read by `Headers.parseRetryAfter` from `effect/http`:
 * delay-seconds as given (saturated far past {@link MAX_RETRY_AFTER}, so a
 * huge one is never retried early), or an HTTP-date in any of its three forms
 * as the seconds until it, rounded up and 0 once it has passed. Anything else
 * (a sign, a fraction, a bad date) is null: no `Retry-After`.
 *
 * Three readings differ from RFC 9110 as written, and are accepted:
 * - an RFC 850 two-digit year uses a fixed pivot (`70`–`99` as 1970–1999,
 *   `00`–`69` as 2000–2069), not "never more than 50 years ahead": `-71`
 *   is long past (0, so retried on the backoff), not 2071 (not retried);
 * - day and month names are read in any case (`wed, 21 oct 2026 … gmt`);
 * - a leap second (`23:59:60`) is read as the next second.
 * The last two were no `Retry-After` before; now their wait counts.
 */
export const retryAfterSecondsAt = (value: string | undefined, now: DateTime.Utc): number | null =>
  value === undefined ? null : Result.match(Headers.parseRetryAfter(value), {
    onFailure: () => null,
    onSuccess: (retryAfter) =>
      Math.min(
        SATURATED,
        Math.ceil(Duration.toMillis(Headers.retryAfterDelay(retryAfter, DateTime.toEpochMillis(now))) / 1000)
      )
  })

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

/** Fails with the {@link httpError} for a response the SDK does not accept. */
export const failHttp = (operation: string, response: HttpClientResponse.HttpClientResponse): Effect.Effect<never, UpstreamHttpError> =>
  Effect.flatMap(httpError(operation, response), Effect.fail)

/** How long upstream asked to wait, if it did. */
export const retryAfter = (error: UpstreamError): Option.Option<Duration.Duration> =>
  Match.valueTags(error, {
    UpstreamHttpError: ({ retryAfterSeconds }) =>
      retryAfterSeconds === null ? Option.none() : Option.some(Duration.seconds(retryAfterSeconds)),
    UpstreamDecodeError: () => Option.none(),
    TransportError: () => Option.none()
  })

/** HTTP statuses where asking again may succeed: 5xx, 408 and 429. */
export const isTransientStatus = (status: number): boolean => status >= 500 || status === 408 || status === 429

/** Failures where asking again may succeed: network errors, timeouts, and {@link isTransientStatus} statuses. */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: () => true,
    UpstreamHttpError: ({ status }) => isTransientStatus(status),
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

/**
 * `policy`, retried only while the retry would start less than `timeout` (one
 * attempt's own limit) after the first failure, counting the wait before it:
 * a backoff or `Retry-After` is never slept for past the budget. Fast failures (a reset connection, a
 * 503) are retried as `policy` says; an attempt that hangs to its timeout is
 * retried once at most, since the retry after it starts past the budget. A
 * host that never answers then costs two timeouts, not four, so the caller
 * hears "unavailable" (and is served a stale entry, if there is one) while
 * it is still waiting. The budget is the configured timeout, so with a
 * `<PREFIX>_REQUEST_TIMEOUT` shorter than the waits it covers (about 9 s, three
 * `Retry-After` waits of 3 s), `Retry-After` and backoff retries are cut short too.
 */
export const budgeted = <E>(policy: Policy<E>, timeout: Duration.Duration): Policy<E> =>
  // The wait before the retry counts too: a retry is never slept for past the budget
  // (a `Retry-After` of 3 s under a 2 s timeout fails at once). Strictly less: with no
  // backoff, the second timeout comes exactly one timeout after the first.
  Schedule.while(policy, ({ elapsed, duration }) => elapsed + Duration.toMillis(duration) < Duration.toMillis(timeout))

/** Never retry. */
export const noRetries: Policy<unknown> = Schedule.recurs(0)

/**
 * Where a decoded response broke the schema, without any value from it: the
 * schema's own messages quote the input.
 */
const describeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => fixedMessageOf(issue) ?? issue._tag,
  checkHook: () => "failed a check"
})

/** The annotation that marks a message as the SDK's own fixed wording (see {@link invalid}). */
const FIXED_MESSAGE = "klikoFixedMessage"

/** The message of an issue built with {@link invalid}; `undefined` for any other, whose wording may quote the input. */
const fixedMessageOf = (issue: SchemaIssue.Leaf): string | undefined => {
  const message = "annotations" in issue ? issue.annotations?.[FIXED_MESSAGE] : undefined
  return typeof message === "string" ? message : undefined
}

/**
 * An `InvalidValue` issue whose message {@link issueOf} may print: the SDK's
 * own fixed wording of what broke (`"the page has no heading"`). Write it from
 * constants and numbers only, never from the response's text: an issue reaches
 * the live check's public log.
 */
export const invalid = (message: string, input: unknown, options: SchemaAST.ParseOptions): SchemaIssue.InvalidValue =>
  new SchemaIssue.InvalidValue({ message, [FIXED_MESSAGE]: message }, input, options)

/** Stands in for a key a schema did not declare: a record's key is the response's own (a year, a postcode, a street). */
const UNDECLARED: unique symbol = Symbol.for("kliko/Upstream/undeclaredKey")

/** The field names a schema node declares: a struct's, none for any other (a record's keys are the response's). */
const declaredOf = (ast: SchemaAST.AST): ReadonlyArray<PropertyKey> =>
  SchemaAST.isObjects(ast) ? Arr.map(ast.propertySignatures, (p) => p.name) : []

/**
 * The same issue with every key no schema declared replaced by {@link UNDECLARED}, and no input kept. Only a
 * struct vouches for its keys, and only for the pointers directly under it (that is how a struct reports a field);
 * a pointer anywhere else keeps its indices and loses its keys.
 */
const redactKeys = (issue: SchemaIssue.Issue, declared: ReadonlyArray<PropertyKey>): SchemaIssue.Issue =>
  Match.valueTags(issue, {
    Pointer: (p): SchemaIssue.Issue =>
      new SchemaIssue.Pointer(
        Arr.map(p.path, (key) => typeof key === "number" || Arr.contains(declared, key) ? key : UNDECLARED),
        redactKeys(p.issue, [])
      ),
    Composite: (c): SchemaIssue.Issue => new SchemaIssue.Composite(c.ast, Arr.map(c.issues, (i) => redactKeys(i, declaredOf(c.ast)))),
    AnyOf: (a): SchemaIssue.Issue => new SchemaIssue.AnyOf(a.ast, Arr.map(a.issues, (i) => redactKeys(i, []))),
    Filter: (f): SchemaIssue.Issue => new SchemaIssue.Filter(f.filter, redactKeys(f.issue, [])),
    Encoding: (e): SchemaIssue.Issue => new SchemaIssue.Encoding(e.ast, redactKeys(e.issue, [])),
    InvalidType: Function.identity,
    InvalidValue: Function.identity,
    MissingKey: Function.identity,
    UnexpectedKey: Function.identity,
    Forbidden: Function.identity,
    OneOf: Function.identity
  })

/**
 * A path segment as a failure may say it: an index, a field name a schema declared, or `[key]` for any other key.
 * A record's keys are the response's own (a year, a postcode, a street and number), so one is never printed, not
 * even a bare word: an issue reaches the live check's public log.
 */
const segmentOf = (segment: PropertyKey | { readonly key: PropertyKey }): string => {
  const key = typeof segment === "object" ? segment.key : segment
  return typeof key === "number" ? String(key) : typeof key === "string" ? key : "[key]"
}

/** `path: issue` for each place a response broke the schema, never quoting a value or a key no schema declared. */
export const issueOf = (error: Schema.SchemaError): string =>
  Arr.map(describeIssue(redactKeys(error.issue, [])).issues, (i) => `${(i.path ?? []).map(segmentOf).join(".") || "(root)"}: ${i.message}`)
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
        Effect.mapError(() => notJson(operation))
      )
    )
  )

/** Whether a response says its body is JSON: a `content-type` of `application/json`, with any parameters. */
export const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

/** The failure for a body that is not JSON, or does not say it is. */
export const notJson = (operation: string): UpstreamDecodeError => new UpstreamDecodeError({ operation, issue: "the body is not JSON" })

/** Decodes a body with `schema`, naming where it broke ({@link issueOf}) but never quoting it. */
export const decodeWith = <A>(operation: string, schema: Schema.Decoder<A>) =>
(body: unknown): Effect.Effect<A, UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: issueOf(error) }))
  )

/**
 * A body that says it is JSON ({@link isJson}), read with {@link readJson}'s
 * cap and decoded with `schema` ({@link decodeWith}); any other body is
 * {@link notJson}. The status is the caller's to check first.
 */
export const readJsonAs = <A>(
  operation: string,
  response: HttpClientResponse.HttpClientResponse,
  schema: Schema.Decoder<A>,
  maxBytes: number = DEFAULT_MAX_BYTES
): Effect.Effect<A, UpstreamDecodeError | TransportError> =>
  isJson(response)
    ? Effect.flatMap(readJson(operation, response, maxBytes), decodeWith(operation, schema))
    : Effect.fail(notJson(operation))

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

/** The shortest request timeout a setting may give: anything shorter times every attempt out at once. */
export const MIN_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(1)

/** The longest: a Worker cannot usefully wait longer for one attempt, and a huge one is no timeout at all. */
export const MAX_REQUEST_TIMEOUT: Duration.Duration = Duration.seconds(60)

/** Whether `duration` lies within {@link MIN_REQUEST_TIMEOUT} and {@link MAX_REQUEST_TIMEOUT}, both included. */
export const isRequestTimeout = (duration: Duration.Duration): boolean =>
  Duration.isGreaterThanOrEqualTo(duration, MIN_REQUEST_TIMEOUT) &&
  Duration.isLessThanOrEqualTo(duration, MAX_REQUEST_TIMEOUT)

/**
 * A request timeout as text (`10 seconds`), from 1 to 60 seconds. Shorter would time every attempt out at once
 * (zero or less fails it outright), and longer, up to `Infinity`, would leave an attempt without a useful timeout
 * (and {@link budgeted} without a useful budget). Tests that need a short wait move the `TestClock`, never this.
 */
export const RequestTimeout = Schema.DurationFromString.check(
  Schema.makeFilter(isRequestTimeout, { expected: "a request timeout from 1 to 60 seconds, like 10 seconds" })
)

/**
 * {@link ClientOptions} from `<PREFIX>_USER_AGENT` and `<PREFIX>_REQUEST_TIMEOUT`
 * in the current `ConfigProvider`, each falling back to `defaults`. A value
 * that is set but malformed, or a timeout outside 1 to 60 seconds
 * ({@link RequestTimeout}), fails with a `ConfigError`.
 */
export const clientConfig = (prefix: string, defaults: ClientOptions): Config.Config<ClientOptions> =>
  Config.all({
    userAgent: Config.NonEmptyString(`${prefix}_USER_AGENT`).pipe(Config.withDefault(defaults.userAgent)),
    requestTimeout: Config.schema(RequestTimeout, `${prefix}_REQUEST_TIMEOUT`).pipe(Config.withDefault(defaults.requestTimeout))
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
 * retried by `policy`, each retry a whole new attempt, within {@link budgeted}'s
 * limit (an attempt that timed out is retried once at most); and the lot runs in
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
    Effect.tap(() => CallEvents.attempt("ok")),
    Effect.tapError((error) => CallEvents.attempt(attemptOutcome(error))),
    Effect.onInterrupt(() => CallEvents.attempt("interrupted")),
    Effect.tapError((error) =>
      Effect.logDebug(options.log).pipe(
        Effect.annotateLogs({ operation, error: error._tag })
      )
    ),
    Effect.retry({ schedule: budgeted(options.policy, timeout), while: options.retryable })
  )
  return options.span === undefined ? attempts : Effect.withSpan(attempts, options.span)
}

/**
 * How one attempt ended, for the call's count ({@link CallEvents.attempt}).
 * A failure of the SDK's own (an answer it reads as "not found", say) came
 * from an answer: `ok`. An HTTP status below 300 the SDK did not expect (a
 * 206 where it wants a whole answer, say) is an answer it could not read:
 * `unreadable`. An attempt cut off before it ended counts as `interrupted`
 * (in `send`, not here).
 */
export const attemptOutcome = (error: unknown): CallEvents.AttemptOutcome =>
  error instanceof TransportError
    ? error.reason
    : error instanceof UpstreamHttpError
    ? error.status >= 500 ? "http5xx" : error.status >= 400 ? "http4xx" : error.status >= 300 ? "http3xx" : "unreadable"
    : error instanceof UpstreamDecodeError
    ? "unreadable"
    : "ok"

/**
 * What kind of failure a shared one is ({@link FailureReason}): a timeout or
 * network failure as such, HTTP 429 `rateLimited`, 5xx or 408
 * `upstreamError`, any other 3xx or 4xx `refused`, and an answer the SDK could
 * not read (or a 2xx it did not expect, as {@link attemptOutcome} counts it)
 * `unreadable`, unless the SDK knows what it means (`UpstreamDecodeError.reason`).
 */
export const reasonOf = (error: UpstreamError): FailureReason =>
  Match.valueTags(error, {
    TransportError: (e): FailureReason => e.reason,
    UpstreamHttpError: (e) => reasonOfStatus(e.status),
    UpstreamDecodeError: (e): FailureReason => e.reason ?? "unreadable"
  })

/** {@link reasonOf} an HTTP status the SDK did not expect, for a client that does not build an {@link UpstreamHttpError}. */
export const reasonOfStatus = (status: number): FailureReason =>
  status === 429 ? "rateLimited"
  : status >= 500 || status === 408 ? "upstreamError"
  : status >= 300 ? "refused"
  : "unreadable"

/**
 * A shared failure as the `CollectorUnavailable` a `WasteCollector` answers
 * with: transient when asking again may help, and a detail that names the
 * operation and what went wrong, never a body, URL or address. `unreadable`
 * is how a response the SDK could not read is described; its `issue` is kept
 * apart, for the live check only.
 */
export const toUnavailable = (
  collector: string,
  error: UpstreamError,
  unreadable = "unreadable response"
): CollectorUnavailable =>
  new CollectorUnavailable({
    collector,
    transient: isTransient(error),
    reason: reasonOf(error),
    detail: Match.valueTags(error, {
      TransportError: (e) => `${e.operation}: ${e.reason}`,
      UpstreamHttpError: (e) => `${e.operation}: HTTP ${e.status}`,
      UpstreamDecodeError: (e) => `${e.operation}: ${unreadable}`
    }),
    ...Match.valueTags(error, {
      TransportError: () => ({}),
      UpstreamHttpError: () => ({}),
      UpstreamDecodeError: (e) => ({ issue: e.issue })
    })
  })

/** How long {@link keepAnswers} keeps an answer by default: long enough for a lookup and the calendar that follows it. */
export const ANSWER_TTL: Duration.Duration = Duration.seconds(30)

/** Answers an SDK asked for a moment ago, and the way to ask for one. */
export interface KeptAnswers<K, A, E> {
  /** The answer kept for `key` in the last `ttl`; otherwise asked now (and kept if it succeeds). */
  readonly get: (key: K) => Effect.Effect<A, E>
  /** Keeps an answer the SDK got another way (its lookup's), for the call that follows. */
  readonly keep: (key: K, answer: A) => Effect.Effect<void>
  /** Drops the answer kept for `key`, if any: the next `get` asks again. For an SDK whose newer look at the address did not give an answer to keep. */
  readonly forget: (key: K) => Effect.Effect<void>
}

/**
 * Keeps an SDK's answers for a moment, so asking the same thing twice in a row
 * (a lookup, then the calendar at the same URL) costs one request.
 *
 * - Only answers are kept, never a failure: the next call asks again.
 * - An answer is kept for `ttl` ({@link ANSWER_TTL} by default), in this
 *   isolate's memory, never in a store; at most `capacity` at once, the least
 *   recently used dropped first.
 * - `key` names what was asked, and must compare by value (`Equal`): a
 *   `Data.Class` of the SDK's own address fields, or a string. A plain object
 *   compares by reference and would never be found again. It holds the
 *   address, so never log it.
 * - Only finished answers are shared. A request still in flight is never
 *   joined: callers asking for one key at the same time each ask upstream.
 *   On Workers a caller woken by another request's I/O can hang on its own
 *   next fetch, and a request cancelled with its Worker request would take
 *   the answer from everyone waiting on it (both seen in workerd, `bun run
 *   test:workerd`). A finished answer is read without waiting on anything.
 *
 * `lookup` is the SDK's request for a key, through {@link send}.
 */
export const keepAnswers = <K, A, E>(
  lookup: (key: K) => Effect.Effect<A, E>,
  options: { readonly capacity: number; readonly ttl?: Duration.Duration }
): Effect.Effect<KeptAnswers<K, A, E>> => {
  const ttl = options.ttl ?? ANSWER_TTL
  return Effect.map(
    // Entries come only from `Cache.set`, always finished; `Cache.get` (which joins a pending lookup) is never used.
    Cache.make({ lookup, capacity: options.capacity, timeToLive: ttl }),
    (answers): KeptAnswers<K, A, E> => ({
      get: (key) =>
        Effect.flatMap(Cache.getSuccess(answers, key), (kept) =>
          Option.match(kept, {
            onSome: Effect.succeed,
            onNone: () => Effect.tap(lookup(key), (answer) => Cache.set(answers, key, answer))
          })),
      keep: (key, answer) => Cache.set(answers, key, answer),
      forget: (key) => Cache.invalidate(answers, key)
    })
  )
}
