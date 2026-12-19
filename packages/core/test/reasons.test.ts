/** Failures core itself builds carry the reason their kind documents, transient as `transientOf` says. */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { Address, Collector, Testing, transientOf } from "../src/index.ts"

describe("reasons core builds", () => {
  it.effect("a withdrawn collector asked anyway is switched off, never an outage", () =>
    Effect.gen(function*() {
      const off = Collector.withdraw(yield* Testing.makeFake(), "switched off by the test")
      const error = yield* Effect.flip(off.findAddresses(yield* Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "switchedOff")
      assert.isTrue(error._tag === "CollectorUnavailable" && Option.contains(transientOf(error.reason), error.transient))
    }))

  it.effect("a fake that is down fails with the reason the test names, transient as that reason is", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      yield* fake.setDown(true, "unreadable")
      const error = yield* Effect.flip(fake.findAddresses(yield* Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
      assert.deepStrictEqual(error._tag === "CollectorUnavailable" ? [error.reason, error.transient] : [error._tag], ["unreadable", false])
      yield* fake.setDown(true)
      const outage = yield* Effect.flip(fake.findAddresses(yield* Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
      assert.deepStrictEqual(outage._tag === "CollectorUnavailable" ? [outage.reason, outage.transient] : [outage._tag], ["network", true])
    }))
})
