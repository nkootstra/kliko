/**
 * Laws that must hold for every input: every address the SDK can answer has
 * an id it accepts back (and still reads the ids it built before additions),
 * schedules hold exactly the mapped collections, each day once, in date order,
 * Goes never answers a unit at a page another listed unit shares, and a
 * collection Goes moves across New Year is read and shown exactly once.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type AddressRegister, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { ICalendar, ICalendarPickupType, Page, Registry, Testing, toCollector, toSchedules } from "../src/index.ts"
import { idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
const summary = Schema.Literals(["Groene container", "grijze container", "PAPIERINZAMELING", "Kerstboom", "Snoeiafval"])

describe("address ids", () => {
  it.effect.prop("every address has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const addition = /^[A-Z0-9]{1,6}$/.test(query.addition ?? "") ? query.addition ?? "" : ""
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, houseLetter: query.houseLetter ?? "", addition }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the mapped collections, each day once, dates ascending per type",
    { list: Schema.Array(Schema.Struct({ summary, offset })) },
    ({ list }) =>
      Effect.sync(() => {
        const [entry] = Registry.entries
        const entries = Arr.map(list, (e) => ({ date: day(e.offset), summary: e.summary }))
        const schedules = toSchedules(entry, entries)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          Option.match(ICalendarPickupType.fromLabel(entry.labels, e.summary), { onNone: () => [], onSome: (type) => [`${e.date} ${PickupType.key(type)}`] })))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )
})

describe("legacy address ids (cached before the SDK took additions)", () => {
  it.effect.prop("a three-part id reads as the same unit with no addition, and the SDK never writes one", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, houseLetter: query.houseLetter ?? "", addition: "" }
      assert.strictEqual(idOf(key).split(":").length, 4)
      assert.deepStrictEqual(yield* keyFromId(`${key.postCode}:${key.houseNumber}:${key.houseLetter}`), yield* keyFromId(idOf(key)))
    }))
})

const goes = Effect.map(Effect.service(ICalendar), (api) => toCollector(Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "goes")), api))

describe("Goes: units the site spells alike", () => {
  const letter = Schema.Literals(["", "A", "B"])
  const addition = Schema.Literals(["", "1", "3", "A", "A3", "B101"])
  const unit = Schema.Struct({ letter, addition })
  const LETTERS = ["", "A", "B"]
  const ADDITIONS = ["", "1", "3", "A", "A3", "B101"]
  // The page Goes's own form sends residents to, written out here rather than taken from the SDK: number, letter and
  // addition joined, a hyphen only between two digits.
  const spelled = (u: { readonly letter: string; readonly addition: string }) => {
    const base = `12${u.letter}`
    return u.addition === "" ? base : /\d$/.test(base) && /^\d/.test(u.addition) ? `${base}-${u.addition}` : `${base}${u.addition}`
  }
  const same = (a: { readonly letter: string; readonly addition: string }, b: { readonly letter: string; readonly addition: string }) =>
    a.letter === b.letter && a.addition === b.addition
  const twinsOf = (u: { readonly letter: string; readonly addition: string }) =>
    Arr.filter(Arr.flatMap(LETTERS, (l) => Arr.map(ADDITIONS, (a) => ({ letter: l, addition: a }))), (other) => !same(other, u) && spelled(other) === spelled(u))

  it.effect.prop(
    "a listed unit is found exactly when no other listed unit has its spelling, never at a shared page",
    {
      // Half the time one of the four units another is spelled like here (12A and 12A3, either way): only those can
      // share a page.
      asked: Schema.Union([unit, Schema.Literals(["A:", ":A", "A:3", ":A3"])]),
      others: Schema.Array(unit).check(Schema.isMaxLength(3)),
      twin: Schema.Boolean
    },
    ({ asked: drawn, others, twin }) =>
      Effect.gen(function*() {
        const asked = typeof drawn === "string" ? { letter: drawn.split(":")[0] ?? "", addition: drawn.split(":")[1] ?? "" } : drawn
        // With `twin`, the register also lists every unit spelled like the one asked (12A3 is 12 with A3 and 12A with 3).
        const listing = Arr.dedupeWith([asked, ...others, ...(twin ? twinsOf(asked) : [])], same)
        const site: Testing.FakeSite = {
          ...Testing.defaultSite,
          goes: Object.fromEntries(Arr.map(listing, (u) => [`0000ZZ/${spelled(u)}`, { "2027": Testing.goesYearOf(2027) }])),
          register: {
            "0000ZZ": Arr.map(listing, (u): AddressRegister.RegisteredAddress => ({
              houseNumber: "12", houseLetter: u.letter, addition: u.addition, street: "Teststraat", city: "Testdorp", municipality: Municipality.MunicipalityCode.make("0664")
            }))
          }
        }
        const query = yield* Effect.orDie(Address.toQuery({
          postCode: "0000ZZ",
          houseNumber: 12,
          ...(asked.letter === "" ? {} : { houseLetter: asked.letter }),
          ...(asked.addition === "" ? {} : { addition: asked.addition })
        }))
        const result = yield* Effect.result(Effect.flatMap(goes, (c) => c.findAddresses(query)).pipe(Effect.provide(ICalendar.layerTest(site))))
        const shared = Arr.some(listing, (other) => !same(other, asked) && spelled(other) === spelled(asked))
        if (shared) {
          assert.isTrue(Result.isFailure(result) && result.failure._tag === "AddressNotFound", JSON.stringify(listing))
        } else {
          assert.isTrue(Result.isSuccess(result), JSON.stringify(listing))
          if (Result.isSuccess(result)) assert.deepStrictEqual(Arr.map(result.success, (a) => String(a.id)), [`0000ZZ:12:${asked.letter}:${asked.addition}`])
        }
      }),
    // A fake site a run: 30 runs (3.8 s once under load at 100).
    { arbitrary: { runs: 30 } }
  )
})

describe("Goes: a collection moved across New Year", () => {
  const WEEKDAY_WORDS = ["Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag", "Zaterdag", "Zondag"]
  const MONTH_WORDS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"]
  /** A day as Goes's page writes it, a one-digit day padded with a second space; `weekdayOff` names a wrong weekday. */
  const written = (date: PlainDate.PlainDate, weekdayOff = 0) => {
    const { day, month } = PlainDate.toParts(date)
    return `${WEEKDAY_WORDS[(PlainDate.isoWeekday(date) - 1 + weekdayOff) % 7]} ${day < 10 ? " " : ""}${day} ${MONTH_WORDS[month - 1]}`
  }
  const newYearsDay = (year: number) => PlainDate.PlainDate.make(`${year}-01-01`)
  const yearOfDay = (date: PlainDate.PlainDate) => PlainDate.toParts(date).year
  const pageWith = (stream: string, from: string, to: string) => Testing.goesPage("0000ZZ", "1", ["2026"], true, [[stream, from, to]])
  const year = Schema.Int.check(Schema.isBetween({ minimum: 2026, maximum: 2035 }))

  it.effect.prop(
    "the page's moved line reads as exactly that move, within a week, and as nothing otherwise",
    {
      year,
      at: Schema.Int.check(Schema.isBetween({ minimum: -12, maximum: 9 })),
      shift: Schema.Int.check(Schema.isBetween({ minimum: -7, maximum: 7 })),
      far: Schema.Int.check(Schema.isBetween({ minimum: 8, maximum: 20 })),
      sign: Schema.Boolean,
      wrong: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
      wrongSide: Schema.Boolean
    },
    ({ at, far, shift, sign, wrong, wrongSide, year }) =>
      Effect.sync(() => {
        const old = PlainDate.addDays(newYearsDay(year), at)
        const moved = PlainDate.addDays(old, shift)
        assert.deepStrictEqual(Page.movedFrom(Page.movedCollections(pageWith("Grijze container", written(old), written(moved))), yearOfDay(old)), [
          { stream: "grijze container", old, date: moved }
        ])
        const tooFar = PlainDate.addDays(old, sign ? far : -far)
        assert.deepStrictEqual(Page.movedFrom(Page.movedCollections(pageWith("Grijze container", written(old), written(tooFar))), yearOfDay(old)), [])
        const misread = wrongSide ? pageWith("Grijze container", written(old, wrong), written(moved)) : pageWith("Grijze container", written(old), written(moved, wrong))
        assert.deepStrictEqual(Page.movedFrom(Page.movedCollections(misread), yearOfDay(old)), [])
      })
  )

  it.effect.prop(
    "the moved day, listed in the file of the year it moved from, is shown once; the old day still listed there is an error",
    {
      year,
      decBack: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 })),
      janOn: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })),
      intoDecember: Schema.Boolean,
      before: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
      after: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
      waited: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 })),
      stillListed: Schema.Boolean
    },
    ({ after, before, decBack, intoDecember, janOn, stillListed, waited, year }) =>
      Effect.gen(function*() {
        // A December day and a January day at most a week apart, across New Year; the collection moves one way or the other.
        const december = PlainDate.addDays(newYearsDay(year), -decBack)
        const january = PlainDate.addDays(newYearsDay(year), janOn % (8 - decBack))
        const [old, moved] = intoDecember ? [january, december] : [december, january]
        const filler = (y: number) => ({ date: `${y}-07-01`, summary: "Papierinzameling" })
        const site: Testing.FakeSite = {
          ...Testing.defaultSite,
          goes: {
            "0000ZZ/1": {
              [String(yearOfDay(old))]: [filler(yearOfDay(old)), { date: moved, summary: "Grijze container" }, ...(stillListed ? [{ date: old, summary: "Grijze container" }] : [])],
              [String(yearOfDay(moved))]: [filler(yearOfDay(moved))]
            }
          },
          moved: { "0000ZZ/1": [["Grijze container", written(old), written(moved)]] }
        }
        // Today is never after the moved day: a past day beside the year is left out on purpose.
        yield* TestClock.setTime((PlainDate.toEpochDay(PlainDate.addDays(moved, -waited)) * 24 + 12) * 3_600_000)
        const result = yield* Effect.result(Effect.flatMap(goes, (c) =>
          c.schedules({ addressId: Address.AddressId.make("0000ZZ:1::"), from: PlainDate.addDays(moved, -before), to: PlainDate.addDays(moved, after) })
        ).pipe(Effect.provide(ICalendar.layerTest(site))))
        if (stillListed) {
          assert.isTrue(Result.isFailure(result) && result.failure._tag === "CollectorUnavailable", `${old} moved to ${moved}`)
        } else {
          assert.isTrue(Result.isSuccess(result), `${old} moved to ${moved}`)
          if (Result.isSuccess(result)) {
            assert.deepStrictEqual(Arr.flatMap(result.success, (s) => PickupType.key(s.type) === "GREY" ? Arr.map(s.dates, String) : []), [moved])
          }
        }
      }),
    { arbitrary: { runs: 50 } }
  )
})
