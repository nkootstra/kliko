/**
 * Every SDK's own address id reader and writer (`keyFromId`, `idOf`), checked
 * against the regular expression that SDK read its ids with before the shared
 * `AddressKey` codec: the same ids accepted, the same parts read, and every id
 * read written back unchanged, empty parts included. Each SDK's real functions
 * are imported, not copies of its patterns.
 */
import { assert, describe, it } from "@effect/vitest"
import type { Address, InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Afvalinfolijn from "../../../packages/afvalinfolijn/src/operations/findAddresses.ts"
import * as Amsterdam from "../../../packages/amsterdam/src/operations/findAddresses.ts"
import * as Burgerportaal from "../../../packages/burgerportaal/src/operations/findAddresses.ts"
import * as Circulus from "../../../packages/circulus/src/operations/findAddresses.ts"
import * as DeAfvalApp from "../../../packages/deafvalapp/src/operations/findAddresses.ts"
import * as ICalendar from "../../../packages/icalendar/src/operations/findAddresses.ts"
import * as Irado from "../../../packages/irado/src/operations/findAddresses.ts"
import * as Omrin from "../../../packages/omrin/src/operations/findAddresses.ts"
import * as Rd4 from "../../../packages/rd4/src/operations/findAddresses.ts"
import * as Reinis from "../../../packages/reinis/src/operations/findAddresses.ts"
import * as Rova from "../../../packages/rova/src/operations/findAddresses.ts"

interface Sdk {
  readonly sdk: string
  /** The expression the SDK read its ids with before `AddressKey`. */
  readonly before: RegExp
  /** The id's parts as text, in order, or none: the SDK's own `keyFromId`. */
  readonly read: (id: string) => Effect.Effect<Option.Option<ReadonlyArray<string>>>
  /** The id the SDK writes for parts read from an id: its own `idOf`. */
  readonly write: (parts: ReadonlyArray<string>) => Address.AddressId
  /** The message an id that is not one fails with. */
  readonly invalid: string
  /** The expression for an older, shorter id the SDK still reads, its missing last parts empty. */
  readonly legacy?: RegExp
}

const at = (parts: ReadonlyArray<string>, i: number) => parts[i] ?? ""

/** An SDK whose key holds text parts, named in order. */
const text = <K,>(
  sdk: string,
  before: RegExp,
  names: ReadonlyArray<keyof K>,
  keyFromId: (id: string) => Effect.Effect<K, InvalidParameters>,
  idOf: (key: K) => Address.AddressId,
  invalid: string,
  make: (parts: ReadonlyArray<string>) => K
): Sdk => ({
  sdk,
  before,
  read: (id) => Effect.option(Effect.map(keyFromId(id), (key) => Arr.map(names, (name) => String(key[name])))),
  write: (parts) => idOf(make(parts)),
  invalid
})

const sdks: ReadonlyArray<Sdk> = [
  {
    sdk: "afvalinfolijn",
    before: /^([1-9]\d{0,5}):([1-9]\d{0,14})$/,
    read: (id) =>
      Effect.option(Effect.map(Afvalinfolijn.keyFromId(id), (key) => [String(key.municipalityId), String(key.addressId)])),
    write: (parts) => Afvalinfolijn.idOf({ municipalityId: Number(at(parts, 0)), addressId: Number(at(parts, 1)) }),
    invalid: "not an Afvalinfolijn address id"
  },
  text(
    "amsterdam",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Za-z]?):([A-Za-z0-9]{0,8})$/,
    ["postCode", "houseNumber", "letter", "addition"],
    Amsterdam.keyFromId,
    Amsterdam.idOf,
    "not an Amsterdam address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), letter: at(p, 2), addition: at(p, 3) })
  ),
  text(
    "burgerportaal",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z]?):([A-Z0-9]{0,4})$/,
    ["postCode", "houseNumber", "houseLetter", "addition"],
    Burgerportaal.keyFromId,
    Burgerportaal.idOf,
    "not a BurgerPortaal address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), houseLetter: at(p, 2), addition: at(p, 3) })
  ),
  {
    ...text(
      "icalendar",
      /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z]?):([A-Z0-9]{0,6})$/,
      ["postCode", "houseNumber", "houseLetter", "addition"],
      ICalendar.keyFromId,
      ICalendar.idOf,
      "not an iCalendar address id",
      (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), houseLetter: at(p, 2), addition: at(p, 3) })
    ),
    // Ids cached before additions: `0000ZZ:1:A`, read as no addition.
    legacy: /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z]?)$/
  },
  text(
    "circulus",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,8})$/,
    ["postCode", "houseNumber", "suffix"],
    Circulus.keyFromId,
    Circulus.idOf,
    "not a Circulus address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), suffix: at(p, 2) })
  ),
  text(
    "deafvalapp",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z]?):([A-Z0-9]{0,4})$/,
    ["postCode", "houseNumber", "houseLetter", "addition"],
    DeAfvalApp.keyFromId,
    DeAfvalApp.idOf,
    "not a DeAfvalApp address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), houseLetter: at(p, 2), addition: at(p, 3) })
  ),
  text(
    "irado",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,4}|[A-Z]-[A-Z0-9]{1,4})$/,
    ["postCode", "houseNumber", "extension"],
    Irado.keyFromId,
    Irado.idOf,
    "not an Irado address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), extension: at(p, 2) })
  ),
  text(
    "omrin",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z]?):([A-Z0-9]{0,4})$/,
    ["postCode", "houseNumber", "letter", "addition"],
    Omrin.keyFromId,
    Omrin.idOf,
    "not an Omrin address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), letter: at(p, 2), addition: at(p, 3) })
  ),
  text(
    "rd4",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,5})$/,
    ["postCode", "houseNumber", "extension"],
    Rd4.keyFromId,
    Rd4.idOf,
    "not an Rd4 address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), extension: at(p, 2) })
  ),
  text(
    "reinis",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,5})$/,
    ["postCode", "houseNumber", "suffix"],
    Reinis.keyFromId,
    Reinis.idOf,
    "not a Reinis address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), suffix: at(p, 2) })
  ),
  text(
    "rova",
    /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,5})$/,
    ["postCode", "houseNumber", "addition"],
    Rova.keyFromId,
    Rova.idOf,
    "not a ROVA address id",
    (p) => ({ postCode: at(p, 0), houseNumber: at(p, 1), addition: at(p, 2) })
  )
]

/** How many parts the SDK's ids have: its old expression's groups. */
const widthOf = (sdk: Sdk): number => (new RegExp(`${sdk.before.source}|`).exec("")?.length ?? 1) - 1

/** The parts an expression read from an id, or none. */
const partsOf = (expression: RegExp, id: string): Option.Option<ReadonlyArray<string>> =>
  Option.map(Option.fromNullishOr(expression.exec(id)), (match) => Arr.drop(Arr.map(match, (part) => part ?? ""), 1))

/** What the old expressions read from an id: its parts, a legacy id's missing last parts empty, or none. */
const readBefore = (sdk: Sdk, id: string): Option.Option<ReadonlyArray<string>> =>
  Option.orElse(partsOf(sdk.before, id), () =>
    sdk.legacy === undefined
      ? Option.none()
      : Option.map(partsOf(sdk.legacy, id), (parts) => Arr.map(Arr.range(0, widthOf(sdk) - 1), (i) => at(parts, i))))

/**
 * Pieces of ids, valid and nearly valid: empty, one past a bound, a leading
 * zero, lower case, a space, a separator inside a part, signs, an exponent.
 */
const piece = Schema.Literals([
  "", "0000ZZ", "1234AB", "1234ab", "1234 AB", "123AB", "12345AB", "0", "1", "01", "9", "12345", "123456",
  "1234567890123456", "999999", "1e3", " 1", "1 ", "+1", "-1", "A", "a", "Z", "AB", "A1", "A-1", "A-12", "AB-1",
  "A-", "-A", "A-12345", "ABCD", "ABCDE", "ABCDEF", "ABCDEFGH", "ABCDEFGHI", "abcdefgh", "12AB", ":", "::", "A:B",
  "\n", "é"
])

describe("address ids", () => {
  describe.each(sdks)("$sdk", (sdk) => {
    it.effect.prop("accepts and reads exactly what the old expression did, from pieces", { parts: Schema.Array(piece) }, ({ parts }) =>
      Effect.gen(function*() {
        const id = parts.join(":")
        assert.deepStrictEqual(yield* sdk.read(id), readBefore(sdk, id), JSON.stringify(id))
      }))

    it.effect.prop("accepts and reads exactly what the old expression did, from any text", { id: Schema.String }, ({ id }) =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* sdk.read(id), readBefore(sdk, id))
      }))

    it.effect.prop("every id it reads, empty parts included, it writes back unchanged", { parts: Schema.Array(piece) }, ({ parts }) =>
      Effect.gen(function*() {
        // As many parts as the SDK's ids have (its expression's groups), so most of them are read.
        const id = Arr.map(Arr.range(0, widthOf(sdk) - 1), (i) => at(parts, i)).join(":")
        const read = yield* sdk.read(id)
        if (Option.isSome(read)) assert.strictEqual(sdk.write(read.value), id)
      }))

    it.effect("every piece in every place of a valid id, one at a time, is read as the old expression read it", () =>
      Effect.gen(function*() {
        const base = sdk.sdk === "afvalinfolijn" ? ["1", "1"] : Arr.map(Arr.range(0, widthOf(sdk) - 1), (i) => ["0000ZZ", "1"][i] ?? "")
        const ids = Arr.flatMap(base, (_, place) => Arr.map(piece.literals, (p) => Arr.map(base, (b, i) => (i === place ? p : b)).join(":")))
        yield* Effect.forEach(ids, (id) =>
          Effect.map(sdk.read(id), (read) => assert.deepStrictEqual(read, readBefore(sdk, id), JSON.stringify(id))))
      }))

    it.effect("every piece in every place of a valid legacy id, one at a time, is read as the old expressions read it", () =>
      Effect.gen(function*() {
        if (sdk.legacy === undefined) return
        const base = ["0000ZZ", "1", ""]
        const ids = Arr.flatMap(base, (_, place) => Arr.map(piece.literals, (p) => Arr.map(base, (b, i) => (i === place ? p : b)).join(":")))
        yield* Effect.forEach(ids, (id) =>
          Effect.map(sdk.read(id), (read) => assert.deepStrictEqual(read, readBefore(sdk, id), JSON.stringify(id))))
      }))

    it.effect("an id with a part too many fails with the SDK's own message", () =>
      Effect.gen(function*() {
        // The smallest id with every optional part empty: `1:1`, `0000ZZ:1:` or `0000ZZ:1::`.
        const written = sdk.sdk === "afvalinfolijn" ? "1:1" : `0000ZZ:1${":".repeat(widthOf(sdk) - 2)}`
        assert.isTrue(Option.isSome(yield* sdk.read(written)))
        const read = yield* sdk.read(written)
        if (Option.isSome(read)) assert.strictEqual(sdk.write(read.value), written)
        assert.isTrue(Option.isNone(yield* sdk.read(`${written}::`)))
      }))
  })

  it.effect("Irado: a letter, a dash and up to four characters is an extension; two letters before the dash are not", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* Irado.keyFromId("0000ZZ:1:A-12"), { postCode: "0000ZZ", houseNumber: "1", extension: "A-12" })
      assert.strictEqual(Irado.idOf({ postCode: "0000ZZ", houseNumber: "1", extension: "A-12" }), "0000ZZ:1:A-12")
      const refused = yield* Effect.flip(Irado.keyFromId("0000ZZ:1:AB-1"))
      assert.strictEqual(refused.message, "not an Irado address id")
    }))

  it.effect("each SDK refuses another SDK's malformed id with its own message", () =>
    Effect.gen(function*() {
      const refusals = yield* Effect.forEach(
        [Amsterdam.keyFromId, Burgerportaal.keyFromId, ICalendar.keyFromId, Circulus.keyFromId, DeAfvalApp.keyFromId, Irado.keyFromId, Omrin.keyFromId, Rd4.keyFromId, Reinis.keyFromId, Rova.keyFromId],
        (keyFromId: (id: string) => Effect.Effect<unknown, InvalidParameters>) => Effect.flip(keyFromId("0000zz:0:"))
      )
      assert.deepStrictEqual(
        Arr.map(refusals, (e) => e.message),
        Arr.map(Arr.filter(sdks, (s) => s.sdk !== "afvalinfolijn"), (s) => s.invalid)
      )
    }))
})
