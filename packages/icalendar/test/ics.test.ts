/**
 * The iCalendar reader: what it reads (dates, date-times, folding, escapes,
 * cancelled events, components it skips), what it refuses (recurrence,
 * foreign time zones, broken structure), that it never quotes the file, and
 * that whatever Borsele-style file is written reads back exactly.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Ics, Testing } from "../src/index.ts"

const calendar = (...lines: ReadonlyArray<string>) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n")
const event = (...lines: ReadonlyArray<string>) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]
const read = (text: string) => Effect.map(Ics.parse(text), (events) => Arr.map(events, (e) => ({ ...e, date: String(e.date) })))
const problem = (text: string) => Effect.map(Effect.flip(Ics.parse(text)), (e) => e.message)

describe("reads", () => {
  it.effect("Borsele's file: date-only starts, the name, the uid", () =>
    Effect.gen(function*() {
      const text = Testing.render("2027", [{ date: "2027-01-11", summary: "Groene container" }, { date: "2027-01-04", summary: "Grijze container" }])
      assert.deepStrictEqual(yield* read(text), [
        { date: "2027-01-11", summary: "Groene container", uid: "2027-0@afvalkalender.test", cancelled: false },
        { date: "2027-01-04", summary: "Grijze container", uid: "2027-1@afvalkalender.test", cancelled: false }
      ])
    }))

  it.effect("an empty calendar lists nothing", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* read(calendar("PRODID:-//CARE Internet Services//Sitebox CMS", "METHOD:PUBLISH")), [])
    }))

  it.effect.each([
    ["a bare date", "DTSTART:20270111", "2027-01-11"],
    ["VALUE=DATE", "DTSTART;VALUE=DATE:20270111", "2027-01-11"],
    ["a floating date-time", "DTSTART:20270111T073000", "2027-01-11"],
    ["an Amsterdam date-time", "DTSTART;TZID=Europe/Amsterdam:20270111T000000", "2027-01-11"],
    ["a quoted Amsterdam zone", "DTSTART;TZID=\"Europe/Amsterdam\":20270111T235959", "2027-01-11"],
    ["UTC late in the evening, already the next day in Amsterdam", "DTSTART:20270110T233000Z", "2027-01-11"],
    ["UTC in summer, two hours behind", "DTSTART:20270710T223000Z", "2027-07-11"],
    ["UTC the day before", "DTSTART:20270111T220000Z", "2027-01-11"]
  ] as const)("%s", ([, start, day]) =>
    Effect.gen(function*() {
      const [first] = yield* read(calendar(...event(start, "SUMMARY:Grijze container")))
      assert.strictEqual(String(first?.date), day)
    }))

  it.effect("folded lines, escapes, a byte order mark, LF line ends and lowercase names", () =>
    Effect.gen(function*() {
      const text = "﻿" + [
        "BEGIN:VCALENDAR",
        "begin:vevent",
        "dtstart;value=date:20270111",
        "SUMMARY;LANGUAGE=nl:Plastic\\, metaal\\; drank",
        " kartons\\nen \\\\meer",
        "\tklaar",
        "UID:een",
        "END:VEVENT",
        "END:VCALENDAR",
        ""
      ].join("\n")
      assert.deepStrictEqual(yield* read(text), [{
        date: "2027-01-11",
        summary: "Plastic, metaal; drankkartons\nen \\meerklaar",
        uid: "een",
        cancelled: false
      }])
    }))

  it.effect("a cancelled event is returned flagged; an event without a name has a null summary", () =>
    Effect.gen(function*() {
      const text = calendar(...event("DTSTART:20270111", "SUMMARY:Groene container", "STATUS:CANCELLED"), ...event("DTSTART:20270112"))
      assert.deepStrictEqual(Arr.map(yield* read(text), (e) => [e.summary, e.cancelled]), [["Groene container", true], [null, false]])
    }))

  it.effect("skips other components whole: a time zone, an alarm inside an event, an alarm at the top", () =>
    Effect.gen(function*() {
      const text = calendar(
        "BEGIN:VTIMEZONE",
        "TZID:Europe/Amsterdam",
        "BEGIN:STANDARD",
        "DTSTART:19701025T030000",
        "END:STANDARD",
        "END:VTIMEZONE",
        "BEGIN:VALARM",
        "TRIGGER:-PT7H0M",
        "END:VALARM",
        ...event("DTSTART:20270111", "SUMMARY:Grijze container", "BEGIN:VALARM", "DTSTART:20270101", "SUMMARY:herinnering", "RRULE:FREQ=DAILY", "END:VALARM")
      )
      assert.deepStrictEqual(Arr.map(yield* read(text), (e) => [e.date, e.summary]), [["2027-01-11", "Grijze container"]])
    }))

  it.effect("returns a day listed twice twice: the caller decides", () =>
    Effect.gen(function*() {
      const twice = event("DTSTART:20270111", "SUMMARY:Grijze container")
      assert.strictEqual((yield* read(calendar(...twice, ...twice))).length, 2)
    }))
})

describe("refuses", () => {
  it.effect.each([
    ["a recurring event", calendar(...event("DTSTART:20270111", "SUMMARY:x", "RRULE:FREQ=WEEKLY;INTERVAL=2")), "line 6: a recurring event (RRULE) is not supported"],
    ["an excluded date", calendar(...event("DTSTART:20270111", "SUMMARY:x", "EXDATE:20270125")), "line 6: a recurring event (EXDATE) is not supported"],
    ["extra dates", calendar(...event("DTSTART:20270111", "SUMMARY:x", "RDATE:20270125")), "line 6: a recurring event (RDATE) is not supported"],
    ["another time zone", calendar(...event("DTSTART;TZID=America/New_York:20270111T230000", "SUMMARY:x")), "line 4: DTSTART is in a time zone this reader does not convert"],
    ["a date that does not exist", calendar(...event("DTSTART;VALUE=DATE:20270231", "SUMMARY:x")), "line 4: DTSTART is not a real date"],
    ["a date-time that does not exist", calendar(...event("DTSTART:20270231T100000Z", "SUMMARY:x")), "line 4: DTSTART is not a real date"],
    ["a time that does not exist", calendar(...event("DTSTART:20270111T250000", "SUMMARY:x")), "line 4: DTSTART is neither a date nor a date-time"],
    ["a date marked as a date-time", calendar(...event("DTSTART;VALUE=DATE:20270111T100000", "SUMMARY:x")), "line 4: DTSTART is neither a date nor a date-time"],
    ["a date in another form", calendar(...event("DTSTART:2027-01-11", "SUMMARY:x")), "line 4: DTSTART is neither a date nor a date-time"],
    ["an event without a start", calendar(...event("SUMMARY:x")), "line 3: an event has no DTSTART"],
    ["an event with two starts", calendar(...event("DTSTART:20270111", "DTSTART:20270112", "SUMMARY:x")), "line 3: an event has more than one DTSTART"],
    ["an event with two names", calendar(...event("DTSTART:20270111", "SUMMARY:x", "SUMMARY:y")), "line 3: an event has more than one SUMMARY"],
    ["an event never closed", ["BEGIN:VCALENDAR", ...event("DTSTART:20270111").slice(0, 2), "END:VCALENDAR"].join("\r\n"), "line 4: END:VCALENDAR does not close what is open"],
    ["a calendar never closed", ["BEGIN:VCALENDAR", ...event("DTSTART:20270111", "SUMMARY:x")].join("\r\n"), "the calendar does not end"],
    ["an event outside a calendar", event("DTSTART:20270111", "SUMMARY:x").join("\r\n"), "line 1: the file is not a VCALENDAR"],
    ["an event inside an event", calendar(...event("DTSTART:20270111", "SUMMARY:x", "BEGIN:VEVENT")), "line 6: a VEVENT outside the calendar's top level"],
    ["something after the end", calendar() + "\r\nBEGIN:VCALENDAR", "line 4: something follows the end of the calendar"],
    ["HTML", "<html><body>Onderhoud</body></html>", "line 1: not an iCalendar content line"],
    ["an empty body", "", "the file is empty"],
    ["a continuation first", " BEGIN:VCALENDAR", "line 1: the file starts with a continuation line"]
  ] as const)("%s", ([, text, reason]) =>
    Effect.gen(function*() {
      assert.strictEqual(yield* problem(text), reason)
    }))

  it.effect("never quotes the file in its error", () =>
    Effect.gen(function*() {
      const texts = [
        calendar(...event("DTSTART:0000ZZ-1", "SUMMARY:Teststraat 1")),
        calendar(...event("DTSTART:20270111", "SUMMARY:Teststraat 1", "LOCATION:Teststraat 1, 0000ZZ Testdorp", "RRULE:0000ZZ")),
        "Teststraat 1, 0000ZZ Testdorp"
      ]
      for (const text of texts) {
        const message = yield* problem(text)
        assert.notInclude(message, "0000ZZ")
        assert.notInclude(message, "Teststraat")
      }
    }))
})

describe("laws", () => {
  const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
  const summary = Schema.Literals(["Groene container", "Grijze container", "Papierinzameling", "Kerstboom"])
  const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))

  it.effect.prop("reads back every day and name written, in order", { list: Schema.Array(Schema.Struct({ summary, offset })) }, ({ list }) =>
    Effect.gen(function*() {
      const written = Arr.map(list, (e) => ({ date: PlainDate.fromEpochDay(BASE + e.offset), summary: e.summary }))
      const back = yield* Ics.parse(Testing.render("2027", written))
      assert.deepStrictEqual(Arr.map(back, (e) => ({ date: e.date, summary: e.summary })), written)
    }))

  it.effect.prop("folding a line anywhere changes nothing", { at: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })) }, ({ at }) =>
    Effect.gen(function*() {
      const name = "Papier, karton en drankenkartons"
      const line = `SUMMARY:${name.replace(/,/g, "\\,")}`
      const folded = [line.slice(0, Math.min(at, line.length - 1)), ` ${line.slice(Math.min(at, line.length - 1))}`]
      const [first] = yield* Ics.parse(calendar(...event("DTSTART:20270111", ...folded)))
      assert.strictEqual(first?.summary, name)
    }))
})
