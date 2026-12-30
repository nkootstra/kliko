/**
 * One log line per tool call (`CallLog.ts`), over the real wire protocol and
 * the production wiring (sealed cache, every collector): the tool, owner or
 * guest, how it ended, its time and how the cache answered each lookup, and
 * never the address, the arguments or the guest's IP.
 */
import { assert, describe, it } from "@effect/vitest"
import { CallEvents, Calendar, FailureReason, ResponseCache, Testing } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as References from "effect/References"
import * as Tracer from "effect/Tracer"
import { TestClock } from "effect/testing"
import { logged, toolName } from "../src/CallLog.ts"
import { GuestLimiter } from "../src/Server.ts"
import { connect, OWNER_TOKEN, serve, settings } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A logger that keeps each line's level, message, annotations and log spans as JSON. */
const capturing = () => {
  const lines: Array<string> = []
  const logger = Logger.make((options) =>
    lines.push(JSON.stringify([
      options.logLevel,
      options.message,
      options.fiber.getRef(References.CurrentLogAnnotations),
      options.fiber.getRef(References.CurrentLogSpans)
    ])))
  return { lines, layer: Logger.layer([logger]) }
}

const callLines = (lines: ReadonlyArray<string>) => lines.filter((line) => line.includes("\"tool call\""))

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

describe("one log line per tool call", () => {
  it.effect("says which tool, who, how it ended and how the cache answered, cold then warm", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve(), { token: OWNER_TOKEN })
        yield* call(client, "get_next_pickup", { postcode: "0004ZZ", house_number: 1 })
        yield* call(client, "get_next_pickup", { postcode: "0004ZZ", house_number: 1 })
      }).pipe(Effect.provide(log.layer))
      const [cold, warm, ...rest] = callLines(log.lines)
      assert.deepStrictEqual(rest, [], "exactly one line per tool call, none for listing tools")
      assert.include(cold, "\"Info\"")
      assert.include(cold, "\"tool\":\"get_next_pickup\"")
      assert.include(cold, "\"caller\":\"owner\"")
      assert.include(cold, "\"ending\":\"answered\"")
      assert.include(cold, "\"toolError\":false")
      assert.include(cold, "\"ms\":0")
      // Each lookup that asked upstream says how long it waited (none here: the clock stands still).
      assert.include(cold, "\"lookups\":[\"fake-register municipality miss 0ms\",\"hvc address miss 0ms\",\"hvc schedule miss 0ms\"]")
      assert.include(warm, "\"lookups\":[\"fake-register municipality hit\",\"hvc address hit\",\"hvc schedule hit\"]")
    }).pipe(Effect.scoped))

  it.effect("marks a tool error, a guest, and keeps the address, arguments and IP out", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      // Every span the call opens, kept to read its name and attributes afterwards.
      const native = yield* Effect.tracer
      const spans: Array<Tracer.Span> = []
      const recording = Tracer.make({
        span(options) {
          const span = native.span(options)
          spans.push(span)
          return span
        }
      })
      yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve(), { ip: "192.0.2.77" })
        const args = { postcode: "0003ZZ", house_number: 41, house_letter: "Q", addition: "Z9" }
        const answer = yield* call(client, "get_next_pickup", args)
        assert.isTrue(answer.isError)
      }).pipe(Effect.provide(log.layer), Effect.withTracer(recording))
      const [line] = callLines(log.lines)
      assert.include(line, "\"caller\":\"guest\"")
      assert.include(line, "\"ending\":\"answered\"")
      assert.include(line, "\"toolError\":true")
      assert.include(line, "\"lookups\":[\"fake-register municipality miss 0ms\"]", "the call reached the register: not refused as invalid")
      // Names and attributes, without timestamps (digits that could match by chance).
      const traced = JSON.stringify(spans.map((span) => [span.name, [...span.attributes]]))
      assert.isAbove(spans.length, 0, "the call was traced")
      const all = log.lines.join("\n")
      for (const secret of ["0003ZZ", "0003", "41", "\"Q\"", "Z9", "192.0.2.77", "postcode", "house_number", "house_letter", "addition"]) {
        assert.notInclude(all, secret)
        assert.notInclude(traced, secret, "nor in any span's name or attributes")
      }
    }).pipe(Effect.scoped))

  it.effect("counts a call's failed lookups by reason, the enum alone, and adds nothing else to the line", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      // What the line held before failures were counted: one key more now, and only that one.
      const before = ["tool", "caller", "ending", "toolError", "code", "ms", "lookups", "upstream"]
      yield* Effect.forEach(FailureReason.literals, (reason) =>
        Effect.gen(function*() {
          const log = capturing()
          const fake = yield* Testing.makeFake({ name: "Fake Afval" })
          yield* fake.setDown(true, reason)
          const calendar = Calendar.layerOf(fake).pipe(
            Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret })),
            Layer.provide(KeyValueStore.layerMemory),
            Layer.provide(Testing.layerLocator())
          )
          yield* Effect.gen(function*() {
            const client = yield* connect(yield* serve({ calendar }), { token: OWNER_TOKEN })
            const answer = yield* call(client, "get_next_pickup", { postcode: "0000ZZ", house_number: 1 })
            assert.isTrue(answer.isError, reason)
          }).pipe(Effect.provide(log.layer), Effect.scoped)
          const [line, ...rest] = callLines(log.lines)
          assert.deepStrictEqual(rest, [], "exactly one line")
          // The message is the logged values: the text, then the fields.
          const fields: Record<string, unknown> = JSON.parse(line!)[1][1]
          assert.deepStrictEqual(Object.keys(fields).sort(), [...before, "failures"].sort(), reason)
          const failed = (fields["lookups"] as ReadonlyArray<string>).filter((l) => l.includes(" fail")).length
          assert.isAbove(failed, 0, `${reason}: a lookup failed`)
          assert.deepStrictEqual(fields["failures"], { [reason]: failed }, reason)
          for (const secret of ["switched off by the test", "Fake Afval", "0000ZZ", "could not answer"]) {
            assert.notInclude(line, secret, reason)
          }
        }))
    }))

  it.effect("logs a call the rate limit refuses, as limited, without the address or IP", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      yield* Effect.gen(function*() {
        const refuse = Layer.succeed(GuestLimiter, { allow: () => Effect.succeed(false) })
        const client = yield* connect(yield* serve({ limiter: refuse }), { ip: "192.0.2.77" })
        yield* Effect.exit(call(client, "get_next_pickup", { postcode: "0000ZZ", house_number: 1 }))
      }).pipe(Effect.provide(log.layer))
      const [line, ...rest] = callLines(log.lines)
      assert.deepStrictEqual(rest, [], "exactly one line")
      assert.include(line, "\"caller\":\"guest\"")
      assert.include(line, "\"tool\":\"get_next_pickup\"")
      assert.include(line, "\"ending\":\"limited\"")
      assert.include(line, "\"toolError\":true")
      assert.include(line, "\"code\":null")
      assert.include(line, "\"lookups\":[]", "refused before any lookup")
      const all = log.lines.join("\n")
      for (const secret of ["0000ZZ", "192.0.2.77"]) assert.notInclude(all, secret)
    }).pipe(Effect.scoped))
})

describe("CallLog", () => {
  it.effect("times the call on the Clock", () =>
    Effect.gen(function*() {
      const log = capturing()
      const fiber = yield* Effect.forkChild(
        logged(Effect.sleep("2 seconds"), { tool: "get_next_pickup", caller: "owner" }).pipe(Effect.provide(log.layer))
      )
      yield* TestClock.adjust("2 seconds")
      yield* Fiber.await(fiber)
      assert.include(callLines(log.lines)[0], "\"ms\":2000")
    }))

  it.effect("logs a failed or cut-off call too", () =>
    Effect.gen(function*() {
      const log = capturing()
      yield* Effect.exit(logged(Effect.fail({ code: -32001, message: "0000ZZ" }), { tool: "get_next_pickup", caller: "guest" })).pipe(
        Effect.provide(log.layer)
      )
      const [line] = callLines(log.lines)
      assert.include(line, "\"ending\":\"failed\"")
      assert.include(line, "\"code\":-32001")
      assert.notInclude(line, "0000ZZ", "never the message")
    }))

  it.effect("counts the call's requests to upstream by how each ended, and nothing else about them", () =>
    Effect.gen(function*() {
      const log = capturing()
      const requests = Effect.all([CallEvents.attempt("timeout"), CallEvents.attempt("ok"), CallEvents.attempt("unreadable")])
      yield* logged(requests, { tool: "get_next_pickup", caller: "owner" }).pipe(Effect.provide(log.layer))
      yield* logged(Effect.void, { tool: "get_next_pickup", caller: "owner" }).pipe(Effect.provide(log.layer))
      const [busy, quiet] = callLines(log.lines)
      assert.include(busy, "\"upstream\":{\"requests\":3,\"ok\":1,\"timeout\":1,\"network\":0,\"http3xx\":0,\"http4xx\":0,\"http5xx\":0,\"unreadable\":1,\"interrupted\":0}")
      assert.include(quiet, "\"upstream\":{\"requests\":0,")
    }))

  it.effect("counts failed lookups only, each under its own reason, and none when nothing failed", () =>
    Effect.gen(function*() {
      const log = capturing()
      const lookups = Effect.all([
        CallEvents.record({ source: "a", kind: "address", outcome: "fail", reason: "timeout", ms: 1 }),
        CallEvents.record({ source: "b", kind: "schedule", outcome: "fail", reason: "timeout", ms: 1 }),
        CallEvents.record({ source: "c", kind: "municipality", outcome: "fail", reason: "unreadable", ms: 1 }),
        CallEvents.record({ source: "d", kind: "schedule", outcome: "stale", ms: 1 }),
        CallEvents.record({ source: "e", kind: "address", outcome: "miss", ms: 1 })
      ])
      yield* logged(lookups, { tool: "get_next_pickup", caller: "owner" }).pipe(Effect.provide(log.layer))
      yield* logged(Effect.void, { tool: "get_next_pickup", caller: "owner" }).pipe(Effect.provide(log.layer))
      const [busy, quiet] = callLines(log.lines)
      assert.include(busy, "\"failures\":{\"timeout\":2,\"unreadable\":1}")
      assert.include(quiet, "\"failures\":{}")
    }))

  it("logs a tool name the server knows, and never the caller's own text", () => {
    assert.strictEqual(toolName("get_next_pickup", ["get_next_pickup"]), "get_next_pickup")
    assert.strictEqual(toolName("0000ZZ 1", ["get_next_pickup"]), "unknown")
  })
})
