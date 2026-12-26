/**
 * The GRIP-wagen's days, from ROVA's GRIP endpoint: listed days only, a
 * municipality without one, and every way the endpoint can fail, which must
 * never turn into a calendar without the truck or a bin to put out.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { Registry, Retry, Rova, Testing, toCollector } from "../src/index.ts"

const GRIP = "/api/my-rova/grip/location"

/** The in-memory ROVA, with the GRIP endpoint answering `reply` instead. */
const withGrip = (reply: (request: HttpClientRequest.HttpClientRequest) => HttpClientResponse.HttpClientResponse) =>
  Rova.layerWith({}).pipe(
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request, url) =>
        url.pathname === GRIP ? Effect.succeed(reply(request)) : Testing.respond(Testing.defaultRova)(request, url))
    )),
    Layer.provide(Retry.layer(Retry.noRetries))
  )

const json = (status: number, body: unknown) => (request: HttpClientRequest.HttpClientRequest) =>
  Testing.jsonResponse(request, status, body)

const location = (nextDate: string | null, fullSchedule: ReadonlyArray<string>) => ({
  id: 1,
  title: "Testplein",
  municipalityId: 21,
  location: { lat: 0, lng: 0 },
  scheduleText: "Zaterdag (elke week) 13:00 - 16:00",
  nextDate: nextDate === null ? null : { date: nextDate, openingHours: "13:00 - 16:00" },
  fullSchedule
})

const days = (from: string, to: string) =>
  Effect.gen(function*() {
    const collector = toCollector(Registry.registry, yield* Rova)
    return yield* collector.schedules({
      addressId: Address.AddressId.make("0000ZZ:1:"),
      from: PlainDate.PlainDate.make(from),
      to: PlainDate.PlainDate.make(to)
    })
  })

interface Schedule { readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }
const dropOffs = (schedules: ReadonlyArray<Schedule>): ReadonlyArray<string> =>
  Arr.flatMap(Arr.filter(schedules, (s: Schedule) => !PickupType.isKerbside(s.type)), (s: Schedule) => s.dates)

describe("the GRIP-wagen", () => {
  it.effect("lists exactly the days ROVA lists, the next visit included, as a drop-off", () =>
    Effect.gen(function*() {
      const got = yield* days("2026-12-14", "2027-01-31")
      assert.deepStrictEqual(dropOffs(got), ["2026-12-19", "2026-12-26", "2027-01-02"])
      // Nothing is worked out from the schedule text ("elke week"): no 9 January.
      assert.notInclude(dropOffs(got), "2027-01-09")
      assert.isTrue(Arr.every(Arr.filter(got, (s) => !PickupType.isKerbside(s.type)), (s) => PickupType.key(s.type) === "MOBILE_DROP_OFF"))
    }).pipe(Effect.provide(withGrip(json(200, location("2027-01-02", ["2026-12-19", "2026-12-26"]))))))

  it.effect("is absent where the municipality has none (204), and the bins still show", () =>
    Effect.gen(function*() {
      const got = yield* days("2026-12-14", "2026-12-31")
      assert.deepStrictEqual(dropOffs(got), [])
      assert.isAbove(got.length, 0)
    }).pipe(Effect.provide(withGrip((request) => HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))))))

  it.effect.each([
    ["an outage", json(503, { error: "down" })],
    ["another 500", json(500, { error: "boom" })],
    ["'unknown address' for an address ROVA knew", json(500, { error: "Invalid address", code: "ADDRESS_INVALID" })],
    ["an unreadable answer", json(200, { nextDate: "soon" })],
    ["a day with a time", json(200, location(null, ["2026-12-19T13:00:00Z"]))]
  ] as const)("makes the calendar unavailable on %s, never a calendar without the truck", ([, reply]) =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(days("2026-12-14", "2026-12-31"))
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }).pipe(Effect.provide(withGrip(reply))))
})

describe("an address GRIP refuses", () => {
  it.effect("says GRIP refused an address ROVA's lookup found, never that ROVA no longer knows it", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(days("2026-12-14", "2026-12-31"))
      assert.deepStrictEqual(
        error._tag === "CollectorUnavailable" ? [error.reason, error.transient, error.detail, error.issue] : [error._tag],
        ["addressGone", false, "grip: unreadable response", "GRIP refuses an address ROVA's lookup found"]
      )
    }).pipe(Effect.provide(withGrip(json(500, { error: "Invalid address", code: "ADDRESS_INVALID" })))))

  it.effect("is only GRIP's own answer: the address endpoint's 404 'adres_niet_gevonden' from GRIP is an HTTP error", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(days("2026-12-14", "2026-12-31"))
      assert.deepStrictEqual(
        error._tag === "CollectorUnavailable" ? [error.reason, error.detail] : [error._tag],
        ["refused", "grip: HTTP 404"]
      )
    }).pipe(Effect.provide(withGrip(json(404, { status: 404, error: "adres_niet_gevonden" })))))
})

describe("an address ROVA no longer knows", () => {
  it.effect("is gone when the calendar is empty and the lookup no longer finds it, even with no GRIP-wagen to ask about", () =>
    Effect.gen(function*() {
      const collector = toCollector(Registry.registry, yield* Rova)
      const error = yield* Effect.flip(collector.schedules({
        addressId: Address.AddressId.make("0000ZZ:9:"),
        from: PlainDate.PlainDate.make("2026-12-14"),
        to: PlainDate.PlainDate.make("2027-01-31")
      }))
      assert.deepStrictEqual(error._tag === "CollectorUnavailable" ? [error.reason, error.detail] : [error._tag], ["addressGone", "calendar: unreadable response"])
    }).pipe(Effect.provide(withGrip((request) => HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))))))
})
