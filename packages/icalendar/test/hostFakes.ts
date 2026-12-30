/**
 * The two iCalendar sites (Borsele, Goes) in memory, for the live test's stop per site host (`latchOf`, `LiveRefusal`)
 * offline: PDOK draws that always give one 0000ZZ home, each site answered by the in-memory Sitebox site on its own host
 * (its address form answering "unknown" to every POST), and each host made to refuse, drop every packet, or fail only
 * the oracle's own requests (result page, PDFs, form). Runs the live test's own `sample`, the real SDK and Calendar;
 * "now" from TestClock. Only 0000ZZ, Teststraat, Testdorp.
 *
 * Home 2 is in the register but neither site knows it: the SDK's page answers a redirect, and the form agrees, so the
 * home is an ordinary answer. Home 1 is known: the SDK reads its calendar files, and the oracle its result page and
 * then a PDF the fake does not serve (404), an answer the oracle cannot read.
 */
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { ICalendar, Registry, Testing, toCollector } from "../src/index.ts"
import { sample } from "./liveClassify.ts"
import { NOT_FOUND_TEXT } from "./siteForm.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const byId = (id: string): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === id)
  if (found === undefined) throw new Error(`no entry ${id}`)
  return found
}

export const borsele = byId("borsele")
export const goes = byId("goes")

/** A served entry's site host. */
export const hostOf = (entry: Registry.Entry): string => {
  if (entry.source === null) throw new Error(`no site for ${entry.id}`)
  return entry.source.host
}

/**
 * How a host answers: normally; 403 or 429 to everything; no connection; 403 or no connection for the SDK's calendar
 * files only (the page answers); or only the oracle's requests (page, PDFs, form) refused or hanging; or the form
 * knows the address and sends it to its page, and only that page refuses (`formPageRefused`).
 */
export type Mode = "up" | "refuses" | "throttles" | "down" | "filesRefused" | "filesDown" | "oracleRefuses" | "oracleThrottles" | "oracleHangs" | "formPageRefused"

/** PDOK holding four addresses, every row 0000ZZ `house`; each site host as `modes` says (up when unset); requests per host. */
export const client = (modes: Partial<Record<string, Mode>>, asked: Record<string, number>, house: { number: number } = { number: 2 }) =>
  HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      asked["pdok"] = (asked["pdok"] ?? 0) + 1
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: house.number }]
      const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
    }
    asked[url.origin] = (asked[url.origin] ?? 0) + 1
    // The oracle and the form send the live test's own user agent; the SDK its own.
    const oracle = (request.headers["user-agent"] ?? "").startsWith("kliko-live-test")
    const mode = modes[url.origin] ?? "up"
    if (mode === "oracleThrottles" && oracle) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Too Many Requests", { status: 429 })))
    if (mode === "throttles") return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Too Many Requests", { status: 429 })))
    if (mode === "refuses" || (mode === "oracleRefuses" && oracle)) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Forbidden", { status: 403 })))
    if (mode === "filesRefused" && !oracle && url.pathname.endsWith(".ics")) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Forbidden", { status: 403 })))
    if (mode === "oracleHangs" && oracle) return Effect.never
    if (mode === "formPageRefused" && oracle && request.method === "POST" && url.pathname === "/") {
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 302, headers: { location: "/form-page.html" } })))
    }
    if (mode === "formPageRefused" && oracle && url.pathname === "/form-page.html") return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Forbidden", { status: 403 })))
    if (mode === "down" || (mode === "filesDown" && !oracle && url.pathname.endsWith(".ics"))) {
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection refused" }) }))
    }
    // The site's own address form: "unknown" for every address, as both sites answer an address they do not know.
    if (request.method === "POST" && url.pathname === "/") {
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(`<li>${NOT_FOUND_TEXT}.</li>`, { status: 200 })))
    }
    return Testing.respond(Testing.defaultSite)(request, url)
  })

/** The live test's stack for one entry's first municipality, over the client above. */
const layer = (entry: Registry.Entry, http: HttpClient.HttpClient) =>
  Calendar.layer(Effect.map(Effect.service(ICalendar), (api) => [toCollector(entry, api)] as const)).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [entry.served[0]!] })),
    Layer.provideMerge(ICalendar.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)), Layer.provide(Testing.fakeRegister()))),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/** The SDK alone over the client above, as the neighbour and own-answer lookups use it. */
export const sdkLayer = (http: HttpClient.HttpClient) =>
  ICalendar.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)), Layer.provide(Testing.fakeRegister()))

/**
 * `homes` homes sampled in an entry's first municipality, run to the end on TestClock: through `latch` when given,
 * otherwise as `live.test.ts` calls it, through `sample`'s own default (`latchOf`).
 */
export const sampled = (entry: Registry.Entry, homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const area = { code: entry.served[0]!.code }
    const sampling = latch === undefined ? sample(entry.id, area, homes) : sample(entry.id, area, homes, latch)
    const fiber = yield* Effect.forkChild(sampling.pipe(Effect.provide(layer(entry, http))))
    // Every wait: the SDK's retries and timeouts, the second try of a failed home, the oracle's limit, the pace.
    for (const _ of Arr.range(1, 160)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

/** "Now", PDOK's refusal cleared. */
export const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

/** The name a host's latch gives in its stopped outcomes. */
export const nameOf = (entry: Registry.Entry) => `iCalendar at ${new URL(hostOf(entry)).hostname}`
