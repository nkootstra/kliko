/**
 * InFlight: concurrent callers of one key share one load, and nothing is kept
 * once it settles. Every load here is held on a latch, so all callers are
 * provably in flight together; waiters look on TestClock's time.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { CollectorUnavailable, InFlight } from "../src/index.ts"

const down = new CollectorUnavailable({ collector: "Fake Collector", transient: true, reason: "network", detail: "switched off by the test" })
const late = new CollectorUnavailable({ collector: "Fake Collector", transient: true, reason: "waitedTooLong", detail: "waited too long" })
/** What every caller here brings: `late` at the deadline. */
const opts = { expired: () => late }

/** A load held until `open`, counting how often it started. */
const gated = <A>(value: Effect.Effect<A, CollectorUnavailable>) =>
  Effect.gen(function*() {
    const latch = yield* Deferred.make<void>()
    const starts = yield* Ref.make(0)
    const load = Effect.andThen(Effect.andThen(Ref.update(starts, (n) => n + 1), Deferred.await(latch)), value)
    return { load, starts: Ref.get(starts), open: Deferred.succeed(latch, undefined) }
  })

/**
 * A 30-second deadline, with waiters looking once a second: the deadline is its own timer, so the outcome is the
 * same as at the default 10 ms, but moving the clock 30 seconds wakes a waiter 30 times instead of 3,000 (each a
 * real turn of the scheduler, slow on a busy machine).
 */
const deadline30 = { deadline: Duration.seconds(30), pollEvery: Duration.seconds(1) }

/** Lets every forked caller run until it blocks (on the latch, or a waiter's timer). */
const settle = Effect.repeat(Effect.yieldNow, { times: 50 })

/** Forks `n` callers of `run`, all in flight before anything settles. */
const callers = <A, E>(n: number, run: Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    const fibers = yield* Effect.forEach(Array.from({ length: n }), () => Effect.forkChild(run))
    yield* settle
    return fibers
  })

describe("InFlight", () => {
  it.effect("a caller arriving mid-load joins it (1 ms and 45 ms into a 50 ms fetch); a caller after it settles fetches anew", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      // A fetch that takes 50 ms of TestClock's time, answering with how many fetches began before it.
      const starts = yield* Ref.make(0)
      const load = Effect.flatMap(Ref.getAndUpdate(starts, (n) => n + 1), (n) => Effect.as(Effect.sleep("50 millis"), n))
      const ask = shared.take("k", load, opts)
      const [leader] = yield* callers(1, ask)
      yield* TestClock.adjust("1 millis")
      const [early] = yield* callers(1, ask)
      yield* TestClock.adjust("44 millis")
      const [late] = yield* callers(1, ask)
      // Both are in while the entry is still held: one fetch so far.
      assert.strictEqual(yield* shared.size, 1)
      assert.strictEqual(yield* Ref.get(starts), 1)
      yield* TestClock.adjust("20 millis")
      assert.deepStrictEqual(yield* Effect.forEach([leader!, early!, late!], Fiber.join), [
        { value: 0, shared: false },
        { value: 0, shared: true },
        { value: 0, shared: true }
      ])
      assert.strictEqual(yield* shared.size, 0)
      // Settled and released: the next caller is a new leader with a fetch of its own.
      const [after] = yield* callers(1, ask)
      yield* TestClock.adjust("50 millis")
      assert.deepStrictEqual(yield* Fiber.join(after!), { value: 1, shared: false })
      assert.strictEqual(yield* Ref.get(starts), 2)
    }))

  it.effect("concurrent callers of one key share one load, and nothing is kept after it", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const gate = yield* gated(Effect.succeed(42))
      const fibers = yield* callers(10, shared.run("k", gate.load, opts))
      assert.strictEqual(yield* shared.size, 1)
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach(fibers, Fiber.join), Array.from({ length: 10 }, () => 42))
      assert.strictEqual(yield* gate.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
      // Settled: the next caller loads again.
      assert.strictEqual(yield* shared.run("k", Effect.andThen(gate.load, Effect.succeed(7)), opts), 7)
      assert.strictEqual(yield* gate.starts, 2)
    }))

  it.effect("a failure reaches every caller, and is not remembered", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const gate = yield* gated<number>(Effect.fail(down))
      const fibers = yield* callers(5, shared.run("k", gate.load, opts))
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      const exits = yield* Effect.forEach(fibers, Fiber.await)
      assert.isTrue(exits.every((exit) => Exit.isFailure(exit) && Exit.findErrorOption(exit)._tag === "Some"))
      assert.strictEqual(yield* gate.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
      assert.strictEqual(yield* shared.run("k", Effect.succeed(1), opts), 1)
    }))

  it.effect("different keys never share: a unit's load is its own", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<string, CollectorUnavailable>()
      const a = yield* gated(Effect.succeed("2A"))
      const b = yield* gated(Effect.succeed("2B"))
      const fibers = yield* Effect.all([
        callers(3, shared.run("fake:address:0000ZZ:2:A:", a.load, opts)),
        callers(3, shared.run("fake:address:0000ZZ:2:B:", b.load, opts))
      ])
      assert.strictEqual(yield* shared.size, 2)
      yield* Effect.all([a.open, b.open])
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach(fibers[0], Fiber.join), ["2A", "2A", "2A"])
      assert.deepStrictEqual(yield* Effect.forEach(fibers[1], Fiber.join), ["2B", "2B", "2B"])
      assert.deepStrictEqual([yield* a.starts, yield* b.starts], [1, 1])
    }))

  it.effect("the leader interrupted (its request aborted): the load goes on and the waiters are answered", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const gate = yield* gated(Effect.succeed(42))
      const [leader] = yield* callers(1, shared.run("k", gate.load, opts))
      const waiters = yield* callers(3, shared.run("k", gate.load, opts))
      yield* Fiber.interrupt(leader!)
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach(waiters, Fiber.join), [42, 42, 42])
      assert.strictEqual(yield* gate.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("the load itself interrupted: each caller loads on its own, never inherits the interruption", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const starts = yield* Ref.make(0)
      const load = Effect.andThen(
        Ref.getAndUpdate(starts, (n) => n + 1),
        (n) => n === 0 ? Effect.interrupt : Effect.succeed(n)
      )
      const fibers = yield* callers(3, shared.run("k", load, opts))
      yield* TestClock.adjust("10 millis")
      const values = yield* Effect.forEach(fibers, Fiber.join)
      assert.strictEqual(values.length, 3)
      assert.isTrue(values.every((v) => v > 0))
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("cancelling the detached fiber releases its key and wakes the leader and waiter", () =>
    Effect.gen(function*() {
      const detached = yield* Deferred.make<Fiber.Fiber<void>>()
      const shared = yield* InFlight.make<number, CollectorUnavailable>({
        detach: (load) => Effect.flatMap(Effect.forkDetach(load), (fiber) => Effect.asVoid(Deferred.succeed(detached, fiber)))
      })
      const starts = yield* Ref.make(0)
      const load = Effect.flatMap(Ref.getAndUpdate(starts, (n) => n + 1), (n) => n === 0 ? Effect.never : Effect.succeed(42))
      const fibers = yield* callers(2, shared.run("k", load, opts))
      yield* Fiber.interrupt(yield* Deferred.await(detached))
      assert.strictEqual(yield* shared.size, 0)
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach(fibers, Fiber.join), [42, 42])
    }))

  it.effect("a load that never settles: a waiter gives up at its deadline with its transient error, drops the entry, never loads again", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>(deadline30)
      const stuck = yield* gated(Effect.succeed(0))
      yield* callers(1, shared.run("k", stuck.load, opts))
      const [waiter] = yield* callers(1, shared.run("k", Effect.succeed(5), opts))
      yield* TestClock.adjust("29 seconds")
      assert.isUndefined(waiter!.pollUnsafe())
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Fiber.await(waiter!), Exit.fail(late))
      assert.strictEqual(yield* stuck.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("a leader interrupted while its load is being handed off still hands it off: no waiter waits out the deadline", () =>
    Effect.gen(function*() {
      // A hand-off that takes a moment, as the Worker's waitUntil does.
      const shared = yield* InFlight.make<number, CollectorUnavailable>({
        detach: (load) => Effect.andThen(Effect.sleep("5 millis"), Effect.asVoid(Effect.forkDetach(load)))
      })
      const gate = yield* gated(Effect.succeed(42))
      const [leader] = yield* callers(1, shared.run("k", gate.load, opts))
      const [waiter] = yield* callers(1, shared.run("k", Effect.succeed(-1), opts))
      yield* Effect.forkChild(Fiber.interrupt(leader!))
      yield* settle
      yield* gate.open
      yield* Effect.repeat(TestClock.adjust("5 millis"), { times: 4 })
      assert.strictEqual(yield* Fiber.join(waiter!), 42)
      assert.strictEqual(yield* gate.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("a waiter takes a shared value only when it is usable for it", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<{ readonly to: string }, CollectorUnavailable>()
      const gate = yield* gated(Effect.succeed({ to: "2027-06-30" }))
      const [leader] = yield* callers(1, shared.run("k", gate.load, opts))
      const [narrow] = yield* callers(1, shared.run("k", gate.load, { ...opts, usable: (w) => w.to >= "2027-03-01" }))
      const [wide] = yield* callers(1, shared.run("k", Effect.succeed({ to: "2028-01-31" }), { ...opts, usable: (w) => w.to >= "2027-12-31" }))
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach([leader!, narrow!, wide!], Fiber.join), [
        { to: "2027-06-30" },
        { to: "2027-06-30" },
        { to: "2028-01-31" }
      ])
      assert.strictEqual(yield* gate.starts, 1)
    }))

  it.effect("take says who fetched: the leader's answer is its own, each waiter's is shared", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const gate = yield* gated(Effect.succeed(3))
      const [leader] = yield* callers(1, shared.take("k", gate.load, opts))
      const waiters = yield* callers(2, shared.take("k", gate.load, opts))
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach([leader!, ...waiters], Fiber.join), [
        { value: 3, shared: false },
        { value: 3, shared: true },
        { value: 3, shared: true }
      ])
      assert.deepStrictEqual(yield* InFlight.none<number, CollectorUnavailable>().take("k", Effect.succeed(1), opts), { value: 1, shared: false })
    }))

  it.effect("switched off: every caller loads on its own", () =>
    Effect.gen(function*() {
      const shared = InFlight.none<number, CollectorUnavailable>()
      const gate = yield* gated(Effect.succeed(1))
      const fibers = yield* callers(4, shared.run("k", gate.load, opts))
      yield* gate.open
      yield* Effect.forEach(fibers, Fiber.join)
      assert.strictEqual(yield* gate.starts, 4)
    }))
})

describe("InFlight laws", () => {
  it.effect("identical concurrent callers share one load per key; different keys load once each, together", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const a = yield* gated(Effect.succeed(1))
      const b = yield* gated(Effect.succeed(2))
      const as = yield* callers(5, shared.run("a", a.load, opts))
      const bs = yield* callers(5, shared.run("b", b.load, opts))
      assert.strictEqual(yield* shared.size, 2)
      yield* a.open
      yield* b.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach([...as, ...bs], Fiber.join), [1, 1, 1, 1, 1, 2, 2, 2, 2, 2])
      assert.deepStrictEqual([yield* a.starts, yield* b.starts], [1, 1])
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("an outage in the shared load reaches every waiter as the same outage, never a second fetch", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const gate = yield* gated(Effect.fail(down))
      const fibers = yield* callers(4, shared.run("k", gate.load, opts))
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach(fibers, Fiber.await), Array.from({ length: 4 }, () => Exit.fail(down)))
      assert.strictEqual(yield* gate.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("one waiter interrupted (its request aborted): the others keep waiting and share the one load", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>()
      const gate = yield* gated(Effect.succeed(9))
      const [leader, gone, ...rest] = yield* callers(4, shared.run("k", gate.load, opts))
      yield* Fiber.interrupt(gone!)
      assert.strictEqual(yield* shared.size, 1)
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach([leader!, ...rest], Fiber.join), [9, 9, 9])
      assert.strictEqual(yield* gate.starts, 1)
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("the load runs through the leader's detach (the Worker's waitUntil) once, never in a waiter", () =>
    Effect.gen(function*() {
      const handed = yield* Ref.make(0)
      const shared = yield* InFlight.make<number, CollectorUnavailable>({
        detach: (load) => Effect.andThen(Ref.update(handed, (n) => n + 1), Effect.asVoid(Effect.forkDetach(load)))
      })
      const gate = yield* gated(Effect.succeed(4))
      const fibers = yield* callers(6, shared.run("k", gate.load, opts))
      yield* gate.open
      yield* TestClock.adjust("10 millis")
      assert.deepStrictEqual(yield* Effect.forEach(fibers, Fiber.join), Array.from({ length: 6 }, () => 4))
      assert.strictEqual(yield* Ref.get(handed), 1)
    }))

  it.effect("after a waiter expires, the next caller leads a fresh load, and the stale load settling late never drops it", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>(deadline30)
      const stuck = yield* gated(Effect.succeed(0))
      yield* callers(1, shared.run("k", stuck.load, opts))
      const [waiter] = yield* callers(1, shared.run("k", Effect.succeed(5), opts))
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* Fiber.await(waiter!), Exit.fail(late))
      const fresh = yield* gated(Effect.succeed(8))
      const [next] = yield* callers(1, shared.run("k", fresh.load, opts))
      assert.strictEqual(yield* fresh.starts, 1)
      yield* stuck.open
      yield* settle
      assert.strictEqual(yield* shared.size, 1)
      const [joiner] = yield* callers(1, shared.run("k", Effect.succeed(-1), opts))
      yield* fresh.open
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Effect.forEach([next!, joiner!], Fiber.join), [8, 8])
      assert.strictEqual(yield* shared.size, 0)
    }))

  it.effect("a caller one millisecond before the deadline joins the live load: one fetch, the leader's value for both", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>(deadline30)
      const gate = yield* gated(Effect.succeed(6))
      const [leader] = yield* callers(1, shared.run("k", gate.load, opts))
      yield* TestClock.adjust("29999 millis")
      const [joiner] = yield* callers(1, shared.run("k", Effect.succeed(-1), opts))
      assert.strictEqual(yield* shared.size, 1)
      yield* gate.open
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Effect.forEach([leader!, joiner!], Fiber.join), [6, 6])
      assert.strictEqual(yield* gate.starts, 1)
    }))

  it.effect("entries cannot pile up: loads that never settle, under keys nobody asks again, are dropped after the deadline", () =>
    Effect.gen(function*() {
      const shared = yield* InFlight.make<number, CollectorUnavailable>(deadline30)
      const stuck = yield* gated(Effect.succeed(0))
      yield* Effect.forEach(Array.from({ length: 50 }, (_, i) => `k${i}`), (key) => callers(1, shared.run(key, stuck.load, opts)))
      assert.strictEqual(yield* shared.size, 50)
      yield* TestClock.adjust("30 seconds")
      yield* callers(1, shared.run("other", Effect.never, opts))
      assert.strictEqual(yield* shared.size, 1)
    }))

  const between = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))
  // Gaps on either side of the deadline by construction, and any gap up to 40 s.
  const gap = Schema.Union([between(0, 40_000), Schema.Literals([0, 29_999, 30_000])])

  it.effect.prop(
    "for any schedule of loads that never settle, only keys asked within the last deadline hold an entry",
    {
      calls: Schema.Array(Schema.Struct({ key: between(0, 7), gap })).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
      // A last caller under a key of its own, a deadline or more after the rest: every earlier entry is past it.
      last: between(30_000, 40_000)
    },
    ({ calls, last }) =>
      Effect.gen(function*() {
        const shared = yield* InFlight.make<number, CollectorUnavailable>(deadline30)
        const stuck = yield* gated(Effect.succeed(0))
        const asked = yield* Ref.make<ReadonlyArray<{ readonly key: string; readonly at: number }>>([])
        const ask = (key: string, wait: number) =>
          Effect.gen(function*() {
            yield* TestClock.adjust(Duration.millis(wait))
            const now = yield* Clock.currentTimeMillis
            yield* callers(1, shared.run(key, stuck.load, opts))
            const recent = Arr.dedupe(Arr.map(Arr.filter(yield* Ref.updateAndGet(asked, Arr.append({ key, at: now })), (c) => now - c.at < 30_000), (c) => c.key))
            const size = yield* shared.size
            assert.isAtLeast(size, 1, "the caller just now is in flight")
            assert.isAtMost(size, recent.length, `${size} entries, ${recent.length} keys asked within the deadline`)
          })
        yield* Effect.forEach(calls, (call) => ask(`k${call.key}`, call.gap), { discard: true })
        yield* ask("last", last)
        assert.strictEqual(yield* shared.size, 1)
      }),
    { arbitrary: { runs: 40 } }
  )
})
