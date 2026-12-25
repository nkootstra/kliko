/**
 * MijnAfvalwijzer's one host in memory, for the live test's stop (`siteLatch`, `LiveRefusal`) offline: PDOK draws
 * that always give 0000ZZ 1, the site's pages from the SDK's own `Testing.respond`, and the host made to refuse, drop
 * every packet, send a page no reader can read, or fail only the oracle's own requests (the page read again, and the
 * site's own answer behind Rotterdam's `NotListed`). Runs the live test's own `sample`, the real SDK and Calendar;
 * "now" from TestClock. Only 0000ZZ, Teststraat, Testdorp.
 */
import { type AddressRegister, Calendar, Municipality, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { type LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { collectorsFor, MijnAfvalwijzer, MijnAfvalwijzerConfig, Registry, Testing } from "../src/index.ts"
import { sample } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const byId = (id: string): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === id)
  if (found === undefined) throw new Error(`no entry ${id}`)
  return found
}

/** Two entries with a full calendar, and Rotterdam, whose calendar lists some addresses only (`unlisted`). */
export const first = byId("cure")
export const second = byId("aaenhunze")
export const rotterdam = byId("rotterdam")

/**
 * How the host answers: normally; 403 to everything; no connection; to the SDK a page no reader can read; or only
 * the oracle's own requests refused, hanging, answered 404, or answered with a page the oracle cannot read.
 */
export type Mode = "up" | "refuses" | "down" | "unreadable" | "oracleRefuses" | "oracleHangs" | "oracle404" | "oracleUnreadable"

/** Rotterdam's register: it lists 0000ZZ 1, which the site does not know, so the home is `NotListed`. */
const register = (entry: Registry.Entry): Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>> =>
  entry === rotterdam
    ? { "0000ZZ": [{ houseNumber: "1", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: Municipality.make("0599", "Rotterdam").code }] }
    : {}

/** The site: 0000ZZ 1 has a page everywhere but in Rotterdam, where it is unknown. */
const siteFor = (entry: Registry.Entry): Testing.FakeSite =>
  entry === rotterdam ? {} : { "/nl/0000ZZ/1/": { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries } }

const GARBAGE = "<!DOCTYPE html><html><body>Onderhoud</body></html>"

/** PDOK holding four addresses, every row 0000ZZ 1; the host as `mode.now` says; requests to the host in `asked`. */
export const client = (entry: Registry.Entry, mode: { now: Mode }, asked: { count: number }) =>
  HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
      const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
    }
    if (url.origin === MijnAfvalwijzerConfig.HOST) asked.count += 1
    // The SDK sends its user agent; the oracle's own requests send none.
    const oracle = request.headers["user-agent"] === undefined
    const now = mode.now
    if (now === "refuses" || (now === "oracleRefuses" && oracle)) return Effect.succeed(Testing.textResponse(request, 403, "Forbidden"))
    if (now === "oracleHangs" && oracle) return Effect.never
    if (now === "oracle404" && oracle) return Effect.succeed(Testing.textResponse(request, 404, "not found"))
    if ((now === "unreadable" && !oracle) || (now === "oracleUnreadable" && oracle)) return Effect.succeed(Testing.textResponse(request, 200, GARBAGE))
    if (now === "down") {
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection refused" }) }))
    }
    return Testing.respond(siteFor(entry))(request, url)
  })

/** The live test's stack for one entry's first municipality, over `http`. */
const layer = (entry: Registry.Entry, http: HttpClient.HttpClient) =>
  Calendar.layer(collectorsFor([entry])).pipe(
    Layer.provide(MijnAfvalwijzer.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)), Layer.provide(CoreTesting.layerRegister(register(entry))))),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": entry.served.slice(0, 1) })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/** A host as `mode` says for one entry, its requests counted. */
export const hostFor = (entry: Registry.Entry, now: Mode = "up") => {
  const mode = { now }
  const asked = { count: 0 }
  return { mode, asked, http: client(entry, mode, asked) }
}

/**
 * `homes` homes sampled in an entry's first municipality, run to the end on TestClock: through `latch` when given,
 * otherwise as `live.test.ts` calls it, through `sample`'s own default (`siteLatch`).
 */
export const sampled = (entry: Registry.Entry, homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const code = entry.served[0]?.code ?? ""
    const sampling = latch === undefined ? sample(entry, code, homes) : sample(entry, code, homes, () => {}, latch)
    const fiber = yield* Effect.forkChild(sampling.pipe(Effect.provide(layer(entry, http))))
    // Every wait: the SDK's retries and timeouts, the second try of a failed home, the oracle's limit, the partial pace.
    for (const _ of Arr.range(1, 60)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

/** "Now", and PDOK's refusal cleared. */
export const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

/** The name the host's latch gives in its stopped outcomes. */
export const HOST_NAME = `MijnAfvalwijzer at ${new URL(MijnAfvalwijzerConfig.HOST).hostname}`
