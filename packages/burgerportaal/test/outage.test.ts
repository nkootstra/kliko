/**
 * The live test's stop when 21south cannot be reached (`refusal.ts`): after three lookups in a row that fail on
 * `network` or `timeout`, nothing more is asked. Two hosts are involved, Google's sign-in and 21south's data API, and
 * the SDK holds a failed sign-in for a minute (`operations/token.ts`, `COOLDOWN`), replaying it without a request: those
 * replays neither count nor reset, so one failed sign-in is one unreachable lookup and a sign-in host that stays down
 * stops the run at its third failed sign-in. Against the real SDK over a scripted 21south (`helpers.ts`), through the
 * live test's own loop (`askEach`) at its pace, on the test clock. No request leaves the process.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import { readFileSync } from "node:fs"
import { Burgerportaal, Registry, Retry, type Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted, type Seen } from "./helpers.ts"
import { neighbourVerdict } from "./neighbours.ts"
import { askEach, diagnosticRefused, makeLatch, makeRequests, stoppedAfter, unreachableAfter } from "./refusal.ts"

const DEC_25 = Date.UTC(2026, 11, 25, 1)
const PACE = "3 seconds"

/** BAR-Afvalbeheer's entry and a 21south that knows 60 of its homes, each with one 2027 day. */
const BAR = Registry.entries.find((e) => e.id === "bar-afvalbeheer")
const barFake = (organisationId: string): Testing.FakeBurgerportaal => ({
  [organisationId]: Arr.makeBy(60, (i) => ({
    postCode: "0000ZZ",
    houseNumber: i + 1,
    addition: "",
    municipalityId: "0489",
    pickups: [{ date: "2027-01-12", fraction: "GFT" }]
  }))
})

const bar = (): Registry.Entry => {
  assert.isDefined(BAR)
  return BAR ?? Registry.entries[0]
}

/** One home through the real SDK, in the live test's fixed words: dated, or `failed:<reason>: <detail>`. */
const home = (n: number) =>
  Effect.gen(function*() {
    const collector = toCollector(bar(), yield* Burgerportaal)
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

/** One neighbour lookup as `live.test.ts` writes it: `found`, its verdict (`neighbourVerdict`). */
const neighbour = (n: number) =>
  Effect.gen(function*() {
    const collector = toCollector(bar(), yield* Burgerportaal)
    const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: String(n) }))
    return yield* collector.findAddresses(query).pipe(
      Effect.map(() => "found"),
      Effect.catch((error) => Effect.succeed(neighbourVerdict(error)))
    )
  })

/** Runs `effect` on the test clock, a second at a time, until it ends; with the seconds it took. */
const drive = <A>(effect: Effect.Effect<A>) =>
  Effect.gen(function*() {
    const start = yield* Clock.currentTimeMillis
    const fiber = yield* Effect.forkChild(Effect.zip(effect, Clock.currentTimeMillis))
    // Two hours at most: longer than any night the stop allows.
    for (let s = 0; s < 7200 && fiber.pollUnsafe() === undefined; s++) yield* TestClock.adjust("1 second")
    const [result, end] = yield* Fiber.join(fiber)
    return { result, seconds: (end - start) / 1000 }
  })

/** `homes` homes through the live test's loop, its latch counting the SDK's requests as `live.test.ts` wires it. */
const night = (replies: Parameters<typeof scripted>[0], homes: number, policy: Retry.Policy = Retry.defaultPolicy) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DEC_25)
    const requests = makeRequests()
    const { layer, seen } = yield* scripted(replies, { policy, fake: barFake(bar().organisationId), client: requests.client })
    const latch = makeLatch(requests.count)
    const { result, seconds } = yield* drive(askEach(latch, Arr.makeBy(homes, (i) => i + 1), home, PACE).pipe(Effect.provide(layer)))
    const all: ReadonlyArray<Seen> = yield* seen
    const asked = (kind: Seen["kind"]) => all.filter((s) => s.kind === kind).length
    return { outcomes: CoreTesting.outcomesOf(result), latch, seconds, requests: requests.count(), all, asked }
  })

const many = (reply: Reply, n = 400): ReadonlyArray<Reply> => Arr.makeBy(n, () => reply)
const DROPPED: Reply = { transportError: true }
const HANG: Reply = { hang: true }

describe("the live test stops when 21south's data API cannot be reached", () => {
  it.effect("a data API that drops every packet: three homes, each asked twice, then every later home stopped, unasked", () =>
    Effect.gen(function*() {
      const run = yield* night({ address: many(DROPPED) }, 10)
      const failed = run.outcomes.slice(0, 3)
      assert.deepStrictEqual(Arr.dedupe(failed), ["failed:network: address: network"])
      assert.deepStrictEqual(run.outcomes.slice(3), Arr.makeBy(7, () => unreachableAfter("network")))
      assert.isTrue(run.latch.halted())
      assert.isFalse(run.latch.refused())
      // Every home has an outcome, and each one fails: a stopped night never passes on fewer homes.
      assert.strictEqual(run.outcomes.length, 10)
      assert.isTrue(run.outcomes.every((o) => o.startsWith("failed:")))
      // The SDK's own policy: 1 + 3 retries a try, two tries a home, three homes. Nothing after the stop.
      assert.strictEqual(run.asked("address"), 3 * 2 * 4)
      assert.strictEqual(run.requests, run.all.length, "the latch counts every request the SDK sent")
    }))

  it.effect("a data API that never answers: three homes, about 2 minutes, then nothing more", () =>
    Effect.gen(function*() {
      const run = yield* night({ address: many(HANG) }, 10)
      assert.deepStrictEqual(Arr.dedupe(run.outcomes.slice(0, 3)), ["failed:timeout: address: timeout"])
      assert.deepStrictEqual(run.outcomes.slice(3), Arr.makeBy(7, () => unreachableAfter("timeout")))
      // A try is two timeouts of 10 seconds (`Upstream.budgeted`), a home two tries and two paces: 3 × 46 s less the last pace.
      assert.strictEqual(run.asked("address"), 3 * 2 * 2)
      assert.isAtMost(run.seconds, 140, `took ${run.seconds} s`)
    }))

  it.effect("an answer between failures resets the count, an unreadable one too: four failed homes never stop the run", () =>
    Effect.gen(function*() {
      // No retries, so a failed home is two address requests; an unreadable answer is read as such twice.
      const garbled: Reply = { text: "<html>", status: 200 }
      const run = yield* night({ address: [DROPPED, DROPPED, DROPPED, DROPPED, garbled, garbled, DROPPED, DROPPED, DROPPED, DROPPED] }, 6, Retry.noRetries)
      assert.deepStrictEqual(run.outcomes.slice(0, 2), ["failed:network: address: network", "failed:network: address: network"])
      assert.isTrue(run.outcomes[2]?.startsWith("failed:unreadable: "), run.outcomes[2])
      assert.deepStrictEqual(run.outcomes.slice(3), ["failed:network: address: network", "failed:network: address: network", "nextYear"])
      assert.isFalse(run.latch.halted())
    }))
})

describe("the live test stops when Google's sign-in cannot be reached, and only then", () => {
  it.effect("one failed sign-in, then Google answers: the homes in its cooldown fail, and the run goes on", () =>
    Effect.gen(function*() {
      const run = yield* night({ signUp: [DROPPED] }, 20)
      // The SDK holds the failed sign-in for a minute and replays it without a request: about ten homes at the pace.
      const failed = run.outcomes.filter((o) => o.startsWith("failed:"))
      assert.isAtLeast(failed.length, 3, "more than three homes fail in the cooldown, so counting each would stop the run")
      assert.deepStrictEqual(Arr.dedupe(failed), ["failed:network: signUp: network"])
      assert.isFalse(run.latch.halted(), "one failed sign-in is one unreachable lookup, not one per home in its cooldown")
      assert.deepStrictEqual(run.outcomes.slice(failed.length), Arr.makeBy(20 - failed.length, () => "nextYear"))
      assert.strictEqual(run.asked("signUp"), 2)
    }))

  it.effect("Google's sign-in down all night: the third failed sign-in in a row stops the run, the cooldowns' homes between them do not hide it", () =>
    Effect.gen(function*() {
      const run = yield* night({ signUp: many(DROPPED) }, 60)
      assert.isTrue(run.latch.halted())
      assert.isFalse(run.latch.refused())
      assert.strictEqual(run.asked("signUp"), 3)
      assert.strictEqual(run.asked("address"), 0)
      const stopped = run.outcomes.indexOf(unreachableAfter("network"))
      assert.isAbove(stopped, 3, "the homes in each cooldown fail, and are counted as failed")
      assert.deepStrictEqual(Arr.dedupe(run.outcomes.slice(0, stopped)), ["failed:network: signUp: network"])
      assert.deepStrictEqual(Arr.dedupe(run.outcomes.slice(stopped)), [unreachableAfter("network")])
      // Two cooldowns of a minute between the three sign-ins.
      assert.isAtMost(run.seconds, 150, `took ${run.seconds} s`)
    }))

  it.effect("a sign-in Google never answers: stopped at the third, on timeout", () =>
    Effect.gen(function*() {
      const run = yield* night({ signUp: many(HANG) }, 60)
      assert.isTrue(run.latch.halted())
      assert.strictEqual(run.asked("signUp"), 3)
      assert.strictEqual(run.outcomes.find((o) => o.startsWith("failed:stopped: ")), unreachableAfter("timeout"))
      assert.isAtMost(run.seconds, 240, `took ${run.seconds} s`)
    }))
})

describe("every request path stops with the homes", () => {
  it.effect("neighbour lookups count by their verdict, and stop at the third that never answers", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_25)
      const requests = makeRequests()
      const { layer, seen } = yield* scripted({ address: many(HANG) }, { policy: Retry.defaultPolicy, client: requests.client })
      const latch = makeLatch(requests.count)
      const { result } = yield* drive(Effect.forEach(Arr.makeBy(4, (i) => i + 1), (n) => latch.guard(neighbour(n))).pipe(Effect.provide(layer)))
      assert.deepStrictEqual(result, [
        "CollectorUnavailable (address: timeout)",
        "CollectorUnavailable (address: timeout)",
        "CollectorUnavailable (address: timeout)",
        unreachableAfter("timeout")
      ])
      // Three lookups of two timed-out attempts each (`Upstream.budgeted`); the fourth is not asked.
      assert.strictEqual((yield* seen).filter((s) => s.kind === "address").length, 3 * 2)
    }))

  it.effect("once halted, no home, neighbour, own-answer or diagnostic lookup is asked, and no pace is waited", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      yield* Effect.forEach(Arr.makeBy(3, () => "failed:timeout: address: timeout"), (o) => latch.guard(Effect.succeed(o)))
      assert.isTrue(latch.halted())
      const asked: Array<number> = []
      const attempt = (n: number) => Effect.sync(() => (asked.push(n), "nextYear"))
      const guarded = yield* latch.guard(attempt(0))
      const homes = CoreTesting.outcomesOf(yield* askEach(latch, [1, 2], attempt, "1 hour"))
      assert.deepStrictEqual(asked, [])
      assert.strictEqual(guarded, unreachableAfter("timeout"))
      assert.deepStrictEqual(homes, [unreachableAfter("timeout"), unreachableAfter("timeout")])
    }))

  it.effect("a refusal still stops with its own status, and the count does not change it", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      yield* latch.guard(Effect.succeed("failed:network: address: network"))
      yield* latch.guard(Effect.succeed("failed:refused: address: HTTP 429"))
      assert.isTrue(latch.refused())
      assert.strictEqual(yield* latch.guard(Effect.succeed("nextYear")), stoppedAfter(429))
    }))

  it.effect.each([403, 429] as const)(
    "a %s from a lookup that sent no counted request (the diagnostic's own client) still stops the run, as the live test wires the latch",
    (status) =>
      Effect.gen(function*() {
        const requests = makeRequests()
        const latch = makeLatch(requests.count)
        const refused = yield* latch.guard(Effect.succeed(diagnosticRefused(status)))
        assert.strictEqual(requests.count(), 0, "nothing went through the counted client")
        assert.strictEqual(refused, diagnosticRefused(status))
        assert.isTrue(latch.refused())
        assert.isTrue(latch.halted())
        const asked: Array<number> = []
        const attempt = (n: number) => Effect.sync(() => (asked.push(n), "nextYear"))
        assert.strictEqual(yield* latch.guard(attempt(0)), stoppedAfter(status))
        assert.deepStrictEqual(CoreTesting.outcomesOf(yield* askEach(latch, [1], attempt, "1 hour")), [stoppedAfter(status)])
        assert.deepStrictEqual(asked, [], "neither the next lookup nor the next home is asked")
      })
  )
})

describe("the count", () => {
  it.effect("without a request count, every lookup counts, as LiveRefusal's latch does", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      yield* Effect.forEach(Arr.makeBy(2, () => "failed:network: signUp: network"), (o) => latch.guard(Effect.succeed(o)))
      assert.isFalse(latch.halted())
      yield* latch.guard(Effect.succeed("failed:network: signUp: network"))
      assert.isTrue(latch.halted())
    }))

  it.effect("PDOK's register failing neither counts nor resets; any other answer resets", () =>
    Effect.gen(function*() {
      const latch = makeLatch()
      const ask = (o: string) => latch.guard(Effect.succeed(o))
      yield* ask("failed:timeout: address: timeout")
      yield* ask("failed:LocatorUnavailable")
      yield* ask("failed:timeout: address: timeout")
      yield* ask("failed:unavailable: address: HTTP 503")
      yield* ask("failed:timeout: address: timeout")
      yield* ask("CollectorUnavailable (address: network)")
      assert.isFalse(latch.halted(), "the 503 reset the count")
      yield* ask("failed:timeout: address: timeout")
      assert.isTrue(latch.halted())
      assert.strictEqual(latch.stopped(), unreachableAfter("timeout"))
    }))

  it.effect("the request count is a pass-through: the SDK sends the same requests with it as without it", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_25)
      const ask = (client?: (c: HttpClient.HttpClient) => HttpClient.HttpClient) =>
        Effect.gen(function*() {
          const { layer, seen } = yield* scripted({}, { policy: Retry.defaultPolicy, fake: barFake(bar().organisationId), ...(client === undefined ? {} : { client }) })
          const outcomes = yield* Effect.forEach([1, 2, 3], home).pipe(Effect.provide(layer))
          return { outcomes, seen: yield* seen }
        })
      const requests = makeRequests()
      const without = yield* ask()
      const counted = yield* ask(requests.client)
      assert.deepStrictEqual(counted, without)
      assert.strictEqual(requests.count(), counted.seen.length)
      assert.isAbove(requests.count(), 3)
    }))

  it.effect("its layer counts what is sent through the client it wraps, so the SDK given that layer is counted", () =>
    Effect.gen(function*() {
      const requests = makeRequests()
      const sent = { count: 0 }
      const base = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => Effect.sync(() => (sent.count += 1, HttpClientResponse.fromWeb(request, new Response("ok")))))
      )
      yield* Effect.flatMap(HttpClient.HttpClient, (client) => Effect.forEach([1, 2], () => client.get("https://example.test/"))).pipe(
        Effect.provide(requests.layer(base))
      )
      assert.strictEqual(sent.count, 2)
      assert.strictEqual(requests.count(), 2)
    }))
})

describe("the live test's wiring of the stop", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("counts the SDK's requests, and only the SDK's, for its latch", () => {
    assert.include(source, "const sdk = Burgerportaal.layer.pipe(Layer.provide(requests.layer(http)))")
    assert.include(source, "const latch = makeLatch(requests.count)")
    // PDOK and the portal keep the plain client.
    assert.include(source, "Layer.provide(Pdok.layer().pipe(Layer.provide(http)))")
    assert.include(source, "Layer.provideMerge(http)")
  })
})
