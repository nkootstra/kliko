/**
 * Two questions about one address at the same time, in the same Worker
 * (`operations/years.ts`, over `Upstream.keepAnswers`): a year still being
 * read is never joined, so each question asks for its own, and one stopping
 * (interrupted, or failed on its other year) never takes a year from the other.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { Rd4, Registry, Testing, toCollector } from "../src/index.ts"

const DEC_13 = Date.UTC(2026, 11, 13, 9)
const range = (from: string, to: string) => ({
  addressId: Address.AddressId.make("0000ZZ:1:"),
  from: PlainDate.PlainDate.make(from),
  to: PlainDate.PlainDate.make(to)
})

/** The in-memory Rd4, answering after a second; 2027 is refused with a 403 the first time when `refuse2027`. */
const slow = (refuse2027: boolean) =>
  Effect.gen(function*() {
    const requests = yield* Ref.make(0)
    const refused = yield* Ref.make(!refuse2027)
    const client = HttpClient.make((request, url) =>
      Effect.gen(function*() {
        yield* Ref.update(requests, (n) => n + 1)
        const refuse = url.searchParams.get("year") === "2027" && !(yield* Ref.getAndSet(refused, true))
        return refuse
          ? yield* Effect.delay(Effect.succeed(Testing.jsonResponse(request, 403, {})), "300 millis")
          : yield* Effect.delay(Testing.respond(Testing.defaultRd4)(request, url), "1 second")
      }))
    const layer = Rd4.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)))
    return { layer, requests: Ref.get(requests) }
  })

const collector = Effect.map(Effect.service(Rd4), (api) => toCollector(Registry.entries[0], api))

describe("two questions about one address at once", () => {
  it.effect("the second gets its days when the first is interrupted: a year in flight is never joined, so each asks", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const { layer, requests } = yield* slow(false)
      const second = yield* Effect.gen(function*() {
        const c = yield* collector
        const first = yield* Effect.forkDetach(c.schedules(range("2026-12-13", "2027-12-31")))
        yield* TestClock.adjust("100 millis")
        const second = yield* Effect.forkDetach(c.schedules(range("2026-12-13", "2027-12-31")))
        yield* TestClock.adjust("100 millis")
        yield* Fiber.interrupt(first)
        yield* TestClock.adjust("5 seconds")
        return yield* Fiber.await(second)
      }).pipe(Effect.provide(layer))
      assert.strictEqual(second._tag, "Success")
      // 2026 and 2027 for each: the second never waits on the first's requests.
      assert.strictEqual(yield* requests, 4)
    }))

  it.effect("the second gets its days when the first's other year fails", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const { layer } = yield* slow(true)
      const [first, second] = yield* Effect.gen(function*() {
        const c = yield* collector
        const first = yield* Effect.forkDetach(c.schedules(range("2026-12-13", "2027-12-31")))
        yield* TestClock.adjust("100 millis")
        const second = yield* Effect.forkDetach(c.schedules(range("2026-12-13", "2026-12-31")))
        yield* TestClock.adjust("5 seconds")
        return [yield* Fiber.await(first), yield* Fiber.await(second)] as const
      }).pipe(Effect.provide(layer))
      assert.strictEqual(first._tag, "Failure")
      assert.strictEqual(second._tag, "Success")
    }))
})
