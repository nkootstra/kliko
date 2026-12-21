/**
 * A unit whose letter and addition Ximmio writes in other fields than the
 * address register: a letter in the addition field, or an addition split into
 * a letter and digits (live audit, 21 December 2026). Taken only when one row
 * reads the same joined and the register lists no other unit that does.
 */
import { assert, describe, it } from "@effect/vitest"
import { AddressRegister, Calendar, LocatorUnavailable, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import { collectors, type Testing as XimmioTesting, Tenant, Testing, Ximmio } from "../src/index.ts"

const twente = Tenant.tenants[0]
const home = (uniqueId: string, houseLetter: string | undefined, addition: string | undefined): XimmioTesting.FakeAddress => ({
  uniqueId,
  postCode: "0000ZZ",
  houseNumber: "5",
  ...(houseLetter === undefined ? {} : { houseLetter }),
  ...(addition === undefined ? {} : { addition }),
  street: "Teststraat",
  city: "Testdorp"
})
const PAPER_ONLY = Testing.defaultSchedule.filter((s) => s.text === "PAPER")
const data = (addresses: ReadonlyArray<XimmioTesting.FakeAddress>): XimmioTesting.FakeData => ({
  host: twente.host,
  companyCode: twente.companyCode,
  addresses,
  calendars: Object.fromEntries(addresses.map((a) => [a.uniqueId, PAPER_ONLY]))
})
const listed = (units: ReadonlyArray<readonly [string, string]>): ReadonlyArray<AddressRegister.RegisteredAddress> =>
  Arr.map(units, ([houseLetter, addition]) => ({
    houseNumber: "5",
    houseLetter,
    addition,
    street: "Teststraat",
    city: "Testdorp",
    municipality: twente.served[0].code
  }))

/** Resolves the input over Twente Milieu: the address id and its paper days through January, or the error's tag. */
const ask = (sdk: Layer.Layer<Ximmio>, input: { readonly houseLetter?: string; readonly addition?: string }) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 5, ...input })
    const pickups = yield* calendar.pickups(at, {
      from: PlainDate.PlainDate.make("2026-12-14"),
      to: PlainDate.PlainDate.make("2027-01-31")
    })
    return {
      id: String(at.address.id),
      letter: at.address.houseLetter,
      addition: at.address.addition,
      days: Arr.sort(Arr.map(pickups, (p): string => p.date), Order.String)
    }
  }).pipe(
    Effect.catch((e) => Effect.succeed(e._tag)),
    Effect.provide(
      Calendar.layer(collectors).pipe(
        Layer.provide(sdk),
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [twente.served[0]] }))
      )
    )
  )

const PAPER_DAYS = ["2026-12-16", "2027-01-13"]

describe("a unit Ximmio splits otherwise", () => {
  it.effect("letter A in the register, addition A at Ximmio: the unit, with its days, under the register's spelling", () =>
    Effect.gen(function*() {
      const sdk = Ximmio.layerTestWith({ "0000ZZ": listed([["", ""], ["A", ""]]) }, data([home("7", undefined, undefined), home("8", undefined, "A")]))
      assert.deepStrictEqual(yield* ask(sdk, { houseLetter: "A" }), { id: "8", letter: "A", addition: null, days: PAPER_DAYS })
      assert.deepStrictEqual(yield* ask(sdk, { houseLetter: "a" }), { id: "8", letter: "A", addition: null, days: PAPER_DAYS })
    }))

  it.effect("addition A1 in the register, letter A and addition 1 at Ximmio: the unit", () =>
    Effect.gen(function*() {
      const sdk = Ximmio.layerTestWith({ "0000ZZ": listed([["", "A1"], ["", "A2"]]) }, data([home("8", "A", "1"), home("9", "A", "2")]))
      assert.deepStrictEqual(yield* ask(sdk, { addition: "A1" }), { id: "8", letter: null, addition: "A1", days: PAPER_DAYS })
    }))

  it.effect("the register also lists addition A at the number: letter A stays not found (it may be the other home)", () =>
    Effect.gen(function*() {
      const sdk = Ximmio.layerTestWith({ "0000ZZ": listed([["A", ""], ["", "A"]]) }, data([home("8", undefined, "A")]))
      assert.strictEqual(yield* ask(sdk, { houseLetter: "A" }), "AddressNotFound")
    }))

  it.effect("two rows read A1 joined: not found, never one of them", () =>
    Effect.gen(function*() {
      const sdk = Ximmio.layerTestWith({ "0000ZZ": listed([["", "A1"]]) }, data([home("8", "A", "1"), home("9", undefined, "A-1")]))
      assert.strictEqual(yield* ask(sdk, { addition: "A1" }), "AddressNotFound")
    }))

  it.effect("the register is down: unavailable, never a guess", () =>
    Effect.gen(function*() {
      const down = Layer.succeed(AddressRegister.AddressRegister, {
        name: "fake-register",
        addresses: () =>
          Effect.fail(new LocatorUnavailable({ locator: "fake-register", transient: true, reason: "network", detail: "down" }))
      })
      const sdk = Ximmio.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data([home("8", undefined, "A")])))),
        Layer.provide(down)
      )
      assert.strictEqual(yield* ask(sdk, { houseLetter: "A" }), "CollectorUnavailable")
    }))

  it.effect("a unit Ximmio writes as the register does is answered as before, without asking the register", () =>
    Effect.gen(function*() {
      const down = Layer.succeed(AddressRegister.AddressRegister, {
        name: "fake-register",
        addresses: () =>
          Effect.fail(new LocatorUnavailable({ locator: "fake-register", transient: true, reason: "network", detail: "down" }))
      })
      const sdk = Ximmio.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data([home("8", "A", undefined)])))),
        Layer.provide(down)
      )
      assert.deepStrictEqual(yield* ask(sdk, { houseLetter: "A" }), { id: "8", letter: "A", addition: null, days: PAPER_DAYS })
    }))
})
