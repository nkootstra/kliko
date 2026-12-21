/**
 * Laws that must hold for every input: every plain address has an id the SDK
 * accepts back, the wire format reads back exactly what was written, schedules
 * hold exactly the mapped entries, each day once, in date order, and the
 * calendar never shows a day past 31 December of the last year with December
 * days.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { KlikoGroepPickupType, Registry, Testing, toSchedules, Wire } from "../src/index.ts"
import { publishedThrough } from "../src/operations/calendar.ts"
import { idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
const code = Schema.Literals(["rest", "gft+e", "pbd", "papier", "kerstboom", "GFT", "PMD"])

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

describe("the wire format", () => {
  it.effect.prop("reads back every entry written, keyed by day and code", { list: Schema.Array(Schema.Struct({ code, offset })) }, ({ list }) =>
    Effect.gen(function*() {
      const written = Arr.map(list, (e) => ({ code: e.code, date: day(e.offset) }))
      const decoded = yield* Schema.decodeUnknownEffect(Wire.CalendarResponse)(Testing.render(written))
      const read = yield* Wire.entriesOf(decoded.calendar)
      const show = (es: ReadonlyArray<{ readonly code: string; readonly date: string }>) => Arr.dedupe(Arr.sort(Arr.map(es, (e) => `${e.date} ${e.code}`), byString))
      assert.deepStrictEqual(show(read), show(written))
    }))
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the mapped entries, each day once, dates ascending per type",
    { list: Schema.Array(Schema.Struct({ code, offset })) },
    ({ list }) =>
      Effect.sync(() => {
        for (const entry of Registry.entries) {
          const entries = Arr.map(list, (e) => ({ date: day(e.offset), code: e.code }))
          const schedules = toSchedules(entry, entries)
          const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
          const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
            Option.match(KlikoGroepPickupType.fromCode(entry.codes, e.code), { onNone: () => [], onSome: (type) => [`${e.date} ${PickupType.key(type)}`] })))
          assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
          for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
        }
      })
  )
})

describe("publishedThrough", () => {
  it.prop("is 31 December of the latest December day, or none without one", { offsets: Schema.Array(offset) }, ({ offsets }) => {
    const dates = Arr.map(offsets, day)
    const decembers = Arr.filter(dates, (d) => PlainDate.toParts(d).month === 12)
    Option.match(publishedThrough(dates), {
      onNone: () => assert.deepStrictEqual(decembers, []),
      onSome: (end) => {
        assert.strictEqual(end.slice(5), "12-31")
        assert.isTrue(Arr.every(decembers, (d) => d <= end))
        assert.isTrue(Arr.some(decembers, (d) => d.slice(0, 4) === end.slice(0, 4)))
      }
    })
  })
})
