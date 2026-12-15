/**
 * Laws that must hold for every input: every address has an id the SDK
 * accepts back, the wire format reads back exactly what was written, and
 * schedules hold exactly the mapped entries, each day once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Registry, StraatbeeldPickupType, Testing, toSchedules, Wire } from "../src/index.ts"
import { idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
const name = Schema.Literals(["rest", "gft", "pbd", "papier", "kerstboom", "glas"])

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, houseLetter: query.houseLetter ?? "", addition: query.addition ?? "" }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

describe("the wire format", () => {
  it.effect.prop("reads back every entry written, grouped by year, month and day", { list: Schema.Array(Schema.Struct({ name, offset })) }, ({ list }) =>
    Effect.gen(function*() {
      const written = Arr.map(list, (e) => ({ name: e.name, date: day(e.offset) }))
      const decoded = yield* Schema.decodeUnknownEffect(Wire.CalendarResponse)(Testing.render(written))
      const read = yield* Wire.entriesOf(decoded.collections)
      const show = (es: ReadonlyArray<{ readonly name: string; readonly date: string }>) => Arr.sort(Arr.map(es, (e) => `${e.date} ${e.name}`), byString)
      assert.deepStrictEqual(show(read), show(written))
    }))
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the mapped entries, each day once, dates ascending per type",
    { list: Schema.Array(Schema.Struct({ name, offset })) },
    ({ list }) =>
      Effect.sync(() => {
        const [entry] = Registry.entries
        const entries = Arr.map(list, (e) => ({ date: day(e.offset), name: e.name }))
        const schedules = toSchedules(entry, entries)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          Option.match(StraatbeeldPickupType.fromName(entry.names, e.name), { onNone: () => [], onSome: (type) => [`${e.date} ${PickupType.key(type)}`] })))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )
})
