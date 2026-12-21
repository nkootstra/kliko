/**
 * An offline benchmark of the Worker's answers, run only with `KLIKO_BENCH=1` (no network: every SDK is the real
 * one over its in-memory fake, PDOK's locator and register are in-memory too). It is the production composition
 * (`Calendar` over `Collectors.enabled([])`, the sealed `ResponseCache`, every SDK's own `layerWith` defaults) over
 * the real MCP wire, with each upstream request, PDOK lookup and KV round trip delayed on TestClock's time and
 * counted per platform.
 *
 * Passes:
 * - structure: every upstream request and PDOK lookup takes exactly UNIT ms, KV none, so a call's simulated time
 *   divided by UNIT is its critical path in round trips; compared with its request count it shows what runs in
 *   sequence. Per platform and tool: cold (empty KV), warm (again), expired (13 hours later: the window refetched).
 * - spread: seeded random latencies (a model, not a measurement) for p50/p95/p99 of the same calls.
 * - outage: a platform answering 503, or never answering, for every request or from its last one: attempts per
 *   call, time to the answer, concurrent callers, repeated calls, and a stale window.
 * - cpu: the live clock, real WebCrypto, no latency: process CPU time per call (both ends of the in-process wire).
 *
 * The report goes to stdout and, with `KLIKO_BENCH_REPORT=<file>`, as JSON to that file. Counts only: every
 * address here is a fake (`00xxZZ`).
 */
import { assert, describe, it } from "@effect/vitest"
import * as NodeCrypto from "node:crypto"
import * as Fs from "node:fs"
import { Calendar, Locator, Municipality, ResponseCache, AddressRegister, Testing } from "@kliko/core"
import { Afvalinfolijn } from "@kliko/afvalinfolijn"
import { Amsterdam, Testing as AmsterdamTesting } from "@kliko/amsterdam"
import { Burgerportaal, Testing as BurgerportaalTesting } from "@kliko/burgerportaal"
import { Circulus, Testing as CirculusTesting } from "@kliko/circulus"
import { DeAfvalApp, Testing as DeAfvalAppTesting } from "@kliko/deafvalapp"
import { ICalendar, Testing as ICalendarTesting } from "@kliko/icalendar"
import { Irado, Testing as IradoTesting } from "@kliko/irado"
import { MijnAfvalhulp, Testing as MijnAfvalhulpTesting } from "@kliko/mijnafvalhulp"
import { MijnAfvalwijzer, Testing as MawTesting } from "@kliko/mijnafvalwijzer"
import { Montferland, Testing as MontferlandTesting } from "@kliko/montferland"
import { Omrin, Testing as OmrinTesting } from "@kliko/omrin"
import { Opzet, Testing as OpzetTesting } from "@kliko/opzet"
import { Rd4, Testing as Rd4Testing } from "@kliko/rd4"
import { Reinis, Testing as ReinisTesting } from "@kliko/reinis"
import { Rova, Testing as RovaTesting } from "@kliko/rova"
import { Straatbeeld, Testing as StraatbeeldTesting } from "@kliko/straatbeeld"
import { KlikoGroep, Testing as KlikoGroepTesting } from "@kliko/klikogroep"
import { Testing as XimmioTesting, Ximmio } from "@kliko/ximmio"
import { Testing as AfvalinfolijnTesting } from "@kliko/afvalinfolijn"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import * as Collectors from "../src/Collectors.ts"
import { GuestLimiter } from "../src/Server.ts"
import {
  afvalhulpHomes,
  afvalhulpRegisterOnly,
  afvalinfolijnHomes,
  amsterdamTable,
  bestData,
  burgerportaalHomes,
  circulusHomes,
  connect,
  darData,
  deafvalappHomes,
  icalendarSite,
  iradoHomes,
  middelburgData,
  middelburgVlissingenData,
  mijnAfvalwijzerSite,
  opzetData,
  OWNER_TOKEN,
  prezeroData,
  rd4Homes,
  register,
  reinisHomes,
  rovaData,
  serve,
  settings
} from "./harness.ts"

const ENABLED = process.env.KLIKO_BENCH === "1"
const UNIT = 100

// ---------------------------------------------------------------------------------------------------------------
// The rig

type Mode =
  | { readonly kind: "ok" }
  | { readonly kind: "503"; readonly after: number }
  | { readonly kind: "hang"; readonly after: number }

interface Latency {
  readonly upstream: () => number
  readonly pdok: () => number
  readonly kvGet: () => number
  readonly kvSet: () => number
}

const fixed = (upstream: number, kv = 0): Latency => ({ upstream: () => upstream, pdok: () => upstream, kvGet: () => kv, kvSet: () => kv })

/** mulberry32: a seeded PRNG, so a spread run is the same every time. */
const seeded = (seed: number) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A log-normal latency in whole ms, from its median and sigma. */
const logNormal = (random: () => number, median: number, sigma: number) => () => {
  const u = Math.max(random(), 1e-12)
  const v = random()
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  return Math.max(1, Math.round(median * Math.exp(sigma * z)))
}

/** HMAC and AES-GCM over Node's synchronous crypto (as stampede.test.ts), so no step waits on the thread pool. */
const nodeHmac = (hash: string, key: Uint8Array, data: Uint8Array) =>
  new Uint8Array(NodeCrypto.createHmac(hash.replace("-", "").toLowerCase(), key).update(data).digest())
const nodeAesGcm = {
  encrypt: (key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array) => {
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce).setAAD(aad)
    return new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]))
  },
  decrypt: (key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad: Uint8Array) => {
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, nonce).setAAD(aad)
    decipher.setAuthTag(sealed.subarray(sealed.length - 16))
    try {
      return new Uint8Array(Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]))
    } catch {
      return undefined
    }
  }
}

/** Omrin's default fake homes, moved to `0050ZZ` in Leeuwarden (the harness register gives `0000ZZ` to Ximmio). */
const omrinHomes = OmrinTesting.defaultHomes.map((h) => ({ ...h, postCode: "0050ZZ" }))

const benchRegister = { ...register, "0050ZZ": [Municipality.make("0080", "Leeuwarden")] }

interface Rig {
  readonly client: Effect.Success<ReturnType<typeof connect>>
  /** Requests per platform (`pdok` for the locator and register) since the last `take`. */
  readonly counts: Map<string, number>
  readonly kv: { reads: number; writes: number }
  readonly lines: Array<Record<string, unknown>>
  readonly setMode: (platform: string, mode: Mode) => void
  readonly clearKv: Effect.Effect<void>
  readonly progress: () => number
}

const makeRig = (options: { readonly latency: Latency; readonly realCrypto?: boolean }) =>
  Effect.gen(function*() {
    const counts = new Map<string, number>()
    const modes = new Map<string, { mode: Mode; seen: number }>()
    const kv = { reads: 0, writes: 0 }
    let moves = 0
    const lines: Array<Record<string, unknown>> = []
    const sleep = (ms: number) => ms <= 0 ? Effect.void : Effect.sleep(ms)

    const hit = (platform: string, ms: number) =>
      Effect.sync(() => {
        counts.set(platform, (counts.get(platform) ?? 0) + 1)
        moves++
      }).pipe(Effect.andThen(sleep(ms)))

    /** The platform's fake, behind its latency, counter and outage switch. */
    const timed = (platform: string, inner: HttpClient.HttpClient): Layer.Layer<HttpClient.HttpClient> =>
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.gen(function*() {
            yield* hit(platform, options.latency.upstream())
            const state = modes.get(platform)
            const mode = state?.mode ?? { kind: "ok" as const }
            const index = state === undefined ? 0 : state.seen++
            moves++
            if (mode.kind === "503" && index >= mode.after) {
              return HttpClientResponse.fromWeb(request, new Response("down", { status: 503 }))
            }
            if (mode.kind === "hang" && index >= mode.after) return yield* Effect.never
            return yield* inner.execute(request)
          })
        )
      )

    const timedRegister = (layer: Layer.Layer<AddressRegister.AddressRegister>) =>
      Layer.effect(
        AddressRegister.AddressRegister,
        Effect.map(Effect.service(AddressRegister.AddressRegister), (r) => ({
          ...r,
          addresses: (postCode: Parameters<typeof r.addresses>[0]) =>
            Effect.andThen(hit("pdok", options.latency.pdok()), r.addresses(postCode))
        }))
      ).pipe(Layer.provide(layer))

    const locator = Layer.effect(
      Locator.Locator,
      Effect.map(Testing.makeLocator(benchRegister), (l) => ({
        name: l.name,
        municipalities: (postCode: Parameters<typeof l.municipalities>[0]) =>
          Effect.andThen(hit("pdok", options.latency.pdok()), l.municipalities(postCode))
      }))
    )

    const sdks = Layer.mergeAll(
      Ximmio.layerWith({}).pipe(Layer.provide(timed("ximmio", XimmioTesting.fakeHttpClient())), Layer.provide(Testing.layerRegister({}))),
      Opzet.layerWith({}).pipe(
        Layer.provide(timed("opzet", OpzetTesting.fakeHttpClient(opzetData, prezeroData, darData, middelburgVlissingenData, middelburgData, bestData)))
      ),
      MijnAfvalwijzer.layerWith({}).pipe(
        Layer.provide(timed("mijnafvalwijzer", MawTesting.fakeHttpClient(mijnAfvalwijzerSite))),
        Layer.provide(timedRegister(Testing.layerRegister({})))
      ),
      Rova.layerWith({}).pipe(Layer.provide(timed("rova", RovaTesting.fakeHttpClient(rovaData)))),
      Circulus.layerWith({}).pipe(Layer.provide(timed("circulus", CirculusTesting.fakeHttpClient(circulusHomes)))),
      Amsterdam.layerWith({}).pipe(Layer.provide(timed("amsterdam", AmsterdamTesting.fakeHttpClient(amsterdamTable)))),
      Rd4.layerWith({}).pipe(Layer.provide(timed("rd4", Rd4Testing.fakeHttpClient(rd4Homes)))),
      DeAfvalApp.layerWith({}).pipe(
        Layer.provide(timed("deafvalapp", DeAfvalAppTesting.fakeHttpClient(deafvalappHomes))),
        Layer.provide(timedRegister(DeAfvalAppTesting.fakeRegister(deafvalappHomes)))
      ),
      Afvalinfolijn.layerWith({}).pipe(Layer.provide(timed("afvalinfolijn", AfvalinfolijnTesting.fakeHttpClient(afvalinfolijnHomes)))),
      Irado.layerWith({}).pipe(Layer.provide(timed("irado", IradoTesting.fakeHttpClient(iradoHomes)))),
      Reinis.layerWith({}).pipe(Layer.provide(timed("reinis", ReinisTesting.fakeHttpClient(reinisHomes)))),
      Burgerportaal.layerWith({ apiKey: Option.some(Redacted.make(BurgerportaalTesting.FAKE_API_KEY)) }).pipe(
        Layer.provide(timed("burgerportaal", BurgerportaalTesting.fakeHttpClient(burgerportaalHomes)))
      ),
      Omrin.layerWith({}).pipe(Layer.provide(timed("omrin", OmrinTesting.fakeHttpClient(omrinHomes)))),
      MijnAfvalhulp.layerWith({}).pipe(
        Layer.provide(timed("mijnafvalhulp", MijnAfvalhulpTesting.fakeHttpClient(afvalhulpHomes))),
        Layer.provide(timedRegister(MijnAfvalhulpTesting.fakeRegister(afvalhulpHomes, afvalhulpRegisterOnly)))
      ),
      ICalendar.layerWith({}).pipe(
        Layer.provide(timed("icalendar", ICalendarTesting.fakeHttpClient(icalendarSite))),
        Layer.provide(timedRegister(ICalendarTesting.fakeRegister(icalendarSite)))
      ),
      Montferland.layerWith({}).pipe(Layer.provide(timed("montferland", MontferlandTesting.fakeHttpClient()))),
      Straatbeeld.layerWith({}).pipe(
        Layer.provide(timed("straatbeeld", StraatbeeldTesting.fakeHttpClient())),
        Layer.provide(timedRegister(StraatbeeldTesting.fakeRegister()))
      ),
      KlikoGroep.layerWith({}).pipe(
        Layer.provide(timed("klikogroep", KlikoGroepTesting.fakeHttpClient())),
        Layer.provide(timedRegister(KlikoGroepTesting.fakeRegister()))
      )
    )

    // A KV whose contents can be dropped (a cold cache) without rebuilding anything else.
    let inner = Context.get(yield* Layer.build(KeyValueStore.layerMemory), KeyValueStore.KeyValueStore)
    const store = KeyValueStore.KeyValueStore.of({
      ...inner,
      get: (key) => Effect.andThen(Effect.sync(() => { kv.reads++; moves++ }), Effect.andThen(sleep(options.latency.kvGet()), Effect.suspend(() => inner.get(key)))),
      set: (key, value) =>
        Effect.andThen(Effect.sync(() => { kv.writes++; moves++ }), Effect.andThen(sleep(options.latency.kvSet()), Effect.suspend(() => inner.set(key, value))))
    })
    const clearKv = Effect.scoped(Effect.gen(function*() {
      // The in-memory store holds no resource, so it outlives the scope it was built in.
      inner = Context.get(yield* Layer.build(KeyValueStore.layerMemory), KeyValueStore.KeyValueStore)
    }))

    const cache = options.realCrypto === true
      ? ResponseCache.layer({
        secret: settings().cacheSecret,
        // As the Worker: the write runs after the answer (waitUntil), here a detached fiber.
        defer: (write) => Effect.asVoid(Effect.forkDetach(write))
      })
      : Layer.effect(
        ResponseCache.ResponseCache,
        ResponseCache.make({ secret: settings().cacheSecret, defer: (write) => Effect.asVoid(Effect.forkDetach(write)) })
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Mac.layerWebCryptoWith({ hmac: nodeHmac }),
            Aead.layerWebCryptoWith({ implementations: { aes256Gcm: nodeAesGcm } })
          ).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))
        )
      )

    const calendar = Calendar.layer(Collectors.enabled([])).pipe(
      Layer.provide(sdks),
      Layer.provide(locator),
      Layer.provide(cache),
      Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore, store))
    )

    const logger = Logger.make((o) => {
      const parts: ReadonlyArray<unknown> = Array.isArray(o.message) ? o.message : [o.message]
      if (parts[0] !== "tool call") return
      const fields = parts.find((p): p is Record<string, unknown> => typeof p === "object" && p !== null && "tool" in p)
      if (fields !== undefined) lines.push(fields)
    })

    // The server keeps the context it was built in, its logger too: built under this one, its lines come here.
    const client = yield* Effect.gen(function*() {
      return yield* connect(yield* serve({ calendar, limiter: GuestLimiter.unlimited }), { token: OWNER_TOKEN })
    }).pipe(Effect.provide(Logger.layer([logger])))
    const rig: Rig = {
      client,
      counts,
      kv,
      lines,
      setMode: (platform, mode) => void modes.set(platform, { mode, seen: 0 }),
      clearKv,
      progress: () => moves
    }
    return rig
  })

// ---------------------------------------------------------------------------------------------------------------
// TestClock stepping

const turn = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))

/**
 * One step: real turns until nothing moves (the in-process wire and Response bodies are real async), then the
 * clock jumps to the soonest pending sleep. It never jumps while anything is still moving, so a fiber reading a
 * body cannot be overtaken by its own request's timeout.
 */
const step = (rig: Rig, limit: number) =>
  Effect.gen(function*() {
    let stable = 0
    let last = ""
    while (stable < 4) {
      yield* turn
      const snap = yield* TestClock.testClockWith((c) =>
        Effect.sync(() => {
          const s = c.stateUnsafe()
          return `${s.timestamp}:${s.sleeps.length}:${s.sleeps[0]?.[0]}:${rig.progress()}`
        })
      )
      stable = snap === last ? stable + 1 : 0
      last = snap
    }
    yield* TestClock.testClockWith((c) => {
      const s = c.stateUnsafe()
      const next = Math.min(s.sleeps[0]?.[0] ?? limit, limit)
      return next > s.timestamp ? c.setTime(next) : Effect.void
    })
  })

const settle = <A, E>(rig: Rig, done: Effect.Effect<A, E>) => Effect.raceFirst(done, Effect.forever(step(rig, Number.POSITIVE_INFINITY)))

/** Lets everything due within `ms` run: the deferred cache writes after an answer, say. */
const drain = (rig: Rig, ms: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (start) => {
    const loop: Effect.Effect<void> = Effect.flatMap(Clock.currentTimeMillis, (now) =>
      now >= start + ms ? Effect.void : Effect.andThen(step(rig, start + ms), Effect.suspend(() => loop)))
    return loop
  })

// ---------------------------------------------------------------------------------------------------------------
// Cells

interface Cell {
  readonly id: string
  readonly postcode: string
  readonly at: string
}

const BASE = "2026-12-18T09:00:00Z"
const ALL_CELLS: ReadonlyArray<Cell> = [
  { id: "ximmio", postcode: "0000ZZ", at: BASE },
  { id: "opzet", postcode: "0004ZZ", at: BASE },
  { id: "mijnafvalwijzer", postcode: "0005ZZ", at: BASE },
  { id: "rova", postcode: "0006ZZ", at: BASE },
  { id: "circulus", postcode: "0008ZZ", at: BASE },
  { id: "amsterdam", postcode: "0009ZZ", at: BASE },
  { id: "rd4", postcode: "0010ZZ", at: BASE },
  { id: "deafvalapp", postcode: "0012ZZ", at: BASE },
  { id: "afvalinfolijn", postcode: "0020ZZ", at: BASE },
  { id: "irado", postcode: "0030ZZ", at: BASE },
  { id: "reinis", postcode: "0060ZZ", at: BASE },
  { id: "burgerportaal", postcode: "0070ZZ", at: BASE },
  { id: "omrin", postcode: "0050ZZ", at: BASE },
  { id: "mijnafvalhulp", postcode: "0018ZZ", at: BASE },
  { id: "icalendar", postcode: "0040ZZ", at: BASE },
  // A dated switch inside Opzet: Middelburg's shared host until 31 December 2026, its own host from 1 January 2027.
  { id: "opzet-switch", postcode: "0016ZZ", at: BASE },
  // Arnhem on 20 June 2027 (PreZero until 30 June): no collector in Kliko after it, so no switch is asked; its
  // get_pickups_on_date (2027-01-05) lies before the window, the uncached path.
  { id: "opzet-arnhem-past-date", postcode: "0007ZZ", at: "2027-06-20T09:00:00Z" }
]

/** `KLIKO_BENCH_CELLS=a,b` keeps only those cells. */
const ONLY = process.env.KLIKO_BENCH_CELLS?.split(",")
const CELLS = ALL_CELLS.filter((c) => ONLY === undefined || ONLY.includes(c.id))

const TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["lookup_address", {}],
  ["get_upcoming_pickups", { days: 14 }],
  ["get_next_pickup", {}],
  ["get_pickups_on_date", { date: "2027-01-05" }],
  ["get_pickup_calendar", { months: 3 }],
  ["get_bins_to_put_out", {}]
]

interface Measured {
  readonly ms: number
  readonly requests: Record<string, number>
  readonly kvReads: number
  readonly kvWrites: number
  readonly lookups: ReadonlyArray<string>
  readonly upstream: Record<string, number>
  readonly isError: boolean
  readonly cpuMicros: number
}

const take = (rig: Rig) => {
  const requests = Object.fromEntries(rig.counts)
  rig.counts.clear()
  const kv = { ...rig.kv }
  rig.kv.reads = 0
  rig.kv.writes = 0
  return { requests, kvReads: kv.reads, kvWrites: kv.writes }
}

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** One tool call, settled on TestClock's time, then its deferred writes let land; what it cost. */
const callOnce = (rig: Rig, cell: Cell, tool: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tools = yield* rig.client.listTools()
    const t = tools.find((x) => x.name === tool)!
    rig.lines.length = 0
    take(rig)
    const cpu = process.cpuUsage()
    const fiber = yield* Effect.forkChild(rig.client.callTool({ tool: t, arguments: { postcode: cell.postcode, house_number: 1, ...args } }))
    const result = yield* settle(rig, Fiber.join(fiber))
    const used = process.cpuUsage(cpu)
    const line = rig.lines.at(-1)
    // Writes land after the answer, as under waitUntil: counted with this call, outside its time.
    yield* drain(rig, 1_000)
    const counted = take(rig)
    return {
      ms: typeof line?.ms === "number" ? line.ms : Number.NaN,
      ...counted,
      lookups: (line?.lookups as ReadonlyArray<string> | undefined) ?? [],
      upstream: (line?.upstream as Record<string, number> | undefined) ?? {},
      isError: result.isError ?? false,
      cpuMicros: used.user + used.system
    } satisfies Measured
  })

const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0)
const quantile = (xs: ReadonlyArray<number>, q: number) => {
  const sorted = [...xs].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] ?? Number.NaN
}

const report: Record<string, unknown> = {}
const out = (title: string, rows: ReadonlyArray<string>) => {
  console.log([`\n### ${title}`, ...rows].join("\n"))
}
const save = () => {
  const file = process.env.KLIKO_BENCH_REPORT
  if (file !== undefined) Fs.writeFileSync(file, JSON.stringify(report, null, 2))
}

// ---------------------------------------------------------------------------------------------------------------

const upstreamOf = (requests: Record<string, number>) =>
  sum(Object.fromEntries(Object.entries(requests).filter(([k]) => k !== "pdok")))

/** Runs `body` over a rig of its own (a fresh isolate: empty KV, no SDK memory, no BurgerPortaal account). */
const withRig = <A, E>(latency: Latency, cell: Cell, body: (rig: Rig) => Effect.Effect<A, E>) =>
  Effect.scoped(Effect.gen(function*() {
    yield* at(cell.at)
    const rig = yield* makeRig({ latency })
    return yield* body(rig)
  }))

/** `k` calls at once, each its own request; settled together. */
const together = (rig: Rig, cell: Cell, tool: string, args: Record<string, unknown>, k: number) =>
  Effect.gen(function*() {
    const t = (yield* rig.client.listTools()).find((x) => x.name === tool)!
    rig.lines.length = 0
    take(rig)
    const started = yield* Clock.currentTimeMillis
    const fibers = yield* Effect.forEach(Array.from({ length: k }), () =>
      Effect.forkChild(Effect.zip(
        rig.client.callTool({ tool: t, arguments: { postcode: cell.postcode, house_number: 1, ...args } }),
        Effect.map(Clock.currentTimeMillis, (now) => now - started)
      )))
    const results = yield* settle(rig, Effect.forEach(fibers, Fiber.join))
    yield* drain(rig, 1_000)
    return { ...take(rig), ms: results.map(([, ms]) => ms), errors: results.filter(([r]) => r.isError === true).length }
  })

const UPCOMING = ["get_upcoming_pickups", { days: 14 }] as const
const PLATFORM_CELLS = CELLS.filter((c) => !c.id.includes("switch") && !c.id.includes("arnhem"))

describe.skipIf(!ENABLED)("offline benchmark", () => {
  it.effect("structure: requests and critical path per platform and tool, cold, warm and expired", () =>
    Effect.gen(function*() {
      const rows: Array<string> = ["| cell | tool | state | requests | by platform | depth | kv r/w | error |", "|---|---|---|---|---|---|---|---|"]
      const results: Array<Record<string, unknown>> = []
      for (const cell of CELLS) {
        for (const [tool, args] of TOOLS) {
          const states = yield* withRig(fixed(UNIT), cell, (rig) =>
            Effect.gen(function*() {
              const cold = yield* callOnce(rig, cell, tool, args)
              const warm = yield* callOnce(rig, cell, tool, args)
              yield* TestClock.adjust("13 hours")
              const expired = yield* callOnce(rig, cell, tool, args)
              return [["cold", cold], ["warm", warm], ["expired", expired]] as const
            }))
          for (const [state, m] of states) {
            // Tripwire: a healthy run never times out; the app's own upstream count equals ours (PDOK aside).
            assert.strictEqual(m.upstream.timeout ?? 0, 0, `${cell.id} ${tool} ${state}: a request timed out; the rig overtook it`)
            results.push({ cell: cell.id, tool, state, ...m, depth: m.ms / UNIT, total: sum(m.requests), upstreamOnly: upstreamOf(m.requests) })
            rows.push(
              `| ${cell.id} | ${tool} | ${state} | ${sum(m.requests)} | ${JSON.stringify(m.requests)} | ${m.ms / UNIT} | ${m.kvReads}/${m.kvWrites} | ${m.isError} |`
            )
          }
        }
      }
      report.structure = results
      save()
      out("structure (UNIT = 100 ms per upstream request or PDOK lookup, KV 0 ms)", rows)
    }), 900_000)

  it.effect("spread: p50/p95/p99 under a seeded latency model (a model, not a measurement)", () =>
    Effect.gen(function*() {
      const N = Number(process.env.KLIKO_BENCH_N ?? "25")
      const results: Array<Record<string, unknown>> = []
      const rows = ["| cell | tool | state | p50 | p95 | p99 | max |", "|---|---|---|---|---|---|---|"]
      for (const cell of CELLS) {
        for (const [tool, args] of [["lookup_address", {}] as const, UPCOMING]) {
          const random = seeded(20261218)
          const latency: Latency = {
            upstream: logNormal(random, 150, 0.6),
            pdok: logNormal(random, 60, 0.4),
            kvGet: logNormal(random, 8, 0.5),
            kvSet: logNormal(random, 25, 0.5)
          }
          const cold: Array<number> = []
          const warm: Array<number> = []
          for (let n = 0; n < N; n++) {
            const [c, w] = yield* withRig(latency, cell, (rig) =>
              Effect.gen(function*() {
                const c = yield* callOnce(rig, cell, tool, args)
                const w = yield* callOnce(rig, cell, tool, args)
                return [c.ms, w.ms] as const
              }))
            cold.push(c)
            warm.push(w)
          }
          for (const [state, xs] of [["cold", cold], ["warm", warm]] as const) {
            const row = { cell: cell.id, tool, state, n: N, p50: quantile(xs, 0.5), p95: quantile(xs, 0.95), p99: quantile(xs, 0.99), max: Math.max(...xs) }
            results.push(row)
            rows.push(`| ${cell.id} | ${tool} | ${state} | ${row.p50} | ${row.p95} | ${row.p99} | ${row.max} |`)
          }
        }
      }
      report.spread = { model: "upstream lognormal(median 150 ms, sigma 0.6); PDOK lognormal(60, 0.4); KV get lognormal(8, 0.5), put (25, 0.5) deferred", results }
      save()
      out("spread", rows)
    }), 1_800_000)

  it.effect("outage: attempts per call, time to answer, concurrent and repeated callers, stale windows", () =>
    Effect.gen(function*() {
      const results: Array<Record<string, unknown>> = []
      const rows = ["| cell | mode | scenario | requests | by platform | ms | errors |", "|---|---|---|---|---|---|---|"]
      const [tool, args] = UPCOMING
      for (const cell of PLATFORM_CELLS) {
        // The cold call's request count, healthy, to fail its last request.
        const healthy = yield* withRig(fixed(UNIT), cell, (rig) => callOnce(rig, cell, tool, args))
        const own = (healthy.requests[cell.id] ?? 0)
        const modes: ReadonlyArray<readonly [string, Mode]> = [
          ["503 all", { kind: "503", after: 0 }],
          ["hang all", { kind: "hang", after: 0 }],
          [`503 from request ${own}`, { kind: "503", after: Math.max(0, own - 1) }]
        ]
        for (const [label, mode] of modes) {
          const record = (scenario: string, r: { requests: Record<string, number>; ms: ReadonlyArray<number> | number; errors: number }) => {
            const ms = typeof r.ms === "number" ? [r.ms] : r.ms
            results.push({ cell: cell.id, mode: label, scenario, requests: r.requests, ms, errors: r.errors })
            if (process.env.KLIKO_BENCH_TRACE !== undefined) Fs.appendFileSync(process.env.KLIKO_BENCH_TRACE, `${cell.id} ${label} ${scenario} ${JSON.stringify(r.requests)} ${ms.join(",")}\n`)
            rows.push(`| ${cell.id} | ${label} | ${scenario} | ${upstreamOf(r.requests)} | ${JSON.stringify(r.requests)} | ${ms.join(",")} | ${r.errors} |`)
          }
          // One cold call.
          yield* withRig(fixed(UNIT), cell, (rig) =>
            Effect.gen(function*() {
              rig.setMode(cell.id, mode)
              const m = yield* callOnce(rig, cell, tool, args)
              record("cold, 1 call", { requests: m.requests, ms: m.ms, errors: m.isError ? 1 : 0 })
              // The same call twice more in a row: is the failure remembered?
              rig.setMode(cell.id, mode)
              const again = yield* callOnce(rig, cell, tool, args)
              record("cold, 2nd call in a row", { requests: again.requests, ms: again.ms, errors: again.isError ? 1 : 0 })
            }))
          // Five at once.
          yield* withRig(fixed(UNIT), cell, (rig) =>
            Effect.gen(function*() {
              rig.setMode(cell.id, mode)
              record("cold, 5 at once", yield* together(rig, cell, tool, args, 5))
            }))
          // Warm, then 13 hours on (the window expired), then down: how long before the stale window is served.
          if (mode.kind !== "ok" && mode.after === 0) {
            yield* withRig(fixed(UNIT), cell, (rig) =>
              Effect.gen(function*() {
                yield* callOnce(rig, cell, tool, args)
                yield* TestClock.adjust("13 hours")
                rig.setMode(cell.id, mode)
                const m = yield* callOnce(rig, cell, tool, args)
                record("expired window, 1 call", { requests: m.requests, ms: m.ms, errors: m.isError ? 1 : 0 })
                rig.setMode(cell.id, mode)
                record("expired window, 5 at once", yield* together(rig, cell, tool, args, 5))
              }))
          }
        }
      }
      report.outage = results
      save()
      out("outage (UNIT = 100 ms per request)", rows)
    }), 1_800_000)

  it.effect("uncached: a date before the window, asked by 5 at once, is it shared?", () =>
    Effect.gen(function*() {
      const results: Array<Record<string, unknown>> = []
      const rows = ["| cell | calls at once | requests | by platform | ms |", "|---|---|---|---|---|"]
      for (const cell of PLATFORM_CELLS) {
        for (const k of [1, 5]) {
          const r = yield* withRig(fixed(UNIT), cell, (rig) =>
            Effect.gen(function*() {
              // Warm the address first, so only the uncached range is left to fetch.
              yield* callOnce(rig, cell, "lookup_address", {})
              return yield* together(rig, cell, "get_pickups_on_date", { date: "2026-06-01" }, k)
            }))
          results.push({ cell: cell.id, k, ...r })
          rows.push(`| ${cell.id} | ${k} | ${upstreamOf(r.requests)} | ${JSON.stringify(r.requests)} | ${r.ms.join(",")} |`)
        }
      }
      report.uncached = results
      save()
      out("uncached range (2026-06-01, before the window), 1 call and 5 at once", rows)
    }), 900_000)

  it.live("cpu: process CPU per call on the live clock, real WebCrypto, no latency (V8 on this machine)", () =>
    Effect.gen(function*() {
      const N = Number(process.env.KLIKO_BENCH_CPU_N ?? "10")
      const results: Array<Record<string, unknown>> = []
      const rows = ["| cell | cold p50 µs | cold max µs | warm p50 µs | warm max µs |", "|---|---|---|---|---|"]
      const [tool, args] = UPCOMING
      const call = (rig: Rig, cell: Cell) =>
        Effect.gen(function*() {
          const t = (yield* rig.client.listTools()).find((x) => x.name === tool)!
          const cpu = process.cpuUsage()
          const r = yield* rig.client.callTool({ tool: t, arguments: { postcode: cell.postcode, house_number: 1, ...args } })
          const used = process.cpuUsage(cpu)
          assert.isFalse(r.isError ?? false, `${cell.id}: ${JSON.stringify(r.content)}`)
          return used.user + used.system
        })
      for (const cell of CELLS.filter((c) => c.at === BASE)) {
        const cold: Array<number> = []
        const warm: Array<number> = []
        for (let n = 0; n < N; n++) {
          yield* Effect.scoped(Effect.gen(function*() {
            const rig = yield* makeRig({ latency: fixed(0), realCrypto: true })
            cold.push(yield* call(rig, cell))
            // Let the detached writes land before the warm call reads them.
            yield* Effect.sleep("20 millis")
            warm.push(yield* call(rig, cell))
          }))
        }
        const row = { cell: cell.id, coldP50: quantile(cold, 0.5), coldMax: Math.max(...cold), warmP50: quantile(warm, 0.5), warmMax: Math.max(...warm) }
        results.push(row)
        rows.push(`| ${cell.id} | ${row.coldP50} | ${row.coldMax} | ${row.warmP50} | ${row.warmMax} |`)
      }
      report.cpu = results
      save()
      out("cpu (get_upcoming_pickups, µs of process CPU per call, both ends of the in-process wire)", rows)
    }), 900_000)
})
