/**
 * The wire: the deployment's fixed host, a POST with the postcode and number
 * in the body (never the URL), the bare number with no letter and a unit also
 * with its letter or addition, each answer reused by the calendar that
 * follows, no `Origin`, no redirects followed,
 * no tracing; Straatbeeld's exact 422 "no data" message as the only "not
 * found", and every other answer (another 422, another status, a page that is
 * not JSON, JSON in another shape, a date that disagrees with where it is
 * filed) an upstream failure, typed, retried only when asking again can help,
 * and never carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate, Testing as CoreTesting } from "@kliko/core"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Registry, Retry, Straatbeeld, Testing, toCollector, Wire } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const [entry] = Registry.entries
    const collector = toCollector(entry, yield* Straatbeeld)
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

const known = { straatbeeld: Testing.defaultStraatbeeld }
const day = (formatted: string, name = "rest") => ({ date: { formatted, day_text: "Maandag", day: "21", month: "december" }, data: [{ name, display_name: "Restafval", icon: "" }] })
const calendarWith = (collections: unknown) => ({ json: { address: { postal_code: "0000ZZ", house_number: "1", house_letter: "" }, collections, first: "" } })

describe("requests", () => {
  it.effect("POST the postcode and number to the deployment's fixed host, no letter, no Origin, no redirects, no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        method: "POST",
        url: "https://drimmelen.api.straatbeeld.online/v1/waste-calendar",
        body: JSON.stringify({ postal_code: "0000ZZ", house_number: "1", house_letter: null }),
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-straatbeeld/0.1.0 (+https://github.com/nkootstra/kliko)",
        origin: undefined
      }])
    }))

  const body = (houseNumber: string, houseLetter: string | null) => JSON.stringify({ postal_code: "0000ZZ", house_number: houseNumber, house_letter: houseLetter })

  it.effect("a unit is asked as its bare number, then with its letter in upper case; the addition is not sent with a letter", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known], Retry.noRetries, { postCode: "0000ZZ", houseNumber: "4", houseLetter: "a", addition: "2" })
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen.map((s) => s.body), [body("4", null), body("4", "A")])
    }))

  it.effect("a unit with an addition and no letter is asked with its addition, the only way to name it", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const register = { "0000ZZ": [{ houseNumber: "6", houseLetter: "", addition: "BIS", street: "Teststraat", city: "Testdorp", municipality: CoreTesting.testMunicipality.code }] }
      const { layer, seen } = yield* scripted([known], Retry.noRetries, { ...Testing.defaultStraatbeeld, register })
      const found = yield* lookup({ postCode: "0000ZZ", houseNumber: "6", addition: "bis" }).pipe(Effect.map(() => "found"), Effect.provide(layer))
      assert.strictEqual(found, "found")
      assert.deepStrictEqual((yield* seen).map((s) => s.body), [body("6", null), body("6", "BIS")])
    }))

  /** The bodies Straatbeeld saw for a cold lookup of `input`, then its calendar, `gap` apart. */
  const question = (input: Address.AddressInput, gap: Duration.Input = 0) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      const days = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Straatbeeld)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
        yield* TestClock.adjust(gap)
        return yield* collector.schedules({
          addressId: address.id,
          from: PlainDate.PlainDate.make("2026-12-14"),
          to: PlainDate.PlainDate.make("2027-12-31")
        })
      }).pipe(Effect.provide(layer))
      assert.isAbove(days.length, 0)
      return (yield* seen).map((s) => s.body)
    })

  // Pinned, so a change that adds a request is seen: the calendar reads the lookup's kept answers.
  it.effect("a cold lookup and calendar make one request for a bare number and two for a unit", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* question({ postCode: "0000ZZ", houseNumber: "1" }), [body("1", null)])
      assert.deepStrictEqual(yield* question({ postCode: "0000ZZ", houseNumber: "2", houseLetter: "A" }), [body("2", null), body("2", "A")])
    }))

  it.effect("a unit whose second request fails is a short outage: never unitUnclear, never the first answer's days", () =>
    Effect.gen(function*() {
      const unit = { postCode: "0000ZZ", houseNumber: "2", houseLetter: "A" }
      for (const failed of [{ transportError: true } as const, { text: "busy", status: 503 }]) {
        const { result } = yield* outcome([known, failed], Retry.noRetries, unit)
        assert.isTrue(result.startsWith("unavailable(transient): address: "), result)
        assert.notInclude(result, "unitUnclear")
      }
      // The bare number's request failing first is the same outage; the unit is not asked after it.
      const first = yield* outcome([{ text: "busy", status: 503 }, known], Retry.noRetries, unit)
      assert.isTrue(first.result.startsWith("unavailable(transient): address: "), first.result)
      assert.strictEqual(first.seen.length, 1)
    }))

  it.effect("a unit's calendar whose second request fails is a short outage too, never the bare number's days", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      // The lookup's two answers, then, past the 30 seconds they are kept, the bare number again and a 503 for the unit.
      const { layer } = yield* scripted([known, known, known, { text: "busy", status: 503 }])
      const result = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Straatbeeld)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "2", houseLetter: "A" })))
        yield* TestClock.adjust("31 seconds")
        return yield* collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
      }).pipe(
        Effect.map((schedules) => `days: ${schedules.length}`),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}, ${e.reason}): ${e.detail}`)),
        Effect.provide(layer)
      )
      assert.isTrue(result.startsWith("unavailable(transient, upstreamError): calendar: "), result)
    }))

  it.effect("kept answers last 30 seconds: a calendar asked later asks Straatbeeld again", () =>
    Effect.gen(function*() {
      const bodies = yield* question({ postCode: "0000ZZ", houseNumber: "2", houseLetter: "A" }, "31 seconds")
      assert.deepStrictEqual(bodies, [body("2", null), body("2", "A"), body("2", null), body("2", "A")])
    }))
})

describe("answers", () => {
  it.effect("an address is found with a calendar, and with an empty one (PHP's empty array): its days are judged apart", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([calendarWith({ "2026": { "December": [day("2026-12-21")] } })])).result, "found")
      assert.strictEqual((yield* outcome([calendarWith([])])).result, "found")
    }))

  it.effect("only the exact 422 'no data' message is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([{ json: { message: Wire.NO_DATA }, status: 422 }])).result, "AddressNotFound")
      const other = yield* outcome([{ json: { message: "The house number field is required." }, status: 422 }])
      assert.isTrue(other.result.startsWith("unavailable(lasting): address: HTTP 422"), other.result)
      const page = yield* outcome([{ text: Wire.NO_DATA, status: 422 }])
      assert.isTrue(page.result.startsWith("unavailable(lasting): address: HTTP 422"), page.result)
    }))

  it.effect.each([
    ["a page that is not JSON", { text: "<html>maintenance</html>" }],
    ["JSON in another shape", { json: { data: [] } }],
    ["a non-empty list for collections", calendarWith([day("2026-12-21")])],
    ["a date that is not YYYY-MM-DD", calendarWith({ "2026": { "December": [day("21-12-2026")] } })],
    ["a date that is not real", calendarWith({ "2027": { "February": [day("2027-02-30")] } })],
    ["a date filed under another year", calendarWith({ "2027": { "December": [day("2026-12-21")] } })],
    ["a date filed under another month", calendarWith({ "2026": { "November": [day("2026-12-21")] } })],
    ["a month name Kliko does not know", calendarWith({ "2026": { "december": [day("2026-12-21")] } })],
    ["a date filed under another Dutch month", calendarWith({ "2027": { "Maart": [day("2027-04-06")] } })],
    ["a stream without a name", calendarWith({ "2026": { "December": [day("2026-12-21", "")] } })]
  ] as const)("%s is a lasting unreadable answer, never 'not found' or 'no pickups'", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))

  it.effect("a body past the cap is unreadable, not a shorter calendar", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ text: `{"collections":[],"pad":"${"x".repeat(600 * 1024)}"}`, headers: { "content-type": "application/json" } }])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))

  it.effect("a redirect is not followed", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([{ text: "", status: 302, headers: { location: "https://example.invalid/" } }])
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
      const { seen } = yield* outcome([{ text: "", status: 403 }, known], Retry.defaultPolicy)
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
    ["an unreadable body", calendarWith({ "2026": { "December": [day("0000ZZ")] } })]
  ] as const)("%s keeps neither the address nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "blocked")
    }))
})

describe("calendar", () => {
  /** The days after a lookup, with `calendarReply` as Straatbeeld's answer (read once, kept for the calendar), on 14 December 2026. */
  const daysAfterLookup = (calendarReply: Reply) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted([calendarReply])
      return yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Straatbeeld)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        return yield* collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
      }).pipe(
        Effect.map((schedules) => `days: ${schedules.flatMap((s) => s.dates).join(",")}`),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail}`)),
        Effect.provide(layer)
      )
    })

  it.effect("no day from today on (an empty grid, or past days only) is not published, never 'no pickups'", () =>
    Effect.gen(function*() {
      const notPublished = "unavailable(lasting): calendar: no day from today is published yet"
      assert.strictEqual(yield* daysAfterLookup(calendarWith([])), notPublished)
      assert.strictEqual(yield* daysAfterLookup(calendarWith({ "2026": { "December": [day("2026-12-13")] } })), notPublished)
    }))

  it.effect.each(Wire.MONTHS_DUTCH.map((month, index) => [month, `2027-${String(index + 1).padStart(2, "0")}-05`] as const))(
    "a day filed under the Dutch month %s is read",
    ([month, date]) =>
      Effect.gen(function*() {
        assert.strictEqual(yield* daysAfterLookup(calendarWith({ "2027": { [month]: [day(date)] } })), `days: ${date}`)
      })
  )

  it.effect("a day from today on is published, even outside the range asked", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* daysAfterLookup(calendarWith({ "2026": { "December": [day("2026-12-14")] } })), "days: 2026-12-14")
      assert.strictEqual(yield* daysAfterLookup(calendarWith({ "2026": { "December": [day("2026-12-13")] }, "2028": { "January": [day("2028-01-03")] } })), "days: ")
    }))

  it.effect("a postcode that loses its calendar between lookup and days is a lasting failure (addressGone), not 'no pickups'", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted([known, { json: { message: Wire.NO_DATA }, status: 422 }])
      const result = yield* Effect.gen(function*() {
        const collector = toCollector(Registry.entries[0], yield* Straatbeeld)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        // Past the 30 seconds an answer is kept, so the calendar asks again.
        yield* TestClock.adjust("31 seconds")
        return yield* collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
      }).pipe(
        Effect.map(() => "days"),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}, ${e.reason}): ${e.detail}`)),
        Effect.provide(layer)
      )
      assert.strictEqual(result, "unavailable(lasting, addressGone): calendar: unreadable response")
    }))
})
