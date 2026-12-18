/**
 * The wire: the fixed host and table, exact filters and a field projection,
 * the API key only when configured, no redirects followed, no tracing of
 * address URLs, bounded paging, and failures typed, retried only when asking
 * again can help, and never carrying the address or the key.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Amsterdam, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted } from "./helpers.ts"

const KEY = "test-key-not-real-0123456789"

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    const collector = toCollector(Registry.registry, yield* Amsterdam)
    return yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

const outcome = (
  replies: ReadonlyArray<Reply>,
  options: { readonly policy?: Retry.Policy; readonly apiKey?: string } = {},
  input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" }
) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(replies, options)
    const result = yield* lookup(input).pipe(
      Effect.map((found) => `found ${found.length}`),
      Effect.catchTags({
        AddressNotFound: (e) => Effect.succeed(e._tag),
        CollectorUnavailable: (e) =>
          Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const known = { table: Testing.defaultTable }

describe("requests", () => {
  it.effect("go to the fixed host and table with exact filters, a projection, the SDK's user agent, no redirects, no tracing and no key", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([known])
      assert.strictEqual(result, "found 1")
      assert.strictEqual(seen.length, 1)
      const url = new URL(seen[0]?.url ?? "")
      assert.strictEqual(`${url.origin}${url.pathname}`, "https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/")
      assert.deepStrictEqual(
        [url.searchParams.get("postcode"), url.searchParams.get("huisnummer"), url.searchParams.get("_pageSize"), url.searchParams.get("page")],
        ["0000ZZ", "1", "1000", "1"]
      )
      assert.include(url.searchParams.get("_fields") ?? "", "bagNummeraanduidingId")
      assert.notInclude(url.searchParams.get("_fields") ?? "", "afvalwijzerFractieCode")
      assert.deepStrictEqual({ ...seen[0], url: "" }, {
        url: "",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-amsterdam/0.1.0 (+https://github.com/nkootstra/kliko)",
        apiKey: null
      })
    }))

  it.effect("send the API key as X-Api-Key only when one is configured", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome([known], { apiKey: KEY })
      assert.strictEqual(seen[0]?.apiKey, KEY)
    }))

  it.effect("ask for a unit's calendar with its letter and addition exactly, a missing one as missing", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted([known])
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
      yield* Effect.flatMap(Effect.service(Amsterdam), (api) =>
        api.schedules({ addressId: Address.AddressId.make("0000ZZ:2::H"), from: PlainDate.PlainDate.make("2026-12-13"), to: PlainDate.PlainDate.make("2026-12-31") })).pipe(
        Effect.provide(layer)
      )
      const url = new URL((yield* seen)[0]?.url ?? "")
      assert.deepStrictEqual(
        [url.searchParams.get("huisletter[isnull]"), url.searchParams.get("huisnummertoevoeging"), url.searchParams.get("huisletter")],
        ["true", "H", null]
      )
    }))
})

describe("paging", () => {
  const page = (rows: number, next: boolean) => ({
    json: {
      _embedded: { afvalwijzer: Testing.rowsOf("0000ZZ:1::", { ...Testing.defaultTable["0000ZZ:1::"]!, rules: Array.from({ length: rows }, () => ({ fraction: "Glas" })) }) },
      _links: next ? { next: { href: "https://elsewhere.example/steal" } } : {}
    }
  })

  it.effect("follows pages by number on the fixed host, never the next link as given", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([page(2, true), page(2, false)])
      assert.strictEqual(result, "found 1")
      assert.deepStrictEqual(seen.map((s) => [new URL(s.url).host, new URL(s.url).searchParams.get("page")]), [
        ["api.data.amsterdam.nl", "1"],
        ["api.data.amsterdam.nl", "2"]
      ])
    }))

  it.effect("stops after five pages: more is not one address, and never a download of the table", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([page(1, true)])
      assert.strictEqual(seen.length, 5)
      assert.isTrue(result.startsWith("unavailable(lasting): address: unreadable response"), result)
    }))
})

describe("answers", () => {
  it.effect("an empty list is not found", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ json: { _embedded: { afvalwijzer: [] }, _links: {} } }])
      assert.strictEqual(result, "AddressNotFound")
    }))

  it.effect.each([
    ["a refused key", { json: { message: "invalid API key" }, status: 400 }, "unavailable(lasting): address: API key refused", { apiKey: KEY }, "refused"],
    ["a 401 without a key", { json: {}, status: 401 }, "unavailable(lasting): address: API key required", {}, "refused"],
    ["a 403", { json: {}, status: 403 }, "unavailable(lasting): address: API key required", {}, "refused"],
    ["another 400", { json: { title: "Invalid input.", instance: "https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/?postcode=0000ZZ" }, status: 400 }, "unavailable(lasting): address: HTTP 400", {}, "refused"],
    ["the 403 past page 100", { json: { detail: "Page number cannot exceed 100." }, status: 403 }, "unavailable(lasting): address: API key required", {}, "refused"],
    ["a 404", { json: { detail: "Not found." }, status: 404 }, "unavailable(lasting): address: HTTP 404", {}, "refused"],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): address: HTTP 302", {}, "refused"],
    ["a 200 that is not JSON", { text: "<html>maintenance</html>" }, "unavailable(lasting): address: unreadable response", {}, "unreadable"],
    ["JSON in another shape", { json: { results: [] } }, "unavailable(lasting): address: unreadable response", {}, "unreadable"],
    ["an answer about another address", { json: { _embedded: { afvalwijzer: Testing.rowsOf("0000ZY:1::", Testing.defaultTable["0000ZZ:1::"]!) }, _links: {} } }, "unavailable(lasting): address: unreadable response", {}, "unreadable"],
    ["a 500", { json: {}, status: 500 }, "unavailable(transient): address: HTTP 500", {}, "upstreamError"]
  ] as const)("%s is never 'not found'", ([, reply, expected, options, reason]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome([reply], options)
      assert.isTrue(result.startsWith(expected), result)
      assert.include(result, `"reason":"${reason}"`)
    }))

  it.effect("no failure carries the address, the key or a response body", () =>
    Effect.gen(function*() {
      for (const reply of [
        { json: { message: "invalid API key" }, status: 400 },
        { json: { instance: "https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/?postcode=0000ZZ&huisnummer=1" }, status: 400 },
        { json: { _embedded: { afvalwijzer: Testing.rowsOf("0000ZY:1::", Testing.defaultTable["0000ZZ:1::"]!) }, _links: {} } }
      ] satisfies ReadonlyArray<Reply>) {
        const { result } = yield* outcome([reply], { apiKey: KEY })
        for (const secret of ["0000ZZ", "0000ZY", KEY, "Teststraat", "0000000000000001", "instance"]) {
          assert.notInclude(result, secret)
        }
      }
    }))
})

describe("retries", () => {
  const policy = Retry.defaultPolicy

  it.effect("retry a 500 and a dropped connection, then answer", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(outcome([{ json: {}, status: 500 }, { transportError: true }, known], { policy }))
      yield* TestClock.adjust("10 seconds")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "found 1")
      assert.strictEqual(seen.length, 3)
    }))

  it.effect("never retry a refused key", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(outcome([{ json: { message: "invalid API key" }, status: 400 }, known], { policy, apiKey: KEY }))
      yield* TestClock.adjust("10 seconds")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(seen.length, 1)
      assert.isTrue(result.startsWith("unavailable(lasting)"), result)
    }))

  it.effect("wait for a short Retry-After on a 429, but not for a long one", () =>
    Effect.gen(function*() {
      const short = yield* Effect.forkChild(outcome([{ json: {}, status: 429, headers: { "retry-after": "2" } }, known], { policy }))
      yield* TestClock.adjust("10 seconds")
      assert.strictEqual((yield* Fiber.join(short)).result, "found 1")
      const long = yield* Effect.forkChild(outcome([{ json: {}, status: 429, headers: { "retry-after": "60" } }, known], { policy }))
      yield* TestClock.adjust("10 seconds")
      const { result, seen } = yield* Fiber.join(long)
      assert.strictEqual(seen.length, 1)
      assert.isTrue(result.startsWith("unavailable(transient): address: HTTP 429"), result)
    }))

  it.effect("time out a request that hangs", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(outcome([{ hang: true }]))
      yield* TestClock.adjust("11 seconds")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): address: timeout"), result)
    }))
})
