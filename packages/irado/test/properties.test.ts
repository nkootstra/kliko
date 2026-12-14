/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, its extension never loses the letter or addition, and
 * schedules hold exactly the mapped entries, each day once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { IradoPickupType, Registry, toSchedules } from "../src/index.ts"
import { extensionOf, idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back, keeping its letter and addition", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, extension: extensionOf(query) }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
      assert.strictEqual(key.extension.replace("-", ""), `${query.houseLetter ?? ""}${query.addition ?? ""}`)
    }))
})

const raw = Schema.Struct({
  type: Schema.Literals(["rest", "gft", "papier", "kunststof"]),
  offset
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the entries, each day once, dates ascending per type",
    { list: Schema.Array(raw), which: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1 })) },
    ({ list, which }) =>
      Effect.sync(() => {
        const entry = Registry.entries[which] ?? Registry.entries[0]
        const entries = Arr.map(list, (e) => ({ date: day(e.offset), type: e.type }))
        const schedules = toSchedules(entry, entries)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.map(entries, (e) => `${e.date} ${PickupType.key(IradoPickupType.fromCode(e.type))}`))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )
})
