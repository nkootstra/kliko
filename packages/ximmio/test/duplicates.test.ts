/**
 * Two rows for exactly the same address: Ximmio lists the same postcode,
 * number, letter and addition under two different address ids. They may have
 * different calendars, and nothing says which is the home's, so Kliko answers
 * with neither: never the first row's days.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import { collectors, type Testing as XimmioTesting, Tenant, Testing, Ximmio } from "../src/index.ts"

const twente = Tenant.tenants[0]
const home = (uniqueId: string, houseLetter?: string): XimmioTesting.FakeAddress => ({
  uniqueId,
  postCode: "0000ZZ",
  houseNumber: "5",
  ...(houseLetter === undefined ? {} : { houseLetter }),
  street: "Teststraat",
  city: "Testdorp"
})
const PAPER = Testing.defaultSchedule.filter((s) => s.text === "PAPER")
const GREEN = Testing.defaultSchedule.filter((s) => s.text === "GREEN")
const data = (addresses: ReadonlyArray<XimmioTesting.FakeAddress>, calendars: Record<string, typeof PAPER>): XimmioTesting.FakeData => ({
  host: twente.host,
  companyCode: twente.companyCode,
  addresses,
  calendars
})

/** The days through January, or the error's tag and reason. */
const ask = (fake: XimmioTesting.FakeData, input: { readonly houseLetter?: string } = {}) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 5, ...input })
    const pickups = yield* calendar.pickups(at, { from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-01-31") })
    return Arr.sort(Arr.map(pickups, (p): string => p.date), Order.String)
  }).pipe(
    Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? `${e._tag}:${e.reason}:${e.transient}` : e._tag)),
    Effect.provide(
      Calendar.layer(collectors).pipe(
        Layer.provide(Ximmio.layerTestWith({}, fake)),
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [twente.served[0]] }))
      )
    )
  )

describe("one address under two Ximmio ids", () => {
  it.effect("a bare number listed twice is unreadable, never the first row's days", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* ask(data([home("7"), home("8")], { "7": PAPER, "8": GREEN })), "CollectorUnavailable:unreadable:false")
      assert.strictEqual(yield* ask(data([home("8"), home("7")], { "7": PAPER, "8": GREEN })), "CollectorUnavailable:unreadable:false")
    }))

  it.effect("a unit listed twice is unreadable, never the first row's days", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* ask(data([home("7", "A"), home("8", "A")], { "7": PAPER, "8": GREEN }), { houseLetter: "A" }), "CollectorUnavailable:unreadable:false")
    }))

  it.effect("the same id twice is one address: answered", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* ask(data([home("7"), home("7")], { "7": PAPER })), ["2026-12-16", "2027-01-13"])
    }))

  it.effect("another unit at the number is no duplicate: the bare number is answered", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* ask(data([home("7"), home("8", "A")], { "7": PAPER, "8": GREEN })), ["2026-12-16", "2027-01-13"])
    }))
})
