/**
 * `AddressKey`, the SDKs' address id codec, on three shapes of id (numbers,
 * optional parts, an alternation), each against the regular expression that
 * reads the same ids: the codec must accept exactly the ids it accepts, read
 * the same parts, and write every id it read back unchanged, empty parts
 * included. Every SDK's own codec is checked against its old expression in
 * `apps/mcp/test/addressIds.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { AddressKey } from "../src/index.ts"

interface Case {
  readonly sdk: string
  /** An expression that reads the same ids. */
  readonly before: RegExp
  readonly names: readonly [string, ...Array<string>]
  readonly patterns: Readonly<Record<string, RegExp>>
}

const POSTCODE = /\d{4}[A-Z]{2}/
const NUMBER = /[1-9]\d{0,4}/

const cases: ReadonlyArray<Case> = [
  {
    sdk: "two numbers",
    before: /^([1-9]\d{0,5}):([1-9]\d{0,14})$/,
    names: ["first", "second"],
    patterns: { first: /[1-9]\d{0,5}/, second: /[1-9]\d{0,14}/ }
  },
  {
    sdk: "four parts, two optional",
    before: /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Za-z]?):([A-Za-z0-9]{0,8})$/,
    names: ["postCode", "houseNumber", "letter", "addition"],
    patterns: { postCode: POSTCODE, houseNumber: NUMBER, letter: /[A-Za-z]?/, addition: /[A-Za-z0-9]{0,8}/ }
  },
  {
    sdk: "an alternation",
    before: /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Z0-9]{0,4}|[A-Z]-[A-Z0-9]{1,4})$/,
    names: ["postCode", "houseNumber", "extension"],
    patterns: { postCode: POSTCODE, houseNumber: NUMBER, extension: /[A-Z0-9]{0,4}|[A-Z]-[A-Z0-9]{1,4}/ }
  }
]

/** What the old expression read from an id: its parts, or none. */
const readBefore = (c: Case, id: string): Option.Option<ReadonlyArray<string>> =>
  Option.map(Option.fromNullishOr(c.before.exec(id)), (match) => Arr.map(c.names, (_, i) => match[i + 1] ?? ""))

const readNow = (codec: AddressKey.AddressKey<string>, c: Case, id: string): Option.Option<ReadonlyArray<string>> =>
  Option.map(codec.read(id), (key) => Arr.map(c.names, (name) => key[name] ?? ""))

/**
 * Pieces of ids, valid and nearly valid: empty, one past a bound, a leading
 * zero, lower case, a space, a separator inside a part, signs, an exponent.
 */
const piece = Schema.Literals([
  "", "0000ZZ", "1234AB", "1234ab", "1234 AB", "123AB", "12345AB", "0", "1", "01", "9", "12345", "123456",
  "1234567890123456", "999999", "1e3", " 1", "1 ", "+1", "-1", "A", "a", "Z", "AB", "A1", "A-1", "A-", "-A",
  "A-12345", "ABCD", "ABCDE", "ABCDEF", "ABCDEFGH", "ABCDEFGHI", "abcdefgh", "12AB", ":", "::", "A:B", "\n", "é"
])

describe("AddressKey", () => {
  describe.each(cases)("$sdk", (c) => {
    const codec = AddressKey.make(c.names, c.patterns, `not a ${c.sdk} address id`)

    it.effect.prop("accepts and reads exactly what the old expression did, from pieces", { parts: Schema.Array(piece) }, ({ parts }) =>
      Effect.sync(() => {
        const id = parts.join(":")
        assert.deepStrictEqual(readNow(codec, c, id), readBefore(c, id), JSON.stringify(id))
      }))

    it.effect.prop("accepts and reads exactly what the old expression did, from any text", { id: Schema.String }, ({ id }) =>
      Effect.sync(() => {
        assert.deepStrictEqual(readNow(codec, c, id), readBefore(c, id))
      }))

    it.effect.prop(
      "every id it reads, empty parts included, it writes back unchanged",
      { parts: Schema.Array(piece) },
      ({ parts }) =>
        Effect.gen(function*() {
          // Ids with the right number of parts, so most of them are read.
          const id = Arr.map(c.names, (_, i) => parts[i] ?? "").join(":")
          const key = codec.read(id)
          if (Option.isSome(key)) {
            assert.strictEqual(codec.encode(key.value), id)
            assert.deepStrictEqual(yield* codec.decode(codec.encode(key.value)), key.value)
          }
        })
    )

    it.effect("an id with every optional part empty round-trips, and anything else fails with the SDK's message", () =>
      Effect.gen(function*() {
        const first = Arr.map(c.names, (name) => (c.patterns[name]?.test("") ?? false) ? "" : name === "postCode" ? "0000ZZ" : "1")
        const id = first.join(":")
        assert.strictEqual(codec.encode(yield* codec.decode(id)), id)
        const error = yield* Effect.flip(codec.decode(`${id}:`))
        assert.strictEqual(error._tag, "InvalidParameters")
        assert.strictEqual(error.message, `not a ${c.sdk} address id`)
      }))
  })
})
