/**
 * The nightly summary's contract signals (`scripts/live-signals.ts`): what
 * kind of upstream change a night's counts point at. The report lines are
 * shaped like the live tests' own, with the counts of real nights in December
 * 2026 and the fake CBS codes 99xx; a failure text that quotes an address
 * uses 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import { classOfKind, contractSignals, failureKind, signalsSection } from "../../../scripts/live-signals.ts"
import { failuresChanged, summarise } from "../../../scripts/live-summary.ts"

/** As the summary scrubs: postcode-like runs, then every digit. */
const scrub = (text: string) => text.replace(/\d{4}\s?[A-Z]{2}/g, "####XX").replace(/\d+/g, "#")
const lines = (reports: ReadonlyArray<Record<string, unknown>>) => signalsSection(contractSignals(reports, scrub)).join("\n")

const row = (fields: Record<string, unknown>) => ({
  entry: "testcollector",
  code: "9999",
  tried: 6,
  nextYear: 6,
  thisYearOnly: 0,
  noSchedule: 0,
  missedPlain: 0,
  missedSuffix: 0,
  elsewhere: 0,
  failed: [],
  flaky: [],
  ...fields
})

describe("failure kinds", () => {
  it.each([
    ["failed:address: HTTP 404", "HTTP 404", "contract change"],
    ["failed:calendar: HTTP 503", "HTTP 503", "outage"],
    ["failed:page: HTTP 429", "HTTP 429", "refused"],
    ["failed:page: HTTP 403", "HTTP 403", "refused"],
    ["failed:schedules: timeout", "timeout", "outage"],
    ["flaky:address: network", "network", "outage"],
    ["failed:page: unreadable page", "unreadable", "contract change"],
    ["failed:grip: unreadable response (address invalid, yet the address endpoint knows it)", "unreadable", "contract change"],
    ["failed:oracle the portal does not know 0000ZZ 12", "oracle", "oracle"],
    ["failed:oracle HTTP 500", "oracle", "oracle"],
    ["stopped: timeout", "stopped: timeout", "outage"],
    ["failed:NoSuchElementError", "NoSuchElementError", "look at it"],
    ["failed:round2", "other", "look at it"],
    ["failed:Teststraat", "other", "look at it"],
    ["failed:AddressNotFound", "AddressNotFound", "look at it"],
    ["failed:page: HTTP 4290", "other", "look at it"]
  ] as const)("%s is %s (%s)", (outcome, kind, cls) => {
    assert.strictEqual(failureKind(outcome), kind)
    assert.strictEqual(classOfKind(kind), cls)
  })

  it("counts failed and flaky homes per entry and kind, never their text", () => {
    // Oost Gelre at ROVA, 18 December 2026: every home's address lookup refused.
    const text = lines([
      row({ entry: "rova", code: "9901", nextYear: 0, failed: Array.from({ length: 6 }, () => "failed:address: HTTP 404") }),
      row({ entry: "rova", code: "9902", flaky: ["flaky:address: network"] }),
      row({ entry: "burgerportaal", code: "9903", failed: ["failed:oracle the portal does not know 0000ZZ 12"] })
    ])
    assert.include(text, "- [contract change] rova: HTTP 404 (6 failed)")
    assert.include(text, "- [outage] rova: network (1 flaky)")
    assert.include(text, "- [oracle] burgerportaal: oracle (1 failed)")
    assert.notInclude(text, "0000ZZ")
    assert.notInclude(text, "portal does not know")
  })

  it("says when one kind failed in several areas of one entry", () => {
    const text = lines([
      row({ entry: "testsite", code: "9901", failed: ["failed:page: unreadable page"] }),
      row({ entry: "testsite", code: "9902", failed: ["failed:page: unreadable page", "failed:page: unreadable page"] })
    ])
    assert.include(text, "- [contract change] testsite: unreadable (3 failed, in 2 areas)")
  })
})

describe("near-total rows", () => {
  it("names an area where nearly every home has no schedule (Haarlemmermeer at Ximmio, 18 December 2026)", () => {
    const text = lines([row({ entry: undefined, tenant: "meerlanden", code: "9901", nextYear: 0, noSchedule: 5, missedPlain: 1 })])
    assert.include(text, "- [contract change] meerlanden, CBS 9901: no schedule for 5 of 6 homes")
  })

  it("names an area where nearly every home is not found (Goes's units, 18 December 2026)", () => {
    const text = lines([row({ entry: "icalendar", stratum: "units with an addition", code: "9902", nextYear: 0, missedSuffix: 6 })])
    assert.include(text, "- [contract change] icalendar: units with an addition, CBS 9902: not found for 6 of 6 homes")
  })

  it("names an area with nothing next year (Amsterdam's bags, 18 December 2026)", () => {
    const text = lines([{ entry: "amsterdam", code: "9903", stratum: "bags", tried: 6, dated: 0, failed: [], differentDays: [], unresolved: { "dated notice": 6 } }])
    assert.include(text, "- [publication] amsterdam: bags, CBS 9903: none of 6 homes with days next year")
  })

  it("stays quiet on an ordinary night: half the homes without a schedule is flats with containers", () => {
    assert.strictEqual(lines([
      row({ nextYear: 3, noSchedule: 3 }),
      row({ nextYear: 2, noSchedule: 4 }),
      row({ nextYear: 3, missedPlain: 3 }),
      row({ tried: 4, nextYear: 0, noSchedule: 4 }),
      row({ nextYear: 5, thisYearOnly: 1 })
    ]), "")
  })

  it("leaves a recheck to its own test, and a row whose every home failed to the failure line", () => {
    const text = lines([
      row({ code: "9901", nextYear: 0, noSchedule: 6, recheck: true }),
      row({ code: "9902", nextYear: 0, failed: Array.from({ length: 6 }, () => "failed:calendar: HTTP 503") })
    ])
    assert.notInclude(text, "CBS 9901")
    assert.notInclude(text, "none of 6")
    assert.include(text, "- [outage] testcollector: HTTP 503 (6 failed)")
  })

  it("says when several areas of one entry are near-total at once", () => {
    const text = lines([
      row({ code: "9901", nextYear: 0, noSchedule: 6 }),
      row({ code: "9902", nextYear: 1, noSchedule: 5 })
    ])
    assert.include(text, "- [look at it] testcollector: 2 areas at once (one change across the entry?)")
  })
})

describe("lines that are not a sample of a served area", () => {
  it("ignores Opzet's undated-stream counts, which have no days next year by design", () => {
    // packages/opzet/test/live.test.ts: homes that list a stream that must stay undated.
    assert.strictEqual(lines([{ deployment: "testdeployment", code: "9901", undated: "testicon", tried: 6, dated: 0, noted: 6, missing: 0, absent: 0, notAnswered: 0 }]), "")
  })

  it("ignores a candidate municipality's survey, which Kliko does not serve", () => {
    assert.strictEqual(lines([row({ deployment: "testdeployment", entry: undefined, code: "9902", candidate: true, nextYear: 0, noSchedule: 6, failed: ["failed:page: unreadable page"] })]), "")
  })

  it("prints a CBS code only as four digits", () => {
    const text = lines([row({ code: "0000ZZ", nextYear: 0, noSchedule: 6 })])
    assert.include(text, "- [contract change] testcollector: no schedule for 6 of 6 homes")
    assert.notInclude(text, "0000ZZ")
  })
})

describe("values left out that the mapping table does not list", () => {
  it("lists Amsterdam's reasons for leaving a schedule out, by areas (the holiday notice, 18 December 2026)", () => {
    const text = lines([
      { entry: "amsterdam", code: "9903", stratum: "bags", tried: 6, dated: 5, unresolved: { "dated notice": 5 } },
      { entry: "amsterdam", code: "9903", stratum: "centre bags", tried: 6, dated: 6, unresolved: { "dated notice": 6 } },
      { entry: "amsterdam", code: "9903", stratum: "four-weekly lists", tried: 6, dated: 6, unresolved: { "4-weekly without a start date": 2 } }
    ])
    assert.include(text, "- [contract change] amsterdam: left out, \"dated notice\" (2 areas)")
    assert.include(text, "- [contract change] amsterdam: left out, \"#-weekly without a start date\" (1 area)", "every label is scrubbed, even a fixed reason")
  })

  it("never counts a publication watch's probes as failed homes", () => {
    assert.strictEqual(lines([{ watch: "Testdorp 2027", code: "9999", verdict: "unjudged", asked: 4, failed: ["ProbeFailed"] }]), "")
  })

  it("lists BurgerPortaal's code pairs, scrubbed", () => {
    const text = lines([row({ entry: "burgerportaal", unknownCodePairs: ["NEW|Nieuwe bak 240"] })])
    assert.include(text, "- [contract change] burgerportaal: code without a mapping, NEW / Nieuwe bak # (1 area)")
  })
})

describe("in the summary", () => {
  const results = { testResults: [{ name: "/x/packages/ximmio/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "failed" }] }] }
  const empty = row({ entry: undefined, tenant: "meerlanden", code: "9901", nextYear: 0, noSchedule: 5, missedPlain: 1 })

  it("comes before the counts table", () => {
    const { markdown } = summarise(results, [empty])
    const signals = markdown.indexOf("## Contract signals")
    assert.isTrue(signals >= 0 && signals < markdown.indexOf("## Counts per municipality"))
  })

  it("is not part of the issue's change key: signals alone never comment", () => {
    const before = summarise(results, [row({ entry: undefined, tenant: "meerlanden", code: "9901" })]).markdown
    const after = summarise(results, [empty]).markdown
    assert.isFalse(failuresChanged(before, after))
  })
})
