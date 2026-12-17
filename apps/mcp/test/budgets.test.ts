/**
 * Retry and timeout budgets: the worst cold call per provider, on TestClock,
 * through the cache's steps (the postcode, the address, a year's window).
 *
 * Every distinct request's first attempt hangs to its timeout, and its retry
 * answers from the provider's own in-memory upstream (the workerd fixtures):
 * each sequential request then costs one timeout and a backoff. One request
 * alone can take over two and a half timeouts and still succeed (a hang, Retry-After
 * waits, an answer just in time; `send.test.ts`), so nothing per request
 * bounds a step that makes several. The cache's step deadline does: each step
 * ends by it, as an answer or a transient outage, below InFlight's deadline (so
 * a waiter never gives up on a step that could still succeed), and the three
 * steps fit a 60 s client timeout.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Afvalinfolijn from "@kliko/afvalinfolijn"
import * as Amsterdam from "@kliko/amsterdam"
import * as Burgerportaal from "@kliko/burgerportaal"
import * as Circulus from "@kliko/circulus"
import { Address, type Collector, InFlight, Municipality, PlainDate, ResponseCache, SealedStore } from "@kliko/core"
import * as DeAfvalApp from "@kliko/deafvalapp"
import * as ICalendar from "@kliko/icalendar"
import * as Irado from "@kliko/irado"
import * as MijnAfvalhulp from "@kliko/mijnafvalhulp"
import * as MijnAfvalwijzer from "@kliko/mijnafvalwijzer"
import * as Omrin from "@kliko/omrin"
import * as Opzet from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import * as Rd4 from "@kliko/rd4"
import * as Reinis from "@kliko/reinis"
import * as Rova from "@kliko/rova"
import * as Ximmio from "@kliko/ximmio"
import * as Clock from "effect/Clock"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import { TestClock } from "effect/testing"
import { inProcessClient } from "./harness.ts"
import fixtures from "./workerd/fixtures.ts"

/** The longest a client waits for one tool call (the MCP TypeScript SDK's default request timeout). */
const CLIENT_TIMEOUT = Duration.seconds(60)
const STEP = ResponseCache.defaults.stepDeadline
/** A fixed "now" the fixtures' calendars cover. */
const NOW = Date.parse("2026-12-16T09:00:00Z")

/**
 * An upstream that answers every request while `hanging` is off. While it is on, odd attempts of each distinct
 * request (method, URL and body) hang and even ones answer, so every retry succeeds and a request asked again
 * later hangs again.
 */
const upstream = () => {
  const state = { hanging: false, seen: {} as Record<string, number> }
  const client = inProcessClient((request) =>
    Effect.flatMap(Effect.promise(() => request.clone().text()), (body) => {
      const key = `${request.method} ${request.url} ${body}`
      const n = (state.seen[key] ?? 0) + 1
      state.seen[key] = n
      return state.hanging && n % 2 === 1 ? Effect.never : Effect.promise(() => Promise.resolve(fixtures.fetch(request)))
    })
  )
  return { state, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

/** Real time for promises to settle, while TestClock stands still. */
const tick = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

/** Runs `effect`, moving TestClock in 250 ms steps until it ends: its exit and the virtual seconds it took. */
const timed = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    const start = yield* Clock.currentTimeMillis
    const fiber = yield* Effect.forkChild(effect)
    const step: Effect.Effect<void> = Effect.gen(function*() {
      yield* tick
      if (fiber.pollUnsafe() !== undefined) return
      yield* TestClock.adjust("250 millis")
      return yield* step
    })
    yield* step
    return { exit: yield* Fiber.await(fiber), seconds: ((yield* Clock.currentTimeMillis) - start) / 1000 }
  })

const noKey = ConfigProvider.layer(ConfigProvider.fromUnknown({}))
const bpKey = ConfigProvider.layer(ConfigProvider.fromUnknown({ BURGERPORTAAL_API_KEY: Burgerportaal.Testing.FAKE_API_KEY }))
const servingUtrecht: readonly [Burgerportaal.Registry.Entry, ...Array<Burgerportaal.Registry.Entry>] = [
  { ...Burgerportaal.Registry.entries[0], served: [Municipality.make("0344", "Utrecht")] },
  ...Burgerportaal.Registry.entries.slice(1).map((entry) => ({ ...entry, served: [Municipality.make("0344", "Utrecht")] }))
]

interface Platform {
  readonly name: string
  readonly collectors: Effect.Effect<ReadonlyArray<Collector.WasteCollector>, never, any>
  readonly layer: Layer.Layer<any, unknown, HttpClient.HttpClient>
}

const withRegister = <A, E, R>(layer: Layer.Layer<A, E, R>) => layer.pipe(Layer.provide(Pdok.layerRegister()))

const platforms: ReadonlyArray<Platform> = [
  { name: "Ximmio", collectors: Ximmio.collectors, layer: Ximmio.Ximmio.layer },
  { name: "Opzet", collectors: Opzet.collectors, layer: Opzet.Opzet.layer },
  { name: "MijnAfvalwijzer", collectors: MijnAfvalwijzer.collectors, layer: withRegister(MijnAfvalwijzer.MijnAfvalwijzer.layer) },
  { name: "ROVA", collectors: Rova.collectors, layer: Rova.Rova.layer },
  { name: "Circulus", collectors: Circulus.collectors, layer: Circulus.Circulus.layer },
  { name: "Amsterdam", collectors: Amsterdam.collectors, layer: Amsterdam.Amsterdam.layer.pipe(Layer.provide(noKey)) },
  { name: "Rd4", collectors: Rd4.collectors, layer: Rd4.Rd4.layer },
  { name: "DeAfvalApp", collectors: DeAfvalApp.collectors, layer: withRegister(DeAfvalApp.DeAfvalApp.layer) },
  { name: "Afvalinfolijn", collectors: Afvalinfolijn.collectors, layer: Afvalinfolijn.Afvalinfolijn.layer },
  { name: "Irado", collectors: Irado.collectors, layer: Irado.Irado.layer },
  { name: "Reinis", collectors: Reinis.collectors, layer: Reinis.Reinis.layer },
  { name: "BurgerPortaal", collectors: Burgerportaal.collectorsOf(servingUtrecht), layer: Burgerportaal.Burgerportaal.layer.pipe(Layer.provide(bpKey)) },
  { name: "Omrin", collectors: Omrin.collectors, layer: Omrin.Omrin.layer },
  { name: "Afvalhulp", collectors: MijnAfvalhulp.collectors, layer: withRegister(MijnAfvalhulp.MijnAfvalhulp.layer) },
  { name: "iCalendar", collectors: ICalendar.collectors, layer: withRegister(ICalendar.ICalendar.layer) }
]

const secret = Redacted.make(SealedStore.CacheSecret.make("a-budget-test-secret-that-is-long-enough"))

/** A collector of the platform that knows 0000ZZ, with the number it knows, asked while nothing hangs. */
const answering = (all: ReadonlyArray<Collector.WasteCollector>) =>
  Effect.firstSuccessOf(all.flatMap((collector) =>
    ["1", "2"].map((number) =>
      Effect.flatMap(Address.toQuery({ postCode: "0000ZZ", houseNumber: number }), (query) =>
        Effect.as(collector.findAddresses(query), { collector, query }))
    )
  ))

/** Whether a step ended as an answer or as a transient outage (never anything else). */
const answeredOrOutage = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.match(exit, {
    onSuccess: () => true,
    onFailure: (cause) =>
      cause.reasons.some((r) => r._tag === "Fail" && typeof r.error === "object" && r.error !== null && "transient" in r.error && r.error.transient === true)
  })

/** Platforms whose hang-first cold call needs more than one step deadline for a step: they end as an outage. */
const slowerThanAStep = new Set(["Circulus", "Reinis", "BurgerPortaal", "Omrin", "Afvalhulp", "iCalendar"])

describe("the worst cold call per provider (each first attempt hangs to its timeout)", () => {
  it.effect("the step deadline stays below InFlight's deadline, and three steps fit a client's timeout", () =>
    Effect.sync(() => {
      assert.isTrue(Duration.isLessThan(STEP, InFlight.defaults.deadline))
      assert.isTrue(Duration.isLessThanOrEqualTo(Duration.times(STEP, 3), CLIENT_TIMEOUT))
    }))

  it.effect.each(platforms)("$name: every step ends by the step deadline, and the call within the client's timeout", (platform) => {
    const http = upstream()
    return Effect.gen(function*() {
      yield* TestClock.setTime(NOW)
      const { collector, query } = yield* answering(yield* platform.collectors)
      // Past every SDK's kept answers (30 s), so the timed call is cold.
      yield* TestClock.adjust("1 hour")
      http.state.hanging = true
      http.state.seen = {}
      const cache = yield* ResponseCache.ResponseCache
      const cached = cache.wrap(collector)
      const locator = cache.wrapLocator(yield* Pdok.make())
      const postcode = yield* timed(locator.municipalities(query.postCode))
      const address = yield* timed(cached.findAddresses(query))
      const today = yield* PlainDate.today()
      const window = Exit.isSuccess(address.exit)
        ? yield* timed(cached.schedules({ addressId: address.exit.value[0].id, from: today, to: PlainDate.addDays(today, 365) }))
        : { exit: Exit.void, seconds: 0 }
      const steps: ReadonlyArray<{ readonly exit: Exit.Exit<unknown, unknown>; readonly seconds: number }> = [postcode, address, window]
      for (const step of steps) {
        assert.isAtMost(step.seconds, Duration.toSeconds(STEP) + 0.5)
        assert.isTrue(answeredOrOutage(step.exit), String(step.exit))
      }
      assert.isAtMost(steps.reduce((sum, step) => sum + step.seconds, 0), Duration.toSeconds(CLIENT_TIMEOUT))
      assert.strictEqual(steps.every((step) => Exit.isSuccess(step.exit)), !slowerThanAStep.has(platform.name))
    }).pipe(
      Effect.provide(ResponseCache.layer({ secret }).pipe(Layer.provide(KVS.layerMemory))),
      Effect.provide(platform.layer),
      Effect.provide(http.layer)
    )
  }, 120_000)
})
