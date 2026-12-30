/**
 * The harness Worker for the workerd check (`bun run test:workerd`). It runs
 * inside workerd with the production compatibility date and flags, and its
 * outbound requests all go to `fixtures.ts`, so nothing leaves the machine.
 *
 * `GET /run` exercises, through `FetchHttpClient` and workerd's own `fetch`:
 * - each provider platform's real SDK and collectors, from address lookup
 *   to a year of schedules (0000ZZ only); BurgerPortaal with its anonymous
 *   sign-in, and switched off without its key;
 * - PDOK's locator and address register;
 * - the shared upstream safeguards against bodies that never end, break off,
 *   split UTF-8 across chunks, stall, redirect or ask to retry later;
 * - the sealed cache's WebCrypto, including a failing encrypt.
 *
 * `GET /inflight/ask` and `/inflight/stats` serve `InFlight` across requests
 * (one shared instance per isolate, its load under `waitUntil` as in the
 * Worker): the runner sends them concurrently, aborting one, to check that a
 * waiter in another request is answered and can still do I/O afterwards.
 *
 * It answers one JSON line per case: `{ name, ok, detail }`, with counts and
 * error tags only, never an address.
 */
import * as Afvalinfolijn from "@kliko/afvalinfolijn"
import * as Amsterdam from "@kliko/amsterdam"
import * as Burgerportaal from "@kliko/burgerportaal"
import * as Circulus from "@kliko/circulus"
import { Address, type Collector, InFlight, PickupSchedule, PlainDate, PostCode, SealedStore, Testing as CoreTesting, Upstream } from "@kliko/core"
import * as DeAfvalApp from "@kliko/deafvalapp"
import * as Irado from "@kliko/irado"
import * as ICalendar from "@kliko/icalendar"
import * as Omrin from "@kliko/omrin"
import * as MijnAfvalhulp from "@kliko/mijnafvalhulp"
import * as Montferland from "@kliko/montferland"
import * as MijnAfvalwijzer from "@kliko/mijnafvalwijzer"
import * as Opzet from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import * as Rd4 from "@kliko/rd4"
import * as Reinis from "@kliko/reinis"
import * as Rova from "@kliko/rova"
import * as Straatbeeld from "@kliko/straatbeeld"
import * as KlikoGroep from "@kliko/klikogroep"
import * as Ximmio from "@kliko/ximmio"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Option from "effect/Option"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import { montferlandServing, servingUtrecht } from "./serving.ts"

interface Result {
  readonly name: string
  readonly ok: boolean
  readonly detail: string
}

const FAULT = "https://fault.kliko.test"
const postCode = Schema.decodeUnknownSync(PostCode)("0000ZZ")
const isSchedule = Schema.is(PickupSchedule)

/** A case's outcome, never its data: a failure is reported by its tag. */
const check = <A, E, R>(
  name: string,
  effect: Effect.Effect<A, E, R>,
  judge: (a: A) => readonly [boolean, string]
): Effect.Effect<Result, never, R> =>
  effect.pipe(
    Effect.timeout(Duration.seconds(20)),
    Effect.matchCause({
      onSuccess: (a) => {
        const [ok, detail] = judge(a)
        return { name, ok, detail }
      },
      onFailure: (cause) => ({ name, ok: false, detail: `failed: ${String(cause).slice(0, 160)}` })
    })
  )

/** Expect a typed failure with the given tag (and optionally more). */
const expectFailure = <A, E, R>(
  name: string,
  effect: Effect.Effect<A, E, R>,
  tag: string
): Effect.Effect<Result, never, R> =>
  effect.pipe(
    Effect.timeout(Duration.seconds(20)),
    Effect.exit,
    Effect.map((exit): Result =>
      Exit.match(exit, {
        onSuccess: () => ({ name, ok: false, detail: "succeeded, expected a failure" }),
        onFailure: (cause) => {
          const failure = cause.reasons.find((r) => r._tag === "Fail")
          const error = failure?._tag === "Fail" ? failure.error : undefined
          const seen = typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "defect"
          const ok = seen === tag
          return { name, ok, detail: `failed with ${seen}` }
        }
      })
    )
  )

/** One platform: at least one of its collectors that knows 0000ZZ 1 (or 2) must yield a year of schedules. */
const platform = <R>(
  name: string,
  collectors: Effect.Effect<ReadonlyArray<Collector.WasteCollector>, never, R>,
  layer: Layer.Layer<R, unknown>
): Effect.Effect<Result> =>
  check(
    `${name}: lookup and a year of schedules`,
    Effect.gen(function*() {
      const all = yield* collectors
      // Number 1 in most fakes; Circulus's fake has only units at 1, and a home at 2.
      const queries = yield* Effect.all([
        Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }),
        Address.toQuery({ postCode: "0000ZZ", houseNumber: "2" })
      ])
      const today = yield* PlainDate.today()
      const to = PlainDate.addDays(today, 365)
      const answered = yield* Effect.forEach(all, (collector) =>
        Effect.firstSuccessOf(queries.map((query) => collector.findAddresses(query))).pipe(
          Effect.flatMap((found) =>
            collector.schedules({ addressId: found[0].id, from: today, to })
          ),
          Effect.result
        ))
      const successes = answered.flatMap((r) => (r._tag === "Success" ? [r.success] : []))
      const schedules = successes.flat()
      const valid = schedules.every((schedule) =>
        isSchedule(schedule) &&
        (schedule.unresolved === undefined || schedule.dates.length === 0) &&
        schedule.dates.every((date) => today <= date && date <= to)
      )
      const failures = [...new Set(answered.flatMap((r) => (r._tag === "Failure" ? [r.failure._tag] : [])))]
      return { collectors: all.length, answered: successes.length, schedules: schedules.length, valid, failures }
    }).pipe(Effect.provide(layer)),
    (r) => [
      r.answered > 0 && r.schedules > 0 && r.valid,
      `${r.collectors} collectors, ${r.answered} answered, ${r.schedules} schedules` +
      (r.valid ? "" : "; invalid schedule") +
      (r.failures.length === 0 ? "" : `; others: ${r.failures.join(", ")}`)
    ]
  )

const fetchLayer = FetchHttpClient.layer
const noKey = ConfigProvider.layer(ConfigProvider.fromUnknown({}))
const withKey = ConfigProvider.layer(ConfigProvider.fromUnknown({ AMSTERDAM_API_KEY: "test-key-not-real" }))
const burgerportaalKey = ConfigProvider.layer(ConfigProvider.fromUnknown({ BURGERPORTAAL_API_KEY: Burgerportaal.Testing.FAKE_API_KEY }))
const platforms: ReadonlyArray<Effect.Effect<Result>> = [
  platform("Ximmio", Ximmio.collectors, Ximmio.Ximmio.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))),
  platform("Opzet", Opzet.collectors, Opzet.Opzet.layer.pipe(Layer.provide(fetchLayer))),
  platform("MijnAfvalwijzer", MijnAfvalwijzer.collectors, MijnAfvalwijzer.MijnAfvalwijzer.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))),
  platform("ROVA", Rova.collectors, Rova.Rova.layer.pipe(Layer.provide(fetchLayer))),
  platform("Circulus", Circulus.collectors, Circulus.Circulus.layer.pipe(Layer.provide(fetchLayer))),
  platform("Amsterdam (no key)", Amsterdam.collectors, Amsterdam.Amsterdam.layer.pipe(Layer.provide([fetchLayer, noKey]))),
  platform("Amsterdam (key)", Amsterdam.collectors, Amsterdam.Amsterdam.layer.pipe(Layer.provide([fetchLayer, withKey]))),
  platform("Rd4", Rd4.collectors, Rd4.Rd4.layer.pipe(Layer.provide(fetchLayer))),
  platform(
    "DeAfvalApp",
    DeAfvalApp.collectors,
    DeAfvalApp.DeAfvalApp.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))
  ),
  platform("Afvalinfolijn", Afvalinfolijn.collectors, Afvalinfolijn.Afvalinfolijn.layer.pipe(Layer.provide(fetchLayer))),
  platform("Irado", Irado.collectors, Irado.Irado.layer.pipe(Layer.provide(fetchLayer))),
  platform("Reinis", Reinis.collectors, Reinis.Reinis.layer.pipe(Layer.provide(fetchLayer))),
  // No organisation serves a municipality until a live test proves one: the check serves the fake's.
  platform(
    "BurgerPortaal",
    Burgerportaal.collectorsOf(servingUtrecht),
    Burgerportaal.Burgerportaal.layer.pipe(Layer.provide([fetchLayer, burgerportaalKey]))
  ),
  check(
    "BurgerPortaal (no key): switched off, nothing asked",
    Effect.flatMap(Burgerportaal.collectorsOf(servingUtrecht), (all) =>
      Effect.map(
        Effect.exit(Effect.flatMap(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }), (q) => all[0].findAddresses(q))),
        (exit) => ({ all, exit })
      )).pipe(
        Effect.provide(Burgerportaal.Burgerportaal.layer.pipe(Layer.provide([fetchLayer, noKey])))
      ),
    ({ all, exit }) => [
      all.every((c) => c.coverage.served.length === 0) &&
      all.every((c) => c.coverage.excluded.some((x) => x.municipality.code === "0344" && x.reason === Burgerportaal.NOT_CONFIGURED)) &&
      Exit.isFailure(exit),
      `${all.length} collectors withdrawn, Utrecht not covered`
    ]
  ),
  platform("Omrin", Omrin.collectors, Omrin.Omrin.layer.pipe(Layer.provide(fetchLayer))),
  platform(
    "Afvalhulp",
    MijnAfvalhulp.collectors,
    MijnAfvalhulp.MijnAfvalhulp.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))
  ),
  platform(
    "iCalendar (Borsele, Goes)",
    ICalendar.collectors,
    ICalendar.ICalendar.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))
  ),
  platform("Montferland", montferlandServing, Montferland.Montferland.layer.pipe(Layer.provide(fetchLayer))),
  platform(
    "Straatbeeld",
    Straatbeeld.collectors,
    Straatbeeld.Straatbeeld.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))
  ),
  platform(
    "Kliko Groep",
    KlikoGroep.collectors,
    KlikoGroep.KlikoGroep.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer))
  ),
  check(
    "Montferland: a PDF whose glyph map inflates past the cap fails, with workerd's DecompressionStream",
    Effect.gen(function*() {
      // 10 MB of zeros, deflated here in workerd to a few KB: the reader must stop at the cap, not inflate it all.
      const bomb = yield* Effect.promise(() =>
        new Response(new Blob([new Uint8Array(10 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer()
      )
      const [home] = Montferland.Testing.defaultHomes
      if (home === undefined) return { size: bomb.byteLength, outcome: "no fake home" }
      const outcome = yield* Montferland.Pdf.read(Montferland.Testing.printable(home, 2027, { fontMap: new Uint8Array(bomb) })).pipe(
        Effect.map(() => "read"),
        Effect.catchTag("UpstreamDecodeError", (e) => Effect.succeed(e.issue))
      )
      return { size: bomb.byteLength, outcome }
    }),
    ({ size, outcome }) => [
      size < Montferland.Pdf.MAX_FONT_MAP_BYTES && outcome === "a compressed stream inflates past the cap",
      `${size} compressed bytes: ${outcome}`
    ]
  )
]

/** iCalendar: 0000ZZ 2 is in the register but not on Borsele's site, whose result page redirects back with `command=Default`. */
const icalendarUnknown = expectFailure(
  "iCalendar (Borsele): an address the site redirects is not found",
  Effect.gen(function*() {
    const all = yield* ICalendar.collectors
    const borsele = all.find((c) => c.id === "borsele")
    if (borsele === undefined) return yield* Effect.die(new Error("no Borsele collector"))
    return yield* borsele.findAddresses(yield* Address.toQuery({ postCode: "0000ZZ", houseNumber: "2" }))
  }).pipe(Effect.provide(ICalendar.ICalendar.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(fetchLayer)))),
  "AddressNotFound"
)

const pdok: ReadonlyArray<Effect.Effect<Result>> = [
  check(
    "PDOK: locator",
    Effect.flatMap(Pdok.make(), (locator) => locator.municipalities(postCode)).pipe(Effect.provide(fetchLayer)),
    (found) => [found.length === 1 && found[0]?.code === CoreTesting.testMunicipality.code, `${found.length} municipalities`]
  ),
  check(
    "PDOK: address register",
    Effect.flatMap(Pdok.makeRegister(), (register) => register.addresses(postCode)).pipe(Effect.provide(fetchLayer)),
    (found) => [found.length === CoreTesting.testAddresses.length, `${found.length} addresses`]
  )
]

/** A guarded client on the fault host, as every SDK builds its own. */
const faulty = Effect.map(Effect.service(HttpClient.HttpClient), (client) => Upstream.guard(client, { host: FAULT, headers: {} }))
const get = (path: string) => Effect.flatMap(faulty, (client) => client.get(path))
const text = (path: string, maxBytes?: number) =>
  Effect.flatMap(get(path), (response) => Upstream.readText("fault", response, maxBytes))

const pulledBytes = Effect.flatMap(
  Effect.service(HttpClient.HttpClient),
  (client) => Effect.flatMap(client.get(`${FAULT}/pulled`), (r) => r.text)
).pipe(Effect.map(Number))

const faults: ReadonlyArray<Effect.Effect<Result>> = ([
  check("Upstream: a small body", text("/ok"), (body) => [body === "{\"ok\":true}", `${body.length} characters`]),
  expectFailure("Upstream: a body past the cap fails", text("/endless", 64 * 1024), "UpstreamDecodeError"),
  check(
    "Upstream: past the cap, the download stops",
    Effect.flatMap(Effect.exit(text("/endless", 64 * 1024)), () => pulledBytes),
    (pulled) => [pulled > 0 && pulled < 4 * 1024 * 1024, `${pulled} bytes pulled before the reader stopped`]
  ),
  expectFailure("Upstream: a body that breaks off is a transport failure", text("/broken"), "TransportError"),
  check("Upstream: UTF-8 split across chunks", text("/utf8"), (body) => [body === "prijs €5, müll", "decoded"]),
  check(
    "Upstream: a redirect is never followed",
    get("/redirect"),
    (r) => [r.status === 302, `answered ${r.status}`]
  ),
  check(
    "Upstream: a stalled body is interrupted by a timeout",
    Effect.flatMap(get("/stall"), (r) => Upstream.readText("fault", r)).pipe(
      Effect.timeoutOption(Duration.millis(500)),
      Effect.timed
    ),
    ([elapsed, result]) => [
      result._tag === "None" && Duration.toMillis(elapsed) < 5_000,
      `gave up after ${Math.round(Duration.toMillis(elapsed))} ms`
    ]
  ),
  check(
    "Upstream: Retry-After reaches the SDK",
    get("/retry-after"),
    (r) => [r.status === 503 && r.headers["retry-after"] === "1", `answered ${r.status}`]
  )
] satisfies ReadonlyArray<Effect.Effect<Result, never, HttpClient.HttpClient>>).map((effect) => Effect.provide(effect, fetchLayer))

const secret = Redacted.make(SealedStore.CacheSecret.make("w".repeat(SealedStore.MIN_SECRET_LENGTH)))
const crypto = Layer.mergeAll(Aead.layerWebCrypto, Mac.layerWebCrypto, KVS.layerMemory).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto)
)
const brokenAead = Layer.effect(
  Aead.Aead,
  Effect.map(Effect.service(Aead.Aead), (real) =>
    Aead.Aead.of({ ...real, encrypt: (key, plaintext) => real.encrypt(key, plaintext, { nonce: new Uint8Array(1) }) }))
).pipe(Layer.provide(Aead.layerWebCrypto))

const sealed: ReadonlyArray<Effect.Effect<Result>> = [
  check(
    "SealedStore: WebCrypto round trip",
    Effect.gen(function*() {
      const store = yield* SealedStore.make({ secret, prefix: "t:" })
      yield* store.set("k", "Teststraat 1, 0000ZZ Testdorp")
      return yield* store.get("k")
    }).pipe(Effect.provide(crypto)),
    (value) => [value === "Teststraat 1, 0000ZZ Testdorp", "read back"]
  ),
  expectFailure(
    "SealedStore: a failing encrypt stays in the error channel",
    Effect.gen(function*() {
      const store = yield* SealedStore.make({ secret, prefix: "t:" })
      return yield* store.set("k", "v")
    }).pipe(
      Effect.provide(
        Layer.mergeAll(brokenAead, Mac.layerWebCrypto, KVS.layerMemory).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))
      )
    ),
    "CryptoError"
  )
]

const run = Effect.all([...platforms, icalendarUnknown, ...pdok, ...faults, ...sealed], { concurrency: 1 })

/** The current request's `waitUntil`, as Alchemy's per-event context gives the Worker's `defer` its own. */
const CurrentWaitUntil = Context.Reference<(promise: Promise<unknown>) => void>("harness/CurrentWaitUntil", {
  defaultValue: () => () => undefined
})

/**
 * One shared InFlight per isolate, as the Worker's cache holds one, its loads under the leader's `waitUntil` (the
 * Worker's `detach`). Counts the loads that really ran.
 */
const shared = Effect.runSync(InFlight.make<string, string>({
  detach: (load) => Effect.flatMap(Effect.service(CurrentWaitUntil), (waitUntil) => Effect.sync(() => waitUntil(Effect.runPromise(load))))
}))
let loads = 0

const slowText = (ms: number) =>
  Effect.flatMap(HttpClient.get(`${FAULT}/slow?ms=${ms}`), (r) => Upstream.readText("fault", r)).pipe(
    Effect.mapError((error) => error._tag),
    Effect.provide(fetchLayer)
  )

/** Lookups that really ran in `kept`. */
let looked = 0

/**
 * One `Upstream.keepAnswers` per isolate, as an SDK's layer holds one: its lookup (a slow fetch, `key` is
 * `name:ms`) runs once and is shared by every request that asks for the same key while it is in flight.
 */
const kept = Effect.runSync(
  Upstream.keepAnswers(
    (key: string) => Effect.andThen(Effect.sync(() => looked++), slowText(Number(key.split(":")[1] ?? "600"))),
    { capacity: 8 }
  )
)

/**
 * One request's question: the kept answer, then (with `after`) a fetch of its own, as a calendar that goes on
 * to ask upstream would. Answers only timings and outcomes.
 */
const askKept = (url: URL) => {
  const started = Date.now()
  const question = Effect.gen(function*() {
    const value = yield* kept.get(url.searchParams.get("key") ?? "k:600")
    const after = url.searchParams.get("after") === "1" ? yield* slowText(10) : ""
    return { value, after, ms: Date.now() - started }
  })
  return Effect.runPromise(question.pipe(Effect.timeout(Duration.seconds(5)), Effect.result)).then((r) =>
    new Response(JSON.stringify(r._tag === "Success" ? { ok: true, ...r.success } : { ok: false, error: typeof r.failure === "string" ? r.failure : r.failure._tag }))
  )
}

/** MijnAfvalwijzer page reads that really went out from `maw`. */
let pages = 0

/**
 * One MijnAfvalwijzer per isolate, as the Worker's layer holds one, over a client that waits 600 ms before each
 * page (counted): a page still in flight when other requests ask for it.
 */
const maw = ManagedRuntime.make(
  MijnAfvalwijzer.MijnAfvalwijzer.layer.pipe(
    // The register (PDOK) over the plain client: only page reads wait and count.
    Layer.provide(Pdok.layerRegister().pipe(Layer.provide(fetchLayer))),
    Layer.provide(
      Layer.effect(
        HttpClient.HttpClient,
        Effect.map(HttpClient.HttpClient, (client) =>
          client.pipe(HttpClient.tapRequest(() => Effect.andThen(Effect.sync(() => pages++), Effect.sleep("600 millis")))))
      ).pipe(Layer.provide(fetchLayer))
    )
  )
)

/** One request's lookup at MijnAfvalwijzer (`number` 1, 2A or 3), then (with `after`) a fetch of its own. */
const askMaw = (url: URL) => {
  const started = Date.now()
  const number = url.searchParams.get("number") ?? "1"
  const question = Effect.gen(function*() {
    const [collector] = yield* MijnAfvalwijzer.collectors
    if (collector === undefined) return yield* Effect.fail("no collector")
    const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: number.replace("A", ""), ...(number.endsWith("A") ? { houseLetter: "A" } : {}) }))
    const found = yield* Effect.mapError(collector.findAddresses(query), (e) => e._tag)
    const after = url.searchParams.get("after") === "1" ? yield* slowText(10) : ""
    return { found: found.length, after, ms: Date.now() - started }
  })
  return maw.runPromise(question.pipe(Effect.timeout(Duration.seconds(5)), Effect.result)).then((r) =>
    new Response(JSON.stringify(r._tag === "Success" ? { ok: true, ...r.success } : { ok: false, error: typeof r.failure === "string" ? r.failure : r.failure._tag }))
  )
}

/**
 * One request's question: the shared slow load, then (with `after`) a fetch of its own, as a waiter that goes on to
 * ask the collector would. Answers only timings and outcomes.
 */
const askInFlight = (url: URL, waitUntil: (promise: Promise<unknown>) => void) => {
  const started = Date.now()
  const load = Effect.andThen(Effect.sync(() => loads++), slowText(Number(url.searchParams.get("ms") ?? "600")))
  const question = Effect.gen(function*() {
    const value = yield* shared.run(url.searchParams.get("key") ?? "k", load, { expired: () => "expired" })
    const after = url.searchParams.get("after") === "1" ? yield* slowText(10) : ""
    return { value, after, ms: Date.now() - started }
  })
  return Effect.runPromise(
    question.pipe(Effect.provideService(CurrentWaitUntil, waitUntil), Effect.timeout(Duration.seconds(5)), Effect.result)
  ).then((r) =>
    new Response(JSON.stringify(r._tag === "Success" ? { ok: true, ...r.success } : { ok: false, error: typeof r.failure === "string" ? r.failure : r.failure._tag }))
  )
}

/** What a question answers: its outcome and timing, never its data. */
const answerOf = (started: number) => <A extends object>(r: { readonly _tag: "Success"; readonly success: A } | { readonly _tag: "Failure"; readonly failure: unknown }) =>
  new Response(JSON.stringify(
    r._tag === "Success"
      ? { ok: true, ...r.success }
      : { ok: false, ms: Date.now() - started, error: typeof r.failure === "string" ? r.failure : typeof r.failure === "object" && r.failure !== null && "_tag" in r.failure ? String(r.failure._tag) : "unknown" }
  ))

/**
 * Controls for the cross-request wake-up: one per isolate, reset by `/ctl/reset`. `lock`: every request runs its
 * slow fetch holding a one-permit semaphore, as BurgerPortaal's token keeper holds its `SynchronizedRef` over a
 * sign-in; `deferred`: the leader (`lead=1`) fills a `Deferred` after its slow fetch, and others await it. Each then
 * fetches on its own (`after`).
 */
let controlLock = Semaphore.makeUnsafe(1)
let controlDeferred = Deferred.makeUnsafe<string>()

const askControl = (url: URL) => {
  const started = Date.now()
  const ms = Number(url.searchParams.get("ms") ?? "600")
  const kind = url.searchParams.get("kind")
  const shared = kind === "lock"
    ? controlLock.withPermits(1)(slowText(ms))
    : url.searchParams.get("lead") === "1"
    ? Effect.tap(slowText(ms), (value) => Deferred.succeed(controlDeferred, value))
    : Deferred.await(controlDeferred)
  // The leader answers as soon as it has let go, so its request ends while the others go on.
  const question = Effect.gen(function*() {
    const value = yield* shared
    const after = url.searchParams.get("lead") === "1" ? "" : yield* slowText(10)
    return { value, after, ms: Date.now() - started }
  })
  return Effect.runPromise(question.pipe(Effect.timeout(Duration.seconds(3)), Effect.result)).then(answerOf(started))
}

/**
 * BurgerPortaal's sign-in hosts as each scenario sets them (`/bp/reset`): every sign-up or refresh first waits on a
 * real slow fetch (`ms`, I/O in the requesting fiber's context, as a call to Google is), then answers `status`, or
 * stalls past the SDK's 2 s request timeout (`stall`); a 200 issues a token good for `expires` seconds.
 */
interface SignIn {
  readonly ms: number
  readonly status: number
  readonly stall: boolean
  readonly expires: number
}
let signIn: SignIn = { ms: 800, status: 200, stall: false, expires: 3600 }
let signUps = 0
let refreshes = 0
const SIGN_UP = "identitytoolkit.googleapis.com"
const TOKEN = "securetoken.googleapis.com"

const signInClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.make((request, url) => {
      if (url.host !== SIGN_UP && url.host !== TOKEN) return client.execute(request)
      const signUp = url.host === SIGN_UP
      return Effect.gen(function*() {
        const n = signUp ? ++signUps : ++refreshes
        yield* Effect.flatMap(client.get(`${FAULT}/slow?ms=${signIn.stall ? 30_000 : signIn.ms}`), (r) => r.text)
        const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
          HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } }))
        if (signIn.status !== 200) return json(signIn.status, { error: { code: signIn.status } }, signIn.status === 429 ? { "retry-after": "60" } : {})
        const expires = String(signIn.expires)
        return signUp
          ? json(200, { idToken: `fake-id-s${n}`, refreshToken: `fake-refresh-s${n}`, expiresIn: expires })
          : json(200, { id_token: `fake-id-r${n}`, refresh_token: `fake-refresh-r${n}`, expires_in: expires })
      })
    }))
).pipe(Layer.provide(fetchLayer))

/** One BurgerPortaal per isolate, as the Worker's layer holds one; `/bp/reset` makes a new one (a cold token keeper). */
const makeBp = () =>
  ManagedRuntime.make(
    Burgerportaal.Burgerportaal.layerWith({
      apiKey: Option.some(Redacted.make(Burgerportaal.Testing.FAKE_API_KEY)),
      requestTimeout: Duration.seconds(2)
    }).pipe(Layer.provide(signInClient))
  )
let bp = makeBp()

/** The Worker's cache shares each home's lookup through one InFlight per isolate, its load under the leader's `waitUntil`. */
let bpShared = Effect.runSync(InFlight.make<number, string>({
  detach: (load) => Effect.flatMap(Effect.service(CurrentWaitUntil), (waitUntil) => Effect.sync(() => waitUntil(Effect.runPromise(load))))
}))

const resetBp = (url: URL) => {
  const old = bp
  signIn = {
    ms: Number(url.searchParams.get("ms") ?? "800"),
    status: Number(url.searchParams.get("status") ?? "200"),
    stall: url.searchParams.get("stall") === "1",
    expires: Number(url.searchParams.get("expires") ?? "3600")
  }
  signUps = 0
  refreshes = 0
  bp = makeBp()
  bpShared = Effect.runSync(InFlight.make<number, string>({
    detach: (load) => Effect.flatMap(Effect.service(CurrentWaitUntil), (waitUntil) => Effect.sync(() => waitUntil(Effect.runPromise(load))))
  }))
  return old.dispose().then(() => new Response("{}"))
}

/** The fake's homes under 0000ZZ, one per request: `1`, `2A`, `2B`, `5`, `6-12`. */
const homeOf = (home: string) => {
  const [number = "1", addition] = home.split("-")
  const letter = /[A-Z]$/.exec(number)?.[0]
  return {
    postCode: "0000ZZ",
    houseNumber: letter === undefined ? number : number.slice(0, -1),
    ...(letter === undefined ? {} : { houseLetter: letter }),
    ...(addition === undefined ? {} : { addition })
  }
}

/**
 * One request's lookup of a home at BurgerPortaal (each request its own home, so no lookup is shared), directly
 * or (`via=inflight`) as the Worker's cache runs it, then a fetch of its own. Answers the outcome and timing.
 */
const askBp = (url: URL, waitUntil: (promise: Promise<unknown>) => void) => {
  const started = Date.now()
  const home = url.searchParams.get("home") ?? "1"
  const question = Effect.gen(function*() {
    const all = yield* Burgerportaal.collectorsOf(servingUtrecht)
    const collector = all[servingUtrecht.findIndex((e) => e.organisationId === Burgerportaal.Testing.FAKE_ORGANISATION)]
    if (collector === undefined) return yield* Effect.fail("no collector")
    const query = yield* Effect.orDie(Address.toQuery(homeOf(home)))
    const lookup = Effect.map(Effect.mapError(collector.findAddresses(query), (e) => e._tag), (found) => found.length)
    const found = url.searchParams.get("via") === "inflight"
      ? yield* bpShared.run(`bp:${home}`, lookup, { expired: () => "expired" })
      : yield* lookup
    const after = yield* slowText(10)
    return { found, after, ms: Date.now() - started }
  })
  return bp.runPromise(
    question.pipe(Effect.provideService(CurrentWaitUntil, waitUntil), Effect.timeout(Duration.seconds(45)), Effect.result)
  ).then(answerOf(started))
}

export default {
  fetch(request: Request, _env: unknown, context: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === "/ctl/reset") {
      controlLock = Semaphore.makeUnsafe(1)
      controlDeferred = Deferred.makeUnsafe<string>()
      return Promise.resolve(new Response("{}"))
    }
    if (url.pathname === "/ctl/ask") return askControl(url)
    if (url.pathname === "/bp/reset") return resetBp(url)
    if (url.pathname === "/bp/ask") return askBp(url, (promise) => context.waitUntil(promise))
    if (url.pathname === "/bp/stats") return Promise.resolve(new Response(JSON.stringify({ signUps, refreshes })))
    if (url.pathname === "/kept/ask") return askKept(url)
    if (url.pathname === "/kept/stats") return Promise.resolve(new Response(JSON.stringify({ looked })))
    if (url.pathname === "/maw/ask") return askMaw(url)
    if (url.pathname === "/maw/stats") return Promise.resolve(new Response(JSON.stringify({ pages })))
    if (url.pathname === "/inflight/ask") return askInFlight(url, (promise) => context.waitUntil(promise))
    if (url.pathname === "/inflight/stats") {
      return Effect.runPromise(shared.size).then((size) => new Response(JSON.stringify({ loads, size })))
    }
    return url.pathname === "/run"
      ? Effect.runPromise(run).then((results) => new Response(results.map((r) => JSON.stringify(r)).join("\n")))
      : Promise.resolve(new Response("not found", { status: 404 }))
  }
}
