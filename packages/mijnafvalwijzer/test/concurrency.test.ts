/**
 * Two lookups of one address at the same time, in the same Worker (the page
 * cache in `Client.ts`, over `Upstream.keepAnswers`): a page still being read
 * is never joined, so each lookup asks, and the first one being interrupted
 * never takes the page from the other. A finished page is reused.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { MijnAfvalwijzer, Registry, Testing } from "../src/index.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)
const cure = Arr.headNonEmpty(Registry.entries)

describe("two lookups of one address at once", () => {
  it.effect("the second gets its address when the first is interrupted: a page in flight is never joined, so each asks", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const requests = yield* Ref.make(0)
      const client = HttpClient.make((request, url) =>
        Effect.andThen(Ref.update(requests, (n) => n + 1), Effect.delay(Testing.respond(Testing.defaultSite)(request, url), "1 second")))
      const layer = MijnAfvalwijzer.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(CoreTesting.layerRegister({}))
      )
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const { second, third } = yield* Effect.gen(function*() {
        const api = (yield* MijnAfvalwijzer).forEntry(cure)
        const first = yield* Effect.forkDetach(api.findAddresses(query))
        yield* TestClock.adjust("100 millis")
        const second = yield* Effect.forkDetach(api.findAddresses(query))
        yield* TestClock.adjust("100 millis")
        yield* Fiber.interrupt(first)
        yield* TestClock.adjust("5 seconds")
        const secondExit = yield* Fiber.await(second)
        // Within the page's reuse window, a finished page is read from memory.
        const third = yield* Effect.exit(api.findAddresses(query))
        return { second: secondExit, third }
      }).pipe(Effect.provide(layer))
      assert.strictEqual(second._tag, "Success")
      assert.strictEqual(third._tag, "Success")
      // The second never waits on the first's request, and the third asks nothing.
      assert.strictEqual(yield* Ref.get(requests), 2)
    }))
})
