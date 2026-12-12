/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, and schedules hold exactly the published pickups inside the
 * range, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { RovaPickupType } from "../src/index.ts"
import { additionOf, idOf, keyFromId } from "../src/operations/findAddresses.ts"
import { toSchedules, yearsOf } from "../src/operations/schedules.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, addition: additionOf(query) }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

const entry = Schema.Struct({
  code: Schema.Literals(["RST", "GFT", "PMD", "GRIP", "TEX"]),
  title: Schema.Literals(["Restafval", "Gft", "Pmd", "GRIP-wagen", "Textiel"]),
  offset
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the pickups in the range, each once, dates ascending per type",
    { raw: Schema.Array(entry), a: offset, b: offset },
    ({ raw, a, b }) =>
      Effect.sync(() => {
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const entries = Arr.map(raw, (e) => ({ date: day(e.offset), wasteType: { code: e.code, title: e.title } }))
        const schedules = toSchedules(entries, range)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          e.date < range.from || e.date > range.to ? [] : [`${e.date} ${PickupType.key(RovaPickupType.fromWasteType(e.wasteType))}`]))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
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
