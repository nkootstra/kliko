/**
 * The nightly summary's contract signals (`scripts/live-signals.ts`): what
 * kind of upstream change a night's counts point at. The report lines are
 * shaped like the live tests' own, with the counts of real nights in December
 * 2026 and the fake CBS codes 99xx; a failure text that quotes an address
 * uses 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Schema from "effect/Schema"
import { type Bar, barOn, classOfKind, contractSignals, failureKind, type NightCounts, nightCounts, REASON_CLASSES, reasonClass, signalsSection, verdictOf } from "../../../scripts/live-signals.ts"
import { FailureReason } from "../../../packages/core/src/index.ts"
import { LiveRefusal } from "../../../packages/pdok/testing/index.ts"
import { failuresChanged, loadNights, summarise } from "../../../scripts/live-summary.ts"

/** As the summary scrubs: postcode-like runs, then every digit. */
const scrub = (text: string) => text.replace(/\d{4}\s?[A-Z]{2}/g, "####XX").replace(/\d+/g, "#")
const lines = (reports: ReadonlyArray<Record<string, unknown>>, nights: ReadonlyArray<NightCounts> = [], bar: Bar = "twoWeeks") =>
  signalsSection(contractSignals(reports, scrub, nights, bar), nights.length).join("\n")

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

describe("failure kinds from a typed reason (`failed:<reason>: <detail>`)", () => {
  it.each([
    ["failed:rateLimited: lookup: HTTP 429", "rateLimited HTTP 429", "refused"],
    ["failed:refused: calendar: HTTP 403", "refused HTTP 403", "refused"],
    ["failed:refused: calendar: HTTP 404", "refused HTTP 404", "contract change"],
    ["failed:refused: rejected (code 7, unknown company)", "refused", "contract change"],
    ["failed:upstreamError: calendar: HTTP 503", "upstreamError HTTP 503", "outage"],
    ["failed:timeout: lookup: timeout", "timeout", "outage"],
    ["flaky:network: lookup: network", "network", "outage"],
    ["failed:waitedTooLong: calendar: waited too long", "waitedTooLong", "outage"],
    ["failed:unreadable: page: unreadable page", "unreadable", "contract change"],
    ["failed:outOfArea: address: another municipality", "outOfArea", "contract change"],
    ["failed:noDays: calendar: no day is published", "noDays", "publication"],
    ["failed:notPublished: calendar: not published", "notPublished", "publication"],
    ["failed:tooManyAddresses: register: too many addresses", "tooManyAddresses", "look at it"],
    ["failed:switchedOff: collector switched off", "switchedOff", "look at it"],
    ["failed:addressGone: grip: no longer knows this address", "addressGone", "look at it"],
    ["failed:oracle refused: the portal does not know it", "oracle", "oracle"],
    ["failed:somethingNew: a reason not known here", "other", "look at it"],
    ["failed:constructor: x", "other", "look at it"],
    ["failed:toString: x", "other", "look at it"],
    ["failed:refused: calendar: Amsterdam refused the API key (HTTP 401); check AMSTERDAM_API_KEY", "API key", "look at it"],
    ["failed:calendar: Amsterdam wants an API key (HTTP 401); set AMSTERDAM_API_KEY", "API key", "look at it"],
    ["failed:refused: calendar: API key refused", "API key", "look at it"],
    ["failed:calendar: API key refused", "API key", "look at it"],
    ["failed:refused: calendar: API key required", "API key", "look at it"],
    ["failed:calendar: API key required", "API key", "look at it"],
    // The SDK's issue after the detail (`LiveOutcome`): the class stays the reason's, and no status is read from it.
    ["failed:unreadable: result: unreadable response; issue: the page lists no year for a known address", "unreadable", "contract change"],
    ["flaky:addressGone: result: unreadable response; issue: Omrin no longer knows this address", "addressGone", "look at it"],
    ["failed:unreadable: calendar: unreadable response; issue: data.0.status: an HTTP 503 in a field", "unreadable", "contract change"],
    ["failed:refused: calendar: HTTP 404; issue: data: an HTTP 503 in a field", "refused HTTP 404", "contract change"],
    ["failed:unreadable: calendar: unreadable response; issue: data: HTTP 404", "unreadable", "contract change"],
    ["failed:refused: calendar: rejected (code 7); issue: HTTP 403", "refused", "contract change"],
    ["failed:unreadable: calendar: unreadable response; issue: API key refused", "unreadable", "contract change"],
    ["failed:upstreamError: calendar: HTTP 503; issue: Amsterdam refused the API key", "upstreamError HTTP 503", "outage"]
  ] as const)("%s is %s (%s)", (outcome, kind, cls) => {
    assert.strictEqual(failureKind(outcome), kind)
    assert.strictEqual(classOfKind(kind), cls)
  })

  it("has a class row for every reason Kliko's errors carry", () => {
    assert.deepStrictEqual(FailureReason.literals.filter((r) => !Object.hasOwn(REASON_CLASSES, r)), [])
  })

  it("classes a reason with no row as look at it, never a contract change", () => {
    assert.strictEqual(reasonClass("unreadable", undefined, {}), "look at it")
    assert.strictEqual(reasonClass("noDays", undefined, { unreadable: "contract change" }), "look at it")
    assert.strictEqual(reasonClass("refused", "403", {}), "refused")
  })

  it("never prints a reason line's detail", () => {
    const text = lines([row({ entry: "testsite", failed: ["failed:refused: address 0000ZZ 12 refused (code 7)", "failed:noDays: Teststraat 12, Testdorp"] })])
    assert.include(text, "- [contract change] testsite: refused (1 failed)")
    assert.include(text, "- [publication] testsite: noDays (1 failed)")
    assert.notInclude(text, "0000ZZ")
    assert.notInclude(text, "Teststraat")
  })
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
    ["failed:OracleError", "oracle", "oracle"],
    ["failed:OracleHttpError", "oracle", "oracle"],
    ["failed:FormError", "oracle", "oracle"],
    ["failed:SampleTimeout", "timeout", "outage"],
    ["failed:ProbeFailed", "ProbeFailed", "look at it"],
    ["failed:Busy", "other", "look at it"],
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

describe("a live test stopped because its collector was unreachable (`LiveRefusal.unreachableAfter`)", () => {
  it.each(["network", "timeout"] as const)("a lookup stopped after %s failures is that kind, an outage", (kind) => {
    const stopped = LiveRefusal.unreachableAfter("Testcollector", kind)
    assert.strictEqual(failureKind(stopped), kind)
    assert.strictEqual(classOfKind(failureKind(stopped)), "outage")
  })

  it("counts the failed homes and the stopped ones as one outage line, never as not found or look at it", () => {
    const network = "failed:network: address: network"
    const stopped = LiveRefusal.unreachableAfter("Testcollector", "network")
    const text = lines([
      row({ nextYear: 0, failed: [network, network, network, stopped, stopped, stopped] }),
      row({ code: "9998", tried: 1, nextYear: 0, failed: [stopped] })
    ])
    assert.include(text, "[outage] testcollector: network (7 failed, in 2 areas)")
    assert.notInclude(text, "[look at it]")
    assert.notInclude(text, "not found for")
  })
})

describe("near-total rows", () => {
  it("names an area where nearly every home has no schedule (Haarlemmermeer at Ximmio, 18 December 2026)", () => {
    const text = lines([row({ entry: undefined, tenant: "meerlanden", code: "9901", nextYear: 0, noSchedule: 5, missedPlain: 1 })])
    assert.include(text, "- [contract change] meerlanden, CBS 9901: no schedule for 5 of 6 homes")
  })

  describe("where the test expects most homes empty (Irado's Capelle aan den IJssel, its redraw)", () => {
    // A night that drew 18 homes until one had next year's days; Kliko and Irado's page agreed on every empty one.
    const capelle = { entry: "irado", code: "0502", tried: 18, nextYear: 1, noSchedule: 17, emptyOnBoth: 17, emptyInKlikoOnly: 0, redrawCap: 80, redrawn: 12, redrawStop: "found" }

    it("on a night the redraw found a home with days, says so instead of \"no schedule for N of M\"", () => {
      const text = lines([row(capelle)])
      assert.notInclude(text, "no schedule for")
      assert.include(
        text,
        "- [look at it] irado, CBS 0502: redraw needed: none of the first 6 homes had next year's days; 18 homes in all (17 without a schedule, 0 not found), stopped at a home with next year's days"
      )
    })

    it("judges a night without a redraw as any other row: redrawCap alone, reported every night, silences nothing", () => {
      const { redrawn: _, redrawStop: __, ...noRedraw } = capelle
      const text = lines([row({ ...noRedraw, tried: 6, noSchedule: 5, emptyOnBoth: 5 })])
      assert.include(text, "irado, CBS 0502: no schedule for 5 of 6 homes")
      assert.notInclude(text, "redraw needed")
    })

    it("says Vlaardingen's redraw every night it was needed, at the cap and at a home that broke a rule too", () => {
      const vlaardingen = { entry: "irado", code: "0622", emptyInKlikoOnly: 0, redrawCap: 12 }
      assert.include(
        lines([row({ ...vlaardingen, tried: 8, nextYear: 1, noSchedule: 4, emptyOnBoth: 4, missedPlain: 3, redrawn: 2, redrawStop: "found" })]),
        "irado, CBS 0622: redraw needed: none of the first 6 homes had next year's days; 8 homes in all (4 without a schedule, 3 not found), stopped at a home with next year's days"
      )
      assert.include(
        lines([row({ ...vlaardingen, tried: 12, nextYear: 0, noSchedule: 7, emptyOnBoth: 7, missedPlain: 5, redrawn: 6, redrawStop: "cap" })]),
        "irado, CBS 0622: redraw needed: none of the first 6 homes had next year's days; 12 homes in all (7 without a schedule, 5 not found), reached its cap without one"
      )
      assert.include(lines([row({ ...vlaardingen, tried: 7, nextYear: 0, noSchedule: 6, emptyOnBoth: 6, redrawn: 1, redrawStop: "unfaithful" })]), "stopped at a home that broke a rule")
      // Never the report's own words for why it stopped.
      assert.include(lines([row({ ...vlaardingen, tried: 7, nextYear: 0, noSchedule: 6, redrawn: 1, redrawStop: "Teststraat" })]), "stopped for a reason not known here")
      assert.notInclude(lines([row({ ...vlaardingen, tried: 7, nextYear: 0, noSchedule: 6, redrawn: 1, redrawStop: "Teststraat" })]), "Teststraat")
    })

    it("still names it when the redraw reached its cap, or found no home with days for another reason", () => {
      assert.include(lines([row({ ...capelle, tried: 80, nextYear: 0, noSchedule: 78, emptyOnBoth: 78, redrawn: 74, redrawStop: "cap" })]), "irado, CBS 0502: no schedule for 78 of 80 homes")
      // A home that failed a rule stopped the redraw before any home had days.
      assert.include(lines([row({ ...capelle, tried: 7, nextYear: 0, noSchedule: 6, emptyOnBoth: 6, redrawn: 1, redrawStop: "unfaithful" })]), "no schedule for 6 of 7 homes")
    })

    it("still names it when the redraw stopped at a home that broke a rule, even one with next year's days", () => {
      // The home that stopped it had days but differed from Irado's page: the night fails, and its empty homes are named.
      const text = lines([row({ ...capelle, tried: 7, nextYear: 1, noSchedule: 6, emptyOnBoth: 6, redrawn: 1, redrawStop: "unfaithful" })])
      assert.include(text, "irado, CBS 0502: no schedule for 6 of 7 homes")
      assert.include(text, "stopped at a home that broke a rule")
    })

    it("still names it when an empty home in Kliko has days on Irado's page", () => {
      assert.include(lines([row({ ...capelle, emptyOnBoth: 16, emptyInKlikoOnly: 1 })]), "irado, CBS 0502: no schedule for 17 of 18 homes")
    })

    it("keeps the signal for every other area, at the same collector too", () => {
      const { redrawCap: _, redrawn: __, redrawStop: ___, ...plain } = capelle
      assert.include(lines([row({ ...plain, code: "0606" })]), "irado, CBS 0606: no schedule for 17 of 18 homes")
      assert.include(lines([row({ ...plain })]), "irado, CBS 0502: no schedule for 17 of 18 homes")
      // Units at Capelle are not redrawn: their not-found homes are judged as before.
      assert.include(lines([row({ entry: "irado", code: "0502", stratum: "units with an addition", nextYear: 0, missedSuffix: 6 })]), "not found for 6 of 6 homes")
    })
  })

  it("names an area where nearly every home is not found (Goes's units, 18 December 2026)", () => {
    const text = lines([row({ entry: "icalendar", stratum: "units with an addition", code: "9902", nextYear: 0, missedSuffix: 6 })])
    assert.include(text, "- [contract change] icalendar: units with an addition, CBS 9902: not found for 6 of 6 homes")
  })

  it("names an area with nothing next year (Amsterdam's bags, 18 December 2026)", () => {
    const text = lines([{ entry: "amsterdam", code: "9903", stratum: "bags", tried: 6, dated: 0, failed: [], differentDays: [], unresolved: { "dated notice": 6 } }])
    assert.include(text, "- [publication] amsterdam: bags, CBS 9903: none of 6 homes with a schedule have days next year")
  })

  it("keeps expected Kliko Groep unit refusals out of publication and multi-area warnings", () => {
    const reports = ["9901", "9902"].map((code) => row({ entry: "klikogroep", code, stratum: "units", nextYear: 0, unitRefused: 6 }))
    assert.strictEqual(lines(reports), "")
    assert.deepStrictEqual(nightCounts(reports, scrub, "december").areas.map((a) => a.missed), [0, 0])
    const misses = lines([{ ...reports[0], unitRefused: 1, missedSuffix: 5 }])
    assert.include(misses, "not found for 5 of 6 homes")
  })

  it("counts only regular schedules in mixed samples and keeps lookup failures visible", () => {
    const text = lines([
      row({ entry: "klikogroep", nextYear: 0, noDays: 3, missedPlain: 1, thisYearOnly: 2 }),
      row({ entry: "burgerportaal", nextYear: 0, seasonalOnly: 3, noSchedule: 1, thisYearOnly: 1, failed: ["failed:timeout: lookup"] })
    ])
    assert.include(text, "klikogroep, CBS 9999: none of 2 homes with a schedule")
    assert.include(text, "burgerportaal, CBS 9999: none of 1 homes with a schedule")
    assert.include(text, "[outage] burgerportaal: timeout (1 failed)")
    assert.strictEqual(lines([row({ nextYear: 0, seasonalOnly: 3, noSchedule: 3 })]), "")
  })

  it.each([
    ["noDays", "no days listed"],
    ["seasonalOnly", "no regular pickups"]
  ] as const)("reports near-total %s separately from missing next year", (field, description) => {
    const all = lines([row({ nextYear: 0, [field]: 6 })])
    assert.include(all, description + " for 6 of 6 homes")
    assert.notInclude(all, "with a schedule")
    const mixed = lines([row({ nextYear: 0, [field]: 5, thisYearOnly: 1 })])
    assert.include(mixed, description + " for 5 of 6 homes")
    assert.include(mixed, "none of 1 homes with a schedule")
    assert.notInclude(mixed, "areas at once")
  })

  it("keeps the BAR comparison with earlier nights when no regular pickup remains", () => {
    const earlier = nightCounts([row({ entry: "burgerportaal", nextYear: 4, seasonalOnly: 2 })], scrub, "december")
    const tonight = row({ entry: "burgerportaal", nextYear: 0, seasonalOnly: 6 })
    const text = lines([tonight], Array(7).fill(earlier), "december")
    assert.include(text, "no regular pickups for 6 of 6 homes")
    assert.include(text, "without days next year for 6 of 6 judged homes (14 of 42 before)")
    assert.notInclude(text, "with a schedule")
  })

  it("says nothing about publication when every home is without a schedule or not listed (Terneuzen's units, 19 December 2026)", () => {
    assert.strictEqual(lines([
      row({ entry: "mijnafvalhulp", stratum: "units with an addition", code: "9904", nextYear: 0, noSchedule: 3, notListedSuffix: 3 }),
      row({ entry: "mijnafvalwijzer", code: "9905", nextYear: 0, noSchedule: 2, notListed: 4 }),
      row({ entry: "icalendar", code: "9906", nextYear: 0, noSchedule: 2, notListedPlain: 2, missedSuffix: 2 })
    ]), "")
  })

  it("still names a real publication gap among unlisted homes", () => {
    const text = lines([
      row({ entry: "mijnafvalhulp", stratum: "units with an addition", code: "9904", nextYear: 0, notListedSuffix: 3, thisYearOnly: 3 }),
      row({ entry: "mijnafvalwijzer", code: "9905", nextYear: 0, noSchedule: 2, notListed: 3, thisYearOnly: 1 }),
      row({ entry: "mijnafvalwijzer", code: "9907", nextYear: 0, noSchedule: 3, notListedButShown: 3 })
    ])
    assert.include(text, "- [publication] mijnafvalhulp: units with an addition, CBS 9904: none of 3 homes with a schedule have days next year")
    assert.include(text, "- [publication] mijnafvalwijzer, CBS 9905: none of 1 homes with a schedule have days next year")
    assert.include(text, "- [publication] mijnafvalwijzer, CBS 9907: none of 3 homes with a schedule have days next year")
  })

  it("says nothing about publication when every home is without a schedule or without data (Reinis's units)", () => {
    assert.strictEqual(lines([row({ entry: "reinis", stratum: "units with an addition", code: "9908", nextYear: 0, noSchedule: 2, noData: 4 })]), "")
  })

  it("still names a publication gap when a home without data sits beside one read with nothing next year", () => {
    const text = lines([row({ entry: "reinis", stratum: "units with an addition", code: "9908", nextYear: 0, noSchedule: 2, noData: 3, thisYearOnly: 1 })])
    assert.include(text, "- [publication] reinis: units with an addition, CBS 9908: none of 1 homes with a schedule have days next year")
  })

  it("names an area where nearly every home has no data", () => {
    const text = lines([row({ entry: "reinis", code: "9908", nextYear: 0, noData: 5, noSchedule: 1 })])
    assert.include(text, "- [publication] reinis, CBS 9908: no data for 5 of 6 homes")
    assert.notInclude(text, "with a schedule")
    assert.include(lines([row({ entry: "reinis", code: "9908", nextYear: 0, noData: 6 })]), "- [publication] reinis, CBS 9908: no data for 6 of 6 homes")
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

describe("near-total rows, for any sample with nothing next year", () => {
  const OUTCOMES = ["failed", "missed", "missedPlain", "missedSuffix", "noData", "noSchedule", "notListed", "notListedPlain", "notListedSuffix", "scheduled"] as const
  const outcome = Schema.Literals(OUTCOMES)

  it.prop(
    "names a publication gap only when some home answered with a schedule, and does when one did and no other rule fired",
    {
      outcomes: Schema.Array(outcome).check(Schema.isMinLength(5), Schema.isMaxLength(40)),
      // Half the samples have no home with a schedule by construction: those are the ones the rule is about.
      withScheduled: Schema.Boolean
    },
    ({ outcomes, withScheduled }) => {
      const homes = withScheduled ? outcomes : outcomes.map((o) => (o === "scheduled" ? "notListed" : o))
      const n = (o: typeof OUTCOMES[number]) => homes.filter((h) => h === o).length
      const tried = homes.length
      const missed = n("missed") + n("missedPlain") + n("missedSuffix")
      const report = row({
        tried,
        nextYear: 0,
        missed: n("missed"),
        missedPlain: n("missedPlain"),
        missedSuffix: n("missedSuffix"),
        noSchedule: n("noSchedule"),
        noData: n("noData"),
        notListed: n("notListed"),
        notListedPlain: n("notListedPlain"),
        notListedSuffix: n("notListedSuffix"),
        failed: Array.from({ length: n("failed") }, () => "failed:timeout: calendar: timeout")
      })
      // The gap's own line: nearly every home without data is a publication signal too, but not this one.
      const publication = contractSignals([report], scrub).some((s) => s.class === "publication" && s.line.includes("with a schedule"))
      if (n("scheduled") === 0) assert.isFalse(publication, JSON.stringify(report))
      // At most half without a schedule, not found or without data: far from "nearly all", so no earlier rule fires.
      // Where an earlier rule starts is left to the fixed cases below, so this does not restate it.
      else if (n("noSchedule") * 2 <= tried && missed * 2 <= tried && n("noData") * 2 <= tried) assert.isTrue(publication, JSON.stringify(report))
    }
  )

  // Either side of where an earlier rule (nearly all without a schedule, or nearly all not found) takes the row.
  it.each([
    ["5 of 6 without a schedule", { tried: 6, noSchedule: 5, notListed: 0 }, false],
    ["4 of 6 without a schedule", { tried: 6, noSchedule: 4, notListed: 1 }, true],
    ["10 of 12 without a schedule", { tried: 12, noSchedule: 10, notListed: 1 }, false],
    ["9 of 12 without a schedule", { tried: 12, noSchedule: 9, notListed: 2 }, true],
    ["5 of 6 not found", { tried: 6, missed: 1, missedPlain: 2, missedSuffix: 2, notListed: 0 }, false],
    ["4 of 6 not found", { tried: 6, missed: 1, missedPlain: 2, missedSuffix: 1, notListed: 1 }, true],
    ["5 of 6 without data", { tried: 6, noData: 5, notListed: 0 }, false],
    ["4 of 6 without data", { tried: 6, noData: 4, notListed: 1 }, true]
  ] as const)("%s, one home with a schedule: a publication gap is %s", (_, counts, gap) => {
    const report = row({ nextYear: 0, missed: 0, notListedPlain: 0, notListedSuffix: 0, ...counts })
    assert.strictEqual(contractSignals([report], scrub).some((s) => s.class === "publication" && s.line.includes("with a schedule")), gap, JSON.stringify(report))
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

describe("against the last nights (the baseline)", () => {
  const night = (reports: ReadonlyArray<Record<string, unknown>>, bar: Bar = "twoWeeks") => nightCounts(reports, scrub, bar)
  // Seven ordinary nights of one municipality: 6 homes, 1 without a schedule now and then.
  const ordinary = Array.from({ length: 7 }, (_, i) => night([row({ code: "9901", nextYear: i % 3 === 0 ? 5 : 6, noSchedule: i % 3 === 0 ? 1 : 0 })]))

  it("says nothing new or unusual on an ordinary night", () => {
    assert.strictEqual(lines([row({ code: "9901", nextYear: 5, noSchedule: 1 })], ordinary), "")
  })

  it("calls a sudden run of empty calendars changed, with the area's own share (Haarlemmermeer, 18 December 2026)", () => {
    const text = lines([row({ code: "9901", nextYear: 2, noSchedule: 4 })], ordinary)
    assert.include(text, "- [contract change] changed: testcollector, CBS 9901: no schedule for 4 of 6 judged homes (3 of 42 before); without days next year for 4 of 6 judged homes (3 of 42 before), against the last 7 nights")
  })

  it("calls a smaller rise unusual, and catches a rise of this-year-only no absolute rule sees (Reinis, December 2026)", () => {
    const text = lines([row({ code: "9901", nextYear: 4, thisYearOnly: 2 })], ordinary)
    assert.include(text, "- [publication] unusual: testcollector, CBS 9901: this year only for 2 of 6 judged homes (0 of 42 before)")
  })

  it("names a label and a failure kind not seen on any of the last nights", () => {
    const text = lines([
      row({ code: "9901", unknownTypes: ["zak rest rest"] }),
      row({ code: "9902", failed: ["failed:address: HTTP 404"] })
    ], ordinary)
    assert.include(text, "- [contract change] new: testcollector: zak rest rest (not seen on the last 7 nights)")
    assert.include(text, "- [contract change] new: testcollector: HTTP 404 (not seen on the last 7 nights)")
  })

  it("keeps quiet about a label or kind that was there before", () => {
    const before = ordinary.map((n) => ({ ...n, labels: ["testcollector: Kerstboom"], kinds: ["testcollector: timeout"] }))
    const text = lines([row({ code: "9901", unknownTypes: ["Kerstboom"], flaky: ["flaky:page: timeout"] })], before)
    assert.notInclude(text, "new:")
  })

  it("compares nothing with fewer than three nights, or an area with fewer than 12 homes in them", () => {
    // Any comparison line ends "against the last N nights"; with too little history there is none.
    assert.notInclude(lines([row({ code: "9901", nextYear: 2, noSchedule: 4 })], ordinary.slice(0, 2)), "against the last")
    const thin = Array.from({ length: 3 }, () => night([row({ code: "9901", tried: 3, nextYear: 3 })]))
    assert.notInclude(lines([row({ code: "9901", nextYear: 2, noSchedule: 4 })], thin), "against the last")
    assert.include(lines([row({ code: "9901", nextYear: 2, noSchedule: 4 })], ordinary.slice(0, 3)), "against the last 3 nights", "three nights are enough")
  })

  it("reads an outage as failures, never as a fall in homes with next year (3 clean nights, then 6 of 6 failing)", () => {
    const clean = ordinary.slice(0, 3).map(() => night([row({ code: "9901" })]))
    const outage = row({ code: "9901", nextYear: 0, failed: Array.from({ length: 6 }, () => "failed:calendar: HTTP 500") })
    const text = lines([outage], clean)
    assert.include(text, "- [outage] testcollector: HTTP 500 (6 failed)")
    assert.notInclude(text, "without days next year")
    assert.notInclude(text, "against the last")
  })

  it("judges a partly failing night on the homes that answered", () => {
    const clean = ordinary.slice(0, 3).map(() => night([row({ code: "9901" })]))
    // 3 failed, 3 answered with next year: nothing unusual about the calendar.
    const text = lines([row({ code: "9901", nextYear: 3, failed: ["failed:calendar: HTTP 500", "failed:calendar: HTTP 500", "failed:calendar: HTTP 500"] })], clean)
    assert.notInclude(text, "against the last")
  })

  it("compares this year only and next year only between nights under the same bar (the 1 December jump)", () => {
    // November nights: every home with days more than two weeks out.
    const november = Array.from({ length: 3 }, () => night([row({ code: "9901" })], "twoWeeks"))
    // 1 December: the bar becomes "a day after January"; most homes have not got next year's calendar yet.
    const firstOfDecember = [row({ code: "9901", nextYear: 2, thisYearOnly: 4 })]
    assert.notInclude(lines(firstOfDecember, november, "december"), "against the last", "no December night to compare with")
    const december = Array.from({ length: 3 }, () => night([row({ code: "9901", nextYear: 2, thisYearOnly: 4 })], "december"))
    assert.notInclude(lines(firstOfDecember, [...november, ...december], "december"), "against the last", "the same as the December nights")
    // A December night that loses next year against earlier December nights is still seen.
    assert.include(lines([row({ code: "9901", nextYear: 0, thisYearOnly: 6 })], [...november, ...december.map(() => night([row({ code: "9901" })], "december"))], "december"), "without days next year for 6 of 6 judged homes (0 of 18 before)")
  })

  it("takes the bar from the date, as the live tests do", () => {
    assert.strictEqual(barOn("2026-11-30"), "twoWeeks")
    assert.strictEqual(barOn("2026-12-01"), "december")
    assert.strictEqual(barOn("2027-01-01"), "twoWeeks")
  })

  it("smooths the share: an area that never had an empty calendar is not 'changed' by one", () => {
    assert.strictEqual(verdictOf(1, 6, 0, 42), undefined)
    assert.strictEqual(verdictOf(3, 6, 0, 42), "changed")
  })

  it("keeps no line that is not a sample: a watch, an undated stream, a candidate", () => {
    const kept = night([
      { watch: "Testdorp 2027", code: "9901", verdict: "notYet", asked: 4, failed: ["ProbeFailed"] },
      { deployment: "testdeployment", code: "9902", undated: "testicon", tried: 6, dated: 0, noted: 6 },
      row({ code: "9903", candidate: true, unknownTypes: ["Nieuwe bak"], failed: ["failed:page: unreadable page"] })
    ])
    assert.deepStrictEqual(kept, { version: 2, bar: "twoWeeks", areas: [], labels: [], kinds: [] })
  })

  it("keeps only scrubbed counts and labels, never a failure's text", () => {
    const kept = JSON.stringify(night([row({ entry: "testsite", stratum: "Teststraat 12", code: "9901", unknownTypes: ["bak 240"], failed: ["failed:oracle the portal does not know 0000ZZ 12"] })]))
    assert.notInclude(kept, "0000ZZ")
    assert.notInclude(kept, "12")
    assert.notInclude(kept, "240")
    assert.include(kept, "testsite: oracle")
  })

  it("reads only baseline files of its own shape, and an empty or missing folder is no baseline", () => {
    const dir = mkdtempSync(join(tmpdir(), "kliko-baseline-"))
    mkdirSync(join(dir, "1"))
    mkdirSync(join(dir, "2"))
    mkdirSync(join(dir, "3"))
    writeFileSync(join(dir, "1", "live-counts.json"), JSON.stringify(night([row({})])))
    writeFileSync(join(dir, "2", "live-counts.json"), "{ not json")
    // Version 1 (before `failed` and `bar`): its shares would mix failed homes and bars, so it is no baseline.
    writeFileSync(join(dir, "3", "live-counts.json"), JSON.stringify({ version: 1, areas: [], labels: [], kinds: [] }))
    assert.strictEqual(loadNights(dir).length, 1)
    assert.deepStrictEqual(loadNights(join(dir, "none")), [])
    assert.deepStrictEqual(loadNights(undefined), [])
    rmSync(dir, { recursive: true })
  })

  it("says in the section whether it compared with earlier nights", () => {
    const empty = row({ code: "9901", nextYear: 2, noSchedule: 4 })
    assert.include(summarise({ testResults: [] }, [empty], undefined, 6, ordinary, "twoWeeks").markdown, "Compared with the last 7 nights")
    assert.include(signalsSection(contractSignals([row({ nextYear: 0, noSchedule: 6 })], scrub)).join("\n"), "No baseline tonight")
  })
})

/**
 * MijnAfvalwijzer's Katwijk and its redraw (`packages/mijnafvalwijzer/test/redraw.ts`), against 14 nights shaped like
 * its nightly runs before 27 December 2026 (6 homes each, 29 of 84 without a schedule, 1 not found).
 */
describe("a redraw night against the last nights (Katwijk, 27 December 2026)", () => {
  const counts: ReadonlyArray<readonly [noSchedule: number, missed: number]> = [
    [3, 0], [2, 0], [1, 0], [1, 0], [4, 0], [1, 1], [0, 0], [3, 0], [4, 0], [1, 0], [2, 0], [2, 0], [3, 0], [2, 0]
  ]
  const nights = counts.map(([noSchedule, missed]) =>
    nightCounts([row({ entry: "katwijk", code: "0537", redrawCap: 12, noSchedule, missedPlain: missed, nextYear: 6 - noSchedule - missed })], scrub, "december")
  )
  const katwijk = { entry: "katwijk", code: "0537", redrawCap: 12, differentDays: [], differentTypes: [] }
  const katwijkLines = (r: Record<string, unknown>) => lines([row({ ...katwijk, ...r })], nights, "december").split("\n").filter((l) => l.includes("katwijk"))

  it("an explained night (6 without a schedule, then a home with days, every home as the page) reads only as \"redraw needed\"", () => {
    assert.deepStrictEqual(katwijkLines({ tried: 7, nextYear: 1, noSchedule: 6, redrawn: 1, redrawStop: "found" }), [
      "- [look at it] katwijk, CBS 0537: redraw needed: none of the first 6 homes had next year's days; 7 homes in all (6 without a schedule, 0 not found), stopped at a home with next year's days"
    ])
    // So does one that needed the redraw's whole room but one.
    assert.lengthOf(katwijkLines({ tried: 12, nextYear: 1, noSchedule: 11, redrawn: 6, redrawStop: "found" }), 1)
  })

  it("an explained night still compares its homes not found: a home not found is never compared with the page", () => {
    const text = katwijkLines({ tried: 7, nextYear: 1, noSchedule: 1, missedPlain: 5, redrawn: 1, redrawStop: "found" }).join("\n")
    assert.include(text, "- [contract change] changed: katwijk, CBS 0537: not found for 5 of 7 judged homes (1 of 84 before), against the last 14 nights")
    assert.notInclude(text, "no schedule for")
  })

  it("in the summary: the counts row has every home drawn, and the signals only \"redraw needed\"", () => {
    const { markdown } = summarise({ testResults: [] }, [row({ ...katwijk, tried: 7, nextYear: 1, noSchedule: 6, redrawn: 1, redrawStop: "found" })], undefined, 6, nights, "december")
    assert.include(markdown, "| katwijk | 0537 | 7 | 1 | 0 | 6 |")
    assert.include(markdown, "- [look at it] katwijk, CBS 0537: redraw needed")
    assert.notInclude(markdown, "[contract change]")
  })

  it("the same homes without the redraw are improbable against the last nights: the line the explained night leaves out", () => {
    assert.match(katwijkLines({ tried: 7, nextYear: 1, noSchedule: 6 }).join("\n"), /\[contract change\] (unusual|changed): katwijk, CBS 0537: no schedule for 6 of 7 judged homes/)
  })

  it("a night at the cap, with no home with days, still reads as a contract change", () => {
    const text = katwijkLines({ tried: 12, nextYear: 0, noSchedule: 12, redrawn: 6, redrawStop: "cap" }).join("\n")
    assert.include(text, "- [contract change] katwijk, CBS 0537: no schedule for 12 of 12 homes")
    assert.include(text, "- [contract change] changed: katwijk, CBS 0537: no schedule for 12 of 12 judged homes")
    assert.include(text, "reached its cap without one")
  })

  it("a parser that reads every page as empty, where the page has days, still reads as a contract change: no redraw ran", () => {
    const text = katwijkLines({ tried: 6, nextYear: 0, noSchedule: 6, differentDays: Array.from({ length: 6 }, () => "differs:9 missing, 0 extra") }).join("\n")
    assert.include(text, "- [contract change] katwijk, CBS 0537: no schedule for 6 of 6 homes")
    assert.match(text, /- \[contract change\] (unusual|changed): katwijk, CBS 0537: no schedule for 6 of 6 judged homes/)
  })

  it("a found redraw whose row shows a home unlike the page, or a failure, is never explained", () => {
    const found = { tried: 7, nextYear: 1, noSchedule: 6, redrawn: 1, redrawStop: "found" }
    for (const fault of [{ differentDays: ["differs:9 missing, 0 extra"] }, { differentTypes: ["differs:3 missing, 0 extra"] }, { failed: ["failed:network: page: network"] }]) {
      const text = katwijkLines({ ...found, ...fault }).join("\n")
      assert.include(text, "katwijk, CBS 0537: no schedule for 6 of 7 homes", JSON.stringify(fault))
      assert.match(text, /\[contract change\] (unusual|changed): katwijk/, JSON.stringify(fault))
    }
  })
})
