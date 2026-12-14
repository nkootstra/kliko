/**
 * The wire: one `POST /` to the fixed host per command with the exact JSON
 * body, no redirects followed, no client tracing, answers accepted only as a
 * 200 JSON body whose `ResponseCode` is OK, and failures typed, retried only
 * when asking again can help, and never carrying the address or GSD's ids.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Afvalinfolijn, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)
const [bergen] = Registry.entries

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const collector = toCollector(bergen, yield* Afvalinfolijn)
    return yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

const schedules = Effect.gen(function*() {
  const collector = toCollector(bergen, yield* Afvalinfolijn)
  return yield* collector.schedules({
    addressId: Address.AddressId.make("42:1001"),
    from: PlainDate.PlainDate.make("2026-12-14"),
    to: PlainDate.PlainDate.make("2027-12-31")
  })
})

const described = <A>(effect: Effect.Effect<A, unknown, Afvalinfolijn>) =>
  effect.pipe(
    Effect.map(() => "found"),
    Effect.catch((e: unknown) =>
      Effect.succeed(
        typeof e === "object" && e !== null && "_tag" in e && e._tag === "CollectorUnavailable" && "transient" in e && "detail" in e
          ? `unavailable(${e.transient === true ? "transient" : "lasting"}): ${String(e.detail)} ${JSON.stringify(e)}`
          : typeof e === "object" && e !== null && "_tag" in e
          ? String(e._tag)
          : "error"
      )
    )
  )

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
    const result = yield* described(lookup(input)).pipe(Effect.provide(layer))
    return { result, seen: yield* seen }
  })

const known = { fake: Testing.defaultAfvalinfolijn }
const row = {
  adm_id: 42,
  adm_name: "Bergen (L)",
  adr_aanduiding: "",
  adr_huisletter: "",
  adr_huisnummer: "1",
  adr_id: 1001,
  adr_plaats: "Testdorp",
  adr_postcode: "0000ZZ",
  adr_straat: "Teststraat",
  adr_toevoeging: ""
}
const ok = { ResponseCode: "00", ResponseMessage: "OK" }

describe("requests", () => {
  it.effect("are one POST to the fixed host, a JSON body with the command and the address, the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        url: "https://api.afvalinfolijn.nl/",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-afvalinfolijn/0.1.0 (+https://github.com/nkootstra/kliko)",
        method: "POST",
        contentType: "application/json",
        body: `{"Request":{"cmd":1,"info":{"adr_postcode":"0000ZZ","adr_huisnr":"1"}}}`
      }])
    }))

  it.effect("send the letter and addition after the number, each after a space, in capitals", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([known], Retry.noRetries, { postCode: "0000zz", houseNumber: 4, houseLetter: "a", addition: "2" })
      assert.strictEqual(seen[0]?.body, `{"Request":{"cmd":1,"info":{"adr_postcode":"0000ZZ","adr_huisnr":"4 A 2"}}}`)
    }))

  it.effect("for the calendar are the streams (3) and the days (4), each with GSD's two ids and nothing else", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([known])
      yield* described(schedules).pipe(Effect.provide(layer))
      // Asked together, so in either order.
      assert.sameMembers((yield* seen).map((s) => s.body), [
        `{"Request":{"cmd":3,"info":{"adm_id":42,"adr_id":1001}}}`,
        `{"Request":{"cmd":4,"info":{"adm_id":42,"adr_id":1001}}}`
      ])
    }))
})

describe("the calendar's two requests", () => {
  it.effect("are in flight together: the days are asked before the streams have answered", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([{ byCommand: { 3: { hang: true }, 4: { hang: true } } }])
      const fiber = yield* described(schedules).pipe(Effect.provide(layer), Effect.forkChild)
      yield* TestClock.adjust("10 millis")
      assert.sameMembers((yield* seen).map((s) => JSON.parse(s.body).Request.cmd), [3, 4])
      yield* Fiber.interrupt(fiber)
    }))
})

describe("answers", () => {
  it.effect("no row is not found", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { response: ok, adressen: [] } }])
      assert.strictEqual(result, "AddressNotFound")
    }))

  it.effect.each([
    ["a ResponseCode that is not OK", { json: { response: { ResponseCode: "404", ResponseMessage: "No valid data in request" } } }, "unavailable(lasting): address: unreadable response"],
    ["a ResponseCode that is not OK, with an exact row", { json: { response: { ResponseCode: "99", ResponseMessage: "Error" }, adressen: [row] } }, "unavailable(lasting): address: unreadable response"],
    ["an answer without a response", { json: { request: { cmd: 1 } } }, "unavailable(lasting): address: unreadable response"],
    ["rows in another shape", { json: { response: ok, adressen: [{ id: 1 }] } }, "unavailable(lasting): address: unreadable response"],
    ["no row list", { json: { response: ok } }, "unavailable(lasting): address: unreadable response"],
    ["two rows that both match exactly", { json: { response: ok, adressen: [row, { ...row, adr_id: 1009 }] } }, "unavailable(lasting): address: unreadable response"],
    ["an exact row in another municipality on the platform", { json: { response: ok, adressen: [{ ...row, adm_id: 57 }] } }, "unavailable(lasting): address: unreadable response"],
    ["a 404", { json: {}, status: 404 }, "unavailable(lasting): address: HTTP 404"],
    ["a 403", { text: "Forbidden", status: 403 }, "unavailable(lasting): address: HTTP 403"],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): address: HTTP 302"],
    ["a 200 that is not JSON", { text: "<html>maintenance</html>" }, "unavailable(lasting): address: unreadable response"],
    ["a 500", { json: {}, status: 500 }, "unavailable(transient): address: HTTP 500"]
  ] as const)("%s is never 'not found'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith(expected), result)
    }))

  it.effect.each([
    ["the bare number's row, for a unit", { postCode: "0000ZZ", houseNumber: 1, houseLetter: "B" }, row],
    ["the only row, with another letter", { postCode: "0000ZZ", houseNumber: 1, houseLetter: "B" }, { ...row, adr_huisletter: "C" }],
    ["a unit's row, for the bare number", { postCode: "0000ZZ", houseNumber: 1 }, { ...row, adr_huisletter: "A" }],
    ["the letter's row, for the letter and an addition", { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A", addition: "2" }, { ...row, adr_huisletter: "A" }],
    ["an addition's row, for the same text as a letter", { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" }, { ...row, adr_toevoeging: "A" }],
    ["another number's row", { postCode: "0000ZZ", houseNumber: 1 }, { ...row, adr_huisnummer: "11" }],
    ["another postcode's row", { postCode: "0000ZZ", houseNumber: 1 }, { ...row, adr_postcode: "0000ZY" }]
  ] as const)("%s is not found: a row is taken only when postcode, number, letter and addition all match", ([, input, answered]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { response: ok, adressen: [answered] } }], Retry.noRetries, input)
      assert.strictEqual(result, "AddressNotFound")
    }))

  it.effect("a row matches with the API's own spelling: a space in the postcode, small letters, a number as a number", () =>
    Effect.gen(function*() {
      const spelled = { ...row, adr_postcode: "0000 zz", adr_huisnummer: 1, adr_huisletter: "a", adr_toevoeging: " 2 " }
      const { result } = yield* outcome([{ json: { response: ok, adressen: [spelled] } }], Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A", addition: "2" })
      assert.strictEqual(result, "found")
    }))

  it.effect("the same row twice is one address", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { response: ok, adressen: [row, row] } }])
      assert.strictEqual(result, "found")
    }))

  it.effect.each([
    ["no streams", [{ byCommand: {
      3: { json: { response: ok, afvalstromen: [] } },
      4: { json: { response: ok, inzameldagen: [{ fra_id: 1, rtd_datum: "2027-01-04T00:00:00" }] } }
    } }], "streams: unreadable response"],
    ["a day whose stream the list lacks", [{ byCommand: {
      3: { json: { response: ok, afvalstromen: [{ fra_id: 1, fra_name: "Restafval" }] } },
      4: { json: { response: ok, inzameldagen: [{ fra_id: 2, rtd_datum: "2027-01-04T00:00:00" }] } }
    } }], "calendar: unreadable response"],
    ["a day it can't read", [{ byCommand: {
      3: { json: { response: ok, afvalstromen: [{ fra_id: 1, fra_name: "Restafval" }] } },
      4: { json: { response: ok, inzameldagen: [{ fra_id: 1, rtd_datum: "04-01-2027" }] } }
    } }], "calendar: unreadable response"],
    ["days that answer with another code", [{ byCommand: {
      3: { json: { response: ok, afvalstromen: [{ fra_id: 1, fra_name: "Restafval" }] } },
      4: { json: { response: { ResponseCode: "99" } } }
    } }], "calendar: unreadable response"]
  ] as const)("a calendar with %s is unavailable, never 'no pickups'", ([, replies, expected]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted(replies)
      const result = yield* described(schedules).pipe(Effect.provide(layer))
      assert.isTrue(result.startsWith(`unavailable(lasting): ${expected}`), result)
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

  it.effect("are not retried when the wait asked for is longer than a request can take, or when the answer is final", () =>
    Effect.gen(function*() {
      const long = yield* outcome([{ json: {}, status: 429, headers: { "retry-after": "60" } }], Retry.defaultPolicy)
      assert.isTrue(long.result.startsWith("unavailable(transient): address: HTTP 429"))
      assert.strictEqual(long.seen.length, 1)
      const refused = yield* outcome([{ text: "Forbidden", status: 403 }], Retry.defaultPolicy)
      assert.strictEqual(refused.seen.length, 1)
      const code = yield* outcome([{ json: { response: { ResponseCode: "404" } } }], Retry.defaultPolicy)
      assert.strictEqual(code.seen.length, 1)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const fiber = yield* outcome([{ hang: true }], Retry.noRetries, undefined, false).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): address: timeout"), result)
    }))

  it.effect("stop reading a body past the size cap", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { response: ok, adressen: [], padding: "x".repeat(3 * 1024 * 1024) } }])
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))

  it.effect.each([
    ["a network failure", { transportError: true }],
    ["an HTTP error", { text: "0000ZZ 1 is not allowed", status: 403 }],
    ["an unreadable body", { json: { response: ok, adressen: [{ ...row, adr_id: "0000ZZ", adm_id: "1001" }] } }],
    ["a code that is not OK", { json: { response: { ResponseCode: "0000ZZ 1001" } } }]
  ] as const)("%s keeps neither the address nor GSD's ids nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "1001")
    }))

  it.effect.each([
    ["a network failure", [{ transportError: true }]],
    ["an HTTP error", [{ text: "0000ZZ 1 is not allowed", status: 403 }]],
    ["an unreadable body", [{ json: { response: ok, adressen: [{ ...row, adr_id: "0000ZZ", adm_id: "1001" }] } }]],
    ["a code that is not OK", [{ json: { response: { ResponseCode: "0000ZZ 1001" } } }]],
    ["two rows that both match exactly", [{ json: { response: ok, adressen: [row, { ...row, adr_id: 1009 }] } }]]
  ] as const)("in the SDK's own error, %s keeps neither the address nor GSD's ids", ([, replies]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted(replies, Retry.noRetries)
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(Effect.flatMap(Effect.service(Afvalinfolijn), (api) => api.findAddresses(query))).pipe(Effect.provide(layer))
      const text = `${JSON.stringify(error)} ${String(error)}`
      assert.notInclude(text, "0000ZZ")
      assert.notInclude(text, "1001")
    }))
})
