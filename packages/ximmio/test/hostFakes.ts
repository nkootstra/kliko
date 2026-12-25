/**
 * Ximmio's two shared hosts in memory, for the live test's stop per host (`latchOf`, `LiveRefusal`) offline: PDOK
 * draws that always give 0000ZZ 1, every tenant answered by the in-memory Ximmio on its own host, and each host made
 * to refuse, drop every packet, reject a tenant with `status: false`, or fail only the oracle's own requests. Runs the
 * live test's own `sample`, the real SDK and Calendar; "now" from TestClock. Only 0000ZZ, Teststraat, Testdorp.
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
import { collectorsFor, Tenant, Testing, Ximmio } from "../src/index.ts"
import rejected164 from "./fixtures/error.164-unknown-company.json" with { type: "json" }
import rejected102 from "./fixtures/error.102-missing-parameter.json" with { type: "json" }
import { sample } from "./liveClassify.ts"

// The shared sampler's draws: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

const byId = (id: string): Tenant.Tenant => {
  const found = Tenant.tenants.find((t) => t.id === id)
  if (found === undefined) throw new Error(`no tenant ${id}`)
  return found
}

/** Two tenants on wasteapi.ximmio.com and one on wasteprod2api.ximmio.com. */
export const twente = byId("twentemilieu")
export const waardlanden = byId("waardlanden")
export const meerlanden = byId("meerlanden")

/** How a host answers: normally; 403; no connection; `status: false` (164 or 102) to the SDK; or only the oracle failing. */
export type Mode = "up" | "refuses" | "down" | "rejects164" | "rejects102" | "oracleRefuses" | "oracleHangs" | "oracleUnreadable"

const data = Arr.map([twente, waardlanden, meerlanden], (t): Testing.FakeData => ({ ...Testing.defaultData, host: t.host, companyCode: t.companyCode }))

/** PDOK holding four addresses, every row 0000ZZ 1; each Ximmio host as `modes` says (up when unset); requests per host. */
export const client = (modes: Partial<Record<string, Mode>>, asked: Record<string, number>) =>
  HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      const docs = url.searchParams.get("rows") === "0" ? [] : [{ postcode: "0000ZZ", huisnummer: 1 }]
      const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
    }
    asked[url.origin] = (asked[url.origin] ?? 0) + 1
    // The SDK sends its user agent; the oracle's own requests send none.
    const oracle = request.headers["user-agent"] === undefined
    const mode = modes[url.origin] ?? "up"
    if (mode === "refuses" || (mode === "oracleRefuses" && oracle)) return Effect.succeed(Testing.textResponse(request, 403, "Forbidden"))
    if (mode === "oracleHangs" && oracle) return Effect.never
    if (mode === "oracleUnreadable" && oracle) return Effect.succeed(Testing.jsonResponse(request, 200, { unreadable: true }))
    if (mode === "rejects164" && !oracle) return Effect.succeed(Testing.jsonResponse(request, 200, rejected164))
    if (mode === "rejects102" && !oracle) return Effect.succeed(Testing.jsonResponse(request, 200, rejected102))
    if (mode === "down") {
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection refused" }) }))
    }
    return Testing.respond(data)(request, url)
  })

/** The live test's stack for one tenant's first municipality, over the client above. */
const layer = (tenant: Tenant.Tenant, http: HttpClient.HttpClient) =>
  Calendar.layer(collectorsFor([tenant])).pipe(
    Layer.provide(Ximmio.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http)), Layer.provide(CoreTesting.layerRegister({})))),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [tenant.served[0]] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, http))
  )

/**
 * `homes` homes sampled in a tenant's first municipality, run to the end on TestClock: through `latch` when given,
 * otherwise as `live.test.ts` calls it, through `sample`'s own default (`latchOf`).
 */
export const sampled = (tenant: Tenant.Tenant, homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch) =>
  Effect.gen(function*() {
    const sampling = latch === undefined
      ? sample(tenant, tenant.served[0].code, homes)
      : sample(tenant, tenant.served[0].code, homes, () => {}, latch)
    const fiber = yield* Effect.forkChild(sampling.pipe(Effect.provide(layer(tenant, http))))
    // Every wait: the SDK's retries and timeouts, the second try of a failed home, the oracle's limit.
    for (const _ of Arr.range(1, 40)) yield* TestClock.adjust("30 seconds")
    return yield* Fiber.join(fiber)
  })

/** "Now", PDOK's refusal cleared, and an empty request count. */
export const setUp = Effect.gen(function*() {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T11:00:00Z")))
  yield* LiveSample.resetRefusal
})

/** The name a host's latch gives in its stopped outcomes. */
export const nameOf = (tenant: Tenant.Tenant) => `Ximmio at ${new URL(tenant.host).hostname}`
