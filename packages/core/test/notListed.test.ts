/**
 * `NotListed`: a real address that a collector's calendar does not list, in a
 * municipality where it lists some addresses only (`Coverage.unlisted`, the
 * owner's decision). The register (`Testing.makeRegister`) lists `0000ZZ` 1 to
 * 4, `2A` and `4A-2`; the fake collector lists 1, `2A-1`, `2A-2` and `2B-1`.
 * So 3 and `4A-2` are real but not on the calendar, and 9 is not an address.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import { TestClock } from "effect/testing"
import {
  Calendar,
  Collector,
  CoverageReport,
  Municipality,
  ResponseCache,
  SealedStore,
  Testing
} from "../src/index.ts"

const unlisted: Municipality.Unlisted = {
  municipality: Testing.testMunicipality,
  listed: "homes with their own bins only",
  reason: "Testgemeente lists only homes with their own bins; neighbourhood containers have no fixed days.",
  note: "Glass and textiles, and any type not listed, go to neighbourhood containers."
}

const partialCoverage: Collector.Coverage = { served: [Testing.testMunicipality], excluded: [], unlisted: [unlisted] }

/** A fake whose calendar lists some addresses only, checked against the in-memory register. */
const partialFake = Effect.gen(function*() {
  const register = yield* Testing.makeRegister()
  const fake = yield* Testing.makeFake({ coverage: partialCoverage, register })
  return { register, fake }
})

const calendarOver = (...collectors: Arr.NonEmptyReadonlyArray<Collector.WasteCollector>) =>
  Effect.provide(
    Effect.service(Calendar.Calendar),
    Calendar.layerOf(...collectors).pipe(
      Layer.provide(ResponseCache.layerNone),
      Layer.provide(Testing.layerLocator())
    )
  )

describe("NotListed", () => {
  it.effect("a real address the calendar does not list is NotListed, with the registry's reason, never not found", () =>
    Effect.gen(function*() {
      const { fake } = yield* partialFake
      const calendar = yield* calendarOver(fake)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.strictEqual(error._tag, "NotListed")
      if (error._tag !== "NotListed") return
      assert.deepStrictEqual(
        [error.query, error.municipality, error.collector, error.reason],
        ["0000ZZ 3", "Testgemeente", "Fake Collector", unlisted.reason]
      )
      assert.notInclude(error.message, "No address found")
      assert.notInclude(error.message.toLowerCase(), "no pickups")
    }))

  it.effect("an address the register does not have stays not found", () =>
    Effect.gen(function*() {
      const { fake } = yield* partialFake
      const calendar = yield* calendarOver(fake)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 9 }))
      assert.strictEqual(error._tag, "AddressNotFound")
    }))

  it.effect("matches the register exactly: a letter or addition is never dropped or added", () =>
    Effect.gen(function*() {
      const { fake } = yield* partialFake
      const calendar = yield* calendarOver(fake)
      const tagOf = (houseNumber: number, houseLetter?: string, addition?: string) =>
        Effect.map(
          Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber, houseLetter, addition })),
          (error) => error._tag
        )
      assert.deepStrictEqual(
        [yield* tagOf(4, "A", "2"), yield* tagOf(4, "A"), yield* tagOf(3, "A"), yield* tagOf(3, undefined, "1")],
        ["NotListed", "AddressNotFound", "AddressNotFound", "AddressNotFound"],
        "4A-2 is real; 4A, 3A and 3-1 are not, even though 4A-2 and 3 are"
      )
    }))

  it.effect("a register outage is an outage, never not found or not listed", () =>
    Effect.gen(function*() {
      const { fake, register } = yield* partialFake
      yield* register.setDown(true)
      const calendar = yield* calendarOver(fake)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.isTrue(error._tag === "CollectorUnavailable" && error.transient)
    }))

  it.effect("a collector outage asks the register nothing", () =>
    Effect.gen(function*() {
      const { fake, register } = yield* partialFake
      yield* fake.setDown(true)
      const calendar = yield* calendarOver(fake)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual(yield* register.calls, 0)
    }))

  it.effect("a listed address there carries the note; the register is not asked", () =>
    Effect.gen(function*() {
      const { fake, register } = yield* partialFake
      const calendar = yield* calendarOver(fake)
      const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.deepStrictEqual(home.partial, { listed: unlisted.listed, note: unlisted.note })
      assert.strictEqual(yield* register.calls, 0)
    }))

  it.effect("elsewhere an address carries no note", () =>
    Effect.gen(function*() {
      const calendar = yield* calendarOver(yield* Testing.makeFake())
      const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.isUndefined(home.partial)
    }))

  it.effect("a collector's NotListed where the registry lists every address is not found", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake()
      const claiming: Collector.WasteCollector = {
        ...fake,
        findAddresses: (query) => Effect.fail(Collector.notListedFor(query, fake.name, unlisted))
      }
      const calendar = yield* calendarOver(claiming)
      const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 3 }))
      assert.strictEqual(error._tag, "AddressNotFound")
    }))

  it.effect("refuses a partial listing for a municipality the collector does not serve, or listed twice", () =>
    Effect.gen(function*() {
      const elsewhere = { ...unlisted, municipality: Municipality.make("9998", "Andergemeente") }
      const unserved = yield* Effect.exit(calendarOver(yield* Testing.makeFake({
        coverage: { served: [Testing.testMunicipality], excluded: [], unlisted: [elsewhere] }
      })))
      const twice = yield* Effect.exit(calendarOver(yield* Testing.makeFake({
        coverage: { served: [Testing.testMunicipality], excluded: [], unlisted: [unlisted, unlisted] }
      })))
      assert.isTrue(Exit.hasDies(unserved))
      assert.isTrue(Exit.hasDies(twice))
    }))

  it.effect("is never stored: the next question asks again, so a home added to the calendar gets its days", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-14T09:00:00Z")))
      const { fake } = yield* partialFake
      const secret = Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
      const tags = yield* Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const first = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 3 }))
        yield* fake.setEntries([
          ...Testing.sampleEntries,
          { address: Testing.testAddress("1000000005", "3", null, null), schedules: Testing.sampleSchedules }
        ])
        const second = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 3 })
        return [first._tag, second.address.id]
      }).pipe(
        Effect.provide(
          Calendar.layerOf(fake).pipe(
            Layer.provide(ResponseCache.layer({ secret })),
            Layer.provide(Testing.layerLocator()),
            Layer.provide(KVS.layerMemory)
          )
        )
      )
      assert.deepStrictEqual(tags, ["NotListed", "1000000005"])
      assert.strictEqual((yield* fake.calls).findAddresses, 2)
    }))
})

describe("CoverageReport and partial listings", () => {
  it("names who the calendar lists beside the collector", () => {
    const entry: CoverageReport.Entry = {
      platform: "Test",
      name: "Fake Collector",
      website: "https://example.nl",
      verifiedAt: "2026-12-15",
      served: [Testing.testMunicipality],
      excluded: [],
      unlisted: [{ municipality: Testing.testMunicipality, listed: unlisted.listed }]
    }
    assert.include(
      CoverageReport.markdown([entry]),
      "| Testgemeente | [Fake Collector](https://example.nl) (homes with their own bins only) | Test |"
    )
  })
})
