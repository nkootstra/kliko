import { assert, describe, it } from "@effect/vitest"
import { isUpstream302, unitsVerdict, unknownProblems, withinOneIn } from "./outcome.ts"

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

describe("upstream302: the failure's reason before the detail is read alike", () => {
  // Every verdict above, for the same line as the live test now writes it (`failed:<reason>: <detail>`; an HTTP 302
  // is `refused`), and for the older line without a reason.
  const cases: ReadonlyArray<readonly [string, boolean]> = [
    ["calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 read); site now: page 200, files: 2026 HTTP 302, 2027 a calendar", true],
    ["calendar: HTTP 302 (kliko by year: 2027 HTTP 302); site now: page 200, files: 2026 a calendar, 2027 HTTP 302", true],
    ["calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 read); site now: page 200, files: 2026 a calendar, 2027 HTTP 302", false],
    ["calendar: HTTP 302 (kliko by year: 2026 HTTP 302, 2027 UpstreamDecodeError); site now: page 200, files: 2026 HTTP 302, 2027 a calendar", false],
    ["calendar: HTTP 302; site now: page 200, files: 2026 HTTP 302, 2027 a calendar", false]
  ]

  it("gives the same verdict with and without the reason", () => {
    for (const [detail, verdict] of cases) {
      assert.strictEqual(isUpstream302(`failed:${detail}`), verdict, detail)
      assert.strictEqual(isUpstream302(`failed:refused: ${detail}`), verdict, `refused: ${detail}`)
    }
  })

  it("is not counted for a 302 under another reason, nor when flaky", () => {
    const [detail] = cases[0] ?? [""]
    assert.isFalse(isUpstream302(`failed:unreadable: ${detail}`))
    assert.isFalse(isUpstream302(`flaky:refused: ${detail}`))
  })

  it("an SDK's issue after the detail is never taken for a 302", () => {
    assert.isFalse(isUpstream302("failed:unreadable: calendar: unreadable response; issue: the result page links no calendar file for the address (kliko by year: 2026 HTTP 302); site now: page 200, files: 2026 HTTP 302"))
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

describe("addresses a site does not know", () => {
  const none = { plain: 6, missedPlain: 0, missedSuffix: 0, notListedPlain: 0, notListedSuffix: 0 }
  const borsele = { unlisted: true, notListedRate: 30, plainRate: undefined }
  const goes = { unlisted: false, notListedRate: 30, plainRate: 20 }

  it("Borsele: NotListed, one in a nightly of six plain homes, at most 1 in 30 from 30 on; never 'not found'", () => {
    assert.deepStrictEqual(unknownProblems({ ...none, notListedPlain: 1 }, borsele), [])
    assert.deepStrictEqual(unknownProblems({ ...none, notListedSuffix: 3 }, borsele), [])
    assert.deepStrictEqual(unknownProblems({ ...none, notListedPlain: 2 }, borsele), ["more than 1 in 30 plain addresses not listed"])
    assert.deepStrictEqual(unknownProblems({ ...none, plain: 60, notListedPlain: 2 }, borsele), [])
    assert.deepStrictEqual(unknownProblems({ ...none, plain: 60, notListedPlain: 3 }, borsele), ["more than 1 in 30 plain addresses not listed"])
    assert.deepStrictEqual(unknownProblems({ ...none, missedPlain: 1 }, borsele), ["a real address the calendar does not know is not found instead of NotListed"])
    assert.deepStrictEqual(unknownProblems({ ...none, missedSuffix: 1 }, borsele), ["a real address the calendar does not know is not found instead of NotListed"])
  })

  it("Goes: never NotListed; plain 'not found' at most 1 in 20, one in a smaller run", () => {
    assert.deepStrictEqual(unknownProblems({ ...none, missedPlain: 1, missedSuffix: 4 }, goes), [])
    assert.deepStrictEqual(unknownProblems({ ...none, missedPlain: 2 }, goes), ["more than 1 in 20 plain addresses not found"])
    assert.deepStrictEqual(unknownProblems({ ...none, notListedPlain: 1 }, goes), ["NotListed where the registry names no unlisted municipality"])
  })

  it("a collector with no rate allows no plain 'not found'", () => {
    assert.deepStrictEqual(unknownProblems({ ...none, missedPlain: 1 }, { ...goes, plainRate: undefined }), ["a plain address not found"])
  })
})

describe("Goes's units with an addition: none resolving is rechecked once, with fresh units", () => {
  it("passes when one resolves, rechecks a first sample where none does, and fails a recheck where none does", () => {
    assert.strictEqual(unitsVerdict(1, "first"), "pass")
    assert.strictEqual(unitsVerdict(0, "first"), "recheck")
    assert.strictEqual(unitsVerdict(3, "recheck"), "pass")
    assert.strictEqual(unitsVerdict(0, "recheck"), "fail")
  })
})
