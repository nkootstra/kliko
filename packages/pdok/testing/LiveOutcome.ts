/**
 * How a live test writes a collector's failure into its outcome: `failed:<reason>: <detail>`, and when the SDK
 * could not read an answer, `; issue: <issue>` after it, so failures of one kind can be told apart in the public
 * summary. The issue is the SDK's own fixed wording or a schema path of declared fields (`Upstream.issueOf`),
 * never a value or an address.
 */
import type { CollectorUnavailable } from "@kliko/core"

/** The fields of a `CollectorUnavailable` the outcome is written from. */
export type Failure = Pick<CollectorUnavailable, "reason" | "detail" | "issue">

/** `<reason>: <detail>`, then `; issue: <issue>` when the collector has one. */
export const describe = (error: Failure): string =>
  `${error.reason}: ${error.detail}${error.issue === undefined ? "" : `; issue: ${error.issue}`}`

/** The outcome of a failed home: `failed:` and {@link describe}. */
export const failed = (error: Failure): `failed:${string}` => `failed:${describe(error)}`
