/**
 * The wire: fixed host and Irado's exact parameter names, no redirects
 * followed, no tracing of address URLs, `{"valid":false}` as the only "not
 * found", and every other answer (a block page, another status, JSON in
 * another shape, a date that disagrees with where it is filed) an upstream
 * failure, typed, retried only when asking again can help, and never carrying
 * the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Irado, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const [entry] = Registry.entries
    const collector = toCollector(entry, yield* Irado)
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

const known = { irado: Testing.defaultIrado }
const pickup = { date: "21/12/2026", time: 1797811200, day: 21, month: 12, year: 2026, localAreaCode: "TD-TEST01", type: "rest" }
const calendarWith = (pickups: unknown) => ({ json: { valid: true, data: [], calendar_data: { types: { rest: "rest" }, pickups } } })

describe("requests", () => {
  it.effect("go to the fixed host with Irado's parameter names, the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        url: "https://www.irado.nl/wp-json/wsa/v1/location/address/calendar/pickups?zipcode=0000ZZ&number=1&extention=",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-irado/0.1.0 (+https://github.com/nkootstra/kliko)"
      }])
    }))

  it.effect("send the letter and addition as one extension, in capitals, spelled as Irado's form does (A-2)", () =>
    Effect.gen(function*() {
      const both = yield* outcome([known], Retry.noRetries, { postCode: "0000zz", houseNumber: 4, houseLetter: "a", addition: "2" })
      assert.strictEqual(both.seen[0]?.url, "https://www.irado.nl/wp-json/wsa/v1/location/address/calendar/pickups?zipcode=0000ZZ&number=4&extention=A-2")
      const letter = yield* outcome([known], Retry.noRetries, { postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" })
      assert.include(letter.seen[0]?.url, "&number=2&extention=A")
      const addition = yield* outcome([known], Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, addition: "bis" })
      assert.include(addition.seen[0]?.url, "&number=1&extention=BIS")
    }))
})

describe("request count", () => {
  // The lookup and the calendar are separate calls from the Calendar, to the same URL: Irado has no
  // address endpoint, so the lookup asks for the address's pickups. The calendar reads that answer
  // instead of asking again (`answers.ts`): a cold question is one request.
  const december = { from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") }
  const collectorOf = Effect.map(Effect.service(Irado), (api) => toCollector(Registry.entries[0], api))
  const find = (input: Address.AddressInput) =>
    Effect.flatMap(collectorOf, (collector) =>
      Effect.flatMap(Effect.orDie(Address.toQuery(input)), (query) => Effect.map(collector.findAddresses(query), (found) => found[0])))

  it.effect("a cold lookup and the calendar make one request: 1, not 2", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      const days = yield* Effect.gen(function*() {
        const address = yield* find({ postCode: "0000ZZ", houseNumber: "1" })
        return yield* (yield* collectorOf).schedules({ addressId: address.id, ...december })
      }).pipe(Effect.provide(layer))
      assert.isAbove(days.length, 0)
      assert.strictEqual((yield* seen).length, 1)
      // A unit with a letter and an addition is reused the same way.
      const unit = yield* scripted([known])
      yield* Effect.gen(function*() {
        const address = yield* find({ postCode: "0000ZZ", houseNumber: "4", houseLetter: "A", addition: "2" })
        return yield* (yield* collectorOf).schedules({ addressId: address.id, ...december })
      }).pipe(Effect.provide(unit.layer))
      assert.deepStrictEqual((yield* unit.seen).map((s) => new URL(s.url).searchParams.get("extention")), ["A-2"])
    }))

  it.effect("the reused answer is the one asked for: another unit is asked, and so is the same one after 30 seconds", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([calendarWith({ "2026": { "12": { "21": [pickup] } } })])
      yield* Effect.gen(function*() {
        const collector = yield* collectorOf
        const bare = yield* find({ postCode: "0000ZZ", houseNumber: "1" })
        yield* collector.schedules({ addressId: Address.AddressId.make("0000ZZ:1:A"), ...december })
        yield* collector.schedules({ addressId: bare.id, ...december })
        yield* TestClock.adjust("31 seconds")
        yield* collector.schedules({ addressId: bare.id, ...december })
      }).pipe(Effect.provide(layer))
      const extensions = (yield* seen).map((s) => new URL(s.url).searchParams.get("extention"))
      assert.deepStrictEqual(extensions, ["", "A", ""])
    }))

  it.effect("a failure is never kept: the next question asks Irado again", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([{ text: "busy", status: 503 }, known])
      const outcomes = yield* Effect.gen(function*() {
        const ask = (yield* collectorOf).schedules({ addressId: Address.AddressId.make("0000ZZ:1:"), ...december })
        return [(yield* Effect.exit(ask))._tag, (yield* Effect.exit(ask))._tag]
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(outcomes, ["Failure", "Success"])
      assert.strictEqual((yield* seen).length, 2)
    }))
})

describe("answers", () => {
  it.effect("a calendar is found, and so is an address without a bin at the door (PHP's empty array)", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([calendarWith({ "2026": { "12": { "21": [pickup] } } })])).result, "found")
      assert.strictEqual((yield* outcome([calendarWith([])])).result, "found")
    }))

  it.effect("Irado's {\"valid\":false} is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([{ json: { valid: false } }])).result, "AddressNotFound")
    }))

  it.effect.each([
    ["a block page served as 200", { text: "<html><title>Access denied</title></html>" }, "unavailable(lasting): address: unreadable response"],
    ["an empty 200", { text: "" }, "unavailable(lasting): address: unreadable response"],
    ["JSON that says nothing about validity", { json: { success: false } }, "unavailable(lasting): address: unreadable response"],
    ["valid without a calendar", { json: { valid: true } }, "unavailable(lasting): address: unreadable response"],
    ["a non-empty list where the calendar goes", calendarWith([pickup]), "unavailable(lasting): address: unreadable response"],
    ["a calendar filed as lists", calendarWith({ "2026": [[pickup]] }), "unavailable(lasting): address: unreadable response"],
    ["a date in another format", calendarWith({ "2026": { "12": { "21": [{ ...pickup, date: "2026-12-21" }] } } }), "unavailable(lasting): address: unreadable response"],
    ["a date that is not a day", calendarWith({ "2027": { "2": { "30": [{ ...pickup, date: "30/02/2027", day: 30, month: 2, year: 2027 }] } } }), "unavailable(lasting): address: unreadable response"],
    ["a date filed under another day", calendarWith({ "2026": { "12": { "22": [pickup] } } }), "unavailable(lasting): address: unreadable response"],
    ["a date whose own fields disagree", calendarWith({ "2026": { "12": { "21": [{ ...pickup, day: 22 }] } } }), "unavailable(lasting): address: unreadable response"],
    ["a pickup without a stream", calendarWith({ "2026": { "12": { "21": [{ ...pickup, type: "" }] } } }), "unavailable(lasting): address: unreadable response"],
    ["a 404", { json: { code: "rest_no_route" }, status: 404 }, "unavailable(lasting): address: HTTP 404"],
    ["a 403", { text: "Forbidden", status: 403 }, "unavailable(lasting): address: HTTP 403"],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): address: HTTP 302"],
    ["a 500", { json: {}, status: 500 }, "unavailable(transient): address: HTTP 500"]
  ] as const)("%s is never 'not found'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith(expected), result)
    }))

  it.effect("a body past the size cap is unreadable, not 'not found'", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { valid: false, padding: "x".repeat(3 * 1024 * 1024) } }])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result.slice(0, 120))
    }))
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx and network errors", () =>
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

  it.effect("are not retried when Irado asks for a longer wait than a request can take, or when the answer is final", () =>
    Effect.gen(function*() {
      const long = yield* outcome([{ json: {}, status: 429, headers: { "retry-after": "60" } }], Retry.defaultPolicy)
      assert.isTrue(long.result.startsWith("unavailable(transient): address: HTTP 429"))
      assert.strictEqual(long.seen.length, 1)
      const refused = yield* outcome([{ text: "Forbidden", status: 403 }], Retry.defaultPolicy)
      assert.strictEqual(refused.seen.length, 1)
      const blocked = yield* outcome([{ text: "<html>blocked</html>" }], Retry.defaultPolicy)
      assert.strictEqual(blocked.seen.length, 1)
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
    ["an unreadable body", calendarWith({ "2026": { "12": { "21": [{ ...pickup, date: "0000ZZ" }] } } })]
  ] as const)("%s keeps neither the address nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "blocked")
    }))
})

/**
 * Capelle aan den IJssel: the owner's decision of 24 December 2026 lets an empty calendar Irado gives for an address
 * it knows read as "no kerbside pickups" there. Nothing else may: an address Irado does not know, an outage and an
 * answer Kliko cannot read stay "not found" or "unavailable" at Capelle's own collector.
 */
describe("Capelle aan den IJssel", () => {
  const capelle = Effect.map(Effect.service(Irado), (api) => toCollector(Registry.entries.find((e) => e.id === "irado-capelle") ?? Registry.entries[0], api))
  const range = { from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") }
  const asked = (replies: ReadonlyArray<Reply>) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted(replies)
      return yield* Effect.gen(function*() {
        const c = yield* capelle
        assert.strictEqual(c.id, "irado-capelle")
        const [address] = yield* c.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        const schedules = yield* c.schedules({ addressId: address.id, ...range })
        return schedules.length === 0 ? "no pickups" : "pickups"
      }).pipe(
        Effect.catchTags({ AddressNotFound: (e) => Effect.succeed(e._tag), CollectorUnavailable: (e) => Effect.succeed(`${e._tag}: ${e.detail}`) }),
        Effect.provide(layer)
      )
    })

  it.effect("an address Irado knows with an empty calendar has no pickups", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* asked([calendarWith([])]), "no pickups")
    }))

  it.effect("an address Irado does not know is not found, never 'no pickups'", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* asked([{ json: { valid: false } }]), "AddressNotFound")
    }))

  it.effect("an outage is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      assert.match(yield* asked([{ text: "busy", status: 503 }]), /^CollectorUnavailable: /)
      assert.match(yield* asked([{ transportError: true }]), /^CollectorUnavailable: /)
    }))

  it.effect("an answer Kliko cannot read is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      assert.match(yield* asked([{ text: "<html><title>Access denied</title></html>" }]), /^CollectorUnavailable: .*unreadable response/)
      assert.match(yield* asked([{ json: { valid: true, calendar_data: { pickups: [1] } } }]), /^CollectorUnavailable: .*unreadable response/)
    }))
})
