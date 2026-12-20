/**
 * How the live tests write a collector's failure (`LiveOutcome` in `@kliko/pdok/testing`): the reason, the detail,
 * and the SDK's issue after them only when it has one.
 */
import { assert, describe, it } from "@effect/vitest"
import { CollectorUnavailable, Upstream } from "@kliko/core"
import { LiveOutcome } from "../testing/index.ts"

describe("LiveOutcome", () => {
  it("writes the issue of an answer the SDK could not read after its detail", () => {
    const unreadable = Upstream.toUnavailable("Test", new Upstream.UpstreamDecodeError({ operation: "result", issue: "the page lists no year for a known address" }))
    assert.strictEqual(LiveOutcome.failed(unreadable), "failed:unreadable: result: unreadable response; issue: the page lists no year for a known address")
    assert.strictEqual(LiveOutcome.describe(unreadable), "unreadable: result: unreadable response; issue: the page lists no year for a known address")
  })

  it("writes no issue for a failure without one, as before", () => {
    const http = Upstream.toUnavailable("Test", new Upstream.UpstreamHttpError({ operation: "calendar", status: 503, retryAfterSeconds: null }))
    assert.strictEqual(LiveOutcome.failed(http), "failed:upstreamError: calendar: HTTP 503")
    const own = new CollectorUnavailable({ collector: "Test", transient: false, reason: "noDays", detail: "calendar: no days are listed" })
    assert.strictEqual(LiveOutcome.failed(own), "failed:noDays: calendar: no days are listed")
  })
})
