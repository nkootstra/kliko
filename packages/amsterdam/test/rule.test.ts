/**
 * Reading Amsterdam's rules: every shape seen in the live table, the rows
 * that are not collections, the ones Kliko refuses to date, and turning rules
 * into dates across week 53, the turn of the year and holidays.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { IsoWeek, Rule, Testing, type Wire } from "../src/index.ts"

const d = (value: string) => PlainDate.PlainDate.make(value)
const TODAY = d("2026-12-13")
const KNOWN_2026: Rule.ParitySettings = { from: 2026, turns: [] }

/** A row with these waste fields, at a made-up home. */
const row = (rule: Testing.FakeRule): Wire.RuleRow => {
  const [first] = Testing.rowsOf("0000ZZ:1::", { street: "Teststraat", city: "Testdorp", bagId: "0000000000000001", rules: [rule] })
  return Object.assign({
    bagNummeraanduidingId: "",
    straatnaam: null,
    huisnummer: 1,
    huisletter: null,
    huisnummertoevoeging: null,
    postcode: null,
    woonplaatsnaam: null,
    gebruiksdoelWoonfunctie: null,
    afvalwijzerFractieCode: null,
    afvalwijzerFractieNaam: null,
    afvalwijzerBasisroutetypeCode: null,
    afvalwijzerRoutenaam: null,
    afvalwijzerPerXWeken: null,
    afvalwijzerAfvalkalenderFrequentie: null,
    afvalwijzerOphaaldagen2: null,
    afvalwijzerBuitenzettenVanafTot: null,
    afvalwijzerInstructie2: null,
    afvalwijzerWaar: null,
    afvalwijzerAfvalkalenderMelding: null,
    afvalwijzerAfvalkalenderVan: null,
    afvalwijzerAfvalkalenderTot: null
  }, first)
}

const bin = (fields: Partial<Testing.FakeRule>): Testing.FakeRule => ({
  fraction: "GFT",
  route: "ROLCONTAIN",
  interval: "1",
  days: "donderdag",
  putOut: "Woensdag vanaf 21.00 tot donderdag 07.00 uur",
  where: "Aan de rand van de stoep of op de vaste plek",
  ...fields
})

const readAs = (rule: Testing.FakeRule) => Rule.read(row(rule), TODAY)
const tagOf = (reading: Rule.Reading) => Rule.Reading.$match(reading, {
  NoPickup: ({ reason }) => `NoPickup(${reason})`,
  Dated: ({ recurrence }) => `Dated(${recurrence._tag})`,
  Unresolved: ({ reason }) => `Unresolved(${reason})`
})

describe("reading a recurrence", () => {
  const thursday: Arr.NonEmptyReadonlyArray<Rule.Weekday> = [4]
  const recurrenceOf = (rule: Testing.FakeRule) => Rule.readRecurrence(row(rule), thursday, TODAY)
  it.each([
    ["an unknown frequency", bin({ frequency: "om de week" }), "frequency"],
    ["an interval other than 1 or 4", bin({ interval: "2" }), "interval"],
    ["every 4 weeks without a start date", bin({ interval: "4" }), "4-weekly without a start date"],
    ["a day-month list that fits no year", bin({ interval: "4", frequency: "31-2" }), "date list for no current year"]
  ])("%s fails with the fixed reason, typed", (_, rule, reason) => {
    const read = recurrenceOf(rule)
    assert.isTrue(Result.isFailure(read))
    assert.deepStrictEqual(Result.getFailure(read), Option.some(reason))
  })
})

describe("reading a row", () => {
  it.each([
    ["no route: neighbourhood containers", { fraction: "Glas" }, "NoPickup(containers)"],
    ["bulky waste by appointment", { fraction: "GA", route: "GROFAFSPR", interval: "1", days: "dinsdag, vrijdag" }, "NoPickup(on request)"],
    ["garden waste with the residual waste, listed every day", { fraction: "GFT", route: "BIJREST", interval: "1", days: "maandag, dinsdag, woensdag, donderdag, vrijdag, zaterdag, zondag" }, "NoPickup(not a collection)"],
    ["paper in a container, listed every day", { fraction: "Papier", route: "OGRSTAT", interval: "1", days: "maandag, dinsdag" }, "NoPickup(not a collection)"],
    ["weekly bins, no frequency text", bin({ fraction: "Rest", frequency: "" }), "Dated(Weekly)"],
    ["weekly bins, frequency null", bin({ fraction: "Rest" }), "Dated(Weekly)"],
    ["even weeks", bin({ frequency: "even weken" }), "Dated(Parity)"],
    ["odd weeks", bin({ frequency: "oneven weken" }), "Dated(Parity)"],
    ["'oneven week'", bin({ fraction: "Rest", frequency: "oneven week" }), "Dated(Parity)"],
    ["'op de even weken.'", bin({ fraction: "Rest", frequency: "op de even weken." }), "Dated(Parity)"],
    ["the 2nd Monday of the month", bin({ fraction: "Papier", frequency: "2e van de maand", days: "maandag", putOut: "Zondag vanaf 21.00 tot maandag 07.00 uur" }), "Dated(NthOfMonth)"],
    ["every 4 weeks from the route name's start date", bin({ fraction: "Papier", routeName: "Papier240l_X_vrijdag_om_de_4_weken_vanaf_27januari_2023_omde4weken", frequency: "om de 4 weken", days: "vrijdag", putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur" }), "Dated(EveryFourWeeks)"],
    ["a day-month list for this year", bin({ fraction: "Papier", interval: "4", frequency: "2-1 / 30-1 / 27-2 / 27-3 / 24-4 / 22-5 / 19-6 / 17-7 / 14-8 / 11-9 / 9-10 / 6-11 / 4-12", days: "vrijdag", putOut: "Donderdag 21.00 tot vrijdag 07.00 uur" }), "Dated(Listed)"],
    ["paper bundles, blank frequency: weekly, as Amsterdam's app reads it", { fraction: "Papier", route: "PKPAKKET", interval: "1", routeName: "PapierCentrum_wo_EVEN", days: "woensdag", putOut: "Tussen 16.00 en 17.00 uur" }, "Dated(Weekly)"],
    ["a kerbside row with no days listed (Amsterdam's apps show none)", { fraction: "GA", route: "GROFVAST", interval: "1" }, "NoPickup(no days listed)"],
    ["bags in the morning", { fraction: "Rest", route: "ZAKKENRT", interval: "1", frequency: "", days: "dinsdag, vrijdag", putOut: "Tussen 06.00 en 07.30 uur" }, "Dated(Weekly)"],
    ["bulky waste on a fixed day", { fraction: "GA", route: "GROFVAST", interval: "1", days: "maandag, vrijdag", putOut: "Zondag vanaf 21.00 tot maandag 07.00 uur en donderdag vanaf 21.00 tot vrijdag 07.00 uur" }, "Dated(Weekly)"],
    ["the informational notice", bin({ fraction: "Rest", frequency: "oneven week", notice: "Gebruik 1 rolcontainer voor restafval. " }), "Dated(Parity)"]
  ] as const)("%s", (_, rule, expected) => {
    assert.strictEqual(tagOf(readAs(rule)), expected)
  })

  it.each([
    ["every 4 weeks in odd weeks: which odd weeks is not said", bin({ fraction: "Rest", interval: "4", frequency: "oneven week", days: "dinsdag", putOut: "Maandag vanaf 21.00 tot dinsdag 07.00" }), "Unresolved(4-weekly without a start date)"],
    ["every 4 weeks without a start date", bin({ fraction: "Papier", frequency: "om de 4 weken", days: "vrijdag", putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur" }), "Unresolved(4-weekly without a start date)"],
    ["a start date on another weekday", bin({ fraction: "Papier", routeName: "x_vanaf_26januari_2023", frequency: "om de 4 weken", days: "vrijdag", putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur" }), "Unresolved(4-weekly start date on another weekday)"],
    ["a date list for last year", bin({ fraction: "Papier", interval: "4", frequency: "3-1 / 31-1", days: "vrijdag", putOut: "Donderdag 21.00 tot vrijdag 07.00 uur" }), "Unresolved(date list for no current year)"],
    ["a frequency never seen", bin({ frequency: "om de week" }), "Unresolved(frequency)"],
    ["an interval never seen", bin({ interval: "2" }), "Unresolved(interval)"],
    ["a weekday it can't read", bin({ days: "dondrdag" }), "Unresolved(weekday)"],
    ["no put-out time", bin({ putOut: "" }), "Unresolved(put-out time)"],
    ["a put-out time that starts on the collection day", bin({ putOut: "Donderdag vanaf 21.00" }), "Unresolved(put-out time)"],
    ["a notice it hasn't seen", bin({ notice: "Deze week geen inzameling" }), "Unresolved(notice)"],
    ["a kerbside route for another waste type", { fraction: "Textiel", route: "ROLCONTAIN", interval: "1", days: "maandag", putOut: "Zondag vanaf 21.00 tot maandag 07.00 uur" }, "Unresolved(fraction and route type)"],
    ["the centre's white-bag route", { fraction: "Rest", route: "ZAKWITROOD", interval: "1", days: "dinsdag, vrijdag", how: "In witte afvalzak", putOut: "Tussen 06.00 en 07.30 uur" }, "Dated(Weekly)"],
    ["bin-or-bag route", { fraction: "Rest", route: "ZAKKENRT24", interval: "1", days: "dinsdag", putOut: "Maandag vanaf 21.00 tot dinsdag 07.00 uur" }, "Dated(Weekly)"],
    ["residual waste by appointment at home", { fraction: "Rest", route: "THUISAFSPR", interval: "1", frequency: "" }, "NoPickup(on request)"],
    ["an underground system with no days listed", { fraction: "Rest", route: "OAT", interval: "1", how: "In gesloten afvalzak (maximaal 30 liter)" }, "NoPickup(no days listed)"],
    ["Weesp bags every 4 weeks, with no frequency or dates", { fraction: "Rest", route: "ZAKKENRT", interval: "4", days: "woensdag", putOut: "Dinsdag vanaf 21.00 tot woensdag 07.00 uur" }, "Unresolved(4-weekly without a start date)"],
    ["a route type never seen", { fraction: "Rest", route: "NIEUW", interval: "1", days: "maandag" }, "Unresolved(fraction and route type)"]
  ] as const)("refuses to date %s", (_, rule, expected) => {
    assert.strictEqual(tagOf(readAs(rule)), expected)
  })

  it("maps waste types and keeps Amsterdam's put-out instruction", () => {
    const reading = readAs({ fraction: "Rest", route: "ZAKKENRT", interval: "1", frequency: "", days: "dinsdag", how: "In <b>afvalzak</b>", putOut: "Tussen 06.00 en 07.30 uur", where: "Aan de rand van de stoep of op de vaste plek" })
    assert.isTrue(Rule.Reading.$is("Dated")(reading))
    if (!Rule.Reading.$is("Dated")(reading)) return
    assert.strictEqual(PickupType.key(reading.type), "GREY")
    assert.deepStrictEqual(reading.putOut, {
      from: "SameDay",
      instruction: "In afvalzak; Tussen 06.00 en 07.30 uur; Aan de rand van de stoep of op de vaste plek"
    })
    const bulky = readAs({ fraction: "GA", route: "GROFVAST", interval: "1", days: "vrijdag", putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur" })
    assert.isTrue(Rule.Reading.$is("Dated")(bulky) && PickupType.isKerbside(bulky.type) && bulky.skipsHolidays)
  })

  it.each([
    ["Tussen 06.00 en 07.30 uur", [2], "SameDay"],
    ["Tussenf 17.30 en 20.00 uur", [1, 2, 3, 4, 5, 6], "SameDay"],
    ["Donderdag vanaf 21:00 tot vrijdag 07:00 uur", [5], "EveningBefore"],
    ["Zondag vanaf 21.00 Maandag 07.00", [1], "EveningBefore"],
    ["Dinsdag vanaf 22.00 tot woensdag 07.30  en vrijdag vanaf 22.00 tot zaterdag 07.30 uur", [3, 6], "EveningBefore"],
    ["Maandag vanaf 21.00 tot dinsdag 07.00 uur", [5], null],
    ["Vanaf 21.00", [5], null]
  ] as const)("reads the put-out time %j", (text, days, expected) => {
    assert.deepStrictEqual(Option.getOrNull(Rule.readPutOutFrom(text, days)), expected)
  })
})

describe("ISO weeks", () => {
  it("knows 2026 has 53 weeks and where they turn", () => {
    assert.strictEqual(IsoWeek.weeksIn(2025), 52)
    assert.strictEqual(IsoWeek.weeksIn(2026), 53)
    assert.deepStrictEqual(IsoWeek.weekOf(d("2026-12-28")), { year: 2026, week: 53 })
    assert.deepStrictEqual(IsoWeek.weekOf(d("2027-01-03")), { year: 2026, week: 53 })
    assert.deepStrictEqual(IsoWeek.weekOf(d("2027-01-04")), { year: 2027, week: 1 })
    assert.deepStrictEqual(IsoWeek.weekOf(d("2025-12-29")), { year: 2026, week: 1 })
    assert.strictEqual(IsoWeek.lastDayOf(2026), "2027-01-03")
  })
})

describe("dates", () => {
  const odd = Rule.Recurrence.Parity({ days: [4], even: false })
  const even = Rule.Recurrence.Parity({ days: [4], even: true })
  const datesOf = (recurrence: Rule.Recurrence, from: string, to: string, parity: Rule.ParitySettings = KNOWN_2026, skipsHolidays = false) =>
    Arr.map(Rule.datesOf({ recurrence, skipsHolidays }, { from: d(from), to: d(to) }, parity), String)

  it("even/odd weeks hold until the end of the 53-week year, and no further until the turn is known", () => {
    assert.deepStrictEqual(datesOf(odd, "2026-12-01", "2027-01-31"), ["2026-12-03", "2026-12-17", "2026-12-31"])
    assert.deepStrictEqual(datesOf(even, "2026-12-01", "2027-01-31"), ["2026-12-10", "2026-12-24"])
    assert.deepStrictEqual(Option.getOrNull(Rule.knownUntil(odd, TODAY, KNOWN_2026)), "2027-01-03")
    assert.isTrue(Option.isNone(Rule.knownUntil(odd, d("2027-01-04"), KNOWN_2026)))
  })

  it("after the turn, follows the reading the registry records", () => {
    const iso: Rule.ParitySettings = { from: 2026, turns: [{ isoYear: 2027, parity: "iso" }] }
    const alternating: Rule.ParitySettings = { from: 2026, turns: [{ isoYear: 2027, parity: "alternating" }] }
    assert.deepStrictEqual(datesOf(odd, "2026-12-25", "2027-01-31", iso), ["2026-12-31", "2027-01-07", "2027-01-21"])
    assert.deepStrictEqual(datesOf(odd, "2026-12-25", "2027-01-31", alternating), ["2026-12-31", "2027-01-14", "2027-01-28"])
    // 2027 has 52 weeks, so 2028 follows from 2027 without another entry.
    assert.deepStrictEqual(Option.getOrNull(Rule.knownUntil(odd, TODAY, iso)), IsoWeek.lastDayOf(2028))
  })

  it("an unproven start year gives no even/odd dates at all", () => {
    assert.deepStrictEqual(datesOf(odd, "2025-12-01", "2025-12-31", { from: 2026, turns: [] }), [])
  })

  it("the nth weekday of the month crosses the year", () => {
    assert.deepStrictEqual(
      datesOf(Rule.Recurrence.NthOfMonth({ day: 1, n: 2 }), "2026-12-01", "2027-03-31"),
      ["2026-12-14", "2027-01-11", "2027-02-08", "2027-03-08"]
    )
  })

  it("every 4 weeks runs on from its start date through week 53", () => {
    assert.deepStrictEqual(
      datesOf(Rule.Recurrence.EveryFourWeeks({ anchor: d("2023-01-27") }), "2026-11-01", "2027-02-28"),
      ["2026-11-27", "2026-12-25", "2027-01-22", "2027-02-19"]
    )
  })

  it("a list is exactly its days, known until the end of its year", () => {
    const listed = Rule.listYear("2-1 / 30-1 / 4-12", [5], TODAY)
    assert.deepStrictEqual(Option.getOrNull(Option.map(listed, Arr.map(String))), ["2026-01-02", "2026-01-30", "2026-12-04"])
    if (Option.isNone(listed)) return
    const recurrence = Rule.Recurrence.Listed({ dates: listed.value })
    assert.deepStrictEqual(datesOf(recurrence, "2026-01-01", "2027-12-31"), ["2026-01-02", "2026-01-30", "2026-12-04"])
    assert.strictEqual(Option.getOrNull(Rule.knownUntil(recurrence, TODAY, KNOWN_2026)), "2026-12-31")
  })

  it("a list on two weekdays that fits last year is never read as this year's, a weekday later", () => {
    // 5 January, 2 February and 2 March are Mondays in 2026 and Tuesdays in 2027.
    assert.isTrue(Option.isNone(Rule.listYear("5-1 / 2-2 / 2-3", [1, 2], d("2026-01-02"))))
    assert.isTrue(Option.isNone(Rule.listYear("5-1 / 2-2 / 2-3", [1, 2], d("2027-01-10"))))
    // A list that fits only this year is still read, on any of its weekdays.
    assert.deepStrictEqual(Option.getOrNull(Option.map(Rule.listYear("5-1 / 1-2", [1, 2], d("2027-01-10")), Arr.map(String))), ["2027-01-05", "2027-02-01"])
  })

  it("weekly rules are known until the end of next year", () => {
    assert.strictEqual(Option.getOrNull(Rule.knownUntil(Rule.Recurrence.Weekly({ days: [3] }), TODAY, KNOWN_2026)), "2027-12-31")
  })

  it("bulky waste skips Christmas, Boxing Day and New Year's Day; bins don't", () => {
    const fridays = Rule.Recurrence.Weekly({ days: [5, 6] })
    assert.deepStrictEqual(datesOf(fridays, "2026-12-24", "2027-01-02", KNOWN_2026, true), ["2027-01-02"])
    assert.deepStrictEqual(datesOf(fridays, "2026-12-24", "2027-01-02"), ["2026-12-25", "2026-12-26", "2027-01-01", "2027-01-02"])
  })

  it("handles 29 February", () => {
    assert.deepStrictEqual(datesOf(Rule.Recurrence.Weekly({ days: [2] }), "2028-02-27", "2028-03-01"), ["2028-02-29"])
  })

  it("reads the start date in a route name", () => {
    assert.strictEqual(Option.getOrNull(Rule.anchorOf("Papier240l_Nieuwwest_vrijdag_om_de_4_weken_vanaf_27januari_2023_omde4weken._Donderdagvanaf21.00")), "2023-01-27")
    assert.isTrue(Option.isNone(Rule.anchorOf("Papier_Weesp_1e_Vrijdag_V/d_Maand240L")))
    assert.isTrue(Option.isNone(Rule.anchorOf("x_vanaf_31februari_2023")))
    // A capitalised month is read in any case.
    assert.deepStrictEqual(Rule.anchorOf("vanaf_3_Maart_2025"), Option.some(PlainDate.PlainDate.make("2025-03-03")))
    assert.strictEqual(Option.getOrNull(Rule.anchorOf("Rest_Testdorp_maandag_om_de_4_weken_vanaf_3_Maart_2025")), "2025-03-03")
    assert.strictEqual(Option.getOrNull(Rule.anchorOf("Rest_Testdorp_vanaf_3_MAART_2025")), "2025-03-03")
  })
})

describe("a dated notice (December 2026: no bags on 25 and 26 December and 1 January)", () => {
  const NOTICE = "Op 25 en 26 december en 1 januari halen we geen afvalzakken op. "
  const bags = (fields: Partial<Testing.FakeRule>): Testing.FakeRule => ({
    fraction: "Rest",
    route: "ZAKKENRT",
    interval: "1",
    frequency: "",
    days: "dinsdag, vrijdag",
    putOut: "Tussen 06.00 en 07.30 uur",
    notice: NOTICE,
    noticeFrom: "2026-12-16T00:00:00",
    noticeUntil: "2027-01-01T00:00:00",
    ...fields
  })
  const datesIn = (rule: Testing.FakeRule, from: string, to: string) => {
    const reading = readAs(rule)
    return Rule.Reading.$is("Dated")(reading) ? Rule.datesOf(reading, { from: d(from), to: d(to) }, KNOWN_2026) : []
  }

  it("keeps the schedule and skips exactly the days it names, inside its window", () => {
    assert.strictEqual(tagOf(readAs(bags({}))), "Dated(Weekly)")
    assert.deepStrictEqual(datesIn(bags({}), "2026-12-20", "2027-01-09"), [
      d("2026-12-22"),
      d("2026-12-29"),
      d("2027-01-05"),
      d("2027-01-08")
    ])
    // Saturday 26 December 2026 is skipped on a Wednesday-Saturday route.
    assert.deepStrictEqual(datesIn(bags({ days: "woensdag, zaterdag" }), "2026-12-23", "2026-12-31"), [d("2026-12-23"), d("2026-12-30")])
  })

  it("never skips a named day outside its window (no other year is assumed)", () => {
    // Saturday 25 December 2027 is collected: the notice's window ends on 1 January 2027.
    assert.isTrue(datesIn(bags({ days: "woensdag, zaterdag" }), "2027-12-20", "2027-12-31").includes(d("2027-12-25")))
  })

  it.each(["ZAKKENRT", "ZAKKENRT24", "ZAKWITROOD", "ZAKKENROOD"] as const)("is read on the bag route %s", (route) => {
    assert.strictEqual(tagOf(readAs(bags({ route }))), "Dated(Weekly)")
  })

  it("reads the notice with or without the trailing space, in any case", () => {
    assert.strictEqual(tagOf(readAs(bags({ notice: NOTICE.trim().toUpperCase() }))), "Dated(Weekly)")
  })

  it.each([
    ["a window that leaves out a named day", bags({ noticeUntil: "2026-12-31T00:00:00" })],
    ["a window in another year", bags({ noticeFrom: "2027-12-16T00:00:00", noticeUntil: "2027-12-31T00:00:00" })],
    ["a window that ends before it starts", bags({ noticeFrom: "2027-01-01T00:00:00", noticeUntil: "2026-12-16T00:00:00" })],
    ["a window day written another way", bags({ noticeFrom: "16-12-2026" })],
    ["half a window", bags({ noticeUntil: "" })],
    ["another dated notice", bags({ notice: "Op 24 december halen we geen afvalzakken op." })],
    ["a window without a notice", bags({ notice: "" })]
  ] as const)("refuses %s", (_, rule) => {
    assert.strictEqual(tagOf(readAs(rule)), "Unresolved(dated notice)")
  })
})

describe("dated notices on grof afval and rolcontainers (19 December 2026)", () => {
  const GROF = "Op 25 en 26 december en 1 januari halen we geen grof afval op. Zet uw grof afval op de eerstvolgende ophaaldag weer buiten."
  const ROLCONTAINERS = "Op 25 en 26 december en  1 januari legen we geen rolcontainers. "
  const TREES = "Breng uw kerstboom van 28 december tot en met 17 januari naar een Inleverplek in de buurt. Of naar een Recyclepunt. Op 1 januari halen we geen kerstbomen op."
  const row = (fields: Partial<Testing.FakeRule>): Testing.FakeRule => ({
    fraction: "GFT",
    route: "ROLCONTAIN",
    interval: "1",
    frequency: "",
    days: "vrijdag",
    putOut: "Tussen 06.00 en 07.30 uur",
    notice: ROLCONTAINERS,
    noticeFrom: "2026-12-16T00:00:00",
    noticeUntil: "2027-01-01T00:00:00",
    ...fields
  })
  const datesIn = (rule: Testing.FakeRule, from: string, to: string) => {
    const reading = readAs(rule)
    return Rule.Reading.$is("Dated")(reading) ? Rule.datesOf(reading, { from: d(from), to: d(to) }, KNOWN_2026) : []
  }

  it.each(["GFT", "Rest", "Papier"] as const)("a %s rolcontainer keeps its schedule without the days the notice names", (fraction) => {
    assert.strictEqual(tagOf(readAs(row({ fraction }))), "Dated(Weekly)")
    // Fridays: 25 December 2026 and 1 January 2027 are skipped, 8 January is collected.
    assert.deepStrictEqual(datesIn(row({ fraction }), "2026-12-18", "2027-01-08"), [d("2026-12-18"), d("2027-01-08")])
  })

  it("grof afval keeps its schedule without the days the notice names, and adds no day", () => {
    const grof = row({ fraction: "GA", route: "GROFVAST", days: "zaterdag", notice: GROF })
    assert.strictEqual(tagOf(readAs(grof)), "Dated(Weekly)")
    // Saturday 26 December 2026 is skipped; nothing is moved to another day.
    assert.deepStrictEqual(datesIn(grof, "2026-12-19", "2027-01-02"), [d("2026-12-19"), d("2027-01-02")])
  })

  it.each([
    ["the rolcontainer notice on a bag route", row({ fraction: "Rest", route: "ZAKKENRT" })],
    ["the grof afval notice on a rolcontainer", row({ notice: GROF })],
    ["the bag notice on a rolcontainer", row({ notice: "Op 25 en 26 december en 1 januari halen we geen afvalzakken op." })],
    ["the Christmas-tree notice on a GFT rolcontainer (it does not say whether GFT is collected)", row({ notice: TREES, noticeUntil: "2027-01-17T00:00:00" })]
  ] as const)("refuses %s", (_, rule) => {
    assert.strictEqual(tagOf(readAs(rule)), "Unresolved(dated notice)")
  })
})

describe("a notice whose window is over (the owner's decision of 19 December 2026)", () => {
  const BAGS = "Op 25 en 26 december en 1 januari halen we geen afvalzakken op."
  const GROF = "Op 25 en 26 december en 1 januari halen we geen grof afval op. Zet uw grof afval op de eerstvolgende ophaaldag weer buiten."
  const ROLCONTAINERS = "Op 25 en 26 december en 1 januari legen we geen rolcontainers."
  const TREES = "Breng uw kerstboom van 28 december tot en met 17 januari naar een Inleverplek in de buurt. Of naar een Recyclepunt. Op 1 januari halen we geen kerstbomen op."
  const notice = (fields: Partial<Testing.FakeRule>): Testing.FakeRule => ({
    fraction: "GFT",
    route: "ROLCONTAIN",
    interval: "1",
    frequency: "",
    days: "vrijdag",
    putOut: "Tussen 06.00 en 07.30 uur",
    noticeFrom: "2026-12-16T00:00:00",
    noticeUntil: "2027-01-01T00:00:00",
    ...fields
  })
  const readOn = (rule: Testing.FakeRule, today: string) => Rule.read(row(rule), d(today))
  /** The days a reading gives, seen on `today`, over a range that spans the notice's named days. */
  const datesOn = (rule: Testing.FakeRule, today: string) => {
    const reading = readOn(rule, today)
    return Rule.Reading.$is("Dated")(reading)
      ? Rule.datesOf(reading, { from: d("2026-12-18"), to: d("2027-01-08") }, KNOWN_2026)
      : []
  }
  const ALL_FRIDAYS = [d("2026-12-18"), d("2026-12-25"), d("2027-01-01"), d("2027-01-08")]

  it("the Christmas-tree notice leaves GFT out through 17 January, and from 18 January it is read as its schedule", () => {
    const trees = notice({ notice: TREES, noticeUntil: "2027-01-17T00:00:00" })
    assert.strictEqual(tagOf(readOn(trees, "2027-01-17")), "Unresolved(dated notice)")
    assert.strictEqual(tagOf(readOn(trees, "2027-01-18")), "Dated(Weekly)")
    assert.deepStrictEqual(datesOn(trees, "2027-01-18"), ALL_FRIDAYS)
  })

  it("a notice Kliko does not read, with or without its own window, is no notice once its window is over", () => {
    const unknown = notice({ notice: "Op 2 januari halen we geen GFT op." })
    assert.strictEqual(tagOf(readOn(unknown, "2027-01-01")), "Unresolved(dated notice)")
    assert.strictEqual(tagOf(readOn(unknown, "2027-01-02")), "Dated(Weekly)")
    // Only the end of a window is needed to see it is over.
    assert.strictEqual(tagOf(readOn(notice({ notice: TREES, noticeFrom: "", noticeUntil: "2027-01-17T00:00:00" }), "2027-01-18")), "Dated(Weekly)")
  })

  it.each([
    ["bags", notice({ fraction: "Rest", route: "ZAKKENRT", notice: BAGS })],
    ["rolcontainers", notice({ notice: ROLCONTAINERS })]
  ] as const)("the notice on %s still skips its days after its window, when they can still be asked about", (_, rule) => {
    assert.deepStrictEqual(datesOn(rule, "2027-01-01"), [d("2026-12-18"), d("2027-01-08")])
    // 25 December and 1 January stay no collection: "were bags collected on 1 January?" is still no.
    assert.deepStrictEqual(datesOn(rule, "2027-01-02"), [d("2026-12-18"), d("2027-01-08")])
    assert.deepStrictEqual(datesOn(rule, "2027-02-01"), [d("2026-12-18"), d("2027-01-08")])
  })

  it("a known notice whose window no longer holds its days is no notice once the window is over", () => {
    // Refused while it applies (a named day is outside the window); the usual schedule once it is over.
    const short = notice({ notice: ROLCONTAINERS, noticeUntil: "2026-12-31T00:00:00" })
    assert.strictEqual(tagOf(readOn(short, "2026-12-31")), "Unresolved(dated notice)")
    assert.deepStrictEqual(datesOn(short, "2027-01-01"), ALL_FRIDAYS)
  })

  it("the grof afval notice is read through its last day, and the day after grof afval keeps only its own holidays", () => {
    const grof = notice({ fraction: "GA", route: "GROFVAST", notice: GROF })
    assert.strictEqual(tagOf(readOn(grof, "2027-01-01")), "Dated(Weekly)")
    assert.strictEqual(tagOf(readOn(grof, "2027-01-02")), "Dated(Weekly)")
    // 25 December and 1 January stay skipped: by the notice, and by grof afval's own holidays.
    assert.deepStrictEqual(datesOn(grof, "2027-01-02"), [d("2026-12-18"), d("2027-01-08")])
  })

  it.each([
    ["an end written another way", notice({ notice: TREES, noticeUntil: "17-01-2027" })],
    ["a start written another way", notice({ notice: TREES, noticeFrom: "16-12-2026", noticeUntil: "2027-01-17T00:00:00" })],
    ["a start after the end", notice({ notice: TREES, noticeFrom: "2027-02-01T00:00:00", noticeUntil: "2027-01-17T00:00:00" })]
  ] as const)("a window with %s stays refused, however long ago it ends", (_, rule) => {
    assert.strictEqual(tagOf(readOn(rule, "2027-06-01")), "Unresolved(dated notice)")
  })

  it("a window that has not started is still a notice", () => {
    const later = notice({ notice: TREES, noticeFrom: "2027-12-28T00:00:00", noticeUntil: "2028-01-17T00:00:00" })
    assert.strictEqual(tagOf(readOn(later, "2027-01-18")), "Unresolved(dated notice)")
  })
})

describe("upstream text that happens to name a built-in object property", () => {
  const bags = (fields: Partial<Testing.FakeRule>): Testing.FakeRule => ({
    fraction: "Rest",
    route: "ZAKKENRT",
    interval: "1",
    frequency: "",
    days: "dinsdag, vrijdag",
    putOut: "Tussen 06.00 en 07.30 uur",
    ...fields
  })

  it.each([
    ["a dated notice", bags({ notice: "__proto__", noticeFrom: "2026-12-16T00:00:00", noticeUntil: "2027-01-01T00:00:00" }), "Unresolved(dated notice)"],
    ["a dated notice", bags({ notice: "Constructor", noticeFrom: "2026-12-16T00:00:00", noticeUntil: "2027-01-01T00:00:00" }), "Unresolved(dated notice)"],
    ["a notice whose window is over", bags({ notice: "constructor", noticeUntil: "2026-12-01T00:00:00" }), "Dated(Weekly)"],
    ["a notice without a window", bags({ notice: "toString" }), "Unresolved(notice)"],
    ["a route type", bags({ route: "constructor" }), "Unresolved(fraction and route type)"],
    ["a weekday", bags({ days: "constructor" }), "Unresolved(weekday)"],
    ["a weekday among real ones", bags({ days: "dinsdag, __proto__" }), "Unresolved(weekday)"]
  ] as const)("is read as unknown text in %s", (_, rule, tag) => {
    assert.strictEqual(tagOf(readAs(rule)), tag)
  })

  it("is no month in a route name's start date", () => {
    assert.isTrue(Option.isNone(Rule.anchorOf("Papier_Testdorp_vanaf_1_constructor_2023")))
  })
})

describe("a date list with its year (24 December 2026: `Data 2027 : …`)", () => {
  /** The four texts Amsterdam serves, as it writes them (the third with its trailing space). */
  const ROUTES = [
    "Data 2027 : 1-1 / 29-1 / 26-2 / 26-3 / 23-4 / 21-5 / 18-6 / 16-7 / 13-8 / 10-9 / 8-10 / 5-11 / 3-12 / 31-12",
    "Data 2027 : 8-1 / 5-2 / 5-3 / 2-4 / 30-4 / 28-5 / 25-6 / 23-7 / 20-8 / 17-9 / 15-10 / 12-11 / 10-12",
    "Data 2027 : 15-1 / 12-2 / 12-3 / 9-4 / 7-5 / 4-6 / 2-7 / 30-7 / 27-8 / 24-9 / 22-10 / 19-11 / 17-12 ",
    "Data 2027 : 22-1 / 19-2 / 19-3 / 16-4 / 14-5 / 11-6 / 9-7 / 6-8 / 3-9 / 1-10 / 29-10 / 26-11 / 24-12"
  ]
  /** Amsterdam's rolcontainer notice on these rows (24 December 2026), with its window. */
  const ROLCONTAINERS = { notice: "Op 25 en 26 december en 1 januari legen we geen rolcontainers.", noticeFrom: "2026-12-16T00:00:00", noticeUntil: "2027-01-01T00:00:00" }
  type Notice = Pick<Testing.FakeRule, "notice" | "noticeFrom" | "noticeUntil">
  const paper = (frequency: string, days = "vrijdag", notice: Notice = {}) =>
    bin({ fraction: "Papier", interval: "4", frequency, days, putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur", ...notice })
  const readingOn = (frequency: string, today: string, days?: string, notice?: Notice) => Rule.read(row(paper(frequency, days, notice)), d(today))
  /** The dates a row reads as, or its tag when it has none. */
  const datesOrTag = (frequency: string, today: string, days?: string, notice?: Notice): ReadonlyArray<string> | string => {
    const reading = readingOn(frequency, today, days, notice)
    return Rule.Reading.$is("Dated")(reading) && reading.recurrence._tag === "Listed"
      ? Arr.map(reading.recurrence.dates, String)
      : tagOf(reading)
  }
  /** Each day-month of a text, in 2027, as the reader should give it: worked out apart from `Rule`. */
  const in2027 = (text: string) =>
    Arr.map(text.replace(/^Data 2027 : /, "").trim().split(" / "), (dm) => {
      const [day = "", month = ""] = dm.split("-")
      return `2027-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
    })

  it.each(ROUTES.map((text, i) => [i + 1, text] as const))("route %i reads from 1 January 2027 as exactly its listed days", (_, text) => {
    assert.deepStrictEqual(datesOrTag(text, "2027-01-01"), in2027(text))
    assert.deepStrictEqual(datesOrTag(text, "2027-12-31"), in2027(text))
  })

  it.each(ROUTES.map((text, i) => [i + 1, text] as const))("route %i, with the rolcontainer notice, is dated on 24 and 31 December 2026: nothing is left unknown", (_, text) => {
    assert.deepStrictEqual(datesOrTag(text, "2026-12-24", undefined, ROLCONTAINERS), in2027(text))
    assert.deepStrictEqual(datesOrTag(text, "2026-12-31", undefined, ROLCONTAINERS), in2027(text))
  })

  it.each(ROUTES.map((text, i) => [i + 1, text] as const))("route %i, without a notice, is undated while a Friday of 2026 is left, and dated once none is", (_, text) => {
    assert.strictEqual(datesOrTag(text, "2026-12-24"), "Unresolved(date list for next year)")
    assert.strictEqual(datesOrTag(text, "2026-12-25"), "Unresolved(date list for next year)")
    assert.deepStrictEqual(datesOrTag(text, "2026-12-26"), in2027(text))
  })

  it("reads the notice with or without its closing full stop and space", () => {
    for (const notice of ["Op 25 en 26 december en 1 januari legen we geen rolcontainers", "Op 25 en 26 december en 1 januari legen we geen rolcontainers. ", "Op 25 en 26 december en 1 januari legen we geen rolcontainers"]) {
      assert.deepStrictEqual(datesOrTag(ROUTES[3]!, "2026-12-24", undefined, { ...ROLCONTAINERS, notice }), in2027(ROUTES[3]!), notice)
    }
  })

  it("a notice that leaves 25 December collected keeps the list undated through that day", () => {
    // The same sentence, in a window that holds 26 December and 1 January but not 25 December 2026.
    const later = { ...ROLCONTAINERS, noticeFrom: "2026-12-26T00:00:00", noticeUntil: "2027-12-25T00:00:00" }
    assert.strictEqual(datesOrTag(ROUTES[3]!, "2026-12-24", undefined, later), "Unresolved(date list for next year)")
    assert.strictEqual(datesOrTag(ROUTES[3]!, "2026-12-25", undefined, later), "Unresolved(date list for next year)")
    assert.deepStrictEqual(datesOrTag(ROUTES[3]!, "2026-12-26", undefined, later), in2027(ROUTES[3]!))
  })

  it("a list two years ahead stays undated, even with real Fridays and the notice", () => {
    // 7 January, 4 February and 3 March 2028 are Fridays; on 24 December 2026 that year is neither this one nor the next.
    assert.strictEqual(datesOrTag("Data 2028 : 7-1 / 4-2 / 3-3", "2026-12-24", undefined, ROLCONTAINERS), "Unresolved(date list for no current year)")
  })

  it("a notice Kliko cannot read leaves the row undated", () => {
    assert.strictEqual(datesOrTag(ROUTES[3]!, "2026-12-24", undefined, { ...ROLCONTAINERS, notice: "Op 25 december legen we geen rolcontainers." }), "Unresolved(dated notice)")
  })

  it("is known until the end of its year, and cuts no other collection before it", () => {
    const reading = readingOn(ROUTES[0]!, "2027-01-01")
    assert.isTrue(Rule.Reading.$is("Dated")(reading))
    if (!Rule.Reading.$is("Dated")(reading)) return
    assert.strictEqual(Option.getOrNull(Rule.knownUntil(reading.recurrence, d("2027-01-01"), KNOWN_2026)), "2027-12-31")
  })

  it.each([
    ["its year has ended", ROUTES[0]!, "2028-01-07", "Unresolved(date list for no current year)"],
    ["a year further off", ROUTES[0]!.replace("2027", "2029"), "2027-01-01", "Unresolved(date list for no current year)"],
    ["the dates are not on the listed weekday in the stated year", ROUTES[0]!.replace("2027", "2026"), "2026-12-24", "Unresolved(date list for no current year)"],
    ["another listed weekday", ROUTES[0]!, "2027-01-01", "Unresolved(date list for no current year)", "donderdag"],
    ["a day that does not exist", "Data 2027 : 1-1 / 29-2", "2027-01-01", "Unresolved(date list for no current year)"],
    ["dates out of order", "Data 2027 : 29-1 / 1-1", "2027-01-01", "Unresolved(date list for no current year)"],
    ["the year written without its spaced colon", "Data 2027: 1-1 / 29-1", "2027-01-01", "Unresolved(frequency)"],
    ["another word before the year", "Datum 2027 : 1-1 / 29-1", "2027-01-01", "Unresolved(frequency)"],
    ["another separator", "Data 2027 : 1-1, 29-1", "2027-01-01", "Unresolved(frequency)"],
    ["a two-digit year", "Data 27 : 1-1 / 29-1", "2027-01-01", "Unresolved(frequency)"],
    ["a year with no dates", "Data 2027 :", "2027-01-01", "Unresolved(frequency)"]
  ] as const)("fails closed when %s", (_, text, today, expected, days?: string) => {
    assert.strictEqual(datesOrTag(text, today, days), expected)
  })

  it("the list without a year still reads in the one year it fits, and in that year only", () => {
    const list2027 = "1-1 / 29-1 / 31-12"
    assert.deepStrictEqual(datesOrTag(list2027, "2027-01-01"), ["2027-01-01", "2027-01-29", "2027-12-31"])
    // In 2026 it fits only next year: its days before 1 January are not in it either, unless the notice skips them.
    assert.strictEqual(datesOrTag(list2027, "2026-12-24"), "Unresolved(date list for next year)")
    assert.deepStrictEqual(datesOrTag(list2027, "2026-12-24", undefined, ROLCONTAINERS), ["2027-01-01", "2027-01-29", "2027-12-31"])
    // In 2028 it fits neither 2028 nor 2029.
    assert.strictEqual(datesOrTag(list2027, "2028-01-07"), "Unresolved(date list for no current year)")
  })
})
