import { assert, describe, it } from "@effect/vitest"
import { isUpstream302, withinOneIn } from "./outcome.ts"

describe("upstream302: Kliko fails on a year whose file the site's own link redirects too", () => {
  it("is counted when every year Kliko failed on is a year the site now redirects", () => {
    assert.isTrue(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 read); site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
    assert.isTrue(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2027 HTTP 302); site now: page 200, files: 2026 a calendar, 2027 HTTP 302"))
  })

  it("is not counted when the site redirects another year than the one Kliko failed on", () => {
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 read); site now: page 200, files: 2026 a calendar, 2027 HTTP 302"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 HTTP 302); site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
  })

  it("is not counted when Kliko failed a year another way, read every year alone, or the site serves every file", () => {
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 UpstreamDecodeError); site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 read, 2027 read); site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 HTTP 302); site now: page 200, files: 2026 a calendar, 2027 a calendar"))
  })

  it("is not counted without the per-year note, when the page itself fails, or for any other failure", () => {
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302; site now: page 200, files: 2026 HTTP 302, 2027 a calendar"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 302 (kliko by year: 2026 HTTP 302); site now: page HTTP 302"))
    assert.isFalse(isUpstream302("failed:calendar: HTTP 503 (kliko by year: 2026 HTTP 302); site now: page 200, files: 2026 HTTP 302"))
    assert.isFalse(isUpstream302("flaky:calendar: HTTP 302 (kliko by year: 2026 HTTP 302); site now: page 200, files: 2026 HTTP 302"))
  })
})

describe("withinOneIn: at most 1 in n homes", () => {
  it("allows one in a run under n homes, and the rate itself from n homes on", () => {
    assert.isTrue(withinOneIn(0, 4, 30))
    assert.isTrue(withinOneIn(1, 4, 30))
    assert.isFalse(withinOneIn(2, 4, 30))
    assert.isTrue(withinOneIn(1, 30, 30))
    assert.isFalse(withinOneIn(2, 30, 30))
    assert.isTrue(withinOneIn(2, 60, 30))
    assert.isFalse(withinOneIn(3, 60, 30))
  })
})
