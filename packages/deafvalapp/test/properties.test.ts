/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, the wire format reads back exactly what was written, and
 * schedules hold exactly the mapped entries, each day once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { DeAfvalAppPickupType, Registry, Testing, toSchedules, Wire } from "../src/index.ts"
import { idOf, keyFromId } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
const code = Schema.Literals(["REST", "GFT", "PMD", "ZAK_BLAUW", "PBP", "SNOEIAFVAL"])

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = { postCode: query.postCode, houseNumber: query.houseNumber, houseLetter: query.houseLetter ?? "", addition: query.addition ?? "" }
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
    }))
})

describe("the wire format", () => {
  it.effect.prop("reads back every entry written, in any grouping", { list: Schema.Array(Schema.Struct({ code, offset })) }, ({ list }) =>
    Effect.gen(function*() {
      const written = Arr.map(list, (e) => ({ code: e.code, date: day(e.offset) }))
      const read = yield* Wire.parse(Testing.render(written))
      const show = (es: ReadonlyArray<{ readonly code: string; readonly date: string }>) => Arr.sort(Arr.map(es, (e) => `${e.date} ${e.code}`), byString)
      assert.deepStrictEqual(show(read), show(written))
    }))
})

describe("an unreadable answer", () => {
  it.effect("fails with a typed reason and the line, and the same words as before, never the text", () =>
    Effect.gen(function*() {
      const notALine = yield* Effect.flip(Wire.parse("GFT;14-12-2026;\nTeststraat 1;14-12-2026;"))
      assert.deepStrictEqual([notALine._tag, notALine.reason, notALine.line], ["WireProblem", "not_a_line", 2])
      assert.strictEqual(notALine.issue, "line 2 is not a code and its days")
      const notADate = yield* Effect.flip(Wire.parse("GFT;31-02-2026;"))
      assert.deepStrictEqual([notADate.reason, notADate.line, notADate.issue], ["not_a_date", 1, "line 1 has a day that is not a date"])
      const tooLong = yield* Effect.flip(Wire.parse("GFT;14-12-2026;\n".repeat(Wire.MAX_BODY_LENGTH)))
      assert.deepStrictEqual([tooLong.reason, tooLong.line, tooLong.issue], ["too_long", null, "the answer is too long"])
      assert.notInclude(notALine.message, "Teststraat")
    }))
})

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the mapped entries, each day once, dates ascending per type",
    { list: Schema.Array(Schema.Struct({ code, offset })), which: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })) },
    ({ list, which }) =>
      Effect.sync(() => {
        const entry = Registry.entries[which] ?? Registry.entries[0]
        const entries = Arr.map(list, (e) => ({ date: day(e.offset), code: e.code }))
        const schedules = toSchedules(entry, entries)
        const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
          Option.match(DeAfvalAppPickupType.fromCode(entry.codes, e.code), { onNone: () => [], onSome: (type) => [`${e.date} ${PickupType.key(type)}`] })))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
        for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
      })
  )
})
