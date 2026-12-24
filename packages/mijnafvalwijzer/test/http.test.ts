/**
 * The wire: fixed host, no redirects followed, no tracing of address URLs,
 * reading stops when the calendar ends, and failures are typed and retried
 * only when asking again can help.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import { MijnAfvalwijzer, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { type Reply, scripted, testPage } from "./helpers.ts"

const cure = Arr.headNonEmpty(Registry.entries)
const lookup = Effect.gen(function*() {
  const collector = toCollector(cure, (yield* MijnAfvalwijzer).forEntry(cure), (yield* MijnAfvalwijzer).register)
  return yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
})
const outcome = (replies: ReadonlyArray<Reply>, policy: Retry.Policy = Retry.noRetries) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(replies, policy)
    const result = yield* lookup.pipe(
      Effect.map(() => "found"),
      Effect.catchTags({
        AddressNotFound: (e) => Effect.succeed(e._tag),
        CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

/** What the SDK's own UpstreamDecodeError says about a page it cannot read: fixed wording, never the page's text. */
const issueFor = (html: string) =>
  Effect.gen(function*() {
    const { layer } = yield* scripted([{ text: html }])
    return yield* Effect.gen(function*() {
      const api = (yield* MijnAfvalwijzer).forEntry(cure)
      return yield* Effect.flip(api.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))))
    }).pipe(
      Effect.map((error) => error._tag === "UpstreamDecodeError" ? error.issue : error._tag),
      Effect.provide(layer)
    )
  })

describe("requests", () => {
  it.effect("a page it cannot read is an UpstreamDecodeError in the SDK's own fixed wording", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issueFor("<html><body>Teststraat 1 0000ZZ Testdorp</body></html>"), "(root): the page has no heading")
      assert.strictEqual(
        yield* issueFor("<html><title>Teststraat 1 0000ZZ Testdorp</title></html>"),
        "(root): the page heading is not in the expected form"
      )
    }))

  it.effect("go to the fixed host, with the SDK's user agent, never following redirects, never traced", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome([{ page: testPage }])
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        url: "https://www.mijnafvalwijzer.nl/nl/0000ZZ/1/",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-mijnafvalwijzer/0.1.0 (+https://github.com/nkootstra/kliko)"
      }])
    }))

  it.effect("only the site's own redirect to /error means an unknown address", () =>
    Effect.gen(function*() {
      const unknown = yield* outcome([{ text: "", status: 302, headers: { location: "https://www.mijnafvalwijzer.nl/error" } }])
      const moved = yield* outcome([{ text: "", status: 302, headers: { location: "https://elsewhere.example/nl/0000ZZ/1/" } }])
      const login = yield* outcome([{ text: "", status: 301, headers: { location: "https://www.mijnafvalwijzer.nl/login" } }])
      assert.strictEqual(unknown.result, "AddressNotFound")
      assert.strictEqual(moved.result, "unavailable(lasting): page: HTTP 302")
      assert.strictEqual(login.result, "unavailable(lasting): page: HTTP 301")
      // A redirect is never followed: one request each.
      assert.deepStrictEqual([unknown.seen.length, moved.seen.length, login.seen.length], [1, 1, 1])
    }))

  it.effect("a page that is not HTML is unreadable", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome([{ text: "{}", headers: { "content-type": "application/json" } }])
      assert.strictEqual(result, "unavailable(lasting): page: unreadable page")
    }))

  it.effect("retries what is transient, and not what is an answer", () =>
    Effect.gen(function*() {
      const flaky = yield* outcome([{ text: "", status: 503 }, { transportError: true }, { page: testPage }], Retry.defaultPolicy).pipe(
        Effect.forkChild,
        Effect.tap(() => TestClock.adjust("10 seconds")),
        Effect.flatMap(Fiber.join)
      )
      assert.strictEqual(flaky.result, "found")
      assert.strictEqual(flaky.seen.length, 3)
      const gone = yield* outcome([{ text: "", status: 404 }], Retry.defaultPolicy)
      assert.strictEqual(gone.seen.length, 1)
      const unknown = yield* outcome([{ text: "", status: 302, headers: { location: "/error" } }], Retry.defaultPolicy)
      assert.strictEqual(unknown.seen.length, 1)
      const broken = yield* outcome([{ text: "<html><title>x</title></html>" }], Retry.defaultPolicy)
      assert.strictEqual(broken.seen.length, 1)
    }))

  it.effect("a page that breaks off mid-download is asked for again", () =>
    Effect.gen(function*() {
      const broken = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("<html><title>De Afvalwijzer"))
          controller.error(new Error("connection reset"))
        }
      })
      const once = yield* outcome([{ body: broken }])
      assert.strictEqual(once.result, "unavailable(transient): page: network")
      const retried = yield* outcome([{ body: new ReadableStream({ start: (c) => c.error(new Error("reset")) }) }, { page: testPage }], Retry.defaultPolicy).pipe(
        Effect.forkChild,
        Effect.tap(() => TestClock.adjust("10 seconds")),
        Effect.flatMap(Fiber.join)
      )
      assert.strictEqual(retried.result, "found")
      assert.strictEqual(retried.seen.length, 2)
    }))

  it.effect("gives up on a page that does not come, as a transient failure", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(outcome([{ hang: true }]))
      yield* TestClock.adjust("11 seconds")
      const { result } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "unavailable(transient): page: timeout")
    }))

  it.effect("stops reading once the calendar has ended", () =>
    Effect.gen(function*() {
      const html = Testing.renderPage("/nl/0000ZZ/1/", testPage)
      const end = html.indexOf("id=\"waste-") + 20
      const encoder = new TextEncoder()
      const pulls: Array<number> = []
      // The calendar, then a body that fails if anyone reads past it.
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls.push(pulls.length)
          if (pulls.length === 1) controller.enqueue(encoder.encode(html.slice(0, end)))
          else controller.error(new Error("read past the calendar"))
        }
      })
      const { result } = yield* outcome([{ body }])
      assert.strictEqual(result, "found")
    }))

  it.effect("a calendar the read cap cuts off between two year sections is unreadable, never a calendar short a year", () =>
    Effect.gen(function*() {
      const encoder = new TextEncoder()
      /** The page in two chunks, parted at `at`, read with a cap of `at` characters: reading stops after the first. */
      const capped = (html: string, at: number) =>
        Effect.gen(function*() {
          const chunks = [html.slice(0, at), html.slice(at)]
          const client = HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(
              request,
              new Response(
                new ReadableStream<Uint8Array>({
                  pull(controller) {
                    const next = chunks.shift()
                    if (next === undefined) controller.close()
                    else controller.enqueue(encoder.encode(next))
                  }
                }),
                { status: 200, headers: { "content-type": "text/html; charset=UTF-8" } }
              )
            )))
          const layer = MijnAfvalwijzer.layerWith({ maxBytes: at }).pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            Layer.provide(CoreTesting.layerRegister({}))
          )
          return yield* lookup.pipe(
            Effect.map(() => "found"),
            Effect.catchTags({
              AddressNotFound: (e) => Effect.succeed(e._tag),
              CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"})`)
            }),
            Effect.provide(layer)
          )
        })
      const html = Testing.renderPage("/nl/0000ZZ/1/", testPage)
      // The 2026 section is whole; the 2027 one has not begun, or only its tag has.
      const next = html.indexOf("<div id=\"jaar-2027\"")
      assert.isAbove(next, 0)
      assert.strictEqual(yield* capped(html, next), "unavailable(lasting)")
      assert.strictEqual(yield* capped(html, next + "<div id=\"jaar-20".length), "unavailable(lasting)")
      // A page with no calendar at all (container homes) is read to the cap as it always was.
      const empty = Testing.renderPage("/nl/0000ZZ/1/", { ...testPage, entries: [] })
      assert.strictEqual(yield* capped(empty, empty.indexOf("<div id=\"waste-")), "found")
    }))
})
