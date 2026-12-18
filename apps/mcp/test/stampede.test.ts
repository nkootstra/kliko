/**
 * Concurrent cold questions in one isolate, over the real MCP wire and the
 * sealed cache: each tool call is its own HTTP request, as a model's parallel
 * tool calls are. The register and the collector hold every call on one
 * latch, opened only once every request has passed the rate limiter, so all
 * are provably in flight together; after it, each upstream call takes 50 ms
 * and each cache write lands 30 ms after its answer, as in the Worker. Counts what reaches the register, the
 * collector and KV, and the seal/unseal work.
 *
 * Time is TestClock's, and only TestClock's. The cache seals with Effect's own Mac and Aead layers over Node's
 * synchronous HMAC and AES-GCM (the layers' hooks for a native implementation), so no request waits on the host's
 * thread pool, as WebCrypto would have it. Every request then reaches its next sleep or latch before the clock
 * moves, and `settle` jumps straight to the next pending sleep: a run takes one real event-loop turn per wake-up
 * time, not one per simulated millisecond, however busy the host is.
 */
import { assert, describe, it } from "@effect/vitest"
import * as NodeCrypto from "node:crypto"
import { Calendar, type Collector, Locator, ResponseCache, Testing } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { GuestLimiter } from "../src/Server.ts"
import { connect, serve, settings } from "./harness.ts"

/** HMAC as Node computes it, synchronously, for `Mac.layerWebCryptoWith`. */
const nodeHmac = (hash: string, key: Uint8Array, data: Uint8Array) =>
  new Uint8Array(NodeCrypto.createHmac(hash.replace("-", "").toLowerCase(), key).update(data).digest())

/** AES-256-GCM as Node computes it, synchronously, for `Aead.layerWebCryptoWith` (`ciphertext‖tag`, a 16-byte tag). */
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

interface Counts {
  readonly register: number
  readonly findAddresses: number
  readonly schedules: number
  readonly kvReads: number
  readonly kvWrites: number
  readonly seal: number
  readonly unseal: number
}

const rig = (options: { readonly coalesce: boolean }) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-10T12:00:00Z")))
    const latch = yield* Deferred.make<void>()
    const arrived = yield* Ref.make(0)
    const counts = yield* Ref.make({ kvReads: 0, kvWrites: 0, seal: 0, unseal: 0 })
    const bump = (key: "kvReads" | "kvWrites" | "seal" | "unseal") => Ref.update(counts, (c) => ({ ...c, [key]: c[key] + 1 }))

    // While a read gate is set, every KV read waits at it: `atGate` counts the reads waiting there at once.
    const readGate = yield* Ref.make(Option.none<Deferred.Deferred<void>>())
    const atGate = yield* Ref.make(0)
    const gated = Effect.flatMap(Ref.get(readGate), Option.match({
      onNone: () => Effect.void,
      onSome: (gate) => Effect.andThen(Ref.update(atGate, (n) => n + 1), Deferred.await(gate))
    }))
    const inner = Context.get(yield* Layer.build(KeyValueStore.layerMemory), KeyValueStore.KeyValueStore)
    const store = KeyValueStore.KeyValueStore.of({
      ...inner,
      // Each KV round trip takes 3 ms, as a nearby KV read does.
      get: (key) => Effect.andThen(bump("kvReads"), Effect.andThen(gated, Effect.delay(inner.get(key), "3 millis"))),
      set: (key, value) => Effect.andThen(bump("kvWrites"), Effect.delay(inner.set(key, value), "3 millis"))
    })
    const crypto = yield* Layer.build(
      Layer.mergeAll(
        Mac.layerWebCryptoWith({ hmac: nodeHmac }),
        Aead.layerWebCryptoWith({ implementations: { aes256Gcm: nodeAesGcm } })
      ).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))
    )
    const aead = Context.get(crypto, Aead.Aead)
    // The precondition for `settle`: sealing and naming finish without the host's thread pool. `runSync` fails on
    // anything that suspends, as WebCrypto does.
    const bytes = new Uint8Array(32)
    Effect.runSync(Effect.flatMap(Mac.key(Mac.hmacSha256, bytes), (key) => Context.get(crypto, Mac.Mac).sign(key, bytes)))
    Effect.runSync(Effect.flatMap(Aead.key(Aead.aes256Gcm, bytes), (key) => aead.encrypt(key, bytes, { nonce: new Uint8Array(12) })))
    const counted = Aead.Aead.of({
      ...aead,
      encrypt: (key, plain, o) => Effect.andThen(bump("seal"), aead.encrypt(key, plain, o)),
      decrypt: (key, sealed, o) => Effect.andThen(bump("unseal"), aead.decrypt(key, sealed, o))
    })

    const fake = yield* Testing.makeFake()
    const held: Collector.WasteCollector = {
      ...fake,
      findAddresses: (query) => Effect.andThen(Deferred.await(latch), Effect.delay(fake.findAddresses(query), "50 millis")),
      schedules: (query) => Effect.andThen(Deferred.await(latch), Effect.delay(fake.schedules(query), "50 millis"))
    }
    const register = yield* Testing.makeLocator()
    const locator: Locator.Interface = {
      name: register.name,
      municipalities: (postCode) => Effect.andThen(Deferred.await(latch), Effect.delay(register.municipalities(postCode), "50 millis"))
    }
    const calendar = Calendar.layerOf(held).pipe(
      Layer.provide(Layer.effect(
        ResponseCache.ResponseCache,
        ResponseCache.make({
          secret: settings().cacheSecret,
          coalesce: options.coalesce,
          // As in the Worker, writes land after the answer (here 30 ms later).
          defer: (write) => Effect.asVoid(Effect.forkDetach(Effect.delay(write, "30 millis")))
        })
      )),
      Layer.provide(Layer.succeed(Locator.Locator, locator)),
      Layer.provide(Layer.succeedContext(Context.add(crypto, Aead.Aead, counted))),
      Layer.provide(Layer.succeed(KeyValueStore.KeyValueStore, store))
    )
    // Guests pass the rate limiter once per tool call: it counts who has arrived.
    const limiter = Layer.succeed(GuestLimiter, { allow: () => Effect.as(Ref.update(arrived, (n) => n + 1), true) })
    const client = yield* connect(yield* serve({ calendar, limiter }))

    const turn = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    const untilArrived = (n: number): Effect.Effect<void> =>
      Effect.flatMap(Ref.get(arrived), (count) =>
        count >= n ? Effect.void : Effect.andThen(turn, Effect.suspend(() => untilArrived(n))))

    /** Real turns taken by `step`. */
    const turns = yield* Ref.make(0)
    /**
     * One step: a real turn (the in-process wire settles in it), then the clock jumps to the soonest pending sleep,
     * never past `limit`. Woken fibers run until they wait again before `setTime` returns.
     */
    const step = (limit: number) =>
      Effect.andThen(
        Effect.andThen(Ref.update(turns, (n) => n + 1), turn),
        TestClock.testClockWith((clock) => {
          const state = clock.stateUnsafe()
          const next = Math.min(state.sleeps[0]?.[0] ?? limit, limit)
          return next > state.timestamp ? clock.setTime(next) : Effect.void
        })
      )
    /** Steps until `done` completes. */
    const settle = <A, E>(done: Effect.Effect<A, E>) => Effect.raceFirst(done, Effect.forever(step(Number.POSITIVE_INFINITY)))
    /** Steps until `ms` from now: everything due before then has run. */
    const pass = (ms: number) =>
      Effect.flatMap(Clock.currentTimeMillis, (start) => {
        const loop: Effect.Effect<void> = Effect.flatMap(Clock.currentTimeMillis, (now) =>
          now >= start + ms ? turn : Effect.andThen(step(start + ms), Effect.suspend(() => loop)))
        return loop
      })

    /** Calls the tools together, as separate requests; the latch opens once all are in flight. */
    const together = (calls: ReadonlyArray<readonly [string, Record<string, unknown>]>) =>
      Effect.gen(function*() {
        const tools = yield* client.listTools()
        yield* Ref.set(turns, 0)
        const started = yield* Clock.currentTimeMillis
        const fibers = yield* Effect.forEach(calls, ([name, args]) =>
          Effect.forkChild(Effect.zip(
            client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: args }),
            Effect.map(Clock.currentTimeMillis, (now) => now - started)
          )))
        yield* untilArrived(calls.length)
        yield* Effect.repeat(turn, { times: 20 })
        yield* Deferred.succeed(latch, undefined)
        // Waiters look on TestClock's time: move it on until every request is answered.
        const results = yield* settle(Effect.forEach(fibers, Fiber.join))
        const answeredIn = yield* Ref.get(turns)
        for (const [result] of results) assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
        // Let the deferred writes land (30 ms after each answer).
        yield* pass(100)
        const upstream = yield* fake.calls
        const counted: Counts = { register: yield* register.calls, ...upstream, ...(yield* Ref.getAndSet(counts, { kvReads: 0, kvWrites: 0, seal: 0, unseal: 0 })) }
        // Milliseconds (TestClock's) each call took, in the order the calls were made, and the real turns it took.
        return { counts: counted, ms: results.map(([, ms]) => ms), turns: answeredIn }
      })
    /**
     * `n` identical calls on a warm cache, their KV reads held at a gate: how many reads reach the store at once
     * before it opens (each request's own read of the postcode, if hits are never shared), then the calls' counts.
     */
    const warmTogether = (n: number) =>
      Effect.gen(function*() {
        const tools = yield* client.listTools()
        const tool = tools.find((t) => t.name === "get_upcoming_pickups")!
        const gate = yield* Deferred.make<void>()
        yield* Ref.set(atGate, 0)
        yield* Ref.set(readGate, Option.some(gate))
        yield* Ref.set(turns, 0)
        const fibers = yield* Effect.forEach(Arr.makeBy(n, () => tool), (t) =>
          Effect.forkChild(client.callTool({ tool: t, arguments: { ...address, days: 14 } })))
        yield* untilArrived(n + 1)
        // Give every request time to reach the store, and any poll 50 ms to look.
        yield* pass(50)
        const atOnce = yield* Ref.get(atGate)
        yield* Ref.set(readGate, Option.none())
        yield* Deferred.succeed(gate, undefined)
        const results = yield* settle(Effect.forEach(fibers, Fiber.join))
        const answeredIn = yield* Ref.get(turns)
        for (const result of results) assert.isFalse(result.isError ?? false, JSON.stringify(result.content))
        const counted: Counts = { register: yield* register.calls, ...(yield* fake.calls), ...(yield* Ref.getAndSet(counts, { kvReads: 0, kvWrites: 0, seal: 0, unseal: 0 })) }
        // The real turns it took, from the first call to the last answer.
        return { atOnce, counts: counted, turns: answeredIn }
      })
    return { together, warmTogether }
  })

const address = { postcode: "0000ZZ", house_number: 1 }

/**
 * What `calls` cold questions cost when they miss together: one register lookup, one address lookup, one window and
 * three sealed writes, shared; each request still reads the store itself (only the miss path is shared), so a hit
 * costs exactly what it did.
 */
const sharedMiss = (reads: number): Counts => ({ register: 1, findAddresses: 1, schedules: 1, kvReads: reads, kvWrites: 3, seal: 3, unseal: 0 })
const upcoming = Array.from({ length: 10 }, () => ["get_upcoming_pickups", { ...address, days: 14 }] as const)

describe("concurrent cold questions in one isolate", () => {
  it.effect("a model's parallel tool calls about one address share one lookup and one window", () =>
    Effect.gen(function*() {
      const { together } = yield* rig({ coalesce: true })
      const run = yield* together([["lookup_address", address], ["get_next_pickup", address], ["get_bins_to_put_out", address]])
      // Without sharing: register 3, findAddresses 3, schedules 2, KV 8 reads and 8 writes, 8 seals.
      assert.deepStrictEqual(run.counts, sharedMiss(8))
      // One real turn per wake-up time (20 here), as in the test below.
      assert.isAtMost(run.turns, 30)
    }).pipe(Effect.scoped))

  it.effect("ten identical cold questions fetch and write once", () =>
    Effect.gen(function*() {
      const { together } = yield* rig({ coalesce: true })
      const run = yield* together(upcoming)
      // Without sharing: ten of everything, 30 writes and 30 seals.
      assert.deepStrictEqual(run.counts, sharedMiss(30))
      // One real turn per wake-up time (20 here), not one per simulated millisecond (about 160): the run's wall time
      // no longer grows with how long a busy host takes to come back to this event loop.
      assert.isAtMost(run.turns, 30)
    }).pipe(Effect.scoped))

  it.effect("switched off (KLIKO_COALESCE_LOADS=off), each request asks on its own", () =>
    Effect.gen(function*() {
      const { together } = yield* rig({ coalesce: false })
      assert.deepStrictEqual((yield* together(upcoming)).counts, {
        register: 10,
        findAddresses: 10,
        schedules: 10,
        kvReads: 30,
        kvWrites: 30,
        seal: 30,
        unseal: 0
      })
    }).pipe(Effect.scoped))

  it.effect("a warm cache answers concurrent calls as it does with sharing off: each reads the store itself", () =>
    Effect.gen(function*() {
      const warm = (coalesce: boolean, n: number) =>
        Effect.gen(function*() {
          const { together, warmTogether } = yield* rig({ coalesce })
          yield* together([["get_upcoming_pickups", { ...address, days: 14 }]])
          return yield* warmTogether(n)
        }).pipe(Effect.scoped)
      for (const n of [1, 3, 10]) {
        const { turns: onTurns, ...on } = yield* warm(true, n)
        const { turns: offTurns, ...off } = yield* warm(false, n)
        // Every request is at the store at the same moment, none waiting on another's read (sharing whole lookups
        // would let one read through and hold the rest): so no warm call waits longer than with sharing off.
        assert.strictEqual(on.atOnce, n, `${n} concurrent warm calls`)
        assert.deepStrictEqual(on, off, `${n} concurrent warm calls`)
        // Upstream only for the first call that warmed the cache; then three KV hits per call.
        assert.deepStrictEqual(on.counts, { register: 1, findAddresses: 1, schedules: 1, kvReads: 3 * n, kvWrites: 0, seal: 0, unseal: 3 * n })
        // A handful of real turns (4 here), not one per simulated millisecond (over 50), with sharing on or off.
        assert.isAtMost(onTurns, 10, `${n} concurrent warm calls, sharing on`)
        assert.isAtMost(offTurns, 10, `${n} concurrent warm calls, sharing off`)
      }
    }), 60_000)
})
