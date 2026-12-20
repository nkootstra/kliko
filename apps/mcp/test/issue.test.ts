/**
 * A collector's `issue` (what the SDK found wrong with an answer it could not read) is for the live check only:
 * it never reaches a tool's answer, a log line (message, annotations or cause) or anything the cache seals.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, CollectorUnavailable, ResponseCache, Testing } from "@kliko/core"
import * as Cause from "effect/Cause"
import { Aead, Mac, SecureRandom } from "effect/crypto"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as References from "effect/References"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { connect, serve, settings } from "./harness.ts"

const ISSUE = "the page lists no year for a known address"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** Every log line in full: level, message, annotations, spans and the cause. */
const capturing = () => {
  const lines: Array<string> = []
  const logger = Logger.make((options) =>
    lines.push(JSON.stringify([
      options.logLevel,
      options.message,
      options.fiber.getRef(References.CurrentLogAnnotations),
      options.fiber.getRef(References.CurrentLogSpans),
      Cause.pretty(options.cause)
    ])))
  return { lines, layer: Logger.layer([logger]) }
}

/** The cache over a real sealed store, with every plaintext it seals kept for the test to read. */
const sealedCapturing = () => {
  const sealed: Array<string> = []
  const aead = Layer.effect(
    Aead.Aead,
    Effect.map(Effect.service(Aead.Aead), (real) =>
      Aead.Aead.of({
        ...real,
        encrypt: (key, plaintext, options) => {
          sealed.push(new TextDecoder().decode(plaintext))
          return real.encrypt(key, plaintext, options)
        }
      }))
  ).pipe(Layer.provide(Aead.layerWebCrypto))
  const layer = Layer.effect(ResponseCache.ResponseCache, ResponseCache.make({ secret: settings().cacheSecret })).pipe(
    Layer.provide(Layer.mergeAll(aead, Mac.layerWebCrypto, KeyValueStore.layerMemory)),
    Layer.provide(SecureRandom.layerWebCrypto)
  )
  return { sealed, layer }
}

describe("a collector's issue stays out of answers, logs and the cache", () => {
  it.effect("an unreadable calendar, lasting or passing, and a home that answers, asked over MCP", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      const cache = sealedCapturing()
      const home = (n: number) => ({ address: Testing.testAddress(`100000000${n}`, String(n), null, null), schedules: Testing.sampleSchedules })
      const fake = yield* Testing.makeFake({ name: "Fake Afval", entries: [home(1), home(2), home(3)] })
      // House number 1 answers; 2 and 3 are unreadable (3 as an outage would be), each with the SDK's issue.
      const collector = {
        ...fake,
        schedules: (query: Parameters<typeof fake.schedules>[0]) =>
          query.addressId === "1000000001"
            ? fake.schedules(query)
            : Effect.fail(
              new CollectorUnavailable({
                collector: fake.name,
                transient: query.addressId === "1000000003",
                reason: "unreadable",
                detail: "result: unreadable response",
                issue: ISSUE
              })
            )
      }
      const calendar = Calendar.layerOf(collector).pipe(Layer.provide(cache.layer), Layer.provide(Testing.layerLocator()))
      const answers = yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve({ calendar }))
        const tool = (yield* client.listTools()).find((t) => t.name === "get_upcoming_pickups")
        assert.isDefined(tool)
        return yield* Effect.forEach([1, 2, 3], (house_number) =>
          client.callTool({ tool: tool!, arguments: { postcode: "0000ZZ", house_number, days: 14 } }))
      }).pipe(Effect.provide(log.layer), Effect.scoped)
      const [answered, lasting, passing] = answers
      assert.isFalse(answered?.isError ?? true, "the home that answers")
      assert.isTrue(lasting?.isError ?? false)
      assert.isTrue(passing?.isError ?? false)
      assert.include(JSON.stringify(lasting?.content), "unreadable", "the failure reached the tool")
      assert.isNotEmpty(cache.sealed, "the cache sealed what answered, so a stored issue would show")
      assert.isTrue(log.lines.some((line) => line.includes("collector unavailable")), "the failure was logged")
      for (const [where, text] of [
        ["answers", JSON.stringify(answers)],
        ["logs", log.lines.join("\n")],
        ["cache", cache.sealed.join("\n")]
      ] as const) {
        assert.notInclude(text, ISSUE, where)
        assert.notInclude(text, "lists no year", where)
      }
    }))
})
