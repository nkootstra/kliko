/**
 * Kliko Groep's two portal hosts in memory, for the live test's stop per host (`latchOf`, `LiveRefusal`) offline: PDOK
 * draws under 0000ZZ, each portal answered by the in-memory Kliko Groep on its own host, and each host made
 * to refuse, drop every packet, answer its 412 for every address, or fail only the oracle's own requests. Runs the live
 * test's own `sample`, the real SDK and Calendar; "now" from TestClock. Only 0000ZZ, Teststraat, Testdorp.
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
import { KlikoGroep, Registry, Testing, toCollector } from "../src/index.ts"
import { sample } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const byId = (id: string): Registry.Entry => {
  const found = Registry.entries.find((e) => e.id === id)
  if (found === undefined) throw new Error(`no entry ${id}`)
  return found
}

/** One portal each: Oude IJsselstreek's and Maassluis's, on hosts of their own. */
export const oij = byId("klikogroep-oude-ijsselstreek")
export const maassluis = byId("klikogroep-maassluis")

/** How a host answers: normally; 403; 429; no connection; its exact 412 to everything; or only the oracle failing. */
export type Mode = "up" | "refuses" | "throttles" | "down" | "unknown" | "oracleRefuses" | "oracleThrottles" | "oracleHangs" | "oracleUnreadable"

const json = (request: Parameters<Parameters<typeof HttpClient.make>[0]>[0], status: number, body: string) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json" } }))

/** PDOK holding four addresses, every row 0000ZZ 1 or 2A; each portal host as `modes` says (up when unset); requests per host. */
export const client = (modes: Partial<Record<string, Mode>>, asked: Record<string, number>, unit = false) =>
  HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      asked["pdok"] = (asked["pdok"] ?? 0) + 1
      const docs = url.searchParams.get("rows") === "0" ? [] : [unit ? { postcode: "0000ZZ", huisnummer: 2, huisletter: "A" } : { postcode: "0000ZZ", huisnummer: 1 }]
      return Effect.succeed(json(request, 200, JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })))
    }
    asked[url.origin] = (asked[url.origin] ?? 0) + 1
    // The oracle sends its own user agent; the SDK its own.
    const oracle = (request.headers["user-agent"] ?? "").startsWith("kliko-klikogroep-live-test")
    const mode = modes[url.origin] ?? "up"
    if (mode === "oracleThrottles" && oracle) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Too Many Requests", { status: 429 })))
    if (mode === "throttles") return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Too Many Requests", { status: 429 })))
    if (mode === "refuses" || (mode === "oracleRefuses" && oracle)) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("Forbidden", { status: 403 })))
    if (mode === "oracleHangs" && oracle) return Effect.never
    if (mode === "oracleUnreadable" && oracle) return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("<html>", { status: 200 })))
    if (mode === "unknown") return Effect.succeed(json(request, 412, JSON.stringify(Testing.NOT_FOUND_BODY)))
    if (mode === "down") {
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection refused" }) }))
    }
    // Both portals know 0000ZZ 1 (the default fake lists it in each).
    return Testing.respond(Testing.defaultKlikoGroep)(request, url)
  })

/** The live test's stack for one entry's first municipality, over the client above. */
const layer = (entry: Registry.Entry, http: HttpClient.HttpClient) =>
  Calendar.layer(Effect.map(Effect.service(KlikoGroep), (api) => [toCollector(entry, api)] as const)).pipe(
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [entry.served[0] ?? entry.excluded[0]!.municipality] })),
    Layer.provideMerge(KlikoGroep.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)), Layer.provide(CoreTesting.layerRegister(Testing.defaultKlikoGroep.register)))),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/**
 * `homes` homes sampled in an entry's first municipality, run to the end on TestClock: through `latch` when given,
 * otherwise as `live.test.ts` calls it, through `sample`'s own default (`latchOf`).
 */
export const sampled = (entry: Registry.Entry, homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const area = { code: (entry.served[0] ?? entry.excluded[0]!.municipality).code }
    const sampling = latch === undefined ? sample(entry.id, area, homes) : sample(entry.id, area, homes, latch)
    const fiber = yield* Effect.forkChild(sampling.pipe(Effect.provide(layer(entry, http))))
    // Every wait: the SDK's retries and timeouts, the second try of a failed home, the oracle's limit, the 412's 30 s recheck.
    for (const _ of Arr.range(1, 120)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

/** "Now", PDOK's refusal cleared. */
export const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

/** The name a host's latch gives in its stopped outcomes. */
export const nameOf = (entry: Registry.Entry) => `Kliko Groep at ${new URL(entry.portal.host).hostname}`
