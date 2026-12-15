/**
 * Laws that must hold for every input: every address the SDK can answer has
 * an id it accepts back, and schedules hold exactly the mapped collections,
 * each day once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { ICalendarPickupType, Registry, toSchedules } from "../src/index.ts"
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
