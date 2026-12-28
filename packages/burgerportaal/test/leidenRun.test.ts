/**
 * Leiden's admission run, offline: the live test's own loop over its homes (`askEach`, `refusal.ts`, which
 * `live.test.ts` calls) over Leiden's own registry entry and the real SDK, against a scripted 21south (`helpers.ts`).
 * No request leaves the process. It shows that the first HTTP 403 or 429 stops the run (#414 and #461), what that
 * first refusal costs at 21south with the SDK's own retries, and that a home that failed once is judged by its second
 * answer (#438).
 *
 * A judged home costs three requests at 21south: the lookup, the calendar's own lookup by postcode and number
 * (`operations/calendar.ts`: the id is never kept), and the calendar.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { Burgerportaal, Registry, Retry, type Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted, type Seen } from "./helpers.ts"
import { askEach, isRefusal, makeLatch, stoppedAfter } from "./refusal.ts"

const LEIDEN = "452048812597352136"

const leiden = (): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === "gemeente-leiden")
  assert.isDefined(found)
  return found ?? Registry.entries[0]
}

/** Five homes in Leiden, each with one 2027 day. */
const fake: Testing.FakeBurgerportaal = {
  [LEIDEN]: Arr.makeBy(5, (i) => ({
    postCode: "0000ZZ",
    houseNumber: i + 1,
    addition: "",
    municipalityId: "0546",
    pickups: [{ date: "2027-01-12", fraction: "REST" }]
  }))
}

/** One home as the live test classifies it, in fixed words: found and dated, or `failed:<reason>: <detail>`. */
const home = (n: number) =>
  Effect.gen(function*() {
    const collector = toCollector(leiden(), yield* Burgerportaal)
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

/** The live run's loop over `homes` homes: `live.test.ts`'s own `askEach`, with no pace. */
const run = (address: ReadonlyArray<Reply>, policy: Retry.Policy, homes: number) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted({ address }, { policy, fake })
    const latch = makeLatch()
    const retried = yield* askEach(latch, Arr.makeBy(homes, (i) => i + 1), home, "0 millis").pipe(Effect.provide(layer))
    const all: ReadonlyArray<Seen> = yield* seen
    const asked = (kind: Seen["kind"]) => all.filter((s) => s.kind === kind).length
    return { retried, latch, address: asked("address"), calendar: asked("calendar") }
  })

const TOO_MANY: Reply = { text: "Too Many Requests", status: 429 }

describe("Leiden's admission run, offline", () => {
  it.effect("stops at the first 429: the refused home keeps its 429, every later home is stopped without a request", () =>
    Effect.gen(function*() {
      const { retried, latch, address, calendar } = yield* run([...Arr.makeBy(4, (): Reply => ({ fake: true })), TOO_MANY], Retry.noRetries, 5)
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.deepStrictEqual(outcomes.slice(0, 2), ["nextYear", "nextYear"])
      assert.isTrue(isRefusal(outcomes[2] ?? ""), outcomes[2])
      assert.deepStrictEqual(outcomes.slice(3), [stoppedAfter(429), stoppedAfter(429)])
      assert.isTrue(latch.refused())
      assert.deepStrictEqual(CoreTesting.flakyOf(retried), [], "a refused home is not flaky")
      // Homes 1 and 2: two lookups and one calendar each; home 3: its one refused lookup; nothing after it.
      assert.strictEqual(address, 5)
      assert.strictEqual(calendar, 2)
    }))

  it.live("the first 429 costs at most 4 requests with the SDK's own policy (1 + 3 retries), then nothing more is asked", () =>
    Effect.gen(function*() {
      const { retried, address, calendar } = yield* run([TOO_MANY, TOO_MANY, TOO_MANY, TOO_MANY, TOO_MANY], Retry.defaultPolicy, 3)
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.isTrue(isRefusal(outcomes[0] ?? ""), outcomes[0])
      assert.deepStrictEqual(outcomes.slice(1), [stoppedAfter(429), stoppedAfter(429)])
      assert.strictEqual(address, 4)
      assert.strictEqual(calendar, 0)
    }))

  it.effect("stops at the first 403 too: the refused home is asked once (a 403 is never retried), then nothing more", () =>
    Effect.gen(function*() {
      const { retried, latch, address, calendar } = yield* run([{ fake: true }, { fake: true }, { text: "Forbidden", status: 403 }], Retry.defaultPolicy, 4)
      const outcomes = CoreTesting.outcomesOf(retried)
      assert.deepStrictEqual(outcomes, ["nextYear", "failed:refused: address: HTTP 403", stoppedAfter(403), stoppedAfter(403)])
      assert.isTrue(latch.refused())
      assert.strictEqual(address, 3)
      assert.strictEqual(calendar, 1)
    }))

  it.effect("judges a home that failed once by its second answer, and reports it as flaky", () =>
    Effect.gen(function*() {
      const { retried, latch, address } = yield* run([{ text: "Internal Server Error", status: 500 }], Retry.noRetries, 3)
      assert.deepStrictEqual(CoreTesting.outcomesOf(retried), ["nextYear", "nextYear", "nextYear"])
      const flaky = CoreTesting.flakyOf(retried)
      assert.strictEqual(flaky.length, 1)
      assert.include(flaky[0] ?? "", "HTTP 500")
      assert.isFalse(latch.refused())
      assert.strictEqual(address, 1 + 2 * 3, "the failed home's refused first lookup, then two lookups per judged home")
    }))
})
