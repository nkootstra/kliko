/**
 * Laws that must hold for every input: every pair of GSD ids has an address
 * id the SDK accepts back, a row is accepted for exactly the query it spells,
 * the shown days never pass 31 December of the last year with December days,
 * and schedules hold exactly the mapped days, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { AfvalinfolijnPickupType, Registry, toSchedules } from "../src/index.ts"
import { publishedThrough } from "../src/operations/calendar.ts"
import { houseNumberField, idOf, isExactly, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)

describe("address ids", () => {
  it.effect.prop(
    "every pair of GSD ids has an id the SDK accepts back",
    {
      municipalityId: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999 })),
      addressId: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999_999_999 }))
    },
    (key) =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
      })
  )
})

describe("rows", () => {
  it.effect.prop("a row is exactly the query it spells, and not the same query with its letter or addition changed", { query: Address.AddressQuery }, ({ query }) =>
    Effect.sync(() => {
      const row = {
        adm_id: 42,
        adr_id: 1,
        adr_postcode: `${query.postCode.slice(0, 4)} ${query.postCode.slice(4)}`,
        adr_huisnummer: query.houseNumber,
        adr_huisletter: query.houseLetter ?? "",
        adr_toevoeging: query.addition ?? "",
        adr_straat: null,
        adr_plaats: null
      }
      assert.isTrue(isExactly(query)(row))
      assert.isFalse(isExactly(query)({ ...row, adr_huisletter: `${query.houseLetter ?? ""}Z` }))
      assert.isFalse(isExactly(query)({ ...row, adr_toevoeging: `${query.addition ?? ""}9` }))
      // The field sent starts with the number, and names the letter and addition when there are any.
      const sent = houseNumberField(query)
      assert.isTrue(sent.startsWith(query.houseNumber))
      assert.strictEqual(sent.replace(/\s/g, ""), `${query.houseNumber}${query.houseLetter ?? ""}${query.addition ?? ""}`)
    }))
})

describe("publishedThrough", () => {
  it.effect.prop("is 31 December of the last year with a December day, and never earlier than that day", { offsets: Schema.Array(offset) }, ({ offsets }) =>
    Effect.sync(() => {
      const dates = Arr.map(offsets, day)
      const decembers = Arr.filter(dates, (d) => PlainDate.toParts(d).month === 12)
      Option.match(publishedThrough(dates), {
        onNone: () => assert.strictEqual(decembers.length, 0),
        onSome: (end) => {
          assert.isTrue(end.endsWith("-12-31"))
          for (const d of decembers) assert.isTrue(d <= end)
          assert.isTrue(Arr.some(decembers, (d) => d.slice(0, 4) === end.slice(0, 4)))
        }
      })
    }))
})

const NAMES = ["Restafval", "GFT+E afval", "PMD afval", "Oud papier", "KCA", "Fijn huishoudelijk restafval", "Papier", "Snoeiafval"] as const

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the mapped days, each once, dates ascending per type",
    {
      list: Schema.Array(Schema.Struct({ stream: Schema.Literals(NAMES), offset })),
      which: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
    },
    ({ list, which }) =>
      Effect.sync(() => {
        const entry = Registry.entries[which] ?? Registry.entries[0]
        const entries = Arr.map(list, (e, i) => ({ date: day(e.offset), stream: e.stream, streamId: i }))
        const schedules = toSchedules(entry, entries)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          Option.match(AfvalinfolijnPickupType.fromName(entry.streams, e.stream), { onNone: () => [], onSome: (type) => [`${e.date} ${PickupType.key(type)}`] })))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )
})
