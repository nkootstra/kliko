/**
 * The SDK and its collectors over the in-memory DeAfvalApp and register: what
 * a person sees for an address, with letters and additions, across the turn
 * of the year and Helmond's four-weekly pilot, for a home DeAfvalApp lists
 * nothing for, and how each collector's code table and put-out rules shape
 * the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, AddressRegister, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { collectors, DeAfvalApp, Registry, Retry, Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const entry = (collectorId: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === collectorId))
const collector = (collectorId = "helmond") => Effect.map(Effect.service(DeAfvalApp), (api) => toCollector(entry(collectorId), api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds the address the national register lists, with its street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector()).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  it.effect("accepts exactly the unit typed: never drops or adds a letter or addition", () =>
    Effect.gen(function*() {
      const c = yield* collector()
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "0000ZZ:2:A:")
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], ["0000ZZ:4:A:2", "A", "2"])
      for (const input of [{ houseNumber: 9 }, { houseNumber: 4, houseLetter: "A" }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  it.effect("refuses both units when their letter and addition give DeAfvalApp the same suffix", () =>
    Effect.gen(function*() {
      const unit = { street: "Teststraat", city: "Testdorp", municipality: CoreTesting.testMunicipality.code, houseLetter: "", addition: "A2" }
      const register = { "0000ZZ": [...CoreTesting.testAddresses, { ...unit, houseNumber: "4" }, { ...unit, houseNumber: "5" }] }
      const asked = yield* Ref.make(0)
      const client = HttpClient.make((request, url) =>
        Effect.andThen(Ref.update(asked, (n) => n + 1), Testing.respond(Testing.defaultDeAfvalApp)(request, url)))
      const layer = DeAfvalApp.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(CoreTesting.layerRegister(register))
      )
      const c = yield* Effect.provide(collector(), layer)
      for (const fields of [{ houseLetter: "a", addition: "2" }, { addition: "A2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, ...fields })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
      assert.strictEqual(yield* Ref.get(asked), 0)
      const [other] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 5, addition: "A2" }))
      assert.strictEqual(other.id, "0000ZZ:5::A2")
    }))

  it.effect("asks DeAfvalApp only about a listed unit with a letter or addition, never about a plain or unlisted address", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make<ReadonlyArray<string>>([])
      const client = HttpClient.make((request, url) =>
        Effect.flatMap(Ref.update(asked, (all) => [...all, `${url.searchParams.get("huisnr")}${url.searchParams.get("huisnrtoev")}`]), () =>
          Testing.respond(Testing.defaultDeAfvalApp)(request, url)))
      const layer = DeAfvalApp.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(CoreTesting.layerRegister())
      )
      const find = (input: Address.AddressInput) =>
        Effect.exit(collector().pipe(Effect.flatMap((c) => Effect.flatMap(query(input), c.findAddresses)), Effect.provide(layer)))
      yield* find({ postCode: "0000ZZ", houseNumber: 1 })
      yield* find({ postCode: "0000ZZ", houseNumber: 9 })
      yield* find({ postCode: "0000ZZ", houseNumber: 1, addition: "2" })
      assert.deepStrictEqual(yield* Ref.get(asked), [])
      yield* find({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" })
      assert.deepStrictEqual(yield* Ref.get(asked), ["2A"])
    }))

  it.effect("a listed unit DeAfvalApp has no days for, while its bare number has, is not found: never 'no pickups', never the bare number's days", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeDeAfvalApp = {
        ...Testing.defaultDeAfvalApp,
        schedules: { "0000ZZ:2:": Testing.defaultEntries, "0000ZZ:1:": Testing.defaultEntries }
      }
      const c = yield* Effect.provide(collector(), DeAfvalApp.layerTest(fake))
      const run = <A, E>(effect: Effect.Effect<A, E, DeAfvalApp>) => Effect.provide(effect, DeAfvalApp.layerTest(fake))
      const unit = yield* Effect.flip(run(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))))
      assert.strictEqual(unit._tag, "AddressNotFound")
      // 4A-2 has no days and neither has 4: a unit without pickups at the door, found.
      const [flat] = yield* run(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" })))
      assert.strictEqual(flat.id, "0000ZZ:4:A:2")
      // The bare number itself is found as always.
      const [bare] = yield* run(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2 })))
      assert.strictEqual(bare.id, "0000ZZ:2::")
    }))

  it.effect("a unit with only past days, while its bare number has days ahead, is not found", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2026, 11, 13, 9))
      const fake: Testing.FakeDeAfvalApp = {
        ...Testing.defaultDeAfvalApp,
        schedules: { "0000ZZ:2:A": [{ code: "GFT", date: "2026-03-02" }], "0000ZZ:2:": Testing.defaultEntries }
      }
      const error = yield* Effect.flip(Effect.provide(
        Effect.flatMap(collector(), (c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }), c.findAddresses)),
        DeAfvalApp.layerTest(fake)
      ))
      assert.strictEqual(error._tag, "AddressNotFound")
    }))

  it.effect("an outage while checking a unit is unavailable, never 'not found'", () =>
    Effect.gen(function*() {
      const failing = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 503 }))))
      const layer = DeAfvalApp.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, failing)),
        Layer.provide(CoreTesting.layerRegister()),
        Layer.provide(Retry.layer(Retry.noRetries))
      )
      const error = yield* Effect.flip(
        collector().pipe(Effect.flatMap((c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }), c.findAddresses)), Effect.provide(layer))
      )
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }))

  it.effect("a register outage is unavailable, never 'not found'", () =>
    Effect.gen(function*() {
      const register = yield* CoreTesting.makeRegister()
      yield* register.setDown(true, "rateLimited")
      const layer = DeAfvalApp.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient())),
        Layer.provide(Layer.succeed(AddressRegister.AddressRegister, register))
      )
      const error = yield* Effect.flip(
        collector().pipe(Effect.flatMap((c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses)), Effect.provide(layer))
      )
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.isTrue(error._tag === "CollectorUnavailable" && error.transient)
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "rateLimited", "the register's reason passes through")
    }))
})

describe("schedules", () => {
  it.effect("shows exactly the listed days per stream in a range, across the year and the pilot's change of rhythm", () =>
    Effect.gen(function*() {
      const schedules = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-14", "2027-02-07") })
      assert.deepStrictEqual(flat(schedules), [
        { type: "GREEN", dates: ["2026-12-14", "2026-12-28", "2027-01-11", "2027-01-25"] },
        { type: "GREY", dates: ["2026-12-21", "2027-01-04", "2027-02-01"] },
        { type: "PACKAGES", dates: ["2026-12-14", "2026-12-28", "2027-01-11", "2027-01-25"] },
        { type: "PAPER", dates: ["2027-01-07", "2027-02-04"] },
        { type: "TREE", dates: ["2027-01-09"] }
      ])
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  it.effect("shows days only through the end of the last year published to December, never a partial next January", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeDeAfvalApp = {
        ...Testing.defaultDeAfvalApp,
        schedules: {
          "0000ZZ:1:": [
            { code: "GFT", date: "2027-12-27" },
            { code: "GFT", date: "2028-01-03" },
            { code: "PAPIER", date: "2027-12-15" },
            { code: "REST", date: "2027-12-31" }
          ]
        }
      }
      const schedules = yield* Effect.provide(
        Effect.flatMap(collector(), (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...range("2027-12-01", "2028-03-31") })),
        DeAfvalApp.layerTest(fake)
      )
      assert.deepStrictEqual(flat(schedules), [
        { type: "GREEN", dates: ["2027-12-27"] },
        { type: "GREY", dates: ["2027-12-31"] },
        { type: "PAPER", dates: ["2027-12-15"] }
      ])
    }))

  it.effect("sends the letter and addition together and finds that unit's calendar", () =>
    Effect.gen(function*() {
      const schedules = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:4:A:2"), ...range("2027-01-01", "2027-01-31") })
      assert.isTrue(schedules.length > 0)
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  it.effect("a listed home DeAfvalApp has no days for has no kerbside pickups (shared containers)", () =>
    Effect.gen(function*() {
      const schedules = yield* (yield* collector()).schedules({ addressId: id("0000ZZ:3::"), ...range("2026-12-14", "2027-12-31") })
      assert.deepStrictEqual(schedules, [])
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  it.effect("Helmond's PMD carries Helmond's put-out rule; the other streams none", () =>
    Effect.gen(function*() {
      const schedules = yield* (yield* collector("helmond")).schedules({ addressId: id("0000ZZ:1::"), ...range("2027-01-01", "2027-01-31") })
      const withRule = Arr.filter(schedules, (s) => s.putOut !== undefined)
      assert.deepStrictEqual(Arr.map(withRule, (s) => PickupType.key(s.type)), ["PACKAGES"])
      assert.include(withRule[0]?.putOut?.instruction ?? "", "vóór 7.30 uur")
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  it.effect("Land van Cuijk reads its own codes, each kerbside stream with its put-out rule", () =>
    Effect.gen(function*() {
      const fake: Testing.FakeDeAfvalApp = {
        ...Testing.defaultDeAfvalApp,
        schedules: {
          "0000ZZ:1:": [
            { code: "ZAK_BLAUW", date: "2027-01-05" },
            { code: "GFT", date: "2027-01-12" },
            { code: "PBP", date: "2027-01-06" },
            { code: "PAPIER", date: "2027-01-20" },
            { code: "KERSTBOOM", date: "2027-01-09" },
            { code: "REST", date: "2027-01-07" }
          ]
        }
      }
      const schedules = yield* Effect.provide(
        Effect.flatMap(collector("landvancuijk"), (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...range("2027-01-01", "2027-01-31") })),
        DeAfvalApp.layerTest(fake)
      )
      assert.deepStrictEqual(
        Arr.map(schedules, (s) => [PickupType.key(s.type), s.putOut?.from ?? null]),
        [["GREEN", "EveningBefore"], ["GREY", "EveningBefore"], ["PACKAGES", "EveningBefore"], ["PAPER", "EveningBefore"], ["REST", null], ["TREE", null]]
      )
      // A code Land van Cuijk does not use is "check with your collector", never a bin.
      const rest = Option.getOrThrow(Arr.findFirst(schedules, (s) => PickupType.key(s.type) === "REST"))
      assert.isTrue(PickupType.isUnverified(rest.type))
    }))
})

describe("collectors", () => {
  it.effect("one per registry entry, including the published Maashorst calendar", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(Arr.map(all, (c) => c.id), ["helmond", "landvancuijk", "boekel", "maashorst"])
      const maashorst = Option.getOrThrow(Arr.findFirst(all, (c) => c.id === "maashorst"))
      assert.deepStrictEqual(Arr.map(maashorst.coverage.served, (m) => m.code), ["1991"])
      assert.deepStrictEqual(maashorst.coverage.excluded, [])
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))

  // The owner's decision of 13 December 2026 (VERIFICATION.md): every answer credits DeAfvalApp, Certus.biz and the collector.
  it.effect("the credit shown with every answer names DeAfvalApp, Certus.biz and the collector", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(
        Arr.map(all, (c) => [c.id, ["DeAfvalApp", "Certus.biz", c.name].every((part) => (c.attribution ?? "").includes(part))]),
        Arr.map(all, (c) => [c.id, true])
      )
    }).pipe(Effect.provide(DeAfvalApp.layerTest())))
})
