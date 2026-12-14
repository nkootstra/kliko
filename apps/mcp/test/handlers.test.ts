/** What the model reads when something goes wrong: one message per core error, no provider payloads. */
import { assert, describe, it } from "@effect/vitest"
import { AddressNotFound, AmbiguousAddress, CollectorUnavailable, InvalidParameters, LocatorUnavailable, NotCovered, Testing } from "@kliko/core"
import * as Effect from "effect/Effect"
import { toToolFailure } from "../src/Handlers.ts"

const coverage = { served: [Testing.testMunicipality], excluded: [] }
const explain = toToolFailure([
  { id: "twentemilieu", name: "Twente Milieu", coverage },
  { id: "elsewhere", name: "Elsewhere Afval", coverage }
])

describe("toToolFailure", () => {
  it.effect("names the collector that is down, and says to try again", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: true, detail: "fetchAddress: HTTP 503 for 0000ZZ" }))
      assert.deepStrictEqual(failure, {
        error: "Elsewhere Afval's calendar service is not answering right now.",
        hint: "Try again in a few minutes."
      })
    }))

  it.effect("does not promise a retry helps when the failure is lasting", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: false, detail: "schedules: unreadable response" }))
      assert.deepStrictEqual(failure, {
        error: "Elsewhere Afval's calendar could not be read: its service answered in a way Kliko does not understand.",
        hint: "Point the user to the collector's own calendar; trying again will not help until Kliko is updated."
      })
      const register = explain(new LocatorUnavailable({ locator: "PDOK", transient: false, detail: "unreadable" }))
      assert.notInclude(register.hint ?? "", "few minutes")
    }))

  it.effect("counts a municipality two collectors serve on a dated switch once", () =>
    Effect.sync(() => {
      // Both fakes serve Testgemeente, as the old and new collector do around a switch.
      const failure = explain(new NotCovered({ postCode: "0003ZZ", municipality: "Nergenshuizen" }))
      assert.include(failure.hint ?? "", "Kliko covers 1 municipalities")
    }))

  it.effect("says which address was not found", () =>
    Effect.sync(() => {
      const failure = explain(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "9", houseLetter: "C" }))
      assert.strictEqual(failure.error, "No address found for 0000ZZ 9C.")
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
