/**
 * The wire: fixed host and exact parameters, no redirects followed, no
 * tracing of address URLs, Rd4's two refusals told apart by message (they
 * share status 422 and `code: 0`), and failures typed, retried only when
 * asking again can help, and never carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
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

describe("request count", () => {
  // A cold question is a lookup and then the calendar. Rd4 has no address endpoint, so the lookup
  // asks for this year's calendar; the calendar reads that answer instead of asking Rd4 again
  // (`years.ts`). Rd4 allows 60 requests a minute.
  const question = (from: string, to: string, input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" }) =>
    Effect.gen(function*() {
      const collector = toCollector(Registry.entries[0], yield* Rd4)
      const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
      return yield* collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
    })
  const december = { from: PlainDate.PlainDate.make("2026-12-13"), to: PlainDate.PlainDate.make("2026-12-31") }
  const years = (seen: ReadonlyArray<{ readonly url: string }>) => seen.map((s) => new URL(s.url).searchParams.get("year"))

  it.effect("a cold lookup and the calendar's next 400 days ask each year once: 2 requests, not 3", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const { layer, seen } = yield* scripted([known])
      const days = yield* question("2026-10-12", "2027-12-14").pipe(Effect.provide(layer))
      assert.isAbove(days.length, 0)
      assert.deepStrictEqual(years(yield* seen), ["2026", "2027"])
      // A unit with a letter and an addition is reused the same way.
      const unit = yield* scripted([known])
      yield* question("2026-10-12", "2027-12-14", { postCode: "0000ZZ", houseNumber: "4", houseLetter: "A", addition: "2" }).pipe(Effect.provide(unit.layer))
      assert.deepStrictEqual((yield* unit.seen).map((s) => `${new URL(s.url).searchParams.get("house_number_extension")} ${new URL(s.url).searchParams.get("year")}`), ["A2 2026", "A2 2027"])
    }))

  it.effect("the cache's window across three years asks this year once: 3 requests, not 4", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const { layer, seen } = yield* scripted([known])
      yield* question("2026-10-01", "2028-02-03").pipe(Effect.provide(layer))
      assert.deepStrictEqual(years(yield* seen), ["2026", "2027", "2028"])
    }))

  it.effect("the reused answer is the one asked for: another unit is asked, and so is the same one after 30 seconds", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const { layer, seen } = yield* scripted([calendar])
      yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Rd4)
        const [bare] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        yield* collector.schedules({ addressId: Address.AddressId.make("0000ZZ:1:A"), ...december })
        yield* collector.schedules({ addressId: bare.id, ...december })
        yield* TestClock.adjust("31 seconds")
        yield* collector.schedules({ addressId: bare.id, ...december })
      }).pipe(Effect.provide(layer))
      const extensions = (yield* seen).map((s) => new URL(s.url).searchParams.get("house_number_extension"))
      assert.deepStrictEqual(extensions, [null, "A", null])
    }))

  it.effect("a failure is never kept: the next question asks Rd4 again", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_13)
      const { layer, seen } = yield* scripted([known, { json: {}, status: 503 }, known])
      const outcomes = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Rd4)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        const ask = collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") })
        const first = yield* Effect.exit(ask)
        const second = yield* Effect.exit(ask)
        return [first._tag, second._tag]
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(outcomes, ["Failure", "Success"])
      assert.deepStrictEqual(years(yield* seen), ["2026", "2027", "2027"])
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
