/**
 * The refusal latch (`refusal.ts`): after 21south's first HTTP 403 or 429 the live test asks nothing more. Counted
 * against an in-memory 21south that refuses every request from the tenth on, as a rate limit does, and against the real
 * SDK over a scripted 21south (`helpers.ts`) that answers 403 or 429.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { readFileSync } from "node:fs"
import * as Exit from "effect/Exit"
import { TestClock } from "effect/testing"
import { Burgerportaal, Registry, Retry, type Testing, toCollector } from "../src/index.ts"
import { judgedHomes, nightWithinBound, perCollector } from "./apiOnly.ts"
import { type Reply, scripted, type Seen } from "./helpers.ts"
import { askEach, diagnosticRefusal, diagnosticRefused, isRefusal, makeLatch, stoppedAfter } from "./refusal.ts"

const STOPPED_429 = stoppedAfter(429)
const STOPPED_403 = stoppedAfter(403)
import { refusedDefect } from "./rows.ts"

/** A 21south that answers the first `allowed` requests and refuses every later one with 429; counts what it was asked. */
const limited = (allowed: number) => {
  const asked = { count: 0 }
  /** One home: up to `requests` requests, stopping at the first refused one; its outcome in the live test's words. */
  const home = (requests: number): Effect.Effect<string> =>
    Effect.sync(() => {
      for (let i = 0; i < requests; i++) {
        asked.count += 1
        if (asked.count > allowed) return "failed:address: HTTP 429"
      }
      return "nextYear"
    })
  return { asked, home }
}

describe("the refusal latch", () => {
  it("reads a 403 or 429 from the data API, the portal and a neighbour's verdict, never PDOK's, and nothing else", () => {
    assert.isTrue(isRefusal("failed:address: HTTP 429"))
    assert.isTrue(isRefusal("failed:oracle portal HTTP 429 at search"))
    assert.isTrue(isRefusal("CollectorUnavailable (address: HTTP 429)"))
    assert.isTrue(isRefusal("failed:refused: address: HTTP 403"))
    assert.isTrue(isRefusal("failed:oracle portal HTTP 403 at search"))
    assert.isTrue(isRefusal("CollectorUnavailable (address: HTTP 403)"))
    assert.isFalse(isRefusal("failed:address: HTTP 500"))
    assert.isFalse(isRefusal("failed:address: HTTP 404"))
    assert.isFalse(isRefusal("failed:address: HTTP 4290"))
    assert.isFalse(isRefusal("failed:address: HTTP 4031"))
    assert.isFalse(isRefusal("nextYear"))
    assert.isFalse(isRefusal("refused"), "a neighbour the API does not answer for is the verdict wanted, not a refusal")
    assert.isFalse(isRefusal("failed:address register: HTTP 429"), "PDOK's register refusing is not 21south's")
    assert.isFalse(isRefusal("failed:address register: HTTP 403"), "PDOK's register refusing is not 21south's")
  })

  it.effect("20 homes of 3 requests, refused from the tenth request: 43 requests without the latch, 10 with it", () =>
    Effect.gen(function*() {
      // Before: the refused home is asked again, and every later home twice, all into the limit.
      const before = limited(9)
      const unlatched = CoreTesting.outcomesOf(yield* Effect.forEach(Arr.makeBy(20, () => 3), (n) => CoreTesting.retryFailedOnce(before.home(n), "0 millis")))
      assert.strictEqual(before.asked.count, 9 + 17 * 2)
      assert.strictEqual(unlatched.filter((o) => o.startsWith("failed:")).length, 17)

      // After: the first 429 stops the run. The refused home's second try and every later home make no request.
      const after = limited(9)
      const latch = makeLatch()
      const retried = yield* Effect.forEach(Arr.makeBy(20, () => 3), (n) => CoreTesting.retryFailedOnce(latch.guard(after.home(n)), "0 millis"))
      const latched = CoreTesting.outcomesOf(retried)
      // The refused home asked again answers its own 429, so it is no flaky lookup.
      assert.deepStrictEqual(CoreTesting.flakyOf(retried), [])
      assert.strictEqual(after.asked.count, 10)
      assert.isTrue(latch.refused())
      assert.deepStrictEqual(latched.slice(0, 3), ["nextYear", "nextYear", "nextYear"])
      // The refused home keeps its own 429 (asked once), so the run says which request was refused.
      assert.strictEqual(latched[3], "failed:address: HTTP 429")
      // Every later home fails as stopped: none passes, none is asked.
      assert.deepStrictEqual(latched.slice(4), Arr.makeBy(16, () => STOPPED_429))
    }))

  it("names the status that stopped the run, first, so the nightly summary counts a 429 night as 429 and a 403 night as 403", () => {
    assert.match(STOPPED_429, /\bHTTP 429\b/)
    assert.notMatch(STOPPED_429, /\bHTTP 403\b/)
    assert.match(STOPPED_403, /\bHTTP 403\b/)
    assert.notMatch(STOPPED_403, /\bHTTP 429\b/)
  })

  it.effect("lets every lookup through while 21south answers, a 500 included", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      const outcomes = yield* Effect.forEach(["nextYear", "failed:address: HTTP 500", "missedPlain"], (o) => latch.guard(Effect.succeed(o)))
      assert.deepStrictEqual(outcomes, ["nextYear", "failed:address: HTTP 500", "missedPlain"])
      assert.isFalse(latch.refused())
    }))
})

describe("the live test's wiring of the refusal latch", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("guards every home, neighbour and own-answer lookup, and the missed-units diagnostic", () => {
    // The homes go through the shared loop (`askEach`), which guards each one: proven below against the real SDK.
    assert.include(source, "yield* askEach(latch, sampled, attempt, PACE)")
    assert.strictEqual(source.split("latch.guard(collector.findAddresses(query).pipe(").length - 1, 2)
    assert.include(source, "latch.halted()\n            ? Effect.succeed(`${collector}: ${latch.stopped()}`)")
  })

  it("waits PACE after a lookup only while 21south answers (neighbours, own answers, the diagnostic; homes in askEach)", () => {
    // Halted, not only refused: once 21south cannot be reached nothing waits a pace either (`outage.test.ts`).
    assert.strictEqual(source.split("latch.halted() ? Effect.void : Effect.sleep(PACE)").length - 1, 3)
    assert.notInclude(source, "latch.refused()")
  })
})

describe("the diagnostic's own 429", () => {
  it.effect("sets the latch, so nothing after it is asked; any other defect stays a defect", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      const refused = yield* latch.guard(diagnosticRefusal(Effect.die(new Error(refusedDefect(429)))))
      assert.strictEqual(refused, diagnosticRefused(429))
      assert.isTrue(isRefusal(refused))
      assert.isTrue(latch.refused())
      assert.strictEqual(yield* latch.guard(diagnosticRefusal(Effect.succeed("asked"))), STOPPED_429)
      const other = yield* Effect.exit(diagnosticRefusal(Effect.die(new Error("something else"))))
      assert.isTrue(Exit.hasDies(other))
    }))

  it.effect("its own 403 sets the latch the same way", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      const refused = yield* latch.guard(diagnosticRefusal(Effect.die(new Error(refusedDefect(403)))))
      assert.strictEqual(refused, diagnosticRefused(403))
      assert.isTrue(latch.refused())
      assert.strictEqual(yield* latch.guard(diagnosticRefusal(Effect.succeed("asked"))), STOPPED_403)
    }))
})

describe("the night-wide bounds count judged homes only", () => {
  it("2 homes known to the data API only among 10 judged and 190 stopped is 2 of 10, and fails", () => {
    const tally = { tried: 200, failed: Arr.makeBy(190, () => STOPPED_429), flaky: [] }
    assert.strictEqual(judgedHomes(tally), 10)
    const [sum] = perCollector([{ collector: "rmn", tried: judgedHomes(tally), apiOnly: 2 }])
    assert.isFalse(sum !== undefined && nightWithinBound(sum))
    // Counted over everything tried, the same night would read 2 of 200 and pass.
    assert.isTrue(nightWithinBound({ collector: "rmn", tried: 200, apiOnly: 2 }))
  })

  it("counts a home that answered only on its second try: its second answer is its outcome", () => {
    assert.strictEqual(judgedHomes({ tried: 6, failed: [] }), 6)
    assert.strictEqual(judgedHomes({ tried: 6, failed: ["failed:address: timeout"] }), 5)
  })
})

describe("the live test's wiring of the night-wide bounds", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("sums judged homes for both bounds, and fails both when 21south refused or could not be reached", () => {
    assert.strictEqual(source.split("tried: judgedHomes(tally)").length - 1, 2)
    assert.strictEqual(source.split("assert.isFalse(latch.halted(), \"21south answered HTTP 403 or 429 tonight, or could not be reached: the night's homes are not all judged, so this bound cannot pass\")").length - 1, 2)
  })

  it("guards the missed-units diagnostic so its 403 or 429 sets the latch", () => {
    assert.include(source, "latch.guard(diagnosticRefusal(Effect.map(ask(entry.organisationId, unit)")
  })
})

/** BAR-Afvalbeheer's entry and a 21south that knows five of its homes, each with one 2027 day. */
const BAR = Registry.entries.find((e) => e.id === "bar-afvalbeheer")
const barFake = (organisationId: string): Testing.FakeBurgerportaal => ({
  [organisationId]: Arr.makeBy(5, (i) => ({
    postCode: "0000ZZ",
    houseNumber: i + 1,
    addition: "",
    municipalityId: "0489",
    pickups: [{ date: "2027-01-12", fraction: "GFT" }]
  }))
})

/** One home through the real SDK, in the live test's fixed words: dated, or `failed:<reason>: <detail>`. */
const sdkHome = (entry: Registry.Entry) => (n: number) =>
  Effect.gen(function*() {
    const collector = toCollector(entry, yield* Burgerportaal)
    const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: String(n) }))
    const [address] = yield* collector.findAddresses(query)
    const days = yield* collector.schedules({
      addressId: address.id,
      from: PlainDate.PlainDate.make("2027-01-01"),
      to: PlainDate.PlainDate.make("2027-12-31")
    })
    return days.length > 0 ? "nextYear" : "emptyOnBoth"
  }).pipe(
    Effect.catchTags({
      CollectorUnavailable: (e) => Effect.succeed(LiveOutcome.failed(e)),
      AddressNotFound: (e) => Effect.succeed(`failed:${e._tag}`),
      NotListed: (e) => Effect.succeed(`failed:${e._tag}`)
    })
  )

/** The live test's own loop (`askEach`) over `homes` homes, against the real SDK and a scripted 21south. */
const sdkRun = (address: ReadonlyArray<Reply>, policy: Retry.Policy, homes: number) =>
  Effect.gen(function*() {
    if (BAR === undefined) return yield* Effect.die(new Error("no BAR-Afvalbeheer entry"))
    const { layer, seen } = yield* scripted({ address }, { policy, fake: barFake(BAR.organisationId) })
    const latch = makeLatch()
    const retried = yield* askEach(latch, Arr.makeBy(homes, (i) => i + 1), sdkHome(BAR), "0 millis").pipe(Effect.provide(layer))
    const all: ReadonlyArray<Seen> = yield* seen
    return { retried, latch, address: all.filter((s) => s.kind === "address").length }
  })

const FORBIDDEN: Reply = { text: "Forbidden", status: 403 }

describe("the live test's loop, against the real SDK", () => {
  it.effect("stops at the first 403: the refused home is asked once, every later home is stopped without a request", () =>
    Effect.gen(function*() {
      const { retried, latch, address } = yield* sdkRun([{ fake: true }, { fake: true }, FORBIDDEN], Retry.defaultPolicy, 4)
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.deepStrictEqual(outcomes.slice(0, 1), ["nextYear"])
      assert.strictEqual(outcomes[1], "failed:refused: address: HTTP 403")
      assert.deepStrictEqual(outcomes.slice(2), [STOPPED_403, STOPPED_403])
      assert.isTrue(latch.refused())
      assert.deepStrictEqual(CoreTesting.flakyOf(retried), [], "a refused home is not flaky")
      // Home 1: its lookup and the calendar's own lookup; home 2: its one refused lookup, never retried (403 is not
      // transient); nothing after it.
      assert.strictEqual(address, 3)
    }))

  it.effect("stops at the first 429 the same way", () =>
    Effect.gen(function*() {
      const { retried, address } = yield* sdkRun([{ text: "Too Many Requests", status: 429 }], Retry.noRetries, 3)
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.isTrue(isRefusal(outcomes[0] ?? ""), outcomes[0])
      assert.deepStrictEqual(outcomes.slice(1), [STOPPED_429, STOPPED_429])
      assert.strictEqual(address, 1)
    }))

  it.effect("asks a home that failed with a 500 once more and judges it by that answer", () =>
    Effect.gen(function*() {
      const { retried, latch } = yield* sdkRun([{ text: "Internal Server Error", status: 500 }], Retry.noRetries, 2)
      assert.deepStrictEqual(CoreTesting.outcomesOf(retried), ["nextYear", "nextYear"])
      assert.strictEqual(CoreTesting.flakyOf(retried).length, 1)
      assert.isFalse(latch.refused())
    }))

  it.effect("waits the pace after each home while 21south answers, and asks nothing after a refusal", () =>
    Effect.gen(function*() {
      const asked: Array<number> = []
      const latch = makeLatch()
      const attempt = (n: number) => Effect.sync(() => (asked.push(n), n === 2 ? "failed:refused: address: HTTP 403" : "nextYear"))
      const fiber = yield* Effect.forkChild(askEach(latch, [1, 2, 3], attempt, "3 seconds"))
      yield* TestClock.adjust("2999 millis")
      assert.deepStrictEqual(asked, [1], "the second home waits the full pace")
      yield* TestClock.adjust("1 millis")
      assert.deepStrictEqual(asked, [1, 2])
      // The refused home's second try answers its own 403 after one more pace, without a request; home 3 is stopped
      // at once, with no second try and no wait, so the loop ends 6 seconds in.
      yield* TestClock.adjust("3 seconds")
      const done = Option.getOrUndefined(Option.flatMap(Option.fromNullishOr(fiber.pollUnsafe()), Exit.getSuccess))
      assert.isDefined(done, "the loop has ended: no pace is waited for a stopped home")
      assert.deepStrictEqual(asked, [1, 2], "after the 403 nothing is asked")
      assert.deepStrictEqual(CoreTesting.outcomesOf(done ?? []).slice(2), [STOPPED_403])
    }))
})
