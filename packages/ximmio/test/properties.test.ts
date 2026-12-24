/**
 * Laws that must hold for every input: a unit Ximmio writes in other fields
 * than the register (letter `A` as addition `A`, addition `A1` as letter `A`
 * and addition `1`) is taken only when one row alone reads the same joined and
 * the register lists no other unit that does; otherwise the rows are read as
 * Ximmio wrote them.
 */
import { assert, describe, it } from "@effect/vitest"
import { type AddressRegister, Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { collectors, type Testing as XimmioTesting, Tenant, Ximmio } from "../src/index.ts"

const twente = Tenant.tenants[0]

/** Letters and additions that read alike joined under another split (`A` + `1` and `A1`, letter `A` and addition `A`). */
const unit = Schema.Struct({ houseLetter: Schema.Literals(["", "A", "B"]), addition: Schema.Literals(["", "1", "A", "A1"]) })
type Unit = typeof unit.Type
const sameUnit = (x: Unit, y: Unit) => x.houseLetter === y.houseLetter && x.addition === y.addition
const joined = (u: Unit) => `${u.houseLetter}${u.addition}`

const PAPER_ONLY = [{ code: 2, text: "PAPER", dates: ["2027-01-13"] }]

/** Resolves the asked unit at `0000ZZ 5` over Twente Milieu: the row's id with the spelling answered, or the error's tag. */
const resolve = (rows: ReadonlyArray<Unit>, register: ReadonlyArray<Unit>, asked: Unit, elsewhere: ReadonlyArray<Unit> = []) => {
  const addresses: ReadonlyArray<XimmioTesting.FakeAddress> = Arr.map(rows, (u, i) => ({
    uniqueId: String(100 + i),
    postCode: "0000ZZ",
    houseNumber: "5",
    ...(u.houseLetter === "" ? {} : { houseLetter: u.houseLetter }),
    ...(u.addition === "" ? {} : { addition: u.addition }),
    street: "Teststraat",
    city: "Testdorp"
  }))
  // The register at the asked number 5, and at number 6 beside it.
  const at = (houseNumber: string) => (u: Unit): AddressRegister.RegisteredAddress => ({
    ...u,
    houseNumber,
    street: "Teststraat",
    city: "Testdorp",
    municipality: twente.served[0].code
  })
  const listed = [...Arr.map(register, at("5")), ...Arr.map(elsewhere, at("6"))]
  const sdk = Ximmio.layerTestWith({ "0000ZZ": listed }, {
    host: twente.host,
    companyCode: twente.companyCode,
    addresses,
    calendars: Object.fromEntries(Arr.map(addresses, (a) => [a.uniqueId, PAPER_ONLY]))
  })
  return Effect.flatMap(Calendar.Calendar, (calendar) =>
    calendar.resolve({
      postCode: "0000ZZ",
      houseNumber: 5,
      ...(asked.houseLetter === "" ? {} : { houseLetter: asked.houseLetter }),
      ...(asked.addition === "" ? {} : { addition: asked.addition })
    })).pipe(
      Effect.map((at) => `${at.address.id} ${at.address.houseLetter ?? ""}/${at.address.addition ?? ""}`),
      Effect.catch((e) => Effect.succeed(e._tag)),
      Effect.provide(
        Calendar.layer(collectors).pipe(
          Layer.provide(sdk),
          Layer.provide(ResponseCache.layerNone),
          Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [twente.served[0]] }))
        )
      )
    )
}

/**
 * The model, written apart from the SDK. Asked with a letter, Ximmio lists only
 * the rows with that letter. A row with exactly the asked fields wins; asked
 * with a letter alone, so does the only row with it. Else the unit split
 * otherwise: exactly one row at the number reads the same joined, and the
 * register lists no other unit that does; it answers under the asked spelling.
 * Else the rows Ximmio listed stand: two or more with the asked letter and no
 * addition asked is ambiguous, anything else not found.
 */
const expected = (rows: ReadonlyArray<Unit>, register: ReadonlyArray<Unit>, asked: Unit): string => {
  const id = (u: Unit) => String(100 + rows.findIndex((r) => sameUnit(r, u)))
  const listedFor = asked.houseLetter === "" ? rows : Arr.filter(rows, (r) => r.houseLetter === asked.houseLetter)
  const exact = listedFor.find((r) => sameUnit(r, asked))
  if (exact !== undefined) return `${id(exact)} ${exact.houseLetter}/${exact.addition}`
  const [sole, ...more] = listedFor
  if (asked.addition === "" && sole !== undefined && more.length === 0) return `${id(sole)} ${sole.houseLetter}/${sole.addition}`
  const same = Arr.filter(rows, (r) => joined(r) === joined(asked))
  const otherSplit = Arr.some(register, (g) => !sameUnit(g, asked) && joined(g) === joined(asked))
  const [only] = same
  if (only !== undefined && same.length === 1 && !otherSplit) return `${id(only)} ${asked.houseLetter}/${asked.addition}`
  return asked.addition === "" && listedFor.length > 1 ? "AmbiguousAddress" : "AddressNotFound"
}

/** Every unit the alphabet spells; the first is the bare number. */
const units: ReadonlyArray<Unit> = Arr.flatMap(unit.fields.houseLetter.literals, (houseLetter) =>
  Arr.map(unit.fields.addition.literals, (addition) => ({ houseLetter, addition })))
const pick = (i: number): Unit => units[i % units.length] ?? { houseLetter: "A", addition: "" }
/** The units that read the same joined as `u` under another split. */
const twinsOf = (u: Unit) => Arr.filter(units, (t) => !sameUnit(t, u) && joined(t) === joined(u))
const index = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 }))
// 40 runs: each fault below was caught on 15 of 15 seeds at 40 (a Calendar over the fake tenant a run).
const RUNS = 40

describe("a unit Ximmio splits otherwise", () => {
  it.effect.prop(
    "is taken only when one row alone reads the same joined and the register lists no other unit that does",
    {
      // Never the bare number: it has rules of its own (the only home at a number). Half the time one of the four
      // units that has another split here (A as letter or addition, A + 1 or A1): only those can be taken.
      asked: Schema.Union([Schema.Literals([2, 3, 4, 5]), Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 11 }))]),
      // A few rows and register units: with up to ten, a stray unit that reads the same settled most runs as not found.
      rows: Schema.Array(index).check(Schema.isMaxLength(4)),
      register: Schema.Array(index).check(Schema.isMaxLength(4)),
      // Ximmio lists the asked unit split otherwise, and not as asked; the register lists its other splits too.
      rowTwin: Schema.Boolean,
      dropAsked: Schema.Boolean,
      // Where the register lists the asked unit's other splits: nowhere, at its number, or at the next number, where
      // they are other homes and never stop it being taken.
      twinsAt: Schema.Literals(["nowhere", "here", "nextDoor"]),
      nextDoor: Schema.Array(index).check(Schema.isMaxLength(2))
    },
    ({ asked: a, rows, register, rowTwin, dropAsked, twinsAt, nextDoor }) =>
      Effect.gen(function*() {
        const asked = pick(a)
        const twin = rowTwin ? Arr.take(twinsOf(asked), 1) : []
        // Never two rows with the same letter and addition: whether the first of them may win is still open.
        const listedRows = Arr.dedupeWith([...Arr.map(rows, pick), ...twin], sameUnit)
        const kept = dropAsked ? Arr.filter(listedRows, (r) => !sameUnit(r, asked)) : listedRows
        const listed = [asked, ...Arr.map(register, pick), ...(twinsAt === "here" ? twinsOf(asked) : [])]
        const elsewhere = [...Arr.map(nextDoor, pick), ...(twinsAt === "nextDoor" ? twinsOf(asked) : [])]
        assert.strictEqual(yield* resolve(kept, listed, asked, elsewhere), expected(kept, listed, asked))
      }),
    // A Calendar over the fake tenant a run.
    { arbitrary: { runs: RUNS } }
  )
})
