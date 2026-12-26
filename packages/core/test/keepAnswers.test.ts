/**
 * `Upstream.keepAnswers`: an answer is asked once and kept for a moment, by
 * value of its key; a failure is never kept; the keeping is bounded in time
 * and size; and a request still in flight is never joined.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { Upstream } from "../src/index.ts"

class Key extends Data.Class<{ readonly postCode: string; readonly houseNumber: string; readonly extension: string }> {}

const bare = () => new Key({ postCode: "0000ZZ", houseNumber: "1", extension: "" })
const unit = () => new Key({ postCode: "0000ZZ", houseNumber: "1", extension: "A" })

/** A lookup that answers with the key's extension and counts what it was asked; `fails` keys fail once each. */
const counted = (options: { readonly delay?: Duration.Duration; readonly failFirst?: boolean } = {}) =>
  Effect.gen(function*() {
    const asked = yield* Ref.make<ReadonlyArray<string>>([])
    const failed = yield* Ref.make(!(options.failFirst ?? false))
    const lookup = (key: Key) =>
      Effect.gen(function*() {
        yield* Ref.update(asked, (all) => [...all, key.extension])
        if (options.delay !== undefined) yield* Effect.sleep(options.delay)
        if (!(yield* Ref.getAndSet(failed, true))) return yield* Effect.fail("down" as const)
        return `answer ${key.extension}`
      })
    return { lookup, asked: Ref.get(asked) }
  })

describe("Upstream.keepAnswers", () => {
  it.effect("asks once for a key and answers again from what it kept; an equal key is the same key", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted()
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      assert.strictEqual(yield* kept.get(bare()), "answer ")
      assert.strictEqual(yield* kept.get(bare()), "answer ")
      assert.deepStrictEqual(yield* asked, [""])
    }))

  it.effect("keeps what the SDK got another way: get then asks nothing", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted()
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      yield* kept.keep(bare(), "from the lookup")
      assert.strictEqual(yield* kept.get(bare()), "from the lookup")
      assert.deepStrictEqual(yield* asked, [])
    }))

  it.effect("never answers one key with another's answer", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted()
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      yield* kept.keep(bare(), "bare")
      assert.strictEqual(yield* kept.get(unit()), "answer A")
      assert.deepStrictEqual(yield* asked, ["A"])
    }))

  it.effect("forgets a key's answer on request, and only that key's: the next get asks again", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted()
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      yield* kept.keep(bare(), "bare")
      yield* kept.keep(unit(), "unit")
      yield* kept.forget(bare())
      assert.strictEqual(yield* kept.get(bare()), "answer ")
      assert.strictEqual(yield* kept.get(unit()), "unit")
      assert.deepStrictEqual(yield* asked, [""])
    }))

  it.effect("never keeps a failure: the next get asks again", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted({ failFirst: true })
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      assert.strictEqual(yield* Effect.flip(kept.get(bare())), "down")
      assert.strictEqual(yield* kept.get(bare()), "answer ")
      assert.deepStrictEqual(yield* asked, ["", ""])
    }))

  it.effect("keeps an answer for 30 seconds by default, then asks again", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted()
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      yield* kept.get(bare())
      yield* TestClock.adjust("29 seconds")
      yield* kept.get(bare())
      assert.strictEqual((yield* asked).length, 1)
      yield* TestClock.adjust("2 seconds")
      yield* kept.get(bare())
      assert.strictEqual((yield* asked).length, 2)
    }))

  it.effect("keeps at most `capacity` answers, dropping the least recently used", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted()
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 1 })
      yield* kept.get(bare())
      yield* kept.get(unit())
      yield* kept.get(bare())
      assert.deepStrictEqual(yield* asked, ["", "A", ""])
    }))

  it.effect("never joins a request in flight: two callers at once each ask, and one stopping never touches the other", () =>
    Effect.gen(function*() {
      const { lookup, asked } = yield* counted({ delay: Duration.seconds(1) })
      const kept = yield* Upstream.keepAnswers(lookup, { capacity: 8 })
      const first = yield* Effect.forkDetach(kept.get(bare()))
      yield* TestClock.adjust("100 millis")
      const second = yield* Effect.forkDetach(kept.get(bare()))
      yield* TestClock.adjust("100 millis")
      yield* Fiber.interrupt(first)
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual(yield* Fiber.join(second), "answer ")
      assert.deepStrictEqual(yield* asked, ["", ""])
      // The second's finished answer is kept: the next caller reads it.
      assert.strictEqual(yield* kept.get(bare()), "answer ")
      assert.strictEqual((yield* asked).length, 2)
    }))
})
