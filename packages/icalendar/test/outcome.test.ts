import { assert, describe, it } from "@effect/vitest"
import { isUpstream302 } from "./outcome.ts"

describe("upstream302: a linked year's file redirects, and the site's own link redirects too", () => {
  it("is counted with or without the SDK's own note", () => {
    assert.isTrue(isUpstream302("failed:calendar: HTTP 302; site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
    // The note the live test appends since it also asks the SDK alone (the case the old prefix match missed).
    assert.isTrue(isUpstream302("failed:calendar: HTTP 302 (then UpstreamHttpError); site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
  })

  it("is not counted when the site now serves every file, when the page itself fails, or for any other failure", () => {
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (then UpstreamHttpError); site now: page 200, files: 2026 a calendar, 2027 a calendar"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302; site now: page HTTP 302, files: none"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 503; site now: page 200, files: 2026 HTTP 302"))
    assert.isFalse(isUpstream302("failed:calendar: unreadable response (calendar: x); site now: page 200, files: 2026 HTTP 302"))
    assert.isFalse(isUpstream302("flaky:calendar: HTTP 302; site now: page 200, files: 2026 HTTP 302"))
  })
})
