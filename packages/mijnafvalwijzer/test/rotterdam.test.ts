/**
 * Rotterdam, admitted for homes with their own bins only (the owner's decision,
 * see VERIFICATION.md), over the real Calendar and the in-memory site and
 * register. `0150ZZ` lies in Rotterdam: the site has a calendar for number 1;
 * the register lists 1, 2, 3A-1, 4, 6B-12 (the site knows it as `6/B12`), and 7B-12
 * beside 7 with addition B12 (the site has `7/B12`). `0151ZZ` lies in Eindhoven (Cure),
 * whose calendar lists every address: the register lists 5 there, the site
 * only 8C-3, as `8/C3`.
 */
import { assert, describe, it } from "@effect/vitest"
import { AddressRegister, Calendar, LocatorUnavailable, Municipality, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import { Pdok } from "@kliko/pdok"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { collectors, MijnAfvalwijzer, Registry, Testing } from "../src/index.ts"

const rotterdam = Municipality.make("0599", "Rotterdam")
const eindhoven = Municipality.make("0772", "Eindhoven")
const at = (
  houseNumber: string,
  houseLetter = "",
  addition = "",
  municipality = rotterdam.code
): AddressRegister.RegisteredAddress => ({ houseNumber, houseLetter, addition, street: "Teststraat", city: "Testdorp", municipality })

const site: Testing.FakeSite = {
  "/nl/0150ZZ/1/": {
    street: "Teststraat",
    town: "TESTDORP",
    entries: Arr.filter(Testing.defaultEntries, (e) => e.code === "restafval" || e.code === "papier")
  },
  // The site knows 6B-12 by its joined spelling only.
  "/nl/0150ZZ/6/B12": { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries },
  // 7/B12 is both 7B-12 and 7 with addition B12, which the register lists side by side.
  "/nl/0150ZZ/7/B12": { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries },
  // Elsewhere (Eindhoven) a unit the site knows by its joined spelling only.
  "/nl/0151ZZ/8/C3": { street: "Teststraat", town: "TESTDORP", entries: Testing.defaultEntries }
}
const register = {
  "0150ZZ": [at("1"), at("2"), at("3", "A", "1"), at("4"), at("6", "B", "12"), at("7", "B", "12"), at("7", "", "B12")],
  "0151ZZ": [at("5", "", "", eindhoven.code)]
}

const stack = (sdk: Layer.Layer<MijnAfvalwijzer>) =>
  Calendar.layer(collectors).pipe(
    Layer.provide(sdk),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0150ZZ": [rotterdam], "0151ZZ": [eindhoven] }))
  )

const tagOf = (postCode: string, houseNumber: number, houseLetter?: string, addition?: string) =>
  Effect.flatMap(Effect.service(Calendar.Calendar), (calendar) =>
    calendar.resolve({ postCode, houseNumber, houseLetter, addition }).pipe(
      Effect.map((found) => `found:${found.collector.id}`),
      Effect.catch((error) => Effect.succeed(error._tag))
    ))

describe("Rotterdam: homes with their own bins only", () => {
  const entry = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "rotterdam"))
  const unlisted = Option.getOrThrow(Arr.head(entry.unlisted ?? []))

  it.effect("a listed home gets its days and Rotterdam's note on what the calendar leaves out", () =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      const home = yield* calendar.resolve({ postCode: "0150ZZ", houseNumber: 1 })
      assert.strictEqual(home.collector.id, "rotterdam")
      assert.deepStrictEqual(home.partial, { listed: unlisted.listed, note: unlisted.note })
      const days = yield* calendar.pickups(home, { from: PlainDate.PlainDate.make("2026-12-14"), to: PlainDate.PlainDate.make("2027-01-31") })
      assert.deepStrictEqual(Arr.dedupe(Arr.map(days, (p) => PickupType.key(p.type))), ["GREY", "PAPER"])
    }).pipe(Effect.provide(stack(MijnAfvalwijzer.layerTest(site, register)))))

  it.effect("a real home the site does not know is NotListed with Rotterdam's reasons; a made-up one is not found", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(
        [
          yield* tagOf("0150ZZ", 2),
          yield* tagOf("0150ZZ", 3, "A", "1"),
          yield* tagOf("0150ZZ", 9),
          yield* tagOf("0150ZZ", 3, "A"),
          yield* tagOf("0150ZZ", 4, "B")
        ],
        ["NotListed", "NotListed", "AddressNotFound", "AddressNotFound", "AddressNotFound"],
        "exact unit only: 3A is not 3A-1, and 4B is not 4"
      )
      const calendar = yield* Calendar.Calendar
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0150ZZ", houseNumber: 2 }))
      assert.strictEqual(error._tag === "NotListed" ? error.reason : "", unlisted.reason)
      assert.include(unlisted.reason, "wijkcontainers")
    }).pipe(Effect.provide(stack(MijnAfvalwijzer.layerTest(site, register)))))

  it.effect("a home the site knows as B12, not B-12, gets its days, never NotListed", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* tagOf("0150ZZ", 6, "B", "12"), "found:rotterdam")
    }).pipe(Effect.provide(stack(MijnAfvalwijzer.layerTest(site, register)))))

  /** The SDK over the fake site, with a register the test can switch off and count. */
  const withRegister = Effect.gen(function*() {
    const fake = yield* CoreTesting.makeRegister(register)
    const sdk = MijnAfvalwijzer.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(site))),
      Layer.provide(Layer.succeed(AddressRegister.AddressRegister, fake))
    )
    return { fake, sdk }
  })

  it.effect("elsewhere a real address the site does not know is still not found, and the register is never asked", () =>
    Effect.gen(function*() {
      const { fake, sdk } = yield* withRegister
      assert.strictEqual(yield* tagOf("0151ZZ", 5).pipe(Effect.provide(stack(sdk))), "AddressNotFound")
      // Down, it would turn the answer into an outage if any other entry asked it.
      yield* fake.setDown(true)
      assert.strictEqual(yield* tagOf("0151ZZ", 5).pipe(Effect.provide(stack(sdk))), "AddressNotFound")
      assert.strictEqual(yield* fake.calls, 0)
    }))

  it.effect("the joined spelling is not asked where the register has a unit whose addition alone is spelled the same", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(
        [yield* tagOf("0150ZZ", 7, "B", "12"), yield* tagOf("0150ZZ", 7, undefined, "B12")],
        ["NotListed", "found:rotterdam"],
        "7/B12 is the page of 7 with addition B12; 7B-12, which the site does not know as B-12, is not listed"
      )
    }).pipe(Effect.provide(stack(MijnAfvalwijzer.layerTest(site, register)))))

  it.effect("the register is read once per lookup, for the spelling guard and NotListed together", () =>
    Effect.gen(function*() {
      const { fake, sdk } = yield* withRegister
      assert.strictEqual(yield* tagOf("0150ZZ", 6, "B", "12").pipe(Effect.provide(stack(sdk))), "found:rotterdam")
      assert.strictEqual(yield* fake.calls, 1)
      assert.strictEqual(yield* tagOf("0150ZZ", 3, "A", "1").pipe(Effect.provide(stack(sdk))), "NotListed")
      assert.strictEqual(yield* fake.calls, 2, "3A-1: one read, for the guard and NotListed both")
    }))

  it.effect("a register outage on the spelling guard is an outage, never found, not found or not listed", () =>
    Effect.gen(function*() {
      const { fake, sdk } = yield* withRegister
      yield* fake.setDown(true)
      assert.strictEqual(yield* tagOf("0150ZZ", 6, "B", "12").pipe(Effect.provide(stack(sdk))), "CollectorUnavailable")
    }))

  it.effect("elsewhere the joined spelling is guarded by the register too, and a plain miss never asks it", () =>
    Effect.gen(function*() {
      const { fake, sdk } = yield* withRegister
      assert.match(yield* tagOf("0151ZZ", 8, "C", "3").pipe(Effect.provide(stack(sdk))), /^found:/)
      assert.strictEqual(yield* fake.calls, 1)
      yield* fake.setDown(true)
      assert.strictEqual(yield* tagOf("0151ZZ", 8, "C", "3").pipe(Effect.provide(stack(sdk))), "CollectorUnavailable")
    }))

  it.effect("a register outage is an outage, never not found or not listed", () =>
    Effect.gen(function*() {
      const { fake, sdk } = yield* withRegister
      yield* fake.setDown(true)
      const outcome = yield* tagOf("0150ZZ", 2).pipe(Effect.provide(stack(sdk)))
      assert.strictEqual(outcome, "CollectorUnavailable")
      // A listed home never asks the register.
      const home = yield* tagOf("0150ZZ", 1).pipe(Effect.provide(stack(sdk)))
      assert.strictEqual(home, "found:rotterdam")
    }))

  it.effect("a postcode with more addresses than Kliko reads is Kliko's limit, never not found or not listed", () =>
    Effect.gen(function*() {
      const refusing: AddressRegister.Interface = {
        name: "PDOK",
        addresses: () => Effect.fail(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "tooManyAddresses", detail: Pdok.TOO_MANY }))
      }
      const sdk = MijnAfvalwijzer.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(site))),
        Layer.provide(Layer.succeed(AddressRegister.AddressRegister, refusing))
      )
      const error = yield* Effect.flip(
        Effect.flatMap(Effect.service(Calendar.Calendar), (calendar) => calendar.resolve({ postCode: "0150ZZ", houseNumber: 2 })).pipe(
          Effect.provide(stack(sdk))
        )
      )
      assert.strictEqual(error._tag, "CollectorUnavailable")
      if (error._tag !== "CollectorUnavailable") return
      // The Worker says Kliko's limit when the reason is tooManyAddresses (Handlers).
      assert.isFalse(error.transient)
      assert.isTrue(error.detail.endsWith(Pdok.TOO_MANY))
      assert.strictEqual(error.reason, "tooManyAddresses", "the register's reason passes through")
    }))

  it("an entry with a partial listing serves exactly that one municipality", () => {
    const partial = Arr.filter(Registry.entries, (e) => (e.unlisted ?? []).length > 0)
    assert.deepStrictEqual(Arr.map(partial, (e) => e.id), ["rotterdam"])
    for (const e of partial) {
      assert.deepStrictEqual(Arr.map(e.unlisted ?? [], (u) => u.municipality.code), Arr.map(e.served, (m) => m.code))
    }
  })
})
