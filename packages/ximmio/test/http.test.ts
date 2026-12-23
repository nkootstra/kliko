/**
 * The SDK against recorded upstream responses (see test/fixtures; the address
 * data in them is invented, the envelopes and error bodies are real).
 */
import { assert, describe, it } from "@effect/vitest"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { Address, Calendar, Collector, PickupType, PlainDate, ResponseCache, SealedStore, Testing as CoreTesting, transientOf } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Exit from "effect/Exit"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Option from "effect/Option"
import { collectorsFor, Retry, Tenant, type TenantApi, toCollector, Ximmio } from "../src/index.ts"
import error102 from "./fixtures/error.102-missing-parameter.json" with { type: "json" }
import error103 from "./fixtures/error.103-invalid-date.json" with { type: "json" }
import error163 from "./fixtures/error.163-malformed-body.json" with { type: "json" }
import error164 from "./fixtures/error.164-unknown-company.json" with { type: "json" }
import error405 from "./fixtures/error.405.json" with { type: "json" }
import addressLetterA from "./fixtures/fetch-address.letter-a.json" with { type: "json" }
import addressMultiple from "./fixtures/fetch-address.multiple.json" with { type: "json" }
import addressNotFound from "./fixtures/fetch-address.not-found.json" with { type: "json" }
import addressOk from "./fixtures/fetch-address.ok.json" with { type: "json" }
import calendarEmpty from "./fixtures/get-calendar.empty.json" with { type: "json" }
import calendarOk from "./fixtures/get-calendar.ok.json" with { type: "json" }
import calendarUnknown from "./fixtures/get-calendar.unknown-type.json" with { type: "json" }
import { defaultCompanyCode, type Reply, scripted, twente, twenteApi, twenteCollector } from "./helpers.ts"

const withReplies = <A, E>(
  replies: ReadonlyArray<Reply>,
  body: (sdk: TenantApi) => Effect.Effect<A, E>
) =>
  Effect.gen(function*() {
    const { layer, requests } = yield* scripted(replies)
    const result = yield* Effect.gen(function*() {
      return yield* body(yield* twenteApi)
    }).pipe(Effect.provide(layer))
    return { result, requests: yield* requests }
  })

/**
 * The full path a consumer takes: Twente Milieu's collector under an uncached
 * `Calendar`, with `0000ZZ` placed in a municipality Twente Milieu serves.
 */
/** No address register: these lookups never reach the field-split guard. */
const noRegister = { name: "none", addresses: () => Effect.succeed([]) }

const resolve = (input: Address.AddressInput) => (api: TenantApi) =>
  Effect.gen(function*() {
    const calendar = yield* Effect.service(Calendar.Calendar)
    return (yield* calendar.resolve(input)).address
  }).pipe(
    Effect.provide(
      Calendar.layerOf(toCollector(twente, api, noRegister)).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [twente.served[0]] }))
      )
    )
  )

/** Raw `FetchAdress` for a valid input. */
const rawLookup = (input: Address.AddressInput) => (sdk: TenantApi) =>
  Effect.flatMap(Effect.orDie(Address.toQuery(input)), sdk.fetchAddress)

const addressId = Address.AddressId.make("1000000001")
const d = (s: string) => PlainDate.PlainDate.make(s)

describe("fetchAddress", () => {
  it.effect("resolves an address and sends the documented request", () =>
    Effect.gen(function*() {
      const { result, requests } = yield* withReplies([{ json: addressOk }], resolve({ postCode: "0000 zz", houseNumber: 1 }))
      const plain: Record<string, unknown> = { ...result }
      assert.deepStrictEqual(plain, {
        id: "1000000001",
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
      const [request] = requests
      assert.strictEqual(request?.url, "https://wasteapi.ximmio.com/api/FetchAdress")
      assert.deepStrictEqual(JSON.parse(request?.body ?? ""), {
        houseNumber: "1",
        companyCode: defaultCompanyCode,
        postCode: "0000ZZ",
        houseLetter: ""
      })
      assert.match(request?.headers["user-agent"] ?? "", /^kliko-ximmio\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/nkootstra\/kliko\)$/)
      // The address is in the body: a 307/308 must never re-send it to another host.
      assert.strictEqual(request?.redirect, "manual")
      assert.strictEqual(request?.headers["content-type"], "application/json")
    }))

  it.effect("reads addresses from tenants that send coordinates as text (Blink, Avalex and others)", () =>
    Effect.gen(function*() {
      const [address] = addressOk.dataList
      const textCoordinates = {
        ...addressOk,
        dataList: [{ ...address, AddressType: null, Latitude: "52.0000000", Longitude: "6.0000000" }]
      }
      const { result } = yield* withReplies([{ json: textCoordinates }], resolve({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(result.id, "1000000001")
    }))

  it.effect("turns an empty dataList into AddressNotFound", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: addressNotFound }],
        (sdk) => resolve({ postCode: "0000ZZ", houseNumber: "9", houseLetter: "b" })(sdk).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "AddressNotFound")
      assert.strictEqual(result.message, "No address found for 0000ZZ 9B")
    }))

  it.effect("picks the exact unit from a building's addresses", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: addressMultiple }],
        resolve({ postCode: "0000ZZ", houseNumber: "1", houseLetter: "a", addition: "2" })
      )
      assert.strictEqual(result.id, "1000000003")
      assert.strictEqual(Address.format(result), "Teststraat 1A-2, 0000ZZ Testdorp")
    }))

  it.effect("picks the base address when no letter is given and it exists", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies([{ json: addressMultiple }], resolve({ postCode: "0000ZZ", houseNumber: "1" }))
      assert.strictEqual(result.id, "1000000001")
    }))

  it.effect("reports AmbiguousAddress with the candidates when nothing matches exactly", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: addressLetterA }],
        (sdk) => resolve({ postCode: "0000ZZ", houseNumber: "1", houseLetter: "A" })(sdk).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "AmbiguousAddress")
      if (result._tag === "AmbiguousAddress") assert.deepStrictEqual(result.candidates, ["1A-1", "1A-2"])
    }))

  it.effect("reports AddressNotFound for an addition that is not there", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: addressLetterA }],
        (sdk) => resolve({ postCode: "0000ZZ", houseNumber: "1", houseLetter: "A", addition: "9" })(sdk).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "AddressNotFound")
    }))

  it.effect("rejects invalid input before calling upstream", () =>
    Effect.gen(function*() {
      const { result, requests } = yield* withReplies(
        [{ json: addressOk }],
        (sdk) => resolve({ postCode: "00 00ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "InvalidParameters")
      assert.strictEqual(requests.length, 0)
    }))
})

describe("status:false with HTTP 200", () => {
  it.effect.each([
    [error102, 102, "a required parameter is missing", 1],
    [error103, 103, "a date is not formatted as YYYY-MM-DD", 1],
    [error163, 163, "the request body is malformed", 1],
    // 164 is Ximmio's outage for a registered tenant (the owner's decision, 19 December 2026): retried as a 503 is.
    [error164, 164, "the company code is unknown", 4]
  ] as const)("maps code %#", ([fixture, code, meaning, attempts]) =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ json: fixture }],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("5 minutes")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result._tag, "UpstreamRejected")
      if (result._tag === "UpstreamRejected") {
        assert.strictEqual(result.messageCode, code)
        assert.strictEqual(result.meaning, meaning)
        assert.strictEqual(result.description, null)
      }
      assert.strictEqual(requests.length, attempts, "only an outage (164) is asked again")
    }))
})

describe("getCalendar", () => {
  it.effect("decodes, sorts and flattens pickups as Amsterdam calendar dates", () =>
    Effect.gen(function*() {
      const { result, requests } = yield* withReplies(
        [{ json: calendarOk }],
        (sdk) => Effect.map(sdk.getCalendar({ addressId, from: d("2026-12-01"), to: d("2027-01-10") }), Calendar.flatten)
      )
      assert.deepStrictEqual(JSON.parse(requests[0]?.body ?? ""), {
        uniqueAddressID: "1000000001",
        companyCode: defaultCompanyCode,
        startDate: "2026-12-01",
        endDate: "2027-01-10"
      })
      const firstWeeks = result.filter((p) => p.date <= "2026-12-16").map((p) => `${p.date} ${p.type._tag}`)
      assert.deepStrictEqual(firstWeeks, [
        "2026-12-04 Grey",
        "2026-12-07 Green",
        "2026-12-11 Packages",
        "2026-12-16 Paper"
      ])
      assert.isTrue(result.some((p) => p.date === "2027-01-02" && p.type._tag === "Grey"), "holiday shift kept")
      assert.isTrue(result.some((p) => p.date === "2027-01-09" && p.type._tag === "Tree"))
    }))

  it.effect("keeps an unknown pickup type", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: calendarUnknown }],
        (sdk) => sdk.getCalendar({ addressId, from: d("2026-12-01"), to: d("2027-01-10") })
      )
      const unknown = result.find((s) => s.type._tag === "Unknown")
      assert.deepStrictEqual(unknown?.type, { _tag: "Unknown", text: "BULKLITTER" })
    }))

  it.effect("returns an empty list for an empty dataList", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: calendarEmpty }],
        (sdk) => sdk.getCalendar({ addressId, from: d("2026-12-01"), to: d("2026-12-02") })
      )
      assert.deepStrictEqual(result, [])
    }))

  it.effect("refuses a range that ends before it starts", () =>
    Effect.gen(function*() {
      const { result, requests } = yield* withReplies(
        [{ json: calendarEmpty }],
        (sdk) => sdk.getCalendar({ addressId, from: d("2026-12-02"), to: d("2026-12-01") }).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "InvalidParameters")
      assert.strictEqual(requests.length, 0)
    }))
})

describe("decode errors", () => {
  it.effect("keeps no raw payload when the body is not JSON", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ text: "<html>maintenance</html>" }],
        (sdk) => sdk.getCalendar({ addressId, from: d("2026-12-01"), to: d("2026-12-02") }).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "UpstreamDecodeError")
      if (result._tag === "UpstreamDecodeError") assert.notInclude(JSON.stringify(result), "maintenance")
    }))

  it.effect("fails when an item breaks the schema (pickup date in another format)", () =>
    Effect.gen(function*() {
      const broken = { ...calendarOk, dataList: [{ ...calendarOk.dataList[0], pickupDates: ["04-12-2026"] }] }
      const { result } = yield* withReplies(
        [{ json: broken }],
        (sdk) => sdk.getCalendar({ addressId, from: d("2026-12-01"), to: d("2026-12-31") }).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "UpstreamDecodeError")
      if (result._tag === "UpstreamDecodeError") {
        // Where it broke, but never the value: a response can echo an address.
        assert.include(result.issue, "pickupDates")
        assert.notInclude(JSON.stringify(result), "04-12-2026")
      }
    }))

  it.effect("fails when an address lacks its UniqueId", () =>
    Effect.gen(function*() {
      const { UniqueId: _, ...withoutId } = addressOk.dataList[0]!
      const { result } = yield* withReplies(
        [{ json: { ...addressOk, dataList: [withoutId] } }],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "UpstreamDecodeError")
    }))
})

describe("HTTP errors and retries", () => {
  it.effect("does not retry a 4xx", () =>
    Effect.gen(function*() {
      const { result, requests } = yield* withReplies(
        [{ json: error405, status: 405 }],
        (sdk) => sdk.getCalendar({ addressId, from: d("2026-12-01"), to: d("2026-12-02") }).pipe(Effect.flip)
      )
      assert.strictEqual(result._tag, "UpstreamHttpError")
      if (result._tag === "UpstreamHttpError") {
        assert.strictEqual(result.status, 405)
        assert.notInclude(JSON.stringify(result), "does not support http method")
      }
      assert.strictEqual(requests.length, 1)
    }))

  it.effect("retries 503s with backoff and then succeeds", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ text: "busy", status: 503 }, { text: "busy", status: 503 }, { json: addressOk }],
        rawLookup({ postCode: "0000ZZ", houseNumber: "1" })
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("200 millis")
      assert.isUndefined(fiber.pollUnsafe(), "still waiting on the first backoff (>= 200 ms)")
      yield* TestClock.adjust("10 seconds")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result[0].id, "1000000001")
      assert.strictEqual(requests.length, 3)
    }))

  it.effect("gives up after three retries of a transient error", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ text: "bad gateway", status: 502 }],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result._tag, "UpstreamHttpError")
      assert.strictEqual(requests.length, 4)
    }))

  it.effect("does not retry when Ximmio asks for a longer wait than a request can take", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ text: "slow down", status: 429, headers: { "retry-after": "60" } }, { json: addressOk }],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result._tag, "UpstreamHttpError")
      if (result._tag === "UpstreamHttpError") assert.strictEqual(result.retryAfterSeconds, 60)
      assert.strictEqual(requests.length, 1)
    }))

  it.effect("waits at least the Retry-After Ximmio asked for before asking again", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ text: "slow down", status: 429, headers: { "retry-after": "2" } }, { json: addressOk }],
        rawLookup({ postCode: "0000ZZ", houseNumber: "1" })
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1900 millis")
      assert.isUndefined(fiber.pollUnsafe(), "the backoff (about 250 ms) is stretched to the 2 s Ximmio asked for")
      yield* TestClock.adjust("200 millis")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result[0].id, "1000000001")
      assert.strictEqual(requests.length, 2)
    }))

  it.effect("retries transport errors", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ transportError: true }, { json: addressOk }],
        rawLookup({ postCode: "0000ZZ", houseNumber: "1" })
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("10 seconds")
      const { requests } = yield* Fiber.join(fiber)
      assert.strictEqual(requests.length, 2)
    }))

  it.effect("times out a hanging request, then retries it once only", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ hang: true }],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("9 seconds")
      assert.isUndefined(fiber.pollUnsafe(), "still inside the 10 s timeout")
      yield* TestClock.adjust("2 minutes")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result._tag, "TransportError")
      if (result._tag === "TransportError") assert.strictEqual(result.reason, "timeout")
      // Upstream.budgeted: no retry starts once one timeout has passed since the first failure.
      assert.strictEqual(requests.length, 2)
    }))

  // Attempts per failure class when every attempt fails the same way: the table in the PR, pinned.
  it.effect.each([
    ["503", "UpstreamHttpError", 4, { text: "busy", status: 503 }],
    ["502", "UpstreamHttpError", 4, { text: "bad gateway", status: 502 }],
    ["429, Retry-After 2", "UpstreamHttpError", 4, { text: "slow down", status: 429, headers: { "retry-after": "2" } }],
    ["429, Retry-After 60", "UpstreamHttpError", 1, { text: "slow down", status: 429, headers: { "retry-after": "60" } }],
    ["503, Retry-After 60", "UpstreamHttpError", 1, { text: "busy", status: 503, headers: { "retry-after": "60" } }],
    ["404", "UpstreamHttpError", 1, { text: "missing", status: 404 }],
    ["an unreadable body", "UpstreamDecodeError", 1, { text: "<html>", status: 200 }],
    ["status: false, code 164 (an outage)", "UpstreamRejected", 4, { json: { status: false, messageCode: 164, dataList: null } }],
    ["status: false, code 163 (an answer)", "UpstreamRejected", 1, { json: { status: false, messageCode: 163, dataList: null } }],
    ["a network error", "TransportError", 4, { transportError: true }],
    ["a timeout", "TransportError", 2, { hang: true }]
  ] as const)("asks Ximmio %s: fails as %s after %i attempt(s)", ([, tag, attempts, reply]) =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [reply],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("5 minutes")
      const { result, requests } = yield* Fiber.join(fiber)
      assert.strictEqual(result._tag, tag)
      assert.strictEqual(requests.length, attempts)
    }))

  it.effect("never sleeps past the retry budget: a Retry-After longer than the request timeout fails at once", () =>
    Effect.gen(function*() {
      const { layer, requests } = yield* scripted(
        [{ text: "slow down", status: 429, headers: { "retry-after": "3" } }, { json: addressOk }],
        { requestTimeout: Duration.seconds(2) }
      )
      const fiber = yield* Effect.gen(function*() {
        const sdk = yield* twenteApi
        return yield* Effect.flip(rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk))
      }).pipe(Effect.provide(layer), Effect.forkChild)
      // No time passes: the 3 s wait would end past the 2 s budget (Upstream.budgeted), so it is never slept.
      yield* TestClock.adjust("0 millis")
      assert.isDefined(fiber.pollUnsafe(), "failed without waiting")
      const error = yield* Fiber.join(fiber)
      assert.strictEqual(error._tag, "UpstreamHttpError")
      assert.strictEqual((yield* requests).length, 1)
    }))

  it.effect("uses a retry policy provided under the SDK layer", () =>
    Effect.gen(function*() {
      const { layer, requests } = yield* scripted([{ text: "busy", status: 503 }, { json: addressOk }])
      const result = yield* Effect.gen(function*() {
        const sdk = yield* twenteApi
        return yield* Effect.flip(rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk))
      }).pipe(Effect.provide(layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))))
      assert.strictEqual(result._tag, "UpstreamHttpError")
      assert.strictEqual((yield* requests).length, 1)
    }))

  it.effect("does not retry AddressNotFound", () =>
    Effect.gen(function*() {
      const { requests } = yield* withReplies(
        [{ json: addressNotFound }],
        (sdk) => rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(sdk).pipe(Effect.flip)
      )
      assert.strictEqual(requests.length, 1)
    }))
})

describe("raw operations", () => {
  it.effect("fetchAddress returns every candidate", () =>
    Effect.gen(function*() {
      const query = Schema.decodeUnknownSync(Address.AddressQuery)({ postCode: "0000ZZ", houseNumber: "1" })
      const { result } = yield* withReplies([{ json: addressMultiple }], (sdk) => sdk.fetchAddress(query))
      assert.deepStrictEqual(result.map((a) => a.id), ["1000000001", "1000000002", "1000000003", "1000000004"])
    }))
})

describe("layers", () => {
  it.effect("layerTest needs nothing else", () =>
    Effect.gen(function*() {
      const [address] = yield* rawLookup({ postCode: "0000ZZ", houseNumber: "1" })(yield* twenteApi)
      assert.strictEqual(address.street, "Teststraat")
    }).pipe(Effect.provide(Ximmio.layerTest())))
})

describe("the WasteCollector adapter", () => {
  const viaCollector = (replies: ReadonlyArray<Reply>) =>
    Effect.gen(function*() {
      const { layer } = yield* scripted(replies)
      return yield* Effect.gen(function*() {
        const twente = yield* twenteCollector
        const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
        return yield* Effect.flip(twente.findAddresses(query))
      }).pipe(Effect.provide(layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))))
    })

  it.effect("names itself; the id is part of every cache key", () =>
    Effect.gen(function*() {
      const twente = yield* twenteCollector
      assert.deepStrictEqual([twente.id, twente.name], ["twentemilieu", "Twente Milieu"])
    }).pipe(Effect.provide(Ximmio.layerTest())))

  it.effect.each([
    [{ text: "busy", status: 503 }, true, "fetchAddress: HTTP 503", "upstreamError"],
    [{ transportError: true }, true, "fetchAddress: network", "network"],
    [{ json: error405, status: 405 }, false, "fetchAddress: HTTP 405", "refused"],
    [{ json: error164 }, true, "fetchAddress: rejected (code 164, the company code is unknown)", "upstreamError"],
    [{ json: error163 }, false, "fetchAddress: rejected (code 163, the request body is malformed)", "refused"],
    [{ text: "<html>maintenance</html>" }, false, "fetchAddress: unreadable response", "unreadable"]
  ] as const)("reports %o as CollectorUnavailable (transient: %s)", ([reply, transient, detail, reason]) =>
    Effect.gen(function*() {
      const error = yield* viaCollector([reply])
      assert.strictEqual(error._tag, "CollectorUnavailable")
      if (error._tag === "CollectorUnavailable") {
        assert.strictEqual(error.collector, "Twente Milieu")
        assert.strictEqual(error.transient, transient)
        assert.strictEqual(error.reason, reason)
        assert.isTrue(Option.contains(transientOf(error.reason), error.transient), "transient as the reason says")
        assert.isTrue(error.detail.startsWith(detail), error.detail)
        assert.notInclude(error.detail, "0000ZZ", "never echoes the address")
        assert.notInclude(error.detail, "maintenance", "never echoes the payload")
      }
    }))

  /**
   * Twente Milieu's collector under the sealed cache: Ximmio answers the address and a calendar, then every later
   * request with `rejection`. A day past the window's 12 hours, the calendar is asked again.
   */
  const afterADay = (rejection: unknown) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-01T08:00:00Z")))
      const { layer, requests } = yield* scripted([{ json: addressOk }, { json: calendarOk }, { json: rejection }])
      const onTheSecond = Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        return Arr.map(yield* calendar.on(home, d("2026-12-04")), PickupType.key)
      })
      return yield* Effect.gen(function*() {
        const first = yield* onTheSecond
        yield* TestClock.adjust("1 day")
        const before = (yield* requests).length
        const again = yield* Effect.exit(onTheSecond)
        return { first, again, asked: (yield* requests).length - before }
      }).pipe(
        Effect.provide(
          Calendar.layerOf(toCollector(twente, yield* Effect.provide(twenteApi, layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)))), noRegister))
            .pipe(
              Layer.provide(ResponseCache.layer({ secret: Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234")) })),
              Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [twente.served[0]] })),
              Layer.provide(KVS.layerMemory)
            )
        )
      )
    })

  it.effect("serves the stale calendar while Ximmio answers 164 (an outage, the owner's decision of 19 December 2026)", () =>
    Effect.gen(function*() {
      const { first, again, asked } = yield* afterADay(error164)
      assert.deepStrictEqual(first, ["GREY"])
      assert.strictEqual(asked, 1, "the stale window was refetched, and Ximmio refused it")
      assert.isTrue(Exit.isSuccess(again), "a 164 lets the stale answer stand in")
      if (Exit.isSuccess(again)) assert.deepStrictEqual(again.value, ["GREY"])
    }))

  it.effect("does not serve the stale calendar when Ximmio rejects the request for another reason (163)", () =>
    Effect.gen(function*() {
      const { first, again, asked } = yield* afterADay(error163)
      assert.deepStrictEqual(first, ["GREY"])
      assert.strictEqual(asked, 1)
      assert.isTrue(Exit.isFailure(again), "a rejection that is an answer is never hidden behind stale data")
      if (Exit.isFailure(again)) {
        const error = Cause.findErrorOption(again.cause)
        assert.isTrue(Option.isSome(error) && error.value._tag === "CollectorUnavailable" && !error.value.transient)
      }
    }))

  it.effect("passes AddressNotFound through", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* viaCollector([{ json: addressNotFound }]))._tag, "AddressNotFound")
    }))
})

describe("a tenant that refuses an address it does not know (Area Reiniging, ACV)", () => {

  /** The tenant's collector (Area's by default), asked for `0000ZZ 1` (or the unit given), over scripted replies. */
  const ask = (replies: ReadonlyArray<Reply>, unit: { readonly houseLetter?: string; readonly addition?: string } = {}, id = "area") =>
    Effect.gen(function*() {
      const tenant = Option.getOrThrow(Arr.findFirst(Tenant.tenants, (t) => t.id === id))
      const { layer, requests } = yield* scripted(replies)
      const fiber = yield* Effect.gen(function*() {
        const [collector] = yield* collectorsFor([tenant])
        const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1", ...unit }))
        return yield* Effect.exit(Effect.flatMap(collector.findAddresses(query), (rows) => Collector.selectAddress(query, rows)))
      }).pipe(Effect.provide(layer), Effect.forkChild)
      yield* TestClock.adjust("5 minutes")
      const exit = yield* Fiber.join(fiber)
      const outcome = Exit.isSuccess(exit) ? exit.value.id : Option.getOrThrow(Cause.findErrorOption(exit.cause))
      return { outcome, asked: Arr.map(yield* requests, (r) => r.url.split("/").pop()) }
    })
  const tagOf = (outcome: string | { readonly _tag: string }): string => typeof outcome === "string" ? outcome : outcome._tag

  it.effect("reads its 164 as not found after three refusals, with Ximmio recognising it between each", () =>
    Effect.gen(function*() {
      const { outcome, asked } = yield* ask([{ json: error164 }, { json: calendarEmpty }, { json: error164 }, { json: calendarEmpty }, { json: error164 }])
      assert.strictEqual(tagOf(outcome), "AddressNotFound")
      assert.deepStrictEqual(asked, ["FetchAdress", "GetCalendar", "FetchAdress", "GetCalendar", "FetchAdress"])
    }))

  it.effect("waits half a second before each new lookup, so a short outage does not cover all three", () =>
    Effect.gen(function*() {
      const { layer, requests } = yield* scripted([{ json: error164 }, { json: calendarEmpty }, { json: error164 }, { json: calendarEmpty }, { json: error164 }])
      const fiber = yield* Effect.gen(function*() {
        const [collector] = yield* collectorsFor([Option.getOrThrow(Arr.findFirst(Tenant.tenants, (t) => t.id === "area"))])
        return yield* Effect.exit(collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))))
      }).pipe(Effect.provide(layer), Effect.forkChild)
      yield* TestClock.adjust("499 millis")
      assert.strictEqual((yield* requests).length, 2)
      yield* TestClock.adjust("1 millis")
      assert.strictEqual((yield* requests).length, 4)
      yield* TestClock.adjust("500 millis")
      assert.strictEqual((yield* requests).length, 5)
      yield* Fiber.join(fiber)
    }))

  it.effect("keeps a 164 an outage when Ximmio does not recognise it either", () =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([{ json: error164 }])
      assert.strictEqual(tagOf(outcome), "CollectorUnavailable")
      assert.deepInclude(outcome, { transient: true, reason: "upstreamError" })
    }))

  it.effect("keeps it an outage when Ximmio stops recognising it between two refusals", () =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([{ json: error164 }, { json: calendarEmpty }, { json: error164 }, { json: error164 }])
      assert.strictEqual(tagOf(outcome), "CollectorUnavailable")
    }))

  it.effect("takes the address when only the third answer has it", () =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([{ json: error164 }, { json: calendarEmpty }, { json: error164 }, { json: calendarEmpty }, { json: addressOk }])
      assert.strictEqual(tagOf(outcome), "1000000001")
    }))

  it.effect("reads no other rejection as not found (163)", () =>
    Effect.gen(function*() {
      const { asked, outcome } = yield* ask([{ json: error163 }, { json: calendarEmpty }])
      assert.strictEqual(tagOf(outcome), "CollectorUnavailable")
      assert.deepStrictEqual(asked, ["FetchAdress"])
    }))

  it.effect("takes the address when the second answer has it (an outage from one call to the next)", () =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([{ json: error164 }, { json: calendarEmpty }, { json: addressOk }])
      assert.strictEqual(tagOf(outcome), "1000000001")
    }))

  it.effect("is unavailable, not not-found, when the check itself fails", () =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([{ json: error164 }, { text: "busy", status: 503 }])
      assert.strictEqual(tagOf(outcome), "CollectorUnavailable")
    }))

  /** Rows at `0000ZZ 1` by letter, addition and id. */
  const rows = (...list: ReadonlyArray<readonly [letter: string, addition: string, id: string]>) => ({
    json: {
      ...addressOk,
      dataList: Arr.map(list, ([HouseLetter, HouseNumberAddition, UniqueId]) => ({ ...addressOk.dataList[0], HouseLetter, HouseNumberAddition, UniqueId }))
    }
  })

  /** Ximmio's 164 to a calendar at ACV: an empty list when it recognises ACV, none when it does not. */
  const refusedCalendar = (dataList: ReadonlyArray<never> | null) => ({ json: { ...error164, dataList } })

  it.effect.each([
    ["ACV, recognised: 164 with an empty list", "acv", refusedCalendar([]), "AddressNotFound"],
    ["ACV, not recognised: 164 with no list", "acv", refusedCalendar(null), "CollectorUnavailable"],
    ["ACV, a code that does not exist: 127", "acv", { json: { ...error164, messageCode: 127 } }, "CollectorUnavailable"],
    ["ACV, another refusal with an empty list: 127", "acv", { json: { ...error164, messageCode: 127, dataList: [] } }, "CollectorUnavailable"],
    ["Area never sends an empty list with a 164", "area", refusedCalendar([]), "CollectorUnavailable"]
  ] as const)("a refused calendar: %s", ([, id, calendar, expected]) =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([{ json: error164 }, calendar, { json: error164 }, calendar, { json: error164 }], {}, id)
      assert.strictEqual(tagOf(outcome), expected)
    }))

  it.effect("never answers a letter ACV ignores with the bare number: ACV returns every unit whatever the letter", () =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([rows([" ", " ", "1000000001"], ["A", " ", "1000000002"], ["B", " ", "1000000003"])], { houseLetter: "Q" }, "acv")
      assert.strictEqual(tagOf(outcome), "AddressNotFound")
    }))

  /** Units at `0000ZZ 1` by addition, with their ids; an empty id as Area sends for units without a calendar. */
  const units = (...rows: ReadonlyArray<readonly [addition: string, id: string]>) => ({
    json: {
      ...addressOk,
      dataList: Arr.map(rows, ([HouseNumberAddition, UniqueId]) => ({ ...addressOk.dataList[0], HouseNumberAddition, UniqueId }))
    }
  })

  it.effect.each([
    ["the unit asked for has an id", { addition: "101" }, units(["101", "1000000101"], ["102", ""]), "1000000101"],
    ["the unit asked for has none", { addition: "102" }, units(["101", "1000000101"], ["102", ""]), "AddressNotFound"],
    ["the bare number is asked for and one unit has an id", {}, units(["101", "1000000101"], ["102", ""]), "AddressNotFound"],
    ["the bare number has an id itself", {}, units([" ", "1000000001"], ["102", ""]), "1000000001"],
    ["several units have an id", {}, units(["101", "1000000101"], ["102", "1000000102"], ["103", ""]), "AddressNotFound"],
    ["no unit has an id", { addition: "102" }, units(["102", ""]), "AddressNotFound"]
  ] as const)("units without an address id: %s", ([, unit, reply, expected]) =>
    Effect.gen(function*() {
      const { outcome } = yield* ask([reply], unit)
      assert.strictEqual(tagOf(outcome), expected)
    }))

  it.effect.each([
    ["the bare number has no id, 1B has", {}, [rows([" ", " ", ""], ["B", " ", "1000000002"])], "AddressNotFound"],
    ["1A has an id, 1B has none", { houseLetter: "A" }, [rows(["A", " ", "1000000001"], ["B", " ", ""])], "1000000001"],
    ["1A-1 has an id, 1A none", { houseLetter: "A" }, [rows(["A", " ", ""], ["A", "1", "1000000001"])], "AddressNotFound"],
    [
      "1A has no id, 1-A has: another home, never 1A written otherwise",
      { houseLetter: "A" },
      [rows(["A", " ", ""]), rows([" ", " ", "1000000001"], [" ", "A", "1000000002"], ["A", " ", ""])],
      "AddressNotFound"
    ]
  ] as const)("letters without an address id: %s", ([, unit, replies, expected]) =>
    Effect.gen(function*() {
      const { outcome } = yield* ask(replies, unit)
      assert.strictEqual(tagOf(outcome), expected)
    }))
})
