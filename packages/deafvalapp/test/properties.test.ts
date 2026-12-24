/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, a unit is found only when no other listed unit shares its
 * calendar suffix, the wire format reads back exactly what was written, and
 * schedules hold exactly the mapped entries, each day once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type AddressRegister, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { DeAfvalApp, DeAfvalAppPickupType, Registry, Testing, toSchedules, Wire } from "../src/index.ts"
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

/**
 * Letters and additions whose suffixes collide by construction: letter A with addition 2 and addition A2 are both
 * `A2`, and letter A alone and addition A alone are both `A`.
 */
const unit = Schema.Struct({ houseLetter: Schema.Literals(["", "A", "B"]), addition: Schema.Literals(["", "2", "A", "A2", "B2"]) })
type Unit = typeof unit.Type
const suffixOf = (u: Unit) => `${u.houseLetter}${u.addition}`
/** The unit spelled the other way, when the alphabet has one: A + 2 and A2, B + 2 and B2, letter A and addition A. */
const twins: ReadonlyArray<readonly [Unit, Unit]> = [
  [{ houseLetter: "A", addition: "" }, { houseLetter: "", addition: "A" }],
  [{ houseLetter: "A", addition: "2" }, { houseLetter: "", addition: "A2" }],
  [{ houseLetter: "B", addition: "2" }, { houseLetter: "", addition: "B2" }]
]
const sameUnit = (x: Unit, y: Unit) => x.houseLetter === y.houseLetter && x.addition === y.addition
const twinOf = (u: Unit): Option.Option<Unit> =>
  Arr.findFirst(twins, ([x, y]) => sameUnit(u, x) ? Option.some(y) : sameUnit(u, y) ? Option.some(x) : Option.none())

describe("units sharing a calendar suffix", () => {
  it.effect.prop(
    "a listed unit is found only when no other listed unit at its number gives DeAfvalApp the same suffix",
    { asked: unit, others: Schema.Array(unit), twin: Schema.Boolean },
    ({ asked, others, twin }) =>
      Effect.gen(function*() {
        const units = [asked, ...others, ...(twin ? Option.toArray(twinOf(asked)) : [])]
        const listed: ReadonlyArray<AddressRegister.RegisteredAddress> = Arr.map(units, (u) => ({
          ...u,
          houseNumber: "5",
          street: "Teststraat",
          city: "Testdorp",
          municipality: CoreTesting.testMunicipality.code
        }))
        // DeAfvalApp knows every suffix at the number, with days ahead: only a shared suffix can refuse a unit.
        const suffixes = Arr.dedupe(["", ...Arr.flatMap(unit.fields.houseLetter.literals, (l) => Arr.map(unit.fields.addition.literals, (a) => `${l}${a}`))])
        const fake: Testing.FakeDeAfvalApp = {
          schedules: Object.fromEntries(Arr.map(suffixes, (s) => [`0000ZZ:5:${s}`, Testing.defaultEntries])),
          register: { "0000ZZ": listed }
        }
        const layer = DeAfvalApp.layerWith({}).pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(fake))),
          Layer.provide(Testing.fakeRegister(fake))
        )
        const query = yield* Effect.orDie(Address.toQuery({
          postCode: "0000ZZ",
          houseNumber: 5,
          ...(asked.houseLetter === "" ? {} : { houseLetter: asked.houseLetter }),
          ...(asked.addition === "" ? {} : { addition: asked.addition })
        }))
        const got = yield* Effect.flatMap(Effect.service(DeAfvalApp), (api) => api.findAddresses(query)).pipe(
          Effect.map((address) => String(address.id)),
          Effect.catchTag("AddressNotFound", (e) => Effect.succeed(e._tag)),
          Effect.provide(layer)
        )
        const shared = suffixOf(asked) !== "" &&
          Arr.some(units, (u) => !sameUnit(u, asked) && suffixOf(u) === suffixOf(asked))
        assert.strictEqual(got, shared ? "AddressNotFound" : `0000ZZ:5:${asked.houseLetter}:${asked.addition}`)
      })
  )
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
      assert.deepStrictEqual([notALine._tag, notALine.reason], ["WireProblem", { _tag: "NotALine", line: 2 }])
      assert.strictEqual(notALine.issue, "line 2 is not a code and its days")
      const notADate = yield* Effect.flip(Wire.parse("GFT;31-02-2026;"))
      assert.deepStrictEqual([notADate.reason, notADate.issue], [{ _tag: "NotADate", line: 1 }, "line 1 has a day that is not a date"])
      const tooLong = yield* Effect.flip(Wire.parse("GFT;14-12-2026;\n".repeat(Wire.MAX_BODY_LENGTH)))
      assert.deepStrictEqual([tooLong.reason, tooLong.issue], [{ _tag: "TooLong" }, "the answer is too long"])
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
