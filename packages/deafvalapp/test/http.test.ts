/**
 * The wire: fixed host and exact parameters, no redirects followed, no
 * tracing of address URLs, the text format read strictly (a changed format is
 * an error, never fewer days), and failures typed, retried only when asking
 * again can help, and never carrying the address or the body.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { DeAfvalApp, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const schedules = (addressId: string) =>
  Effect.gen(function*() {
    const [helmond] = Registry.entries
    return yield* toCollector(helmond, yield* DeAfvalApp).schedules({
      addressId: Address.AddressId.make(addressId),
      from: PlainDate.PlainDate.make("2026-12-14"),
      to: PlainDate.PlainDate.make("2027-12-31")
    })
  })

/** The calendar's outcome as text, and what was sent. */
const outcome = (replies: ReadonlyArray<Reply>, policy: Retry.Policy = Retry.noRetries, addressId = "0000ZZ:1::") =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(replies, policy)
    const result = yield* schedules(addressId).pipe(
      Effect.map((list) => `days: ${list.reduce((n, s) => n + s.dates.length, 0)}`),
      Effect.catchTag("CollectorUnavailable", (e) =>
        Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const known = { fake: Testing.defaultDeAfvalApp }

describe("requests", () => {
  it.effect("go to the fixed host and servlet with DeAfvalApp's parameters, the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.isTrue(result.startsWith("days: "), result)
      assert.deepStrictEqual(seen, [{
        url:
          "https://dataservice.deafvalapp.nl/dataservice/DataServiceServlet?service=OPHAALSCHEMA&land=NL&postcode=0000ZZ&straatId=0&huisnr=1&huisnrtoev=",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-deafvalapp/0.1.0 (+https://github.com/nkootstra/kliko)"
      }])
    }))

  it.effect("send the letter and addition together as one huisnrtoev", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([known], Retry.noRetries, "0000ZZ:4:A:2")
      assert.include(seen[0]?.url ?? "", "&huisnr=4&huisnrtoev=A2")
    }))

  it.effect("refuse an address id the SDK did not build, without asking", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([known])
      const exit = yield* Effect.exit(schedules("0000ZZ:1").pipe(Effect.provide(layer)))
      assert.isTrue(exit._tag === "Failure")
      assert.deepStrictEqual(yield* seen, [])
    }))
})

describe("answers", () => {
  it.effect("an empty 200 is no days; Helmond's one line per stream and year is read whole", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome([{ text: "" }])).result, "days: 0")
      const body = "GFT;28-12-2026;\r\nGFT;11-01-2027;25-01-2027;\nREST;04-01-2027\nPMD;28-12-2026;28-12-2026;\nPAPIER;15-12-2027;\n"
      assert.strictEqual((yield* outcome([{ text: body }])).result, "days: 6")
    }))

  it.effect.each([
    ["a 200 that is HTML", { text: "<html>onderhoud</html>" }, "unavailable(lasting): calendar: unreadable response"],
    ["a 200 with a day it can't read", { text: "GFT;31-02-2027;" }, "unavailable(lasting): calendar: unreadable response"],
    ["a 200 in another date format", { text: "GFT;2027-01-11;" }, "unavailable(lasting): calendar: unreadable response"],
    ["a 200 with a line without a code", { text: "GFT;11-01-2027;\n;25-01-2027;" }, "unavailable(lasting): calendar: unreadable response"],
    ["a 200 that is an error message", { text: "Fout: ongeldige aanvraag" }, "unavailable(lasting): calendar: unreadable response"],
    ["a 404", { text: "Not Found", status: 404 }, "unavailable(lasting): calendar: HTTP 404"],
    ["a 403", { text: "Forbidden", status: 403 }, "unavailable(lasting): calendar: HTTP 403"],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): calendar: HTTP 302"],
    ["a 500", { text: "", status: 500 }, "unavailable(transient): calendar: HTTP 500"]
  ] as const)("%s is never 'no pickups'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.isTrue(result.startsWith(expected), result)
    }))
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx and network errors", () =>
    Effect.gen(function*() {
      const fiber = yield* outcome(
        [{ text: "", status: 429, headers: { "retry-after": "1" } }, { text: "", status: 503 }, { transportError: true }, known],
        Retry.defaultPolicy
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("days: "), result)
      assert.strictEqual(seen.length, 4)
    }))

  it.effect("are not retried when DeAfvalApp asks for a longer wait than a request can take, or when the answer is final", () =>
    Effect.gen(function*() {
      const long = yield* outcome([{ text: "", status: 429, headers: { "retry-after": "60" } }], Retry.defaultPolicy)
      assert.isTrue(long.result.startsWith("unavailable(transient): calendar: HTTP 429"), long.result)
      assert.strictEqual(long.seen.length, 1)
      const refused = yield* outcome([{ text: "Forbidden", status: 403 }], Retry.defaultPolicy)
      assert.strictEqual(refused.seen.length, 1)
      const unreadable = yield* outcome([{ text: "<html>" }], Retry.defaultPolicy)
      assert.strictEqual(unreadable.seen.length, 1)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      const fiber = yield* outcome([{ hang: true }]).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): calendar: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", { transportError: true }],
    ["an HTTP error", { text: "0000ZZ 1 is not allowed", status: 403 }],
    ["an unreadable body", { text: "0000ZZ;1;Teststraat" }]
  ] as const)("%s keeps neither the address nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply])
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "Teststraat")
    }))
})
