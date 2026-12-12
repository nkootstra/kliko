/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, every day reads back as itself, and schedules hold exactly
 * the published pickups inside the range, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { MawPickupType, Page, Testing } from "../src/index.ts"
import { pathFromId, pathOf } from "../src/operations/findAddresses.ts"
import { toSchedules } from "../src/operations/schedules.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 }))

describe("address ids", () => {
  it.effect.prop("every valid query has a path the SDK accepts as an id", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const path = yield* pathFromId(pathOf(query))
      assert.strictEqual(path, pathOf(query))
    }))
})

describe("dates", () => {
  it.effect.prop("every day reads back as itself from the page's Dutch form", { o: offset }, ({ o }) =>
    Effect.sync(() => {
      const date = day(o)
      const text = Testing.dutchDay(date)
      assert.deepStrictEqual(Page.readDay({ year: PlainDate.toParts(date).year, text }), Option.some(date))
      assert.isTrue(Option.isNone(Page.readDay({ year: PlainDate.toParts(date).year + 1, text })))
    }))
})

const entry = Schema.Struct({
  code: Schema.Literals(["restafval", "gft", "takken", "kcalocatie", "grofvuil"]),
  label: Schema.Literals(["Restafval", "GFT", "Takken", "KCA / gemeentewerf", "Grofvuil"]),
  offset
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the collections in the range, each once, dates ascending per type",
    { raw: Schema.Array(entry), a: offset, b: offset },
    ({ raw, a, b }) =>
      Effect.sync(() => {
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const entries = Arr.map(raw, (e) => ({ code: e.code, label: e.label, date: day(e.offset) }))
        const schedules = toSchedules(entries, range, {})
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          e.date < range.from || e.date > range.to
            ? []
            : Option.match(MawPickupType.fromEntry(e, {}), { onNone: () => [], onSome: (t) => [`${e.date} ${PickupType.key(t)}`] })))
        assert.deepStrictEqual(Arr.sort(got, (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)), Arr.sort(want, (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )
})
