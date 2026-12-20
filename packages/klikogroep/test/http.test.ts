/**
 * The wire: the portal's fixed host and client id, a GET with the postcode and
 * number in the path, no letter, no cookie, no Origin, no redirects followed,
 * no tracing; Kliko Groep's exact 412 answer as the only "not found", and
 * every other answer (another 412, another status, a page that is not JSON,
 * JSON in another shape, a day that is not a real date) an upstream failure,
 * typed, retried only when asking again can help, and never carrying the
 * address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { KlikoGroep, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)
const [oudeIJsselstreek] = Registry.entries
const maassluis = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "klikogroep-maassluis"))

const lookup = (input: Address.AddressInput, entry = oudeIJsselstreek) =>
  Effect.gen(function*() {
    const collector = toCollector(entry, yield* KlikoGroep)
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
        NotListed: (e) => Effect.succeed(e._tag),
        CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const known = { klikogroep: Testing.defaultKlikoGroep }
const notFound = { json: Testing.NOT_FOUND_BODY, status: 412 }
const calendarWith = (calendar: unknown) => ({ json: { calendar, translations: [] } })

describe("requests", () => {
  it.effect("GET the postcode and number from the portal's fixed host with its own client id: no letter, cookie, Origin, redirects or tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        method: "GET",
        url: "https://cp-oudeijsselstreek.klikocontainermanager.com/MyKliko/wasteCalendarJSON/454/0000ZZ/1",
        body: "",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-klikogroep/0.1.0 (+https://github.com/nkootstra/kliko)",
        origin: undefined,
        cookie: undefined
      }])
    }))

  it.effect("each portal is asked on its own host, with its own client id", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      yield* lookup({ postCode: "0000ZZ", houseNumber: "1" }, maassluis).pipe(Effect.provide(layer))
      assert.deepStrictEqual((yield* seen).map((s) => s.url), ["https://cp-maassluis.klikocontainermanager.com/MyKliko/wasteCalendarJSON/505/0000ZZ/1"])
    }))

  it.effect("a lookup and the calendar that follows make one request: the calendar reads the lookup's answer", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      const days = yield* Effect.gen(function*() {
        const collector = toCollector(oudeIJsselstreek, yield* KlikoGroep)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        return yield* collector.schedules({
          addressId: address.id,
          from: PlainDate.PlainDate.make("2026-12-14"),
          to: PlainDate.PlainDate.make("2027-12-31")
        })
      }).pipe(Effect.provide(layer))
      assert.isAbove(days.length, 0)
      assert.strictEqual((yield* seen).length, 1)
    }))

  it.effect("an answer kept for one portal is never read for another", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      yield* Effect.gen(function*() {
        const api = yield* KlikoGroep
        const there = toCollector(oudeIJsselstreek, api)
        const here = toCollector(maassluis, api)
        const [address] = yield* there.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        yield* here.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual((yield* seen).map((s) => new URL(s.url).host), [
        "cp-oudeijsselstreek.klikocontainermanager.com",
        "cp-maassluis.klikocontainermanager.com"
      ])
    }))
})

describe("answers", () => {
  it.effect("only Kliko Groep's exact 412 answer is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([notFound])).result, "AddressNotFound")
      const other = yield* outcome([{ json: { attribute: "zipCode", error: "invalidValue", messageImportant: false, message: null }, status: 412 }])
      assert.isTrue(other.result.startsWith("unavailable(lasting): address: HTTP 412"), other.result)
      const extra = yield* outcome([{ json: { attribute: "jsonInput", error: "invalidValue", messageImportant: false, message: null, hint: "x" }, status: 412 }])
      assert.isTrue(extra.result.startsWith("unavailable(lasting): address: HTTP 412"), extra.result)
      const page = yield* outcome([{ text: JSON.stringify(Testing.NOT_FOUND_BODY), status: 412 }])
      assert.isTrue(page.result.startsWith("unavailable(lasting): address: HTTP 412"), page.result)
    }))

  it.effect("an address is found with an empty calendar too (`[]` or `{}`): its days are judged apart", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([calendarWith([])])).result, "found")
      assert.strictEqual((yield* outcome([calendarWith({})])).result, "found")
    }))

  it.effect.each([
    ["a page that is not JSON", { text: "<html>maintenance</html>" }],
    ["JSON in another shape", { json: { data: [] } }],
    ["a non-empty list for the calendar", calendarWith([{ "2026-12-21": { rest: { isException: false } } }])],
    ["a day that is not YYYY-MM-DD", calendarWith({ "21-12-2026": { rest: { isException: false } } })],
    ["a day that is not real", calendarWith({ "2027-02-30": { rest: { isException: false } } })],
    ["a day without a stream", calendarWith({ "2026-12-21": {} })],
    ["a stream without its flag", calendarWith({ "2026-12-21": { rest: {} } })],
    ["a stream without a code", calendarWith({ "2026-12-21": { "": { isException: false } } })]
  ] as const)("%s is a lasting unreadable answer, never 'not found' or 'no pickups'", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))

  it.effect("a body past the cap is unreadable, not a shorter calendar", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ text: `{"calendar":[],"pad":"${"x".repeat(300 * 1024)}"}`, headers: { "content-type": "application/json" } }])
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
    ["an unreadable body", calendarWith({ "0000ZZ": { rest: { isException: false } } })]
  ] as const)("%s keeps neither the address, the URL nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "wasteCalendarJSON")
      assert.notInclude(result, "blocked")
    }))
})

describe("calendar", () => {
  /** The days after a lookup on 14 December 2026, with `reply` as the portal's answer for both. */
  const daysWith = (reply: Reply, to = "2028-12-31") =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted([reply])
      return yield* Effect.gen(function*() {
        const collector = toCollector(oudeIJsselstreek, yield* KlikoGroep)
        const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
        return yield* collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make(to) })
      }).pipe(
        Effect.map((schedules) => `days: ${schedules.flatMap((s) => s.dates).join(",")}`),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}, ${e.reason}): ${e.detail}`)),
        Effect.provide(layer)
      )
    })
  const on = (...days: ReadonlyArray<string>) => calendarWith(Object.fromEntries(days.map((d) => [d, { rest: { isException: false } }])))

  it.effect("no day at all is one collection Kliko cannot date (no_days_published), never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      for (const empty of [[], {}]) {
        const { layer } = yield* scripted([calendarWith(empty)])
        const schedules = yield* Effect.gen(function*() {
          const collector = toCollector(oudeIJsselstreek, yield* KlikoGroep)
          const [address] = yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
          return yield* collector.schedules({ addressId: address.id, from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-12-31") })
        }).pipe(Effect.provide(layer))
        assert.deepStrictEqual(
          Arr.map(schedules, (s) => [PickupType.key(s.type), s.dates.length, s.unresolved]),
          [[PickupType.key(PickupType.PickupType.cases.Unknown.make({ text: oudeIJsselstreek.noDaysPublished })), 0, "no_days_published"]]
        )
      }
    }))

  it.effect("past days only is not published, never 'no pickups'", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* daysWith(on("2026-01-05", "2026-12-13")), "unavailable(lasting, notPublished): calendar: no day from today is published yet")
    }))

  it.effect("shows days only through 31 December of the last year with December days", () =>
    Effect.gen(function*() {
      // 2027 runs to December; 2028 is listed only in January, so it is not shown as a year with fewer pickups.
      assert.strictEqual(yield* daysWith(on("2026-12-15", "2027-12-28", "2028-01-04")), "days: 2026-12-15,2027-12-28")
      // No December day at all: shown as listed.
      assert.strictEqual(yield* daysWith(on("2027-01-04", "2027-02-01")), "days: 2027-01-04,2027-02-01")
    }))

  it.effect("an address that is unknown by the calendar read is a failure, not 'no pickups'", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted([notFound])
      const result = yield* Effect.gen(function*() {
        const collector = toCollector(oudeIJsselstreek, yield* KlikoGroep)
        return yield* collector.schedules({
          addressId: Address.AddressId.make("0000ZZ:1"),
          from: PlainDate.PlainDate.make("2026-12-14"),
          to: PlainDate.PlainDate.make("2027-12-31")
        })
      }).pipe(
        Effect.map(() => "days"),
        Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable: ${e.reason}`)),
        Effect.provide(layer)
      )
      assert.strictEqual(result, "unavailable: addressGone")
    }))
})
