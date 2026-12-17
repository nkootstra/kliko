/**
 * The wire: the fixed host, a new cookie jar per lookup, the form's redirect
 * to itself, the sign-in's redirect or the site's own refusal, the year
 * postback's redirect, and the printable calendar, each compared exactly; no
 * redirect followed, no tracing; and every other answer (another redirect, a
 * form without the refusal, a server error, a page where the PDF should be, a
 * PDF for another year or address, a body past the cap) an upstream failure,
 * never "not found" or "no pickups", and never carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"
import { Montferland, Registry, Testing, toCollector } from "../src/index.ts"
import { type Override, scripted } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)
const d = PlainDate.PlainDate.make
const [entry] = Registry.entries
const HOST = "https://montferland.afvalwijzer.net"
const [first, second] = Testing.defaultHomes
if (first === undefined || second === undefined) throw new Error("the fake has two homes")


const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    return yield* toCollector(entry, yield* Montferland).findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

/** A lookup, then the calendar for a window, as the cache asks it, through the raw SDK; the outcome as text. */
const run = (override?: (method: string, path: string, n: number) => Override | undefined, input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" }) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DEC_14)
    const { layer, seen } = yield* scripted(override === undefined ? {} : { override })
    const result = yield* Effect.gen(function*() {
      const api = yield* Montferland
      const found = yield* api.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
      const list = yield* api.calendar({ addressId: found.id, from: d("2026-10-01"), to: d("2027-12-31") })
      return `days ${list.length}`
    }).pipe(
      Effect.catchTags({
        AddressNotFound: (e) => Effect.succeed(e._tag),
        UpstreamDecodeError: (e) => Effect.succeed(`decode: ${e.operation}: ${e.issue}`),
        UpstreamHttpError: (e) => Effect.succeed(`http: ${e.operation}: ${e.status}`),
        TransportError: (e) => Effect.succeed(`transport: ${e.operation}: ${e.reason}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

describe("requests", () => {
  it.effect("a lookup: the form twice (the first sets the cookie), the sign-in, the calendar page; fixed host, no redirects, no tracing", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted()
      yield* lookup({ postCode: "0000ZZ", houseNumber: "1" }).pipe(Effect.provide(layer))
      const all = yield* seen
      assert.deepStrictEqual(all.map((s) => `${s.method} ${s.url}`), [
        `GET ${HOST}/aanmelden.aspx`,
        `GET ${HOST}/aanmelden.aspx`,
        `POST ${HOST}/aanmelden.aspx`,
        `GET ${HOST}/kalender.aspx`
      ])
      assert.isTrue(all.every((s) => s.redirect === "manual" && s.tracerDisabled))
      assert.isTrue(all.every((s) => s.userAgent === "kliko-montferland/0.1.0 (+https://github.com/nkootstra/kliko)"))
      assert.deepStrictEqual(all.map((s) => s.cookie === ""), [true, false, false, false])
    }))

  // Pinned, so a change that adds a request is seen: the cache asks one window, from two months back to next year's end.
  it.effect("a window over two published years: a new session, one tab and one PDF per year", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run()
      assert.match(result, /^days \d+$/)
      const calendar = seen.slice(4)
      assert.deepStrictEqual(calendar.map((s) => `${s.method} ${new URL(s.url).pathname}`), [
        "GET /aanmelden.aspx",
        "GET /aanmelden.aspx",
        "POST /aanmelden.aspx",
        "GET /kalender.aspx",
        "POST /kalender.aspx",
        "GET /rpt_afvalkalender.aspx",
        "GET /kalender.aspx",
        "POST /kalender.aspx",
        "GET /rpt_afvalkalender.aspx"
      ])
      // The calendar's session starts without a cookie: never the lookup's.
      assert.strictEqual(calendar[0]?.cookie, "")
    }))

  it.effect("two lookups at once never share a session", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer } = yield* scripted()
      const [a, b] = yield* Effect.all([
        lookup({ postCode: "0000ZZ", houseNumber: "1" }),
        lookup({ postCode: "0000ZZ", houseNumber: "2", houseLetter: "A" })
      ], { concurrency: 2 }).pipe(Effect.provide(layer))
      assert.deepStrictEqual([a[0].houseNumber, a[0].houseLetter, b[0].houseNumber, b[0].houseLetter], ["1", null, "2", "A"])
    }))
})

describe("answers the SDK does not know are upstream errors, never 'not found'", () => {
  const cases: ReadonlyArray<readonly [string, (method: string, path: string, n: number) => Override | undefined, RegExp]> = [
    ["the first visit not redirecting to the form", (m, p) => (m === "GET" && p === "/aanmelden.aspx" ? { text: "<html></html>" } : undefined), /cookie: an answer the SDK does not know/],
    ["the sign-in redirecting elsewhere", (m, p) => (m === "POST" && p === "/aanmelden.aspx" ? { text: "", status: 302, headers: { location: "/storing.aspx" } } : undefined), /signIn: an answer the SDK does not know/],
    ["the form again without the refusal", (m, p) => (m === "POST" && p === "/aanmelden.aspx" ? { text: "<html><body>Onderhoud</body></html>" } : undefined), /signIn: the form answered without a refusal/],
    ["a server error on the calendar page", (m, p) => (m === "GET" && p === "/kalender.aspx" ? { text: "Server Error", status: 500 } : undefined), /^http: calendarPage: 500$/],
    ["a calendar page that names no address", (m, p) => (m === "GET" && p === "/kalender.aspx" ? { text: "<html><body></body></html>" } : undefined), /the calendar page names no address/],
    ["the year postback redirecting elsewhere", (m, p) => (m === "POST" && p === "/kalender.aspx" ? { text: "", status: 302, headers: { location: "/aanmelden.aspx" } } : undefined), /selectYear: an answer the SDK does not know/],
    ["a page where the PDF should be", (_m, p) => (p === "/rpt_afvalkalender.aspx" ? { text: "<html></html>" } : undefined), /printable: the body is not a PDF/],
    ["a PDF for another year", (_m, p) => (p === "/rpt_afvalkalender.aspx" ? { bytes: Testing.printable(first, 2025), headers: { "content-type": "application/pdf" } } : undefined), /the printable calendar is for another year/],
    ["a PDF for another address", (_, p, n) => (p === "/rpt_afvalkalender.aspx" ? { bytes: Testing.printable(second, n === 1 ? 2026 : 2027), headers: { "content-type": "application/pdf" } } : undefined), /the printable calendar names another address/],
    ["a PDF past the cap", (_, p) => (p === "/rpt_afvalkalender.aspx" ? { bytes: new Uint8Array(3 * 1024 * 1024), headers: { "content-type": "application/pdf" } } : undefined), /the body is larger than/],
    ["a broken connection", (_, p) => (p === "/rpt_afvalkalender.aspx" ? { transportError: true } : undefined), /^transport: printable: network$/]
  ]
  it.effect.each(cases)("%s", ([, override, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* run(override)
      assert.match(result, expected)
      assert.notInclude(result, "0000ZZ")
      assert.notInclude(result, "Teststraat")
    }))
})
