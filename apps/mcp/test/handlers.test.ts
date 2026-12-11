/** What the model reads when something goes wrong: one message per core error, no provider payloads. */
import { assert, describe, it } from "@effect/vitest"
import { AddressNotFound, AmbiguousAddress, CollectorUnavailable, InvalidParameters } from "@kliko/core"
import * as Effect from "effect/Effect"
import { toToolFailure } from "../src/Handlers.ts"

const explain = toToolFailure([{ name: "Twente Milieu" }, { name: "Elsewhere Afval" }])

describe("toToolFailure", () => {
  it.effect("names the collector that is down, and says to try again", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: true, detail: "fetchAddress: HTTP 503 for 0000ZZ" }))
      assert.deepStrictEqual(failure, {
        error: "Elsewhere Afval's calendar service is not answering right now.",
        hint: "Try again in a few minutes."
      })
    }))

  it.effect("lists every supported collector when no one knows the address", () =>
    Effect.sync(() => {
      const failure = explain(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "9", houseLetter: "C" }))
      assert.strictEqual(failure.error, "No supported waste collector has an address for 0000ZZ 9C.")
      assert.include(failure.hint ?? "", "Twente Milieu, Elsewhere Afval")
    }))

  it.effect("lists the candidates of an ambiguous address", () =>
    Effect.sync(() => {
      const failure = explain(new AmbiguousAddress({ postCode: "0000ZZ", houseNumber: "2", candidates: ["2A-1", "2A-2"] }))
      assert.strictEqual(failure.error, "Several addresses match: 2A-1, 2A-2.")
    }))

  it.effect("passes input problems through with a hint", () =>
    Effect.sync(() => {
      const failure = explain(new InvalidParameters({ message: "postCode must look like 1234AB" }))
      assert.strictEqual(failure.error, "postCode must look like 1234AB")
      assert.isDefined(failure.hint)
    }))

  it.effect("never repeats the collector's detail, which may hold an address", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Twente Milieu", transient: false, detail: "rejected 0000ZZ 1" }))
      assert.notInclude(JSON.stringify(failure), "0000ZZ")
    }))
})
