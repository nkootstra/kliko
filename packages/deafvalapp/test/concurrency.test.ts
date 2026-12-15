/**
 * Two questions about one address at the same time, in the same Worker
 * (`operations/answers.ts`, over `Upstream.keepAnswers`): an answer still
 * being read is never joined, so each question asks, and the first one being
 * interrupted never takes the answer from the other.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { DeAfvalApp, Registry, Testing, toCollector } from "../src/index.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)
const query = {
  addressId: Address.AddressId.make("0000ZZ:1::"),
  from: PlainDate.PlainDate.make("2026-12-14"),
  to: PlainDate.PlainDate.make("2027-12-31")
}

describe("two questions about one address at once", () => {
  it.effect("the second gets its days when the first is interrupted: an answer in flight is never joined, so each asks", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const requests = yield* Ref.make(0)
      const client = HttpClient.make((request, url) =>
        Effect.andThen(Ref.update(requests, (n) => n + 1), Effect.delay(Testing.respond(Testing.defaultDeAfvalApp)(request, url), "1 second")))
      const layer = DeAfvalApp.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)), Layer.provide(Testing.fakeRegister()))
      const second = yield* Effect.gen(function*() {
        const c = toCollector(Registry.entries[0], yield* Effect.service(DeAfvalApp))
        const first = yield* Effect.forkDetach(c.schedules(query))
        yield* TestClock.adjust("100 millis")
        const second = yield* Effect.forkDetach(c.schedules(query))
        yield* TestClock.adjust("100 millis")
        yield* Fiber.interrupt(first)
        yield* TestClock.adjust("5 seconds")
        return yield* Fiber.await(second)
      }).pipe(Effect.provide(layer))
      assert.strictEqual(second._tag, "Success")
      // The second never waits on the first's request.
      assert.strictEqual(yield* Ref.get(requests), 2)
    }))
})

