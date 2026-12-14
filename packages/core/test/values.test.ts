import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { Address, HouseLetter, HouseNumber, HouseNumberAddition, PickupType, PlainDate, PostCode, AddressRegister, Testing } from "../src/index.ts"

const decode = <S extends Schema.Decoder<unknown>>(schema: S) => (input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input)

describe("PostCode", () => {
  it.effect.each([
    ["0000TE", "0000TE"],
    ["0000te", "0000TE"],
    ["0000 TE", "0000TE"],
    ["  0000 te ", "0000TE"],
    ["0000ZZ", "0000ZZ"]
  ])("normalizes %s to %s", ([input, expected]) =>
    Effect.gen(function*() {
      assert.strictEqual(yield* decode(PostCode)(input), expected)
    }))

  it.effect.each(["0000  TE", "000TE", "00007TE", "0000T", "TE0000", "0000-TE", "", 1234])(
    "rejects %s",
    (input) =>
      Effect.gen(function*() {
        const exit = yield* Effect.exit(decode(PostCode)(input))
        assert.isTrue(Exit.isFailure(exit))
      })
  )
})

describe("HouseNumber, HouseLetter, HouseNumberAddition", () => {
  it.effect("accept the usual shapes and normalize case", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* decode(HouseNumber)("31"), "31")
      assert.strictEqual(yield* decode(HouseLetter)("a"), "A")
      assert.strictEqual(yield* decode(HouseNumberAddition)(" bis "), "BIS")
    }))

  it.effect.each([
    [HouseNumber, "0"],
    [HouseNumber, "031"],
    [HouseNumber, "31a"],
    [HouseNumber, "123456"],
    [HouseLetter, "AB"],
    [HouseLetter, "1"],
    [HouseNumberAddition, "toolong"]
  ] as const)("rejects invalid input %#", ([schema, input]) =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(Schema.decodeUnknownEffect(schema)(input))
      assert.isTrue(Exit.isFailure(exit))
    }))
})

describe("Address.format", () => {
  const address = (street: string, city: string): Address.Address => ({
    id: Address.AddressId.make("0000ZZ:1:A2"),
    street,
    houseNumber: "1",
    houseLetter: "A",
    addition: "2",
    postCode: "0000ZZ",
    city
  })

  it("writes street, number, postcode and town", () => {
    assert.strictEqual(Address.format(address("Teststraat", "Testdorp")), "Teststraat 1A-2, 0000ZZ Testdorp")
  })

  it("leaves out a street and town the collector does not name, never a stray space", () => {
    assert.strictEqual(Address.format(address("", "")), "1A-2, 0000ZZ")
    assert.strictEqual(Address.format(address(" ", "Testdorp")), "1A-2, 0000ZZ Testdorp")
  })
})

describe("PlainDate", () => {
  it.effect("validates real calendar dates only", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* decode(PlainDate.PlainDate)("2028-02-29"), "2028-02-29")
      for (const bad of ["2027-02-29", "2026-13-01", "2026-04-31", "2026-1-1", "2026-12-04T00:00:00"]) {
        const exit = yield* Effect.exit(decode(PlainDate.PlainDate)(bad))
        assert.isTrue(Exit.isFailure(exit), bad)
      }
    }))

  it.effect("reads upstream timestamps as dates, ignoring the time", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* decode(PlainDate.PlainDateFromUpstream)("2026-12-04T00:00:00"), "2026-12-04")
      assert.strictEqual(yield* decode(PlainDate.PlainDateFromUpstream)("2026-12-04"), "2026-12-04")
      const exit = yield* Effect.exit(decode(PlainDate.PlainDateFromUpstream)("04-12-2026"))
      assert.isTrue(Exit.isFailure(exit))
    }))

  it.effect.prop("epoch day round-trips", [Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_900_000 }))], ([day]) =>
    Effect.gen(function*() {
      assert.strictEqual(PlainDate.toEpochDay(PlainDate.fromEpochDay(day)), day)
    }))

  it.effect("does calendar arithmetic across month, year and leap boundaries", () =>
    Effect.gen(function*() {
      const d = (s: string) => PlainDate.PlainDate.make(s)
      assert.strictEqual(PlainDate.toEpochDay(d("1970-01-01")), 0)
      assert.strictEqual(PlainDate.addDays(d("2026-12-31"), 1), "2027-01-01")
      assert.strictEqual(PlainDate.addDays(d("2028-02-28"), 1), "2028-02-29")
      assert.strictEqual(PlainDate.addDays(d("2027-03-01"), -1), "2027-02-28")
      assert.strictEqual(PlainDate.daysBetween(d("2026-12-10"), d("2027-01-02")), 23)
      assert.strictEqual(PlainDate.isoWeekday(d("2026-12-04")), 5) // Friday
      assert.strictEqual(PlainDate.isoWeekday(d("2027-03-28")), 7) // Sunday
      assert.strictEqual(PlainDate.isoWeekday(d("2026-12-07")), 1) // Monday
      assert.isTrue(Option.isNone(PlainDate.fromParts({ year: 2027, month: 2, day: 29 })))
    }))

  describe("today() in Europe/Amsterdam", () => {
    const todayAt = (iso: string) =>
      Effect.gen(function*() {
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
        return yield* PlainDate.today()
      })

    it.effect("is already tomorrow at 23:30 UTC in winter (UTC+1)", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* todayAt("2026-12-10T22:59:59Z"), "2026-12-10")
        assert.strictEqual(yield* todayAt("2026-12-10T23:00:00Z"), "2026-12-11")
        assert.strictEqual(yield* todayAt("2026-12-10T23:30:00Z"), "2026-12-11")
      }))

    it.effect("flips at 22:00 UTC in summer (UTC+2)", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* todayAt("2027-07-01T21:59:59Z"), "2027-07-01")
        assert.strictEqual(yield* todayAt("2027-07-01T22:00:00Z"), "2027-07-02")
      }))

    it.effect("follows the spring-forward night (last Sunday of March 2027)", () =>
      Effect.gen(function*() {
        // Saturday 27 March, still CET: midnight is 23:00 UTC.
        assert.strictEqual(yield* todayAt("2027-03-27T22:59:59Z"), "2027-03-27")
        assert.strictEqual(yield* todayAt("2027-03-27T23:00:00Z"), "2027-03-28")
        // Sunday 28 March, CEST from 01:00 UTC: midnight is 22:00 UTC.
        assert.strictEqual(yield* todayAt("2027-03-28T21:59:59Z"), "2027-03-28")
        assert.strictEqual(yield* todayAt("2027-03-28T22:00:00Z"), "2027-03-29")
      }))

    it.effect("follows the fall-back night (last Sunday of October 2027)", () =>
      Effect.gen(function*() {
        // Saturday 30 October, CEST: midnight is 22:00 UTC.
        assert.strictEqual(yield* todayAt("2027-10-30T21:59:59Z"), "2027-10-30")
        assert.strictEqual(yield* todayAt("2027-10-30T22:00:00Z"), "2027-10-31")
        // Sunday 31 October, CET from 01:00 UTC: midnight is 23:00 UTC.
        assert.strictEqual(yield* todayAt("2027-10-31T22:59:59Z"), "2027-10-31")
        assert.strictEqual(yield* todayAt("2027-10-31T23:00:00Z"), "2027-11-01")
      }))
  })

  it.effect("places local times on the right instant across DST changes", () =>
    Effect.gen(function*() {
      const utc = (date: string, hours: number, minutes = 0) =>
        DateTime.formatIso(PlainDate.atLocalTime(PlainDate.PlainDate.make(date), { hours, minutes }))
      assert.strictEqual(utc("2027-03-27", 19), "2027-03-27T18:00:00.000Z") // CET
      assert.strictEqual(utc("2027-03-28", 19), "2027-03-28T17:00:00.000Z") // CEST
      assert.strictEqual(utc("2027-03-29", 6), "2027-03-29T04:00:00.000Z")
      assert.strictEqual(utc("2027-10-30", 21, 30), "2027-10-30T19:30:00.000Z") // CEST
      assert.strictEqual(utc("2027-10-31", 21, 30), "2027-10-31T20:30:00.000Z") // CET
      assert.strictEqual(utc("2026-12-11", 6), "2026-12-11T05:00:00.000Z")
    }))

  it("makes the Amsterdam zone once, on first use, and hands back that same zone", () => {
    const zone = PlainDate.amsterdam()
    assert.isTrue(DateTime.isTimeZoneNamed(zone))
    assert.strictEqual(DateTime.zoneToString(zone), "Europe/Amsterdam")
    assert.strictEqual(PlainDate.amsterdam(), zone)
  })
})

describe("PickupType", () => {
  it.effect("reads the usual names, ignoring case and spaces", () =>
    Effect.gen(function*() {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ["GREY", "Grey"],
        ["green", "Green"],
        [" Paper ", "Paper"],
        ["TREE", "Tree"],
        ["PACKAGES", "Packages"]
      ]
      for (const [text, tag] of cases) {
        assert.strictEqual(PickupType.fromText(text)._tag, tag, text)
      }
    }))

  it.effect("keeps unknown types instead of failing", () =>
    Effect.gen(function*() {
      const type = PickupType.fromText("Bulklitter ")
      assert.deepStrictEqual(type, PickupType.PickupType.cases.Unknown.make({ text: "BULKLITTER" }))
      assert.strictEqual(PickupType.key(type), "BULKLITTER")
      assert.isNull(PickupType.label(type).nl, "a raw code is not a Dutch word to quote")
    }))

  it.effect("labels every known type in Dutch and English", () =>
    Effect.gen(function*() {
      for (const key of PickupType.KnownPickupTypeKey.literals) {
        const label = PickupType.label(PickupType.fromKey(key))
        assert.strictEqual(label.key, key)
        assert.isTrue((label.nl ?? "").length > 0 && label.en.length > 0)
      }
      assert.strictEqual(PickupType.label(PickupType.Grey).nl, "restafval")
    }))
})

describe("AddressRegister.exactMatch", () => {
  const query = (houseNumber: string, houseLetter?: string, addition?: string) =>
    Schema.decodeUnknownSync(Address.AddressQuery)({
      postCode: "0000ZZ",
      houseNumber,
      ...(houseLetter === undefined ? {} : { houseLetter }),
      ...(addition === undefined ? {} : { addition })
    })
  const found = (q: Address.AddressQuery) =>
    Option.map(AddressRegister.exactMatch(Testing.testAddresses, q), (a) => `${a.houseNumber}${a.houseLetter}-${a.addition}`)

  it("finds exactly the unit asked for", () => {
    assert.deepStrictEqual(found(query("2")), Option.some("2-"))
    assert.deepStrictEqual(found(query("2", "a")), Option.some("2A-"))
    assert.deepStrictEqual(found(query("4", "A", "2")), Option.some("4A-2"))
  })

  it("never drops or adds a letter or addition to find one", () => {
    assert.isTrue(Option.isNone(found(query("4", "A"))), "4A is not listed, only 4 and 4A-2")
    assert.isTrue(Option.isNone(found(query("4", undefined, "2"))), "4-2 is not 4A-2")
    assert.isTrue(Option.isNone(found(query("1", "B"))), "1B is not 1")
    assert.isTrue(Option.isNone(found(query("2", undefined, "1"))), "2-1 is not 2")
    assert.isTrue(Option.isNone(found(query("9"))))
  })
})
