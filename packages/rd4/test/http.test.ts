/**
 * The wire: fixed host and exact parameters, no redirects followed, no
 * tracing of address URLs, Rd4's two refusals told apart by message (they
 * share status 422 and `code: 0`), and failures typed, retried only when
 * asking again can help, and never carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Rd4, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const DEC_13 = Date.UTC(2026, 11, 13, 9)

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const [rd4] = Registry.entries
    const collector = toCollector(rd4, yield* Rd4)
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
    if (setClock) yield* TestClock.setTime(DEC_13)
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

const known = { rd4: Testing.defaultRd4 }
const calendar = { json: { success: true, code: 0, message: "Jouw kalender.", data: { items: [[{ date: "2026-12-21", month: 12, type: "pmd" }]], info_text: "" } } }

describe("requests", () => {
  it.effect("go to the fixed host with Rd4's parameter names, this year, the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        url: "https://data.rd4.nl/api/v1/waste-calendar?postal_code=0000+ZZ&house_number=1&year=2026",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-rd4/0.1.0 (+https://github.com/nkootstra/kliko)"
      }])
    }))

  it.effect("send the letter and addition together, in capitals, as Rd4's one extension", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([known], Retry.noRetries, { postCode: "0000zz", houseNumber: 4, houseLetter: "a", addition: "2" })
      assert.strictEqual(seen[0]?.url, "https://data.rd4.nl/api/v1/waste-calendar?postal_code=0000+ZZ&house_number=4&house_number_extension=A2&year=2026")
    }))
})

describe("answers", () => {
  it.effect("a calendar is found, even an empty one (shared containers)", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([calendar])).result, "found")
      const empty = { json: { success: true, code: 0, message: "Jouw kalender.", data: { items: [[]], info_text: "" } } }
      assert.strictEqual((yield* outcome([empty])).result, "found")
    }))

  it.effect("Rd4's own 422 'We kunnen geen adres vinden' is not found", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { success: false, code: 0, message: "We kunnen geen adres vinden voor de ingevulde gegevens.", data: [] }, status: 422 }])
      assert.strictEqual(result, "AddressNotFound")
    }))

  it.effect.each([
    ["no calendar for the current year", { json: { success: false, code: 0, message: "Er is geen kalender gevonden voor dit jaartal.", data: [] }, status: 422 }, "unavailable(lasting): address: unreadable response"],
    ["a validation 422", { json: { success: false, code: 0, message: "Ongeldige validatie.", data: { errors: { postal_code: ["Postcode is niet geldig"] } } }, status: 422 }, "unavailable(lasting): address: HTTP 422"],
    ["a 422 with new wording", { json: { success: false, code: 0, message: "Er ging iets mis.", data: [] }, status: 422 }, "unavailable(lasting): address: HTTP 422"],
    ["a 422 that is not JSON", { text: "<html>422</html>", status: 422 }, "unavailable(lasting): address: HTTP 422"],
    ["a 404", { json: { message: "Not Found" }, status: 404 }, "unavailable(lasting): address: HTTP 404"],
    ["a 403", { text: "Forbidden", status: 403 }, "unavailable(lasting): address: HTTP 403"],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): address: HTTP 302"],
    ["a 200 that is not JSON", { text: "<html>maintenance</html>" }, "unavailable(lasting): address: unreadable response"],
    ["a 200 in another shape", { json: { success: true, data: { calendar: [] } } }, "unavailable(lasting): address: unreadable response"],
    ["a 200 that says it failed", { json: { success: false, message: "We kunnen geen adres vinden", data: { items: [] } } }, "unavailable(lasting): address: unreadable response"],
    ["a 200 with a date it can't read", { json: { success: true, data: { items: [[{ date: "21-12-2026", type: "pmd" }]] } } }, "unavailable(lasting): address: unreadable response"],
    ["a 500", { json: {}, status: 500 }, "unavailable(transient): address: HTTP 500"]
  ] as const)("%s is never 'not found'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith(expected), result)
    }))
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx and network errors", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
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

  it.effect("are not retried when Rd4 asks for a longer wait than a request can take, or when the answer is final", () =>
    Effect.gen(function*() {
      const long = yield* outcome([{ json: {}, status: 429, headers: { "retry-after": "60" } }], Retry.defaultPolicy)
      assert.isTrue(long.result.startsWith("unavailable(transient): address: HTTP 429"))
      assert.strictEqual(long.seen.length, 1)
      const refused = yield* outcome([{ text: "Forbidden", status: 403 }], Retry.defaultPolicy)
      assert.strictEqual(refused.seen.length, 1)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const fiber = yield* outcome([{ hang: true }], Retry.noRetries, undefined, false).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): address: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", { transportError: true }],
    ["an HTTP error", { text: "0000ZZ 1 is not allowed", status: 403 }],
    ["an unreadable body", { json: { success: true, data: { items: [[{ date: "0000ZZ", type: 1 }]] } } }]
  ] as const)("%s keeps neither the address nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "0000 ZZ")
    }))
})
