/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, a range asks for every year it touches once, and schedules
 * hold exactly the mapped entries, each day once, in date order, with
 * by-appointment rounds never among them.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Rd4PickupType, Registry, toSchedules } from "../src/index.ts"
import { yearsOf } from "../src/operations/calendar.ts"
import { extensionOf, idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, extension: extensionOf(query) }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

const raw = Schema.Struct({
  type: Schema.Literals(["residual_waste", "gft", "pmd", "best_bag", "pruning_waste", "garden_waste"]),
  offset
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the mapped entries, each day once, dates ascending per type; pruning rounds never",
    { list: Schema.Array(raw), which: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })) },
    ({ list, which }) =>
      Effect.sync(() => {
        const entry = Registry.entries[which] ?? Registry.entries[0]
        const entries = Arr.map(list, (e) => ({ date: day(e.offset), type: e.type }))
        const schedules = toSchedules(entry, entries)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          Option.match(Rd4PickupType.fromCode(e.type), { onNone: () => [], onSome: (type) => [`${e.date} ${PickupType.key(type)}`] })))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
        assert.isFalse(Arr.some(schedules, (s) => PickupType.key(s.type) === "BRANCHES"))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )

  it.effect.prop("asks for every calendar year a range touches, once", { a: offset, b: offset }, ({ a, b }) =>
    Effect.sync(() => {
      const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
      const years = yearsOf(range)
      assert.strictEqual(years[0], PlainDate.toParts(range.from).year)
      assert.strictEqual(years.at(-1), PlainDate.toParts(range.to).year)
      assert.deepStrictEqual(years, Arr.dedupe(years))
    }))
})
