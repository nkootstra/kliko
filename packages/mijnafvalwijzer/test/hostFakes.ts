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
import { nightSample, type RedrawCounts, sample, type Tally } from "./liveClassify.ts"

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
/** Katwijk, where the first sample may redraw (`redraw.ts`). */
export const katwijk = byId("katwijk")

/**
 * How the host answers: normally; with a page without any day (no kerbside schedule), to everyone or to the SDK
 * alone; with this year's days only; 403 to everything; no connection; to the SDK a page no reader can read; or only
 * the oracle's own requests refused, hanging, answered 404, or answered with a page the oracle cannot read.
 */
export type Mode = "up" | "empty" | "emptyToSdk" | "thisYearOnly" | "refuses" | "down" | "unreadable" | "oracleRefuses" | "oracleHangs" | "oracle404" | "oracleUnreadable"

/**
 * How the host answers now, and optionally otherwise once the `fromHome`-th home is drawn from PDOK. A sample draws
 * its homes before it asks about them, and a redraw draws each home just before it asks.
 */
export interface Modes {
  now: Mode
  later?: { readonly fromHome: number; readonly now: Mode }
  drawn?: number
}

/** Rotterdam's register: it lists 0000ZZ 1, which the site does not know, so the home is `NotListed`. */
const register = (entry: Registry.Entry): Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>> =>
  entry === rotterdam
    ? { "0000ZZ": [{ houseNumber: "1", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: Municipality.make("0599", "Rotterdam").code }] }
    : {}

/** The site: 0000ZZ 1 has a page everywhere but in Rotterdam, where it is unknown; all its days, this year's, or none. */
const siteFor = (entry: Registry.Entry, days: "all" | "thisYear" | "none" = "all"): Testing.FakeSite => {
  // Katwijk's pages, which `redraw.test.ts` compares day by day, hold January to November 2027 only: the page names no
  // year, so where a December day belongs is not this fake's to settle. This year's days only: December 2026's.
  const all = entry === katwijk ? Testing.defaultEntries.filter((e) => e.date >= "2027-01-01" && e.date < "2027-12-01") : Testing.defaultEntries
  const page = {
    street: "Teststraat",
    town: "TESTDORP",
    entries: days === "none" ? [] : days === "thisYear" ? Testing.defaultEntries.filter((e) => e.date < "2027-01-01") : all
  }
  return entry === rotterdam ? {} : Object.fromEntries(Arr.map(Arr.range(1, entry === katwijk ? 40 : 1), (n) => [`/nl/0000ZZ/${n}/`, page]))
}

const GARBAGE = "<!DOCTYPE html><html><body>Onderhoud</body></html>"

/** PDOK holding four addresses, every row 0000ZZ 1; the host as `mode.now` says; requests to the host in `asked`. */
export const client = (entry: Registry.Entry, mode: Modes, asked: { count: number }) =>
  HttpClient.make((request, url) => {
    if (url.hostname.endsWith("pdok.nl")) {
      const counting = url.searchParams.get("rows") === "0"
      if (!counting) mode.drawn = (mode.drawn ?? 0) + 1
      // In Katwijk each home drawn is a house of its own (0000ZZ 1, 2, ...), so no home's answer is another's.
      const docs = counting ? [] : [{ postcode: "0000ZZ", huisnummer: entry === katwijk ? mode.drawn ?? 1 : 1 }]
      const body = JSON.stringify({ response: { numFound: 4, start: Number(url.searchParams.get("start")), docs } })
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } })))
    }
    if (url.origin === MijnAfvalwijzerConfig.HOST) asked.count += 1
    // The SDK sends its user agent; the oracle's own requests send none.
    const oracle = request.headers["user-agent"] === undefined
    const now = mode.later !== undefined && (mode.drawn ?? 0) >= mode.later.fromHome ? mode.later.now : mode.now
    if (now === "refuses" || (now === "oracleRefuses" && oracle)) return Effect.succeed(Testing.textResponse(request, 403, "Forbidden"))
    if (now === "oracleHangs" && oracle) return Effect.never
    if (now === "oracle404" && oracle) return Effect.succeed(Testing.textResponse(request, 404, "not found"))
    if ((now === "unreadable" && !oracle) || (now === "oracleUnreadable" && oracle)) return Effect.succeed(Testing.textResponse(request, 200, GARBAGE))
    if (now === "down") {
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection refused" }) }))
    }
    const days = now === "empty" || (now === "emptyToSdk" && !oracle) ? "none" : now === "thisYearOnly" ? "thisYear" : "all"
    return Testing.respond(siteFor(entry, days))(request, url)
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
  const mode: Modes = { now }
  const asked = { count: 0 }
  return { mode, asked, http: client(entry, mode, asked) }
}

/**
 * `homes` homes sampled in an entry's first municipality, run to the end on TestClock: through `latch` when given,
 * otherwise as `live.test.ts` calls it, through `sample`'s own default (`siteLatch`). With `redraw`, as the live test's
 * first sample: the redraw may follow (`redraw.ts`), through `latch`.
 */
export const sampled = (entry: Registry.Entry, homes: number, http: HttpClient.HttpClient, latch?: LiveRefusal.Latch, redraw = false) =>
  Effect.gen(function*() {
    const code = entry.served[0]?.code ?? ""
    const sampling: Effect.Effect<Tally & RedrawCounts, unknown, Calendar.Calendar | HttpClient.HttpClient> = latch === undefined
      ? sample(entry, code, homes)
      : redraw
      ? nightSample(entry, code, homes, () => {}, latch)
      : sample(entry, code, homes, () => {}, latch)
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
