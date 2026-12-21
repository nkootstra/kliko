/**
 * The SDK and its collector over the in-memory Afvalhulp: what a person sees
 * for an address, with units, letters, homes without kerbside collections,
 * another municipality and a postcode Afvalhulp does not serve, and that two
 * households asked about at once never share a session.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, AddressRegister, LocatorUnavailable, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { collectors, MijnAfvalhulp, Registry, Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const terneuzen = Registry.entries[0]
const collector = Effect.map(Effect.service(MijnAfvalhulp), (api) => toCollector(terneuzen, api))
const keys = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType }>) => Arr.map(schedules, (s) => PickupType.key(s.type))

describe("findAddresses", () => {
  it.effect("finds a home with its street and town, under an id Kliko builds", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 2 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:2:"),
        street: "Teststraat",
        houseNumber: "2",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("finds exactly the unit asked for, and refuses the bare number and a unit Afvalhulp does not list", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [a] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "a" }))
      assert.strictEqual(a.id, "0000ZZ:1:A")
      assert.strictEqual(a.houseLetter, "A")
      const [b] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "B" }))
      assert.strictEqual(b.id, "0000ZZ:1:B")
      for (const input of [{ houseNumber: 1 }, { houseNumber: 1, houseLetter: "C" }, { houseNumber: 1, houseLetter: "A", addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("never takes the bare number for a unit, even when Afvalhulp accepts the letter", () =>
    Effect.gen(function*() {
      const c = yield* collector
      // Afvalhulp accepts 3 with any letter or addition, and names the bare number: not that unit.
      for (const input of [{ houseLetter: "A" }, { addition: "2" }, { houseLetter: "B", addition: "1" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3, ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
      const [bare] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.strictEqual(bare.id, "0000ZZ:3:")
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("an unknown address, a postcode Afvalhulp does not serve, or another municipality is not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      for (const input of [{ postCode: "0000ZZ", houseNumber: 9 }, { postCode: "0001ZZ", houseNumber: 2 }, { postCode: "0000ZZ", houseNumber: 5 }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query(input)))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("the SDK itself tells a postcode Afvalhulp does not serve from an unknown address", () =>
    Effect.gen(function*() {
      const api = yield* MijnAfvalhulp
      const notServed = yield* Effect.flip(api.findAddresses(yield* query({ postCode: "0001ZZ", houseNumber: 2 })))
      assert.strictEqual(notServed._tag, "PostcodeNotServed")
      const unknown = yield* Effect.flip(api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 9 })))
      assert.strictEqual(unknown._tag, "AddressNotFound")
      const elsewhere = yield* api.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 5 }))
      assert.strictEqual(elsewhere.tenant, "Gemeente Elders")
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))
})

/**
 * Afvalhulp's address list is not the national one. A real address it does
 * not list (the national register has the exact unit in Terneuzen) is told
 * so, never "not found"; one the register lacks or places elsewhere stays
 * "not found"; a register outage is unavailable, never a guess.
 */
describe("addresses Afvalhulp does not list", () => {
  const real = (postCode: string, houseNumber: number, extra: Partial<Testing.FakeHome> = {}): Testing.FakeHome => ({
    postCode,
    houseNumber,
    street: "Teststraat",
    town: "Testdorp",
    tenant: Testing.TENANT,
    ...extra
  })
  const registerOnly = [
    real("0000ZZ", 9),
    real("0000ZZ", 2, { suffix: "B" }),
    real("0001ZZ", 2),
    real("0001ZZ", 3, { tenant: "Gemeente Elders" })
  ]
  const layer = MijnAfvalhulp.layerTest(Testing.defaultHomes, registerOnly)

  it.effect("a real address Afvalhulp refuses is not listed, with Afvalhulp's reasons", () =>
    Effect.gen(function*() {
      const c = yield* collector
      for (const input of [{ postCode: "0000ZZ", houseNumber: 9 }, { postCode: "0001ZZ", houseNumber: 2 }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query(input)))
        assert.strictEqual(error._tag, "NotListed")
        assert.strictEqual(error._tag === "NotListed" ? error.reason : "", terneuzen.unlisted[0]?.reason)
      }
    }).pipe(Effect.provide(layer)))

  it.effect("a real unit Afvalhulp does not list is not listed, never its bare number's days", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "B" })))
      assert.strictEqual(error._tag, "NotListed")
    }).pipe(Effect.provide(layer)))

  it.effect("an address the register lacks, or places in another municipality, stays not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      for (
        const input of [
          { postCode: "0000ZZ", houseNumber: 10 },
          { postCode: "0000ZZ", houseNumber: 2, houseLetter: "C" },
          { postCode: "0001ZZ", houseNumber: 3 },
          { postCode: "0000ZZ", houseNumber: 5 }
        ]
      ) {
        const error = yield* Effect.flip(c.findAddresses(yield* query(input)))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(layer)))

  it.effect("a register outage is unavailable, never not found or not listed", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 9 })))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      // A listed address never asks the register.
      const [found] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 }))
      assert.strictEqual(found.id, "0000ZZ:2:")
    }).pipe(Effect.provide(
      MijnAfvalhulp.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient())),
        Layer.provide(Layer.succeed(AddressRegister.AddressRegister, {
          name: "down",
          addresses: () => Effect.fail(new LocatorUnavailable({ locator: "down", transient: true, reason: "network", detail: "switched off by the test" }))
        }))
      )
    )))

  it.effect("the collector names Terneuzen as listed in part", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(Arr.map(terneuzen.unlisted, (u) => u.municipality.code), ["0715"])
    }))
})

describe("schedules", () => {
  it.effect("shows GFT, paper, and the grey container with PMD in it", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:2:"), ...range("2026-12-01", "2027-12-31") })
      assert.sameMembers(keys(got), ["GREEN", "PAPER", "GREY_PACKAGES"])
      const green = got.find((s) => PickupType.key(s.type) === "GREEN")
      assert.deepStrictEqual<ReadonlyArray<string> | undefined>(green?.dates, Testing.every("2026-01-02", 14, "2027-12-31").filter((d) => d >= "2026-12-01"))
      // Terneuzen publishes no put-out rule: none is invented.
      assert.isTrue(Arr.every(got, (s) => s.putOut === undefined))
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("keeps the range, across the turn of the year", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:2:"), ...range("2026-12-26", "2027-01-12") })
      const days = Arr.flatMap(got, (s) => s.dates)
      assert.isTrue(days.length > 0)
      assert.isTrue(Arr.every(days, (d) => d >= "2026-12-26" && d <= "2027-01-12"))
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("never runs past the last published month", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:2:"), ...range("2027-12-01", "2028-03-31") })
      const last = Arr.last(Arr.sort(Arr.flatMap(got, (s) => s.dates), PlainDate.Order))
      assert.isTrue(last._tag === "Some" && last.value <= "2027-12-31")
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("a unit Afvalhulp names but lists no days for has no kerbside pickups, even when its bare number has days", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const unit = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7, houseLetter: "A" }))
      assert.strictEqual(unit.length, 1)
      const range2027 = range("2027-01-01", "2027-12-31")
      assert.deepStrictEqual(yield* c.schedules({ addressId: id("0000ZZ:7:A"), ...range2027 }), [])
      assert.isTrue((yield* c.schedules({ addressId: id("0000ZZ:7:"), ...range2027 })).length > 0)
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("a product no rule covers says 'check with your collector', never a bin", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:6:"), ...range("2027-01-01", "2027-01-31") })
      const tree = got.find((s) => PickupType.key(s.type) === "Kerstbomen")
      assert.isDefined(tree)
      assert.isTrue(PickupType.isUnverified(tree?.type ?? PickupType.Grey))
      assert.isFalse(PickupType.isKerbside(tree?.type ?? PickupType.Grey))
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("reads the calendar of the unit asked for", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const a = yield* c.schedules({ addressId: id("0000ZZ:1:A"), ...range("2027-01-01", "2027-12-31") })
      const b = yield* c.schedules({ addressId: id("0000ZZ:1:B"), ...range("2027-01-01", "2027-12-31") })
      assert.isTrue(a.length > 0)
      assert.deepStrictEqual(b, [])
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("a home without kerbside collections has no pickups, not an error", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:4:"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(got, [])
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("a home Afvalhulp no longer knows, or a unit it names bare, is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const c = yield* collector
      for (const addressId of ["0000ZZ:9:", "0000ZZ:3:A"]) {
        const error = yield* Effect.flip(c.schedules({ addressId: id(addressId), ...range("2027-01-01", "2027-01-31") }))
        assert.strictEqual(error._tag, "CollectorUnavailable")
      }
      const gone = yield* Effect.flip(c.schedules({ addressId: id("0000ZZ:9:"), ...range("2027-01-01", "2027-01-31") }))
      assert.strictEqual(gone._tag === "CollectorUnavailable" ? gone.reason : gone._tag, "addressGone")
      // A postcode Afvalhulp no longer serves (the fake has no home under 0000ZY): the address is gone too.
      const unserved = yield* Effect.flip(c.schedules({ addressId: id("0000ZY:1:"), ...range("2027-01-01", "2027-01-31") }))
      assert.deepStrictEqual(unserved._tag === "CollectorUnavailable" ? [unserved.reason, unserved.transient] : unserved._tag, ["addressGone", false])
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("a calendar page of another municipality is unavailable", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip((yield* collector).schedules({ addressId: id("0000ZZ:5:"), ...range("2027-01-01", "2027-01-31") }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "outOfArea")
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  it.effect("keeps two households apart when asked about at once", () =>
    Effect.gen(function*() {
      const homes: Testing.FakeAfvalhulp = Arr.map(Arr.range(10, 29), (n) => ({
        postCode: "0000ZZ",
        houseNumber: n,
        street: "Teststraat",
        town: "Testdorp",
        tenant: Testing.TENANT,
        days: { [`2027-01-${String(n).padStart(2, "0")}`]: ["GFT"] }
      }))
      const c = toCollector(terneuzen, yield* Effect.provide(Effect.service(MijnAfvalhulp), MijnAfvalhulp.layerTest(homes)))
      const got = yield* Effect.forEach(
        homes,
        (h) => c.schedules({ addressId: id(`0000ZZ:${h.houseNumber}:`), ...range("2027-01-01", "2027-01-31") }),
        { concurrency: "unbounded" }
      )
      assert.deepStrictEqual(
        Arr.map(got, (s) => s[0]?.dates[0]),
        Arr.map(homes, (h) => Object.keys(h.days ?? {})[0])
      )
    }))
})

describe("collectors", () => {
  it.effect("is one collector per registry entry, with its attribution", () =>
    Effect.gen(function*() {
      const [c] = yield* collectors
      assert.strictEqual(c.id, "terneuzen")
      assert.deepStrictEqual(Arr.map(c.coverage.served, (m) => `${m.code} ${m.name}`), ["0715 Terneuzen"])
      assert.match(c.attribution ?? "", /Afvalhulp.*OMS.*Gemeente Terneuzen/)
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))

  // The owner's decision of 14 December 2026 (VERIFICATION.md): every answer credits Afvalhulp, OMS and SSI Schäfer,
  // and the Gemeente Terneuzen.
  it.effect("the credit shown with every answer names SSI Schäfer too", () =>
    Effect.gen(function*() {
      const [c] = yield* collectors
      assert.include(c.attribution ?? "", "SSI Schäfer")
    }).pipe(Effect.provide(MijnAfvalhulp.layerTest())))
})
