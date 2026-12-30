/**
 * How a live test writes a collector's failure into its outcome: `failed:<reason>: <detail>`, and when the SDK
 * could not read an answer, `; issue: <issue>` after it, so failures of one kind can be told apart in the public
 * summary. The issue is the SDK's own fixed wording or a schema path of declared fields (`Upstream.issueOf`),
 * never a value or an address.
 */
import type { CollectorUnavailable } from "@kliko/core"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as HttpClientError from "effect/http/HttpClientError"

/** The fields of a `CollectorUnavailable` the outcome is written from. */
export type Failure = Pick<CollectorUnavailable, "reason" | "detail" | "issue">

/** `<reason>: <detail>`, then `; issue: <issue>` when the collector has one. */
export const describe = (error: Failure): string =>
  `${error.reason}: ${error.detail}${error.issue === undefined ? "" : `; issue: ${error.issue}`}`

/** The outcome of a failed home: `failed:` and {@link describe}. */
export const failed = (error: Failure): `failed:${string}` => `failed:${describe(error)}`

/** An oracle request that failed, as its outcome in fixed words: never a URL, an id or a response. */
export class OracleFailure extends Data.TaggedError("OracleFailure")<{ readonly outcome: `failed:${string}` }> {}

/** How long one oracle request may take: it has no retries of its own, and a host that drops packets must not hang it. */
export const ORACLE_TIMEOUT = "30 seconds"

/**
 * The oracle's failure in words the latch and the nightly summary read: `refused: … HTTP 403` or `429` for a refusal
 * (counted as refused, like the SDK's), `oracle HTTP <status>` for another status, `network` or `timeout` for a host
 * that cannot be reached (`LiveRefusal`, `scripts/live-signals.ts`), and `oracle unreadable` for an answer it cannot
 * read, which resets the latch's count like any answer.
 */
export const oracleOutcome = (error: unknown): `failed:${string}` =>
  Cause.isTimeoutError(error)
    ? "failed:timeout: oracle: no answer within 30 seconds"
    : HttpClientError.isHttpClientError(error)
    ? error.reason._tag === "TransportError"
      ? "failed:network: oracle: network"
      : "response" in error.reason
      ? error.reason.response.status === 403 || error.reason.response.status === 429
        ? `failed:refused: oracle: HTTP ${error.reason.response.status}`
        : `failed:oracle HTTP ${error.reason.response.status}`
      : `failed:oracle ${error.reason._tag}`
    : "failed:oracle unreadable"

/**
 * One oracle request (the live test's own, past the SDK): limited to {@link ORACLE_TIMEOUT}, each failure an
 * {@link OracleFailure} whose outcome is {@link oracleOutcome}.
 */
export const oracle = <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, OracleFailure, R> =>
  request.pipe(
    Effect.timeout(ORACLE_TIMEOUT),
    Effect.mapError((error) => new OracleFailure({ outcome: oracleOutcome(error) }))
  )
