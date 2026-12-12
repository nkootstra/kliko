/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, an address written the way Circulus writes it is read back as
 * exactly that address and no other, and schedules hold exactly the published
 * pickups inside the range, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Page, Testing } from "../src/index.ts"
import { idOf, keyFromId, keyOf } from "../src/operations/findAddresses.ts"
import { toSchedules } from "../src/operations/schedules.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = keyOf(query)
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

describe("addresses as Circulus writes them", () => {
  it.effect.prop("are read back with exactly their letter and addition, and never as another number", { query: Address.AddressQuery }, ({ query }) =>
    Effect.sync(() => {
      const home: Testing.FakeHome = {
        postCode: query.postCode,
        houseNumber: Number(query.houseNumber),
        ...(query.houseLetter === undefined ? {} : { houseLetter: query.houseLetter }),
        ...(query.addition === undefined ? {} : { addition: query.addition }),
        street: "Teststraat",
        town: "TESTDORP",
        municipalityId: 2,
        municipality: "Apeldoorn"
      }
      const key = keyOf(query)
      const read = Page.readWritten(Testing.written(home), key)
      assert.deepStrictEqual(Option.map(read, (w) => w.suffix), Option.some(key.suffix))
      // Another number can only be read with another street ("Teststraat 1 2" as number 2 on
      // "Teststraat 1"), which the SDK refuses: it compares the street too.
      const other = { ...key, houseNumber: String(Number(query.houseNumber) + 1) }
      assert.isFalse(Option.exists(Page.readWritten(Testing.written(home), other), (w) => w.street === "Teststraat"))
    }))
})

const stream = Schema.Struct({
  code: Schema.Literals(["REST", "GFT", "PMD", "BESTAFR", "NIEUW"]),
  offsets: Schema.Array(offset)
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the published pickups in the range, each once, dates ascending per type",
    { raw: Schema.Array(stream), a: offset, b: offset, t: offset },
    ({ raw, a, b, t }) =>
      Effect.sync(() => {
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const lastShown = 2026 + (t % 4)
        const streams = Arr.map(raw, (s) => ({ code: s.code, dates: Arr.map(s.offsets, day) }))
        const got = toSchedules(streams, range, (year) => year <= lastShown)
        const published = (date: string) => Number(date.slice(0, 4)) <= lastShown
        const expected = Arr.dedupe(Arr.flatMap(streams, (s) => Arr.filter(s.dates, (d) => d >= range.from && d <= range.to && published(d))))
        const shown = Arr.flatMap(got, (s) => s.dates)
        assert.deepStrictEqual(Arr.dedupe(Arr.sort(shown, PlainDate.Order)), Arr.sort(expected, PlainDate.Order))
        for (const s of got) {
          assert.deepStrictEqual([...s.dates], Arr.dedupe(Arr.sort(s.dates, PlainDate.Order)))
        }
        assert.strictEqual(Arr.dedupe(Arr.map(got, (s) => PickupType.key(s.type))).length, got.length)
      })
  )
})
