/**
 * How a call to Ximmio can fail. These stay inside the SDK's raw operations;
 * the `WasteCollector` adapter maps them onto `CollectorUnavailable` from
 * `@kliko/core`. Address and input errors come from `@kliko/core` directly.
 */
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"

/**
 * Upstream answered `status: false`. Upstream sends no description, so
 * `meaning` is the SDK's reading of the codes observed live:
 * 102 missing parameter, 103 invalid date, 163 malformed body,
 * 164 unknown company code.
 */
export class UpstreamRejected extends Schema.TaggedError<UpstreamRejected>()("UpstreamRejected", {
  operation: Schema.String,
  messageCode: Schema.Number,
  description: Schema.NullOr(Schema.String),
  meaning: Schema.String
}) {
  override get message(): string {
    return `${this.operation} was rejected by Ximmio (code ${this.messageCode}: ${this.description ?? this.meaning})`
  }
}

/**
 * A non-2xx HTTP status, or a redirect (never followed). No body is kept: it
 * can echo the request (an address).
 */
export class UpstreamHttpError extends Schema.TaggedError<UpstreamHttpError>()("UpstreamHttpError", {
  operation: Schema.String,
  status: Schema.Number
}) {
  override get message(): string {
    return `${this.operation} failed with HTTP ${this.status}`
  }
}

/**
 * The body was not JSON or did not match the schema. `issue` says where,
 * without any value from the response; the response itself is never kept,
 * because it can contain an address.
 */
export class UpstreamDecodeError extends Schema.TaggedError<UpstreamDecodeError>()("UpstreamDecodeError", {
  operation: Schema.String,
  issue: Schema.String
}) {
  override get message(): string {
    return `${this.operation} returned a response the SDK could not read: ${this.issue}`
  }
}

/** The request never produced a response: network failure or timeout. */
export class TransportError extends Schema.TaggedError<TransportError>()("TransportError", {
  operation: Schema.String,
  reason: Schema.Literals(["network", "timeout"]),
  detail: Schema.String
}) {
  override get message(): string {
    return `${this.operation} could not reach Ximmio (${this.reason}): ${this.detail}`
  }
}

/** Failures of any upstream call. */
export type UpstreamError = UpstreamRejected | UpstreamHttpError | UpstreamDecodeError | TransportError

/** Failures worth retrying: the next attempt may succeed. */
export const isTransient = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: () => true,
    UpstreamHttpError: ({ status }) => status >= 500 || status === 408 || status === 429,
    UpstreamRejected: () => false,
    UpstreamDecodeError: () => false
  })

/** Readable meaning of an upstream `messageCode` with `status: false`. */
export const describeMessageCode = (code: number): string =>
  Match.value(code).pipe(
    Match.when(102, () => "a required parameter is missing"),
    Match.when(103, () => "a date is not formatted as YYYY-MM-DD"),
    Match.when(163, () => "the request body is malformed"),
    Match.when(164, () => "the company code is unknown"),
    Match.orElse(() => "unknown upstream error")
  )
