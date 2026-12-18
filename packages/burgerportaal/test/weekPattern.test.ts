/**
 * The printed-calendar oracle (`weekPattern.ts`) on its own, offline: the transcription is whole, a home's days on
 * its weekday are "same", and every way a home can differ is named, never passed.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { dayOf, emptyAllowed, homeWeekday, endedPattern, expectedDays, isoWeek, judge, NIJKERK_2027, weekday } from "./weekPattern.ts"

const tuesday = expectedDays(NIJKERK_2027, 2)
const monday = expectedDays(NIJKERK_2027, 1)
const friday = expectedDays(NIJKERK_2027, 5)

/** The window a nightly run in mid-December 2026 asks for: the whole of 2027. */
const ALL = { from: "2026-12-17", to: "2028-01-21" }

describe("week pattern", () => {
  it("counts ISO weeks and weekdays as the printed calendar does", () => {
    assert.strictEqual(weekday("2027-01-01"), 5)
    assert.strictEqual(dayOf(2027, 1, 1), "2027-01-04")
    assert.strictEqual(dayOf(2027, 2, 1), "2027-01-11")
    assert.strictEqual(dayOf(2027, 22, 1), "2027-05-31")
    assert.strictEqual(dayOf(2027, 52, 5), "2027-12-31")
    assert.strictEqual(isoWeek("2027-01-01"), 53)
    assert.strictEqual(isoWeek("2027-01-04"), 1)
    assert.strictEqual(isoWeek("2027-12-31"), 52)
  })

  it("Nijkerk 2027: every week 1 to 52 has a stream, every holiday is a weekday and every replacement a Saturday", () => {
    assert.deepStrictEqual(Object.keys(NIJKERK_2027.weeks).map(Number), Arr.makeBy(52, (i) => i + 1))
    for (const h of NIJKERK_2027.holidays) {
      assert.isAtMost(weekday(h.holiday), 5)
      assert.strictEqual(weekday(h.replacement), 6)
    }
    for (const f of NIJKERK_2027.fixed) for (const d of f.days) assert.strictEqual(weekday(d), 1)
  })

  it("a Tuesday home: 52 weeks, 10 summer GFT weeks, the trees in week 2, six chemical-waste days; 27 April moves to the 24th", () => {
    assert.strictEqual(tuesday.length, 52 + 10 + 1 + 6)
    // A Friday home: week 35's summer GFT would be 3 September, after the cut at 31 August.
    assert.strictEqual(friday.length, 52 + 9 + 1 + 6 + 1)
    assert.include(tuesday, "2027-04-24|PACKAGES")
    assert.notInclude(tuesday, "2027-04-27|PACKAGES")
    assert.include(tuesday, "2027-01-12|TREE")
    assert.include(tuesday, "2027-01-12|PACKAGES")
    assert.include(tuesday, "2027-06-01|GREEN")
    assert.include(tuesday, "2027-06-01|GREY")
    assert.include(tuesday, "2027-01-18|MOBILE_DROP_OFF")
  })

  it("a Monday home's residual waste of 29 March is on Saturday the 27th, and only a Friday home has 2 January", () => {
    assert.include(monday, "2027-03-27|GREY")
    assert.notInclude(monday, "2027-03-29|GREY")
    // Week 53 of 2026 is GFT on Nijkerk's 2026 calendar: a Friday home's GFT of 1 January is on the 2nd.
    assert.include(friday, "2027-01-02|GREEN")
    assert.isFalse(Arr.some(monday, (d) => d.startsWith("2027-01-02")))
  })

  it("judges the printed days on one weekday as the same, whatever days other years hold", () => {
    const shown = Arr.map(tuesday, (d) => d)
    assert.strictEqual(judge(NIJKERK_2027, [...shown, "2026-12-29|GREEN", "2028-01-04|GREY"], ALL), "same")
    assert.strictEqual(judge(NIJKERK_2027, friday, ALL), "same")
  })

  it("names every difference: a missing day, an extra day, a second weekday, a missing stream, no days", () => {
    assert.strictEqual(judge(NIJKERK_2027, Arr.filter(tuesday, (d) => d !== "2027-06-01|GREEN"), ALL), "differs:1 missing, 0 extra (missing GREEN wk22 Tue; )")
    assert.strictEqual(judge(NIJKERK_2027, [...tuesday, "2027-02-02|GREEN"], ALL), "differs:0 missing, 1 extra (extra GREEN wk5 Tue; )")
    // A holiday's own day where the replacement belongs: missing and extra.
    assert.strictEqual(
      judge(NIJKERK_2027, [...Arr.filter(tuesday, (d) => d !== "2027-04-24|PACKAGES"), "2027-04-27|PACKAGES"], ALL),
      "differs:1 missing, 1 extra (missing PACKAGES wk16 Sat; extra PACKAGES wk17 Tue; )"
    )
    assert.strictEqual(judge(NIJKERK_2027, [...tuesday, "2027-06-02|GREEN"], ALL), "no single weekday (2 weekdays)")
    assert.strictEqual(judge(NIJKERK_2027, Arr.filter(tuesday, (d) => !d.endsWith("|GREEN")), ALL), "no days at all for GREEN")
    assert.strictEqual(judge(NIJKERK_2027, ["2026-12-29|GREEN"], ALL), "no days in 2027")
    assert.strictEqual(judge(NIJKERK_2027, [...tuesday, "2027-01-18|GREY"], ALL), "no single weekday (2 weekdays)")
    // A chemical-waste day off the printed six.
    assert.strictEqual(judge(NIJKERK_2027, [...tuesday, "2027-02-15|MOBILE_DROP_OFF"], ALL), "differs:0 missing, 1 extra (extra MOBILE_DROP_OFF wk7 Mon; )")
    // 2 January's stream is compared too.
    assert.strictEqual(
      judge(NIJKERK_2027, [...Arr.filter(friday, (d) => d !== "2027-01-02|GREEN"), "2027-01-02|GREY"], ALL),
      "differs:1 missing, 1 extra (missing GREEN wk53 Sat; extra GREY wk53 Sat; )"
    )
  })

  it("compares only the days asked for: mid-year, the weeks already past are not missing, nor a stream not due", () => {
    const july = { from: "2027-07-01", to: "2028-08-04" }
    const later = Arr.filter(tuesday, (d) => d >= "2027-07-01")
    assert.strictEqual(judge(NIJKERK_2027, later, july), "same")
    assert.strictEqual(judge(NIJKERK_2027, Arr.filter(later, (d) => d !== "2027-07-06|GREEN"), july), "differs:1 missing, 0 extra (missing GREEN wk27 Tue; )")
    // In week 52 only residual waste is due: no PMD or GFT is "absent".
    assert.strictEqual(judge(NIJKERK_2027, ["2027-12-28|GREY"], { from: "2027-12-27", to: "2029-02-01" }), "same")
    // On 29 December a Friday home still has the 31st: a home with no days differs, whatever its weekday might be.
    assert.include(friday, "2027-12-31|GREY")
    assert.strictEqual(judge(NIJKERK_2027, [], { from: "2027-12-29", to: "2029-02-01" }), "no days in 2027")
    assert.strictEqual(judge(NIJKERK_2027, [], { from: "2027-12-20", to: "2029-01-24" }), "no days in 2027")
    // From 28 December a home's weekday comes from its next year's days: a Monday home (27 December passed) has
    // nothing left to compare; a Friday home (31 December ahead) with no days differs.
    const lastWeek = { from: "2027-12-28", to: "2029-01-31" }
    assert.strictEqual(judge(NIJKERK_2027, ["2028-01-03|GREEN", "2028-01-10|GREY", "2028-01-17|MOBILE_DROP_OFF"], lastWeek), "same")
    assert.strictEqual(judge(NIJKERK_2027, ["2028-01-07|GREEN", "2028-01-14|GREY"], lastWeek), "no days in 2027")
    // From 29 December a Tuesday home (28 December passed) has nothing left: its weekday comes from its weekday days,
    // never a Saturday or a fixed-day stream.
    assert.strictEqual(
      judge(NIJKERK_2027, ["2028-01-04|GREEN", "2028-01-17|MOBILE_DROP_OFF", "2028-01-08|GREY"], { from: "2027-12-29", to: "2029-02-01" }),
      "same"
    )
    // A home whose next year's days fall on two weekdays is never assumed to be the one whose days have passed.
    assert.strictEqual(judge(NIJKERK_2027, ["2028-01-03|GREEN", "2028-01-14|GREY"], lastWeek), "no days in 2027")
    assert.strictEqual(judge(NIJKERK_2027, [], lastWeek), "no days in 2027")
  })

  it("is due, a calendar to transcribe, from the day after the printed calendar's year", () => {
    assert.isUndefined(endedPattern("gemeente-nijkerk", "2027-12-31"))
    assert.strictEqual(endedPattern("gemeente-nijkerk", "2028-01-01"), NIJKERK_2027)
    assert.isUndefined(endedPattern("rmn", "2030-01-01"))
  })

  it("fails every home by name once the printed calendar's year has passed", () => {
    assert.strictEqual(
      judge(NIJKERK_2027, ["2028-01-04|GREY"], { from: "2028-01-01", to: "2029-02-04" }),
      "the printed calendar for 2027 has ended: transcribe the next one"
    )
  })

  it("runs weekly summer GFT from the dotted 31 May and cuts it at the legend's 31 August, not the dotted 1 to 3 September (the owner's decision, 18 December 2026)", () => {
    const wednesday = expectedDays(NIJKERK_2027, 3)
    assert.notInclude(wednesday, "2027-09-01|GREEN")
    assert.include(wednesday, "2027-09-01|PACKAGES")
    assert.include(tuesday, "2027-08-31|GREEN")
    assert.include(monday, "2027-08-30|GREEN")
    assert.include(monday, "2027-05-31|GREEN")
    // A Wednesday home with only week 35's PMD there is the same; with GFT too, the GFT is extra.
    assert.strictEqual(judge(NIJKERK_2027, wednesday, ALL), "same")
    assert.strictEqual(judge(NIJKERK_2027, [...wednesday, "2027-09-01|GREEN"], ALL), "differs:0 missing, 1 extra (extra GREEN wk35 Wed; )")
  })

  it("accepts homes with no days only among units with an addition, at the owner's share rounded up, and nowhere else", () => {
    assert.strictEqual(emptyAllowed(NIJKERK_2027, "units with an addition", 10), 3)
    assert.strictEqual(emptyAllowed(NIJKERK_2027, "units with an addition", 2), 1)
    assert.strictEqual(emptyAllowed(NIJKERK_2027, "random homes", 30), 0)
    assert.strictEqual(emptyAllowed(NIJKERK_2027, "units with a letter and an addition", 10), 0)
    assert.strictEqual(emptyAllowed(undefined, "units with an addition", 10), 0)
  })

  it("names a home's weekday for the report's counts: one weekday, none, or several", () => {
    assert.strictEqual(homeWeekday(NIJKERK_2027, friday, ALL), "Fri")
    // Monday's holiday Saturday (27 March) and the chemical-waste Mondays do not count as weekdays of their own.
    assert.strictEqual(homeWeekday(NIJKERK_2027, tuesday, ALL), "Tue")
    assert.strictEqual(homeWeekday(NIJKERK_2027, ["2026-12-29|GREEN"], ALL), "none")
    assert.strictEqual(homeWeekday(NIJKERK_2027, [...tuesday, "2027-06-02|GREEN"], ALL), "several")
  })
})
