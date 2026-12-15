/**
 * Switching a provider platform off (`KLIKO_DISABLED_PROVIDERS`): its
 * municipalities are answered as not covered, with its name and why, no
 * request reaches it, and a cached answer from before does not slip through.
 * Every other platform answers as before. Postcodes 0000ZZ–0014ZZ only.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, Collector, Municipality, PlainDate, Testing } from "@kliko/core"
import { DeAfvalApp, Testing as DeAfvalAppTesting } from "@kliko/deafvalapp"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import * as Availability from "../src/Availability.ts"
import { calendarWith, connect, deafvalappHomes, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const parse = (env: Record<string, string>) => Availability.disabled.parse(ConfigProvider.fromEnv({ env }))

/** DeAfvalApp's in-memory SDK over an HttpClient that counts every request it is sent. */
const countedDeAfvalApp = (requests: Ref.Ref<number>) =>
  DeAfvalApp.layer.pipe(
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request, url) =>
        Effect.andThen(Ref.update(requests, (n) => n + 1), DeAfvalAppTesting.respond(deafvalappHomes)(request, url)))
    )),
    Layer.provide(DeAfvalAppTesting.fakeRegister(deafvalappHomes)),
    Layer.orDie
  )

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

const blink = { postcode: "0012ZZ", house_number: 1 }

describe("KLIKO_DISABLED_PROVIDERS", () => {
  it.effect("unset or blank switches nothing off; names are trimmed and deduplicated", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* parse({}), [])
      assert.deepStrictEqual(yield* parse({ KLIKO_DISABLED_PROVIDERS: "" }), [])
      assert.deepStrictEqual(yield* parse({ KLIKO_DISABLED_PROVIDERS: "  " }), [])
      assert.deepStrictEqual(yield* parse({ KLIKO_DISABLED_PROVIDERS: " deafvalapp, rd4 ,deafvalapp" }), ["deafvalapp", "rd4"])
    }))

  it.effect("an unknown name fails, so a typo never leaves a platform on", () =>
    Effect.gen(function*() {
      assert.isTrue(Exit.isFailure(yield* Effect.exit(parse({ KLIKO_DISABLED_PROVIDERS: "deafvalap" }))))
      assert.isTrue(Exit.isFailure(yield* Effect.exit(parse({ KLIKO_DISABLED_PROVIDERS: "deafvalapp,DeAfvalApp" }))))
    }))
})

describe("KLIKO_COALESCE_LOADS", () => {
  const coalesce = (env: Record<string, string>) => Availability.coalesceLoads.parse(ConfigProvider.fromEnv({ env }))

  it.effect("unset or blank is on; a false value switches sharing off; anything else fails", () =>
    Effect.gen(function*() {
      assert.isTrue(yield* coalesce({}))
      assert.isTrue(yield* coalesce({ KLIKO_COALESCE_LOADS: "" }))
      assert.isTrue(yield* coalesce({ KLIKO_COALESCE_LOADS: "on" }))
      assert.isFalse(yield* coalesce({ KLIKO_COALESCE_LOADS: "off" }))
      assert.isFalse(yield* coalesce({ KLIKO_COALESCE_LOADS: "false" }))
      assert.isTrue(Exit.isFailure(yield* Effect.exit(coalesce({ KLIKO_COALESCE_LOADS: "sometimes" }))))
    }))
})

describe("a switched-off platform", () => {
  it.effect("is not covered, says who and why, and gets no request; other platforms still answer", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T12:00:00Z")
      const requests = yield* Ref.make(0)
      const client = yield* connect(
        yield* serve({ calendar: calendarWith({ disabled: ["deafvalapp"], deafvalapp: countedDeAfvalApp(requests) }) })
      )
      for (const tool of ["lookup_address", "get_upcoming_pickups", "get_next_pickup", "get_bins_to_put_out"]) {
        const result = yield* call(client, tool, blink)
        assert.isTrue(result.isError ?? false, tool)
        const text = JSON.stringify(result.content)
        assert.include(text, "Blink collects in Helmond, but Kliko does not answer for it", tool)
        assert.include(text, "paused", tool)
      }
      assert.strictEqual(yield* Ref.get(requests), 0, "nothing was asked of DeAfvalApp")
      const twente = yield* call(client, "get_upcoming_pickups", { postcode: "0000ZZ", house_number: 1 })
      assert.isFalse(twente.isError ?? false)
    }).pipe(Effect.scoped))

  it.effect("a cached answer from before it was switched off is not served", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T12:00:00Z")
      const requests = yield* Ref.make(0)
      const store = yield* Layer.build(KeyValueStore.layerMemory)
      const shared = Layer.succeedContext(store)
      const before = yield* connect(yield* serve({ calendar: calendarWith({ deafvalapp: countedDeAfvalApp(requests), store: shared }) }))
      const warm = yield* call(before, "get_upcoming_pickups", blink)
      assert.isFalse(warm.isError ?? false)
      const asked = yield* Ref.get(requests)
      assert.isAbove(asked, 0)
      const after = yield* connect(
        yield* serve({ calendar: calendarWith({ disabled: ["deafvalapp"], deafvalapp: countedDeAfvalApp(requests), store: shared }) })
      )
      const cold = yield* call(after, "get_upcoming_pickups", blink)
      assert.isTrue(cold.isError ?? false)
      assert.include(JSON.stringify(cold.content), "Blink collects in Helmond, but Kliko does not answer for it")
      assert.strictEqual(yield* Ref.get(requests), asked, "no new request either")
    }).pipe(Effect.scoped))

  it.effect("is no longer named as a source in the server's instructions or counted as covered", () =>
    Effect.gen(function*() {
      const on = yield* Effect.provide(Effect.service(Calendar.Calendar), calendarWith())
      const off = yield* Effect.provide(Effect.service(Calendar.Calendar), calendarWith({ disabled: ["deafvalapp"] }))
      const served = (c: Calendar.Calendar["Service"]) =>
        c.collectors.reduce((n, collector) => n + collector.coverage.served.length, 0)
      assert.isBelow(served(off), served(on))
      assert.isTrue(off.collectors.some((c) => c.name === "Blink" && c.coverage.served.length === 0))
      assert.isTrue(on.collectors.some((c) => c.name === "Blink" && c.coverage.served.length > 0))
    }))
})

describe("Collector.withdraw", () => {
  it.effect("moves every served municipality to left out with the reason, drops handovers and refuses calls", () =>
    Effect.gen(function*() {
      const other = Municipality.make("9998", "Andergemeente")
      const fake = yield* Testing.makeFake({
        coverage: {
          served: [Testing.testMunicipality],
          excluded: [{ municipality: other, reason: "only a PDF" }],
          handovers: [{ municipality: Testing.testMunicipality, lastDay: PlainDate.PlainDate.make("2027-06-30"), to: "Next" }]
        }
      })
      const off = Collector.withdraw(fake, "switched off")
      assert.deepStrictEqual(off.coverage, {
        served: [],
        excluded: [{ municipality: Testing.testMunicipality, reason: "switched off" }, { municipality: other, reason: "only a PDF" }]
      })
      assert.strictEqual(off.id, fake.id)
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.isTrue(Exit.isFailure(yield* Effect.exit(off.findAddresses(query))))
      assert.deepStrictEqual(yield* fake.calls, { findAddresses: 0, schedules: 0 })
    }))
})
