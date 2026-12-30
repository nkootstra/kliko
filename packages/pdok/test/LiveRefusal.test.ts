/**
 * A collector's refusal in a live test (`LiveRefusal`): the first 403 or 429 stops the run, and names its status. So do
 * three lookups in a row that fail on `network` or `timeout`, which stop it as unreachable.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { LiveRefusal } from "../testing/index.ts"

/** A collector that answers the first `allowed` requests and refuses every later one with `status`; counts what it was asked. */
const limited = (allowed: number, status: 403 | 429) => {
  const asked = { count: 0 }
  const home = Effect.sync(() => (asked.count += 1) > allowed ? `failed:refused: lookup: HTTP ${status}` : "nextYear")
  return { asked, home }
}

describe("LiveRefusal", () => {
  it("reads a 403 or 429 from the collector or its oracle, never PDOK's register, and nothing else", () => {
    assert.isTrue(LiveRefusal.isRefusal("failed:refused: lookup: HTTP 403"))
    assert.isTrue(LiveRefusal.isRefusal("failed:rateLimited: calendar: HTTP 429"))
    assert.isTrue(LiveRefusal.isRefusal("failed:oracle HTTP 429"))
    assert.isTrue(LiveRefusal.isRefusal("failed:oracle form page HTTP 403"))
    assert.isFalse(LiveRefusal.isRefusal("failed:refused: lookup: HTTP 404"))
    assert.isFalse(LiveRefusal.isRefusal("failed:upstreamError: lookup: HTTP 500"))
    assert.isFalse(LiveRefusal.isRefusal("failed:oracle PDF HTTP 400"))
    assert.isFalse(LiveRefusal.isRefusal("failed:refused: lookup: HTTP 4031"))
    assert.isFalse(LiveRefusal.isRefusal("AddressNotFound"))
    assert.isFalse(LiveRefusal.isRefusal("failed:unavailable: address register: HTTP 429"), "PDOK's register is not the collector")
  })

  it.effect.each([403, 429] as const)("stops at the first %s: the refused home asked once, every later home stopped unasked, named by status", (status) =>
    Effect.gen(function*() {
      const collector = limited(3, status)
      const latch = LiveRefusal.makeLatch("Testcollector")
      const retried = yield* Effect.forEach(Arr.makeBy(8, () => 0), () => latch.ask(collector.home, "0 millis"))
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.deepStrictEqual(outcomes.slice(0, 3), ["nextYear", "nextYear", "nextYear"])
      assert.strictEqual(outcomes[3], `failed:refused: lookup: HTTP ${status}`)
      assert.deepStrictEqual(outcomes.slice(4), Arr.makeBy(4, () => LiveRefusal.stoppedAfter("Testcollector", status)))
      assert.strictEqual(collector.asked.count, 4, "nothing asked after the refusal, the refused home not again")
      assert.deepStrictEqual(CoreTesting.flakyOf(retried), [])
      assert.isTrue(latch.refused())
      // A stopped home is a failure: a run that stops fails.
      assert.isTrue(outcomes.slice(4).every((o) => o.startsWith("failed:")))
    }))

  it("names only the status that stopped it, so the summary reads it first", () => {
    assert.match(LiveRefusal.stoppedAfter("Irado", 403), /\bHTTP 403\b/)
    assert.notMatch(LiveRefusal.stoppedAfter("Irado", 403), /\bHTTP 429\b/)
    assert.match(LiveRefusal.stoppedAfter("Irado", 429), /\bHTTP 429\b/)
    assert.notMatch(LiveRefusal.stoppedAfter("Irado", 429), /\bHTTP 403\b/)
  })

  it.effect("lets every lookup through while the collector answers, a 500 retried and judged by its second answer", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      const answers = ["failed:upstreamError: lookup: HTTP 500", "nextYear"]
      const attempt = Effect.sync(() => answers.shift() ?? "nextYear")
      const retried = yield* latch.ask(attempt, "0 millis")
      assert.strictEqual(retried.outcome, "nextYear")
      assert.strictEqual(Option.getOrUndefined(retried.flaky), "flaky:upstreamError: lookup: HTTP 500")
      assert.isFalse(latch.refused())
    }))

  it.effect("a stopped home waits for nothing", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      yield* latch.guard(Effect.succeed("failed:refused: lookup: HTTP 403"))
      const fiber = yield* Effect.forkChild(latch.ask(Effect.succeed("nextYear"), "10 seconds"))
      yield* TestClock.adjust("0 millis")
      const done = fiber.pollUnsafe()
      assert.isDefined(done)
      assert.isTrue(done !== undefined && Exit.isSuccess(done))
    }))
})

/** A collector answering `answers` in turn, one per request (`"nextYear"` once they run out); counts what it was asked. */
const scripted = (answers: ReadonlyArray<string>) => {
  const asked = { count: 0 }
  const lookup = Effect.sync(() => answers[asked.count++] ?? "nextYear")
  return { asked, lookup }
}

const NETWORK = "failed:network: address: network"
const TIMEOUT = "failed:timeout: address: no response within 15 seconds"

/** `homes` homes asked in turn through `latch`, as a live test asks them. */
const askHomes = (latch: LiveRefusal.Latch, lookup: Effect.Effect<string>, homes: number) =>
  Effect.map(Effect.forEach(Arr.makeBy(homes, () => 0), () => latch.ask(lookup, "0 millis")), CoreTesting.outcomesOf)

describe("LiveRefusal: a collector that cannot be reached", () => {
  it("reads only the collector's own network and timeout failures, never PDOK's", () => {
    assert.strictEqual(LiveRefusal.unreachableOf(NETWORK), "network")
    assert.strictEqual(LiveRefusal.unreachableOf(TIMEOUT), "timeout")
    assert.isUndefined(LiveRefusal.unreachableOf("failed:upstreamError: lookup: HTTP 500"))
    assert.isUndefined(LiveRefusal.unreachableOf("failed:oracle page TransportError"))
    assert.isUndefined(LiveRefusal.unreachableOf("failed:network: address register: network"), "PDOK's register is not the collector")
    assert.isUndefined(LiveRefusal.unreachableOf("AddressNotFound"))
  })

  it.effect("stops after the third home in a row that fails on network: each asked twice, every later one stopped unasked", () =>
    Effect.gen(function*() {
      const collector = scripted(Arr.makeBy(20, () => NETWORK))
      const latch = LiveRefusal.makeLatch("Testcollector")
      const outcomes = yield* askHomes(latch, collector.lookup, 6)
      assert.deepStrictEqual(outcomes.slice(0, 3), [NETWORK, NETWORK, NETWORK])
      assert.deepStrictEqual(outcomes.slice(3), Arr.makeBy(3, () => LiveRefusal.unreachableAfter("Testcollector", "network")))
      assert.strictEqual(collector.asked.count, 6, "three homes, each with its second try; nothing after")
      assert.isTrue(latch.halted())
      assert.isFalse(latch.refused(), "unreachable is not a refusal")
      assert.isTrue(outcomes.every((o) => o.startsWith("failed:")), "a stopped run fails")
    }))

  it.effect("names a timeout as timeout", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      const outcomes = yield* askHomes(latch, scripted(Arr.makeBy(6, () => TIMEOUT)).lookup, 4)
      assert.strictEqual(outcomes[3], LiveRefusal.unreachableAfter("Testcollector", "timeout"))
    }))

  it.effect("any answer resets the count: two failed homes, then one that answers, never stop a run", () =>
    Effect.gen(function*() {
      // Per home its two tries; the third home answers "not found" and the sixth an HTTP 500, both answers.
      const answers = [NETWORK, NETWORK, TIMEOUT, TIMEOUT, "AddressNotFound", NETWORK, NETWORK, NETWORK, NETWORK, "failed:upstreamError: lookup: HTTP 500", "failed:upstreamError: lookup: HTTP 500", NETWORK, NETWORK, NETWORK, NETWORK]
      const collector = scripted(answers)
      const latch = LiveRefusal.makeLatch("Testcollector")
      const outcomes = yield* askHomes(latch, collector.lookup, 8)
      assert.isFalse(latch.halted())
      assert.strictEqual(collector.asked.count, answers.length, "every home asked, each failed one twice")
      assert.notInclude(outcomes, LiveRefusal.unreachableAfter("Testcollector", "network"))
    }))

  it.effect("a home judged by its second answer: a first try that failed and a second that answered resets the count", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      yield* askHomes(latch, scripted([NETWORK, NETWORK, NETWORK, NETWORK, NETWORK, "nextYear", NETWORK, NETWORK, NETWORK, NETWORK]).lookup, 5)
      assert.isFalse(latch.halted())
    }))

  it.effect("PDOK's failures neither count nor reset the count", () =>
    Effect.gen(function*() {
      const pdok = "failed:network: address register: network"
      const latch = LiveRefusal.makeLatch("Testcollector")
      const outcomes = yield* askHomes(latch, scripted([NETWORK, NETWORK, pdok, pdok, "failed:LocatorUnavailable", "failed:LocatorUnavailable", NETWORK, NETWORK]).lookup, 4)
      assert.isFalse(latch.halted(), "three of PDOK's failures after one of the collector's are not three in a row")
      const after = yield* askHomes(latch, scripted([NETWORK, NETWORK]).lookup, 2)
      assert.deepStrictEqual([...outcomes, ...after].slice(-1), [LiveRefusal.unreachableAfter("Testcollector", "network")])
    }))

  it.effect("neighbour and own-answer lookups count one each, and a stopped one asks nothing", () =>
    Effect.gen(function*() {
      const collector = scripted(Arr.makeBy(10, () => NETWORK))
      const latch = LiveRefusal.makeLatch("Testcollector")
      const outcomes = yield* Effect.forEach(Arr.makeBy(5, () => 0), () => latch.guard(collector.lookup))
      assert.strictEqual(collector.asked.count, 3)
      assert.deepStrictEqual(outcomes.slice(3), Arr.makeBy(2, () => LiveRefusal.unreachableAfter("Testcollector", "network")))
    }))

  it.effect("on a night the collector answers, every home is asked once, as before", () =>
    Effect.gen(function*() {
      const collector = scripted([])
      const latch = LiveRefusal.makeLatch("Testcollector")
      const outcomes = yield* askHomes(latch, collector.lookup, 6)
      assert.deepStrictEqual(outcomes, Arr.makeBy(6, () => "nextYear"))
      assert.strictEqual(collector.asked.count, 6)
      assert.isFalse(latch.halted())
    }))

  it.effect("a home stopped as unreachable waits for nothing", () =>
    Effect.gen(function*() {
      const latch = LiveRefusal.makeLatch("Testcollector")
      yield* Effect.forEach(Arr.makeBy(3, () => 0), () => latch.guard(Effect.succeed(NETWORK)))
      const fiber = yield* Effect.forkChild(latch.ask(Effect.succeed("nextYear"), "10 seconds"))
      yield* TestClock.adjust("0 millis")
      const done = fiber.pollUnsafe()
      assert.isTrue(done !== undefined && Exit.isSuccess(done) && done.value.outcome === LiveRefusal.unreachableAfter("Testcollector", "network"))
    }))
})

describe("LiveRefusal: one latch per host", () => {
  it.effect("a 403 at one host stops that host only; the others keep every lookup", () =>
    Effect.gen(function*() {
      const latches = LiveRefusal.makeLatches((host) => `Testcollector at ${host}`)
      const refusing = limited(0, 403)
      const answering = limited(Infinity, 403)
      const refused = yield* askHomes(latches("a.test"), refusing.home, 4)
      const other = yield* askHomes(latches("b.test"), answering.home, 4)
      assert.deepStrictEqual(refused, [
        "failed:refused: lookup: HTTP 403",
        ...Arr.makeBy(3, () => LiveRefusal.stoppedAfter("Testcollector at a.test", 403))
      ])
      assert.strictEqual(refusing.asked.count, 1)
      assert.deepStrictEqual(other, Arr.makeBy(4, () => "nextYear"))
      assert.strictEqual(answering.asked.count, 4)
      assert.strictEqual(latches("a.test"), latches("a.test"), "one latch per host, kept")
      assert.isFalse(latches("b.test").halted())
    }))

  it.effect("three unreachable lookups in a row stop that host only", () =>
    Effect.gen(function*() {
      const latches = LiveRefusal.makeLatches((host) => `Testcollector at ${host}`)
      const down = scripted(Arr.makeBy(20, () => NETWORK))
      const outcomes = yield* askHomes(latches("a.test"), down.lookup, 5)
      assert.deepStrictEqual(outcomes.slice(3), Arr.makeBy(2, () => LiveRefusal.unreachableAfter("Testcollector at a.test", "network")))
      assert.strictEqual(down.asked.count, 6, "three homes, each asked twice")
      assert.deepStrictEqual(yield* askHomes(latches("b.test"), Effect.succeed("nextYear"), 3), Arr.makeBy(3, () => "nextYear"))
    }))
})
