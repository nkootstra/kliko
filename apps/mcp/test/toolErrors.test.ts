/**
 * Every way a tool call can fail reaches the model in one shape: an `isError`
 * result whose text is `{ error, hint, reason? }`. Over the real wire protocol.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, Locator, Municipality, ResponseCache, Testing } from "@kliko/core"
import { McpProtocol } from "effect/ai"
import * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as References from "effect/References"
import { TestClock } from "effect/testing"
import { Admission } from "../src/Caller.ts"
import { guarded } from "../src/Handlers.ts"
import { GuestLimiter } from "../src/Server.ts"
import { KlikoTools } from "../src/Tools.ts"
import { connect, OWNER_TOKEN, serve, settings } from "./harness.ts"

const ISSUES = "https://github.com/nkootstra/kliko/issues"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A logger that keeps each line's level, message and annotations as JSON. */
const capturing = () => {
  const lines: Array<string> = []
  const logger = Logger.make((options) =>
    lines.push(JSON.stringify([options.logLevel, options.message, options.fiber.getRef(References.CurrentLogAnnotations)])))
  return { lines, layer: Logger.layer([logger]) }
}

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown> = {}) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

/** The tool error's JSON, which must parse as `{ error, hint, reason? }` and nothing else. */
const failureOf = (result: { readonly isError?: boolean | undefined; readonly content: ReadonlyArray<unknown> }) => {
  assert.isTrue(result.isError ?? false, JSON.stringify(result.content))
  const [block, ...rest] = result.content as ReadonlyArray<{ readonly type: string; readonly text: string }>
  assert.deepStrictEqual(rest, [])
  assert.strictEqual(block!.type, "text")
  const parsed: Record<string, unknown> = JSON.parse(block!.text)
  assert.isString(parsed["error"])
  assert.isString(parsed["hint"])
  for (const key of Object.keys(parsed)) assert.include(["error", "hint", "reason"], key)
  return parsed as { readonly error: string; readonly hint: string; readonly reason?: string }
}

/** The fake collector over a fresh cache, with `0000ZZ` where `postCodes` places it. */
const calendarOf = (collector: Testing.FakeCollector, postCodes?: Parameters<typeof Testing.layerLocator>[0]) =>
  Calendar.layerOf(collector).pipe(
    Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret })),
    Layer.provide(KeyValueStore.layerMemory),
    Layer.provide(Testing.layerLocator(postCodes))
  )

/** The fake collector, but every address lookup dies with a message that holds the address, as an encoding bug would. */
const dying = Effect.gen(function*() {
  const fake = yield* Testing.makeFake({ name: "Fake Afval" })
  return calendarOf({ ...fake, findAddresses: () => Effect.die(new TypeError("could not encode 0000ZZ 1 Teststraat")) })
})

describe("a defect in a tool call", () => {
  it.effect("answers every tool as a tool error that says Kliko had a problem, never that nothing is collected", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      const calendar = yield* dying
      const answers = yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve({ calendar }), { token: OWNER_TOKEN })
        return yield* Effect.forEach(Record.keys(KlikoTools.tools), (name) =>
          Effect.map(
            call(client, name, { postcode: "0000ZZ", house_number: 1, ...(name === "get_pickups_on_date" ? { date: "2026-12-11" } : {}) }),
            (result) => [name, result] as const
          ))
      }).pipe(Effect.provide(log.layer))
      for (const [name, result] of answers) {
        const failure = failureOf(result)
        assert.include(failure.error, "Kliko", name)
        assert.notProperty(failure, "reason", name)
        assert.include(failure.hint, "Never say nothing is collected", name)
        assert.include(failure.hint, "collector's own calendar", name)
        assert.include(failure.hint, ISSUES, name)
      }
      const calls = log.lines.filter((line) => line.includes("\"tool call\""))
      assert.strictEqual(calls.length, answers.length)
      for (const line of calls) assert.include(line, "\"ending\":\"defect\"")
      // The defect's class is logged, never its message (which may hold the address).
      assert.isTrue(log.lines.some((line) => line.includes("\"Error\"") && line.includes("TypeError")), log.lines.join("\n"))
      const all = log.lines.join("\n")
      for (const secret of ["0000ZZ", "Teststraat", "could not encode"]) assert.notInclude(all, secret)
    }).pipe(Effect.scoped))

  it.effect("keeps arbitrary defect tags and constructor names out of the log", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake({ name: "Fake Afval" })
      for (const defect of [{ _tag: "0000ZZ" }, Object.assign(new Error(), { constructor: { name: "Teststraat" } })]) {
        const log = capturing()
        const calendar = calendarOf({ ...fake, findAddresses: () => Effect.die(defect) })
        const answer = yield* Effect.gen(function*() {
          const client = yield* connect(yield* serve({ calendar }))
          return yield* call(client, "lookup_address", { postcode: "0000ZZ", house_number: 1 })
        }).pipe(Effect.provide(log.layer))
        assert.include(failureOf(answer).error, "Kliko")
        assert.isTrue(log.lines.some((line) => line.includes("tool defect")))
        assert.isFalse(log.lines.some((line) => /0000ZZ|Teststraat/.test(line)))
      }
    }).pipe(Effect.scoped))

  it.effect("answers a schedule read that dies the same way, through the cache, without its message in any log line", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      const fake = yield* Testing.makeFake({ name: "Fake Afval" })
      const calendar = calendarOf({ ...fake, schedules: () => Effect.die(new RangeError("no window for 0000ZZ 1 Teststraat")) })
      const answers = yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve({ calendar }))
        return yield* Effect.forEach(["get_next_pickup", "get_upcoming_pickups"], (name) => call(client, name, { postcode: "0000ZZ", house_number: 1 }))
      }).pipe(Effect.provide(log.layer))
      for (const result of answers) assert.include(failureOf(result).hint, "Never say nothing is collected")
      for (const line of log.lines.filter((l) => l.includes("\"tool call\""))) assert.include(line, "\"ending\":\"defect\"")
      assert.isTrue(log.lines.some((line) => line.includes("RangeError")))
      const all = log.lines.join("\n")
      for (const secret of ["0000ZZ", "Teststraat", "no window"]) assert.notInclude(all, secret)
    }).pipe(Effect.scoped))

  it.effect("leaves an interruption an interruption, and a declared failure that failure", () =>
    Effect.gen(function*() {
      const interrupted = yield* Effect.exit(guarded(() => Effect.interrupt)())
      assert.isTrue(Exit.isFailure(interrupted) && Cause.hasInterruptsOnly(interrupted.cause))
      const failed = yield* Effect.exit(guarded(() => Effect.fail({ error: "No address found for 0000ZZ 1." }))())
      assert.deepStrictEqual(failed, Exit.fail({ error: "No address found for 0000ZZ 1." }))
    }).pipe(Effect.provideService(Admission, "admitted")))
})

describe("the owner's default address resource", () => {
  const read = (calendar: Layer.Layer<Calendar.Calendar>) =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve({ calendar }), { token: OWNER_TOKEN })
      return JSON.stringify(yield* client.readResource({ uri: "kliko://address/default" }))
    })

  it.effect("says why a lasting failure fails, never \"right now\"", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const fake = yield* Testing.makeFake({ name: "Fake Afval" })
      const elsewhere = Municipality.make("9998", "Andergemeente")
      const text = yield* read(calendarOf(fake, { "0000ZZ": [elsewhere] }))
      assert.include(text, "could not be resolved. Kliko does not cover Andergemeente (yet).")
      assert.notInclude(text, "right now")
    }).pipe(Effect.scoped))

  it.effect("says an outage is one, and logs it as a tool call does", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      const fake = yield* Testing.makeFake({ name: "Fake Afval" })
      yield* fake.setDown(true)
      const text = yield* read(calendarOf(fake)).pipe(Effect.provide(log.layer))
      assert.include(text, "Fake Afval's calendar service is not answering right now.")
      const warning = log.lines.find((line) => line.includes("\"collector unavailable\""))
      assert.isDefined(warning, log.lines.join("\n"))
      assert.include(warning, "\"Warn\"")
      assert.include(warning, "\"reason\":\"network\"")
      for (const secret of ["0000ZZ", "Teststraat"]) assert.notInclude(log.lines.join("\n"), secret)
    }).pipe(Effect.scoped))
})

describe("an address that fails Kliko's check", () => {
  it.effect("names the tool's own parameter, with a hint for that parameter", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve())
      const address = { postcode: "0000ZZ", house_number: 1 }
      const cases = [
        [{ ...address, postcode: "12" }, "postcode", "0000ZZ"],
        [{ ...address, house_number: "1x" }, "house_number", "12A-2 is house_number 12, house_letter A, addition 2"],
        [{ ...address, house_letter: "AB" }, "house_letter", "12A-2 is house_number 12, house_letter A, addition 2"],
        [{ ...address, addition: "!!!!!" }, "addition", "12A-2 is house_number 12, house_letter A, addition 2"]
      ] as const
      for (const [args, parameter, hint] of cases) {
        const failure = failureOf(yield* call(client, "lookup_address", args))
        assert.isTrue(failure.error.startsWith(`${parameter} must be`), failure.error)
        assert.include(`${failure.error} ${failure.hint}`, hint, parameter)
        for (const internal of ["postCode", "houseNumber", "houseLetter", "[\""]) assert.notInclude(JSON.stringify(failure), internal, parameter)
      }
    }).pipe(Effect.scoped))
})

describe("a guest over the rate limit", () => {
  it.effect.each([
    ["2026-07-28", McpProtocol.v2026_07_28],
    ["2025-03-26", McpProtocol.v2025_03_26]
  ] as const)("gets a tool error with reason rateLimited before any work, on %s", ([, protocol]) =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const log = capturing()
      const fake = yield* Testing.makeFake({ name: "Fake Afval" })
      const register = yield* Testing.makeLocator()
      const calendar = Calendar.layerOf(fake).pipe(
        Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret })),
        Layer.provide(KeyValueStore.layerMemory),
        Layer.provide(Layer.succeed(Locator.Locator, register))
      )
      const refuse = Layer.succeed(GuestLimiter, { allow: () => Effect.succeed(false) })
      const tools = Record.keys(KlikoTools.tools)
      const failures = yield* Effect.gen(function*() {
        const guest = yield* connect(yield* serve({ calendar, limiter: refuse }), { protocol, ip: "192.0.2.5" })
        return yield* Effect.forEach(tools, (name) =>
          Effect.map(
            call(guest, name, { postcode: "0000ZZ", house_number: 1, ...(name === "get_pickups_on_date" ? { date: "2026-12-11" } : {}) }),
            failureOf
          ))
      }).pipe(Effect.provide(log.layer))
      for (const failure of failures) {
        assert.deepStrictEqual(failure, { error: "Too many requests from this connection.", hint: "Try again in a minute.", reason: "rateLimited" })
      }
      assert.deepStrictEqual(yield* fake.calls, { findAddresses: 0, schedules: 0 })
      assert.strictEqual(yield* register.calls, 0)
      const lines = log.lines.filter((l) => l.includes("\"tool call\""))
      assert.strictEqual(lines.length, tools.length)
      for (const line of lines) {
        assert.include(line, "\"ending\":\"limited\"")
        assert.include(line, "\"lookups\":[]")
      }
    }).pipe(Effect.scoped))

  it.effect.each([
    ["2026-07-28", McpProtocol.v2026_07_28],
    ["2025-06-18", McpProtocol.v2025_06_18]
  ] as const)("is logged as limited when effect rejects its arguments first, on %s", ([, protocol]) =>
    Effect.gen(function*() {
      const log = capturing()
      const refuse = Layer.succeed(GuestLimiter, { allow: () => Effect.succeed(false) })
      yield* Effect.gen(function*() {
        const guest = yield* connect(yield* serve({ limiter: refuse }), { protocol })
        yield* Effect.exit(call(guest, "get_upcoming_pickups", { postcode: "0000ZZ", house_number: 1, days: 999 }))
      }).pipe(Effect.provide(log.layer))
      const [line, ...rest] = log.lines.filter((l) => l.includes("\"tool call\""))
      assert.deepStrictEqual(rest, [])
      assert.include(line, "\"ending\":\"limited\"")
    }).pipe(Effect.scoped))

  it.effect("never limits listing tools or reading a resource", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make(0)
      const limiter = Layer.succeed(GuestLimiter, { allow: () => Effect.as(Ref.update(asked, (n) => n + 1), false) })
      const guest = yield* connect(yield* serve({ limiter }))
      assert.isNotEmpty(yield* guest.listTools())
      assert.include(JSON.stringify(yield* guest.readResource({ uri: "kliko://address/default" })), "No default address")
      assert.strictEqual(yield* Ref.get(asked), 0)
    }).pipe(Effect.scoped))
})
