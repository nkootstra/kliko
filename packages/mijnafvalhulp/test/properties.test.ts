/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, an address written the way Afvalhulp writes it is read back
 * as exactly that address and no other number, and the calendar holds
 * exactly the listed collections inside the range and the publication
 * boundary, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Page, Testing } from "../src/index.ts"
import { idOf, keyFromId, keyOf } from "../src/operations/findAddresses.ts"
import { entriesOf, inRange } from "../src/operations/schedules.ts"
import { Days } from "../src/schemas/Wire.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 }))

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = keyOf(query)
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

describe("addresses as Afvalhulp writes them", () => {
  it.effect.prop("are read back with exactly their letter and addition, and never as another number", { query: Address.AddressQuery }, ({ query }) =>
    Effect.sync(() => {
      const key = keyOf(query)
      const home: Testing.FakeHome = {
        postCode: query.postCode,
        houseNumber: Number(query.houseNumber),
        suffix: `${query.houseLetter ?? ""}${query.addition ?? ""}`,
        street: "Teststraat",
        town: "Testdorp",
        tenant: Testing.TENANT
      }
      const read = Page.readWritten(Testing.written(home), key)
      assert.deepStrictEqual(Option.map(read, (w) => w.suffix), Option.some(key.suffix))
      assert.deepStrictEqual(Option.map(read, (w) => w.street), Option.some("Teststraat"))
      const other = { ...key, houseNumber: String(Number(query.houseNumber) + 1) }
      assert.isTrue(Option.isNone(Page.readWritten(Testing.written(home), other)))
    }))
})

const product = Schema.Literals(["GFT", "Papier", "PMD+", "Kerstbomen"])

describe("the calendar", () => {
  it.effect.prop(
    "holds exactly the listed collections in the range, each once, in date order",
    { raw: Schema.Array(Schema.Struct({ offset, product })), a: offset, b: offset },
    ({ raw, a, b }) =>
      Effect.gen(function*() {
        const listed = Arr.map(raw, (r) => ({ date: day(r.offset), product: r.product }))
        const byDay = Testing.byDay(Record_fromPairs(listed))
        const days = yield* Schema.decodeUnknownEffect(Days)(Testing.dehydrate(byDay))
        const entries = yield* entriesOf(days)
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const got = inRange(entries, range)
        const expected = Arr.dedupe(Arr.map(Arr.filter(listed, (e) => e.date >= range.from && e.date <= range.to), (e) => `${e.date} ${e.product}`))
        assert.sameMembers(Arr.map(got, (e) => `${e.date} ${e.product}`), expected)
        assert.strictEqual(Arr.dedupe(Arr.map(got, (e) => `${e.date} ${e.product}`)).length, got.length)
        assert.deepStrictEqual(Arr.map(got, (e) => e.date), Arr.sort(Arr.map(got, (e) => e.date), PlainDate.Order))
      }).pipe(Effect.orDie)
  )
})

/** Days per product from listed collections. */
const Record_fromPairs = (listed: ReadonlyArray<{ readonly date: string; readonly product: string }>) =>
  Object.fromEntries(Arr.map(Arr.dedupe(Arr.map(listed, (e) => e.product)), (p) => [p, Arr.map(Arr.filter(listed, (e) => e.product === p), (e) => e.date)]))
