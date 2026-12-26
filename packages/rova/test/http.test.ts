/**
 * The wire: fixed host and exact parameters, no redirects followed, no
 * tracing of address URLs, and failures typed, retried only when asking again
 * can help, and never carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { Registry, Retry, Rova, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"
import { REFUSAL_DETAIL } from "./withdrawn.ts"

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const collector = toCollector(Registry.registry, yield* Rova)
    return yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

const outcome = (replies: ReadonlyArray<Reply>, policy: Retry.Policy = Retry.noRetries, input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" }) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(replies, policy)
    const result = yield* lookup(input).pipe(
      Effect.map(() => "found"),
      Effect.catchTags({
        AddressNotFound: (e) => Effect.succeed(e._tag),
        CollectorUnavailable: (e) =>
          Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const known = { rova: Testing.defaultRova }

describe("requests", () => {
  it.effect("go to the fixed host with ROVA's parameter names, the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        url: "https://www.rova.nl/api/address?postalCode=0000ZZ&housenumber=1&addition=",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-rova/0.1.0 (+https://github.com/nkootstra/kliko)"
      }])
    }))

  it.effect("send the letter and addition together, in capitals, as ROVA's one addition", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([known], Retry.noRetries, { postCode: "0000zz", houseNumber: 2, houseLetter: "a", addition: "2" })
      assert.strictEqual(seen[0]?.url, "https://www.rova.nl/api/address?postalCode=0000ZZ&housenumber=2&addition=A2")
    }))
})

describe("answers", () => {
  it.effect("ROVA's own 404 'adres_niet_gevonden' is not found", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { status: 404, error: "adres_niet_gevonden" }, status: 404 }])
      assert.strictEqual(result, "AddressNotFound")
    }))

  it.effect.each([
    ["any other 404", { json: { status: 404 }, status: 404 }, "unavailable(lasting): address: HTTP 404"],
    ["a 404 page", { text: "<html>gone</html>", status: 404 }, "unavailable(lasting): address: HTTP 404"],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): address: HTTP 302"],
    ["a 200 that is not JSON", { text: "<html>maintenance</html>" }, "unavailable(lasting): address: unreadable response"],
    ["JSON in another shape", { json: { street: "Teststraat" } }, "unavailable(lasting): address: unreadable response"],
    ["an answer about another address", { json: { municipalityId: 21, municipality: "Zwolle", postalCodeFull: "0000ZY", street: "Teststraat", city: "TESTDORP", houseNumber: 1, addition: null } }, "unavailable(lasting): address: unreadable response"],
    ["a 500", { json: {}, status: 500 }, "unavailable(transient): address: HTTP 500"],
    // ROVA's refusal of an address outside its service area (Oost Gelre, December 2026): the same tag and detail as
    // any 500, which the Oost Gelre watch (`withdrawn.ts`, REFUSAL_DETAIL) relies on before it asks again raw.
    ["ROVA's 500 'adres_niet_in_werkgebied'", { json: { status: 500, error: "adres_niet_in_werkgebied" }, status: 500 }, "unavailable(transient): address: HTTP 500"],
    // GRIP's "unknown address" means unknown only from GRIP: from the address endpoint it is an outage.
    ["GRIP's 500 'ADDRESS_INVALID'", { json: { error: "Invalid address", code: "ADDRESS_INVALID" }, status: 500 }, "unavailable(transient): address: HTTP 500"]
  ] as const)("%s is never 'not found'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith(expected), result)
    }))

  it.effect("an address ROVA puts in a municipality Kliko does not serve through ROVA is not found", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([known], Retry.noRetries, { postCode: "0000ZZ", houseNumber: 4 })
      assert.strictEqual(result, "AddressNotFound")
    }))
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx and network errors", () =>
    Effect.gen(function*() {
      const fiber = yield* outcome(
        [{ json: {}, status: 429, headers: { "retry-after": "1" } }, { json: {}, status: 503 }, { transportError: true }, known],
        Retry.defaultPolicy
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "found")
      assert.strictEqual(seen.length, 4)
    }))

  it.effect("are not retried when ROVA asks for a longer wait than a request can take", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([{ json: {}, status: 429, headers: { "retry-after": "120" } }], Retry.defaultPolicy)
      assert.isTrue(result.startsWith("unavailable(transient): address: HTTP 429"))
      assert.strictEqual(seen.length, 1)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      const fiber = yield* outcome([{ hang: true }]).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): address: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", { transportError: true }],
    ["an HTTP error", { text: "Teststraat 1, 0000ZZ is not allowed", status: 403 }],
    ["an unreadable body", { json: { municipalityId: "0000ZZ", street: "Teststraat" } }]
  ] as const)("%s keeps neither the address nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "Teststraat")
    }))
})

describe("a window over three years", () => {
  // From 1 January to early March the Calendar's window runs from November last year to March next year
  // (docs/ARCHITECTURE.md, "Never the year after next"): three calendar years, beside the GRIP-wagen.
  it.effect("asks every year and the GRIP-wagen at once, in one wave", () =>
    Effect.gen(function*() {
      const inFlight = yield* Ref.make(0)
      const peak = yield* Ref.make(0)
      // Each answer takes a second, so the test clock tells one wave from two.
      const client = HttpClient.make((request, url) =>
        Effect.gen(function*() {
          const now = yield* Ref.updateAndGet(inFlight, (n) => n + 1)
          yield* Ref.update(peak, (p) => Math.max(p, now))
          yield* Effect.sleep("1 second")
          yield* Ref.update(inFlight, (n) => n - 1)
          return yield* Testing.respond(Testing.defaultRova)(request, url)
        })
      )
      const layer = Rova.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(Retry.layer(Retry.noRetries))
      )
      const fiber = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.registry, yield* Rova)
        return yield* collector.schedules({
          addressId: Address.AddressId.make("0000ZZ:1:"),
          from: PlainDate.PlainDate.make("2026-11-01"),
          to: PlainDate.PlainDate.make("2028-03-06")
        })
      }).pipe(Effect.provide(layer), Effect.forkChild)
      yield* TestClock.adjust("1 second")
      assert.isDefined(fiber.pollUnsafe(), "the schedules are not done after one answer's time")
      assert.strictEqual(yield* Ref.get(peak), 4)
      assert.isNotEmpty(yield* Fiber.join(fiber))
    }))
})

describe("the calendar endpoint", () => {
  // It has no "unknown address" answer of its own (an unknown address gets 200 []), so neither endpoint's "unknown"
  // body means unknown from it: each is an HTTP error, retried where a 500 can pass.
  it.effect.each([
    ["GRIP's 500 'ADDRESS_INVALID'", 500, { error: "Invalid address", code: "ADDRESS_INVALID" }, "transient, upstreamError: calendar: HTTP 500"],
    ["the address endpoint's 404 'adres_niet_gevonden'", 404, { status: 404, error: "adres_niet_gevonden" }, "lasting, refused: calendar: HTTP 404"]
  ] as const)("reads %s as an HTTP error", ([, status, body, expected]) =>
    Effect.gen(function*() {
      const client = HttpClient.make((request, url) =>
        url.pathname === "/api/waste-calendar/year"
          ? Effect.succeed(Testing.jsonResponse(request, status, body))
          : Testing.respond(Testing.defaultRova)(request, url)
      )
      const layer = Rova.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(Retry.layer(Retry.noRetries))
      )
      const result = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.registry, yield* Rova)
        return yield* collector.schedules({
          addressId: Address.AddressId.make("0000ZZ:1:"),
          from: PlainDate.PlainDate.make("2026-12-14"),
          to: PlainDate.PlainDate.make("2026-12-31")
        })
      }).pipe(
        Effect.map(() => "days"),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`${e.transient ? "transient" : "lasting"}, ${e.reason}: ${e.detail}`)),
        Effect.provide(layer)
      )
      assert.strictEqual(result, expected)
    }))
})

describe("the Oost Gelre watch's pin", () => {
  it.effect("ROVA's refusal reaches the watch as CollectorUnavailable with the detail it asks again on", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { status: 500, error: "adres_niet_in_werkgebied" }, status: 500 }])
      assert.isTrue(result.startsWith(`unavailable(transient): ${REFUSAL_DETAIL} `), result)
    }))
})
