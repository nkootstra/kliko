/**
 * The wire: the fixed host, a GET with the postcode, number and suffix in the
 * path, the key only as `authToken`, no redirects followed, no tracing; the
 * API's own "address not found" code as the only "not found", and every other
 * answer (another code, another status, a page that is not JSON, JSON in
 * another shape, a date with a time) an upstream failure, typed, retried only
 * when asking again can help, and never carrying the address or the key.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Montferland, Registry, Retry, Testing, toCollector, Wire } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const collector = toCollector(Registry.entries[0], yield* Montferland)
    return yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

/** The lookup's outcome as text. The clock is set first unless a forking test has set it already (`setClock: false`). */
const outcome = (
  replies: ReadonlyArray<Reply>,
  policy: Retry.Policy = Retry.noRetries,
  input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" },
  setClock = true
) =>
  Effect.gen(function*() {
    if (setClock) yield* TestClock.setTime(DEC_14)
    const { layer, seen } = yield* scripted(replies, policy)
    const result = yield* lookup(input).pipe(
      Effect.map(() => "found"),
      Effect.catchTags({
        AddressNotFound: (e) => Effect.succeed(e._tag),
        CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const known = { montferland: Testing.defaultMontferland }
const address = { id: 1, street: "Teststraat", houseNumber: "1", houseNumberSuffix: null, postalCode: "0000ZZ", city: "Testdorp" }
const answer = (collections: unknown, rest: Record<string, unknown> = {}) => ({ json: { errorCode: 0, errorMessage: null, address, collections, ...rest } })
const day = (collectionDate: string, fraction = 1) => ({ collectionDate, fraction })

describe("requests", () => {
  it.effect("GET the postcode, number and empty suffix from the fixed host, the key as authToken, no redirects, no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        method: "GET",
        url: "https://montferlandapp-api-prod.azurewebsites.net/api/v1/Garbage/0000ZZ/1/",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-montferland/0.1.0 (+https://github.com/nkootstra/kliko)",
        key: Testing.FAKE_API_KEY
      }])
    }))

  // The lookup and the calendar are separate calls from the Calendar, and the SDK keeps no state
  // across them: a cold question asks the API twice, for the same path. Pinned, so a change that
  // adds a request is seen.
  it.effect("a cold lookup and calendar make exactly two requests, both for the same address", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      const days = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Montferland)
        const [found] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        return yield* collector.schedules({ addressId: found.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
      }).pipe(Effect.provide(layer))
      assert.isAbove(days.length, 0)
      const urls = (yield* seen).map((s) => s.url)
      assert.strictEqual(urls.length, 2)
      assert.strictEqual(urls[0], urls[1])
    }))
})

describe("answers", () => {
  it.effect("only the API's exact 'address not found' code is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([{ json: Testing.notFound }])).result, "AddressNotFound")
      for (const code of [200, 1000, 2000, 2001, 2003, 3000]) {
        const other = yield* outcome([{ json: { errorCode: code, errorMessage: "AddressMandatory", address: null, collections: null } }])
        assert.isTrue(other.result.startsWith("unavailable(lasting): address: unreadable response"), `${code}: ${other.result}`)
      }
      const page = yield* outcome([{ json: Testing.notFound, status: 404 }])
      assert.isTrue(page.result.startsWith("unavailable(lasting): address: HTTP 404"), page.result)
    }))

  it.effect("a missing key (400 with {}) or a refused one (errorCode 100) is a lasting failure, never 'not found'", () =>
    Effect.gen(function*() {
      const missing = yield* outcome([{ json: {}, status: 400 }])
      assert.isTrue(missing.result.startsWith("unavailable(lasting): address: HTTP 400"), missing.result)
      const refused = yield* outcome([{ json: { errorCode: 100, errorMessage: "Geen toegang" } }])
      assert.isTrue(refused.result.startsWith("unavailable(lasting): address: unreadable response"), refused.result)
    }))

  it.effect("an address with no collections listed is found: its days are judged apart", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([answer([])])).result, "found")
    }))

  it.effect.each([
    ["a page that is not JSON", { text: "<html>maintenance</html>" }],
    ["JSON in another shape", { json: { data: [] } }],
    ["OK without an address", answer([], { address: null })],
    ["OK without collections", answer(null)],
    ["a date with a time other than midnight", answer([day("2027-01-04T23:00:00")])],
    ["a date with a time zone", answer([day("2027-01-04T00:00:00Z")])],
    ["a date that is not real", answer([day("2027-02-30T00:00:00")])],
    ["a date without a time", answer([day("2027-01-04")])],
    ["a fraction that is not a number", answer([{ collectionDate: "2027-01-04T00:00:00", fraction: "rest" }])]
  ] as const)("%s is a lasting unreadable answer, never 'not found' or 'no pickups'", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))

  it.effect("a body past the cap is unreadable, not a shorter calendar", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ text: `{"errorCode":0,"pad":"${"x".repeat(300 * 1024)}"}`, headers: { "content-type": "application/json" } }])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))

  it.effect("a redirect is not followed", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([{ text: "", status: 302, headers: { location: "http://example.invalid/" } }])
      assert.isTrue(result.startsWith("unavailable(lasting): address: HTTP 302"), result)
      assert.strictEqual(seen.length, 1)
    }))

  it.effect.each([
    ["500", { text: "", status: 500 }],
    ["429", { text: "", status: 429 }],
    ["a network failure", { transportError: true }]
  ] as const)("%s is transient", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith("unavailable(transient)"), result)
    }))

  it.effect("transient failures are retried by the policy: 429, 5xx and network errors", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const fiber = yield* outcome(
        [{ json: {}, status: 429, headers: { "retry-after": "1" } }, { json: {}, status: 503 }, { transportError: true }, known],
        Retry.defaultPolicy,
        undefined,
        false
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "found")
      assert.strictEqual(seen.length, 4)
    }))

  it.effect("a lasting failure is not retried", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([{ json: {}, status: 400 }, known], Retry.defaultPolicy)
      assert.strictEqual(seen.length, 1)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const fiber = yield* outcome([{ hang: true }], Retry.noRetries, undefined, false).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): address: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", { transportError: true }],
    ["an HTTP error", { text: "0000ZZ 1 is not allowed", status: 403 }],
    ["a block page", { text: "0000ZZ 1 was blocked" }],
    ["an unreadable body", answer([day("0000ZZ")])]
  ] as const)("%s keeps neither the address, the key nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "blocked")
      assert.notInclude(result, Testing.FAKE_API_KEY)
    }))
})

describe("calendar", () => {
  /** The days after a lookup, with `calendarReply` as the API's second answer, on 14 December 2026. */
  const daysAfterLookup = (calendarReply: Reply) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted([known, calendarReply])
      return yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Montferland)
        const [found] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        return yield* collector.schedules({ addressId: found.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
      }).pipe(
        Effect.map((schedules) => `days: ${schedules.flatMap((s) => s.dates).join(",")}`),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail}`)),
        Effect.provide(layer)
      )
    })

  it.effect("no day from today on (none, or past days only) is not published, never 'no pickups'", () =>
    Effect.gen(function*() {
      const notPublished = "unavailable(lasting): calendar: no day from today is listed yet"
      assert.strictEqual(yield* daysAfterLookup(answer([])), notPublished)
      assert.strictEqual(yield* daysAfterLookup(answer([day("2026-12-13T00:00:00")])), notPublished)
    }))

  it.effect("a day from today on is listed, even outside the range asked", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* daysAfterLookup(answer([day("2026-12-14T00:00:00")])), "days: 2026-12-14")
      assert.strictEqual(yield* daysAfterLookup(answer([day("2026-12-13T00:00:00"), day("2028-01-03T00:00:00")])), "days: ")
    }))

  it.effect("an address that the API no longer knows between lookup and days is a failure, not 'no pickups'", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* daysAfterLookup({ json: Testing.notFound }), "unavailable(lasting): calendar: unreadable response")
    }))

  it("names the codes it reads", () => {
    assert.deepStrictEqual([Wire.OK, Wire.ADDRESS_NOT_FOUND, Wire.NO_ACCESS], [0, 2002, 100])
  })
})
