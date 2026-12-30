/**
 * Laws that must hold for every input: Omrin's lookup answer is taken only for
 * exactly the unit asked, its letter and addition however Omrin writes them,
 * and the bare number never stands in for a unit.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { identify, type Key } from "../src/operations/findAddresses.ts"
import type { Session } from "../src/operations/session.ts"

/** A session whose lookup answers the number and postcode asked with `written` as the suffix; nothing else is asked. */
const answering = (written: string): Session => ({
  lookup: (postCode, houseNumber) =>
    Effect.succeedSome({ street: "Teststraat", houseNr: Number(houseNumber), houseNrAddition: written, zipcode: postCode, city: "TESTDORP" }),
  form: Effect.die("identify never asks for the form"),
  submit: () => Effect.die("identify never sends the form"),
  result: Effect.die("identify never asks for the result")
})

/** Letters and additions that spell alike in more than one way (`A` + `1` and `A1`), so the generator meets the hard cases by construction. */
const letter = Schema.Literals(["", "A", "B"])
const addition = Schema.Literals(["", "1", "A", "A1", "12"])

/**
 * How Omrin writes a suffix: blank (the bare number, sometimes as spaces),
 * joined, apart in four places, lower case, with a hyphen, or anything else
 * Omrin might send.
 */
const shape = Schema.Literals(["blank", "spaces", "joined", "apart", "lower", "hyphen", "free"])

const spell = (form: typeof shape.Type, l: string, a: string, free: string): string => {
  switch (form) {
    case "blank":
      return ""
    case "spaces":
      return "    "
    case "joined":
      return `${l}${a}`
    case "apart":
      return l === "" || a === "" ? `${l}${a}` : `${l}${" ".repeat(Math.max(1, 4 - a.length))}${a}`
    case "lower":
      return `${l}${a}`.toLowerCase()
    case "hyphen":
      return l === "" || a === "" ? `${l}${a}` : `${l}-${a}`
    case "free":
      return free
  }
}

/** The other unit the alphabet spells with the same characters (letter A and addition 1, addition A1), if any. */
const twinOf = (u: { readonly letter: string; readonly addition: string }) =>
  Option.fromUndefinedOr(
    letter.literals.flatMap((l) => addition.literals.map((a) => ({ letter: l, addition: a }))).find((t) =>
      `${t.letter}${t.addition}` === `${u.letter}${u.addition}` && (t.letter !== u.letter || t.addition !== u.addition)
    )
  )

/** The oracle, written apart from `Wire.sameSuffix`: the suffix without blanks or hyphens, in capitals. */
const compact = (written: string) => written.replace(/[ -]/g, "").toUpperCase()

describe("exact units", () => {
  it.effect.prop(
    "the lookup's answer is the unit only when its suffix reads exactly the letter and addition asked; the bare number never stands in",
    {
      asked: Schema.Struct({ letter, addition }),
      written: Schema.Struct({ letter, addition, free: Schema.String.check(Schema.isPattern(/^[ A-Z0-9-]{0,6}$/)) }),
      // Omrin writes the unit asked, one that shares its letter or its addition, the same characters split the other
      // way (letter A and addition 1 for addition A1, and back), or another from the same few.
      near: Schema.Literals(["asked", "letter", "addition", "twin", "other"])
    },
    ({ asked, written, near }) =>
      Effect.gen(function*() {
        const key: Key = { postCode: "0000ZZ", houseNumber: "1", letter: asked.letter, addition: asked.addition }
        const unit = near === "asked"
          ? asked
          : near === "letter"
          ? { letter: asked.letter, addition: written.addition }
          : near === "addition"
          ? { letter: written.letter, addition: asked.addition }
          : near === "twin"
          ? Option.getOrElse(twinOf(asked), () => asked)
          : written
        const same = unit.letter === asked.letter && unit.addition === asked.addition
        const wanted = `${asked.letter}${asked.addition}`
        // Every way Omrin writes the unit, so a suffix written apart meets a unit that shares one field in every run that has one.
        for (const form of shape.literals) {
          const text = spell(form, unit.letter, unit.addition, written.free)
          const exit = yield* Effect.exit(identify(answering(text), key))
          const found = Exit.isSuccess(exit) && Option.isSome(exit.value)
          // Found implies the suffix reads exactly the unit asked.
          if (found) assert.strictEqual(compact(text), wanted, `found under ${JSON.stringify(text)}`)
          // A letter and an addition written apart are those two: never the same characters split the other way.
          if (found && form === "apart" && unit.letter !== "" && unit.addition !== "") {
            assert.isTrue(same, `found under ${JSON.stringify(text)}, another unit`)
          }
          // A blank suffix is the bare number: never a unit with a letter or addition.
          if (text.trim() === "" && wanted !== "") assert.isFalse(found, `the bare number answered ${wanted}`)
          // Omrin's own forms of exactly the unit asked are found: joined, lower case, or apart when there are both.
          const ownForm = form === "joined" || form === "lower" || form === "apart"
          if (same && ownForm) assert.isTrue(found, `not found under ${JSON.stringify(text)}`)
        }
      })
  )
})
