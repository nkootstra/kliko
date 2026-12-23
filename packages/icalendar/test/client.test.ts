/**
 * The SDK and its collectors over the in-memory Borsele site and register:
 * what a person sees for an address, with letters and additions, across the
 * turn of the year, for a new home with only next year published, and how
 * Borsele's name table and put-out rule shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, AddressRegister, Municipality, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import { TestClock } from "effect/testing"
import { collectors, ICalendar, Page, Registry, Testing, toCollector, toSchedules } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const range = (from: string, to: string) => ({ from: PlainDate.PlainDate.make(from), to: PlainDate.PlainDate.make(to) })
const entry = (collectorId: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === collectorId))
const borsele = Effect.map(Effect.service(ICalendar), (api) => toCollector(entry("borsele"), api))
const goes = Effect.map(Effect.service(ICalendar), (api) => toCollector(entry("goes"), api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: Arr.map(s.dates, String) }))

/** The SDK over the given site, counting the paths asked. */
const counted = (fake: Testing.FakeSite = Testing.defaultSite) =>
  Effect.gen(function*() {
    const asked = yield* Ref.make<ReadonlyArray<string>>([])
    const client = HttpClient.make((request, url) =>
      Effect.flatMap(Ref.update(asked, (all) => [...all, url.pathname]), () => Testing.respond(fake)(request, url)))
    const register = yield* CoreTesting.makeRegister(fake.register)
    const layer = ICalendar.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Layer.succeed(AddressRegister.AddressRegister, register))
    )
    return { layer, asked: Ref.get(asked), register }
  })

describe("findAddresses", () => {
  it.effect("finds the address the register lists and Borsele's page knows, with the register's street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* borsele).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(ICalendar.layerTest())))

  it.effect("accepts exactly the unit typed: never drops or adds a letter", () =>
    Effect.gen(function*() {
      const c = yield* borsele
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.deepStrictEqual([lettered.id, lettered.houseLetter], ["0000ZZ:2:A:", "A"])
      // 9: not in the register. 2: in the register, but the site doesn't know it (only 2A). 2B, 1A: not in the register.
      for (const input of [{ houseNumber: 9 }, { houseNumber: 2 }, { houseNumber: 2, houseLetter: "B" }, { houseNumber: 1, houseLetter: "A" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }).pipe(Effect.provide(ICalendar.layerTest())))

  it.effect("an address with an addition is never asked of the site: only the register, for whether Borsele leaves out a real address", () =>
    Effect.gen(function*() {
      const { layer, asked, register } = yield* counted()
      const c = yield* borsele.pipe(Effect.provide(layer))
      for (const input of [{ houseNumber: 4, houseLetter: "A", addition: "2" }, { houseNumber: 1, addition: "1" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound")
      }
      assert.deepStrictEqual(yield* asked, [])
      // One register lookup each, by the unlisted check: these test addresses are in another municipality, so "not found".
      assert.strictEqual(yield* register.calls, 2)
    }))

  it.effect("asks the site only about an address the register lists", () =>
    Effect.gen(function*() {
      const { layer, asked } = yield* counted()
      const c = yield* borsele.pipe(Effect.provide(layer))
      yield* Effect.exit(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 9 })))
      assert.deepStrictEqual(yield* asked, [])
      yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.deepStrictEqual(yield* asked, ["/afval/afvalkalender/0000ZZ/1"])
    }))

  it.effect("a register outage is a transient CollectorUnavailable, never 'not found'", () =>
    Effect.gen(function*() {
      const { layer, register } = yield* counted()
      yield* register.setDown(true, "rateLimited")
      const c = yield* borsele.pipe(Effect.provide(layer))
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
      assert.deepStrictEqual([error._tag, error._tag === "CollectorUnavailable" && error.transient], ["CollectorUnavailable", true])
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "rateLimited", "the register's reason passes through")
    }))
})

/**
 * Borsele's calendar does not list every real address (the owner's decision of 18 December 2026): a real address
 * it does not know, the register's exact unit placed in Borsele, is NotListed with Borsele's reason, never "not found".
 */
describe("Borsele: a real address its calendar does not list", () => {
  const inBorsele = (houseNumber: string, houseLetter = "", addition = "", municipality = "0654"): AddressRegister.RegisteredAddress =>
    ({ houseNumber, houseLetter, addition, street: "Teststraat", city: "Testdorp", municipality: Municipality.MunicipalityCode.make(municipality) })
  // 1 is on Borsele's site; 5 and 4A-2 are real Borsele addresses it does not know; 6 is placed in Goes; 9 is in no register.
  const site: Testing.FakeSite = {
    ...Testing.defaultSite,
    register: { "0000ZZ": [inBorsele("1"), inBorsele("5"), inBorsele("4", "A", "2"), inBorsele("6", "", "", "0664")] }
  }

  it.effect("is NotListed with Borsele's reason, which names its own calendar site and sends the resident to the Gemeente Borsele", () =>
    Effect.gen(function*() {
      const { layer } = yield* counted(site)
      const c = yield* borsele.pipe(Effect.provide(layer))
      for (const input of [{ houseNumber: 5 }, { houseNumber: 4, houseLetter: "A", addition: "2" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "NotListed", JSON.stringify(input))
        if (error._tag === "NotListed") {
          assert.strictEqual(error.municipality, "Borsele")
          assert.include(error.reason, "afvalkalender.borsele.nl")
          // Never a hint that the bare number's calendar is this unit's.
          assert.include(error.reason, "is another address's, and may not be this home's")
          assert.notMatch(error.reason, /look .* up/i)
          // The owner's decision of 18 December 2026: the reason sends the resident to the Gemeente Borsele.
          assert.include(error.reason, "Ask the Gemeente Borsele how this address is collected.")
        }
      }
      // A known address is still answered as itself.
      const [known] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.strictEqual(known.id, id("0000ZZ:1::"))
    }))

  it.effect("is still 'not found' where the register lists no such unit, or places it in another municipality", () =>
    Effect.gen(function*() {
      const { layer } = yield* counted(site)
      const c = yield* borsele.pipe(Effect.provide(layer))
      for (const input of [{ houseNumber: 9 }, { houseNumber: 6 }, { houseNumber: 5, houseLetter: "B" }, { houseNumber: 5, addition: "1" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
    }))

  it.effect("a register outage while checking is a transient CollectorUnavailable, never 'not found' or NotListed", () =>
    Effect.gen(function*() {
      const { layer, register } = yield* counted(site)
      yield* register.setDown(true)
      const c = yield* borsele.pipe(Effect.provide(layer))
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 5, addition: "1" })))
      assert.deepStrictEqual([error._tag, error._tag === "CollectorUnavailable" && error.transient], ["CollectorUnavailable", true])
    }))

  it.effect("Goes is unchanged: an address it does not know is 'not found'", () =>
    Effect.gen(function*() {
      const goesSite: Testing.FakeSite = { ...site, register: { "0000ZZ": [inBorsele("5", "", "", "0664")] } }
      const { layer } = yield* counted(goesSite)
      const c = yield* goes.pipe(Effect.provide(layer))
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 5 })))
      assert.strictEqual(error._tag, "AddressNotFound")
    }))

  it("the coverage names Borsele as listing some addresses only, with that reason", () => {
    const [first] = entry("borsele").unlisted
    assert.strictEqual(first?.municipality.code, "0654")
    assert.include(first?.reason ?? "", "afvalkalender.borsele.nl")
    assert.deepStrictEqual([entry("goes").unlisted, entry("edamvolendam").unlisted], [[], []])
  })
})

describe("schedules", () => {
  it.effect("lists 2026's rest and 2027 for a home with both, each type once, put-out rule attached", () =>
    Effect.gen(function*() {
      const schedules = yield* (yield* borsele).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-14", "2027-01-31") })
      const year = (y: number) => Testing.yearOf(y)
      const want = (summary: string) =>
        Arr.sort(
          Arr.map(Arr.filter([...year(2026), ...year(2027)], (e) => e.summary === summary && e.date >= "2026-12-14" && e.date <= "2027-01-31"), (e) => e.date),
          Order.String
        )
      assert.deepStrictEqual(flat(schedules), [
        { type: "GREEN", dates: want("Groene container") },
        { type: "GREY", dates: want("Grijze container") },
        { type: "PAPER", dates: want("Papierinzameling") }
      ])
      for (const s of schedules) {
        assert.deepStrictEqual(s.putOut, { from: "SameDay", instruction: "Zet uw container altijd uiterlijk om 07.30 uur buiten!" })
      }
    }).pipe(Effect.provide(ICalendar.layerTest())))

  it.effect("a new home with only next year published: next year's days, and no file asked for this year", () =>
    Effect.gen(function*() {
      const { layer, asked } = yield* counted()
      const c = yield* borsele.pipe(Effect.provide(layer))
      const schedules = yield* c.schedules({ addressId: id("0000ZZ:3::"), ...range("2026-12-14", "2027-12-31") })
      assert.isTrue(Arr.every(schedules, (s) => Arr.every(s.dates, (d) => d >= "2027-01-01")))
      assert.isAbove(schedules.length, 0)
      assert.deepStrictEqual(yield* asked, ["/afval/afvalkalender/0000ZZ/3", "/afval/afvalkalender/2027/0000ZZ-3.ics"])
    }))

  it.effect("stops where the published years stop: nothing after the last year the page links", () =>
    Effect.gen(function*() {
      const schedules = yield* (yield* borsele).schedules({ addressId: id("0000ZZ:1::"), ...range("2027-12-01", "2028-12-31") })
      const last = Arr.reduce(Arr.flatMap(schedules, (s) => s.dates), "", (a, b) => (b > a ? b : a))
      assert.isTrue(last >= "2027-12-01" && last <= "2027-12-31", last)
    }).pipe(Effect.provide(ICalendar.layerTest())))

  it.effect("a range before anything published is no days, and asks for no file", () =>
    Effect.gen(function*() {
      const { layer, asked } = yield* counted()
      const c = yield* borsele.pipe(Effect.provide(layer))
      assert.deepStrictEqual(yield* c.schedules({ addressId: id("0000ZZ:1::"), ...range("2025-01-01", "2025-12-31") }), [])
      assert.deepStrictEqual(yield* asked, ["/afval/afvalkalender/0000ZZ/1"])
    }))

  it.effect("drops cancelled events and counts a day listed twice once", () =>
    Effect.gen(function*() {
      const body = [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270111", "SUMMARY:Grijze container", "END:VEVENT",
        "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270111", "SUMMARY:grijze container ", "END:VEVENT",
        "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270118", "SUMMARY:Groene container", "STATUS:CANCELLED", "END:VEVENT",
        "END:VCALENDAR"
      ].join("\r\n")
      const client = HttpClient.make((request, url) =>
        url.pathname.endsWith(".ics")
          ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body)))
          : Testing.respond({ ...Testing.defaultSite, homes: { "0000ZZ/1": { "2027": [] } } })(request, url))
      const layer = ICalendar.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)), Layer.provide(Testing.fakeRegister()))
      const schedules = yield* Effect.flatMap(borsele, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...range("2027-01-01", "2027-12-31") })).pipe(
        Effect.provide(layer)
      )
      assert.deepStrictEqual(flat(schedules), [{ type: "GREY", dates: ["2027-01-11"] }])
    }))
})

describe("Goes", () => {
  it.effect("finds a unit with a letter and an addition at the page Goes's own form gives it (4A2), and never answers it with another unit", () =>
    Effect.gen(function*() {
      const { layer, asked } = yield* counted()
      const c = yield* goes.pipe(Effect.provide(layer))
      const [unit] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      assert.deepStrictEqual([unit.id, unit.houseLetter, unit.addition], ["0000ZZ:4:A:2", "A", "2"])
      assert.deepStrictEqual(yield* asked, ["/0000ZZ-4A2.html"])
      // 4: in the register, unknown to Goes (its redirect to errorGarbageAddress). 4A: not in the register. 2A: unknown to Goes.
      for (const input of [{ houseNumber: 4 }, { houseNumber: 4, houseLetter: "A" }, { houseNumber: 2, houseLetter: "A" }]) {
        const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
        assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
      }
      // Only the unit itself was ever asked for: 4A2, then 4 and 2A on their own behalf; 4A is not in the register.
      assert.deepStrictEqual(yield* asked, ["/0000ZZ-4A2.html", "/0000ZZ-4.html", "/0000ZZ-2A.html"])
    }))

  it.effect("reads a lettered unit with an addition from its form's page (4A2), never from the hyphen page Goes also answers (4A-2)", () =>
    Effect.gen(function*() {
      // Live Goes answers both spellings (19 December 2026); its form sends residents to 4A2. Here the hyphen page
      // has other days (2027 only), so reading it would show another calendar.
      const site = { ...Testing.defaultSite, goes: { ...Testing.defaultSite.goes, "0000ZZ/4A-2": { "2027": Testing.goesYearOf(2027) } } }
      const { layer, asked } = yield* counted(site)
      const c = yield* goes.pipe(Effect.provide(layer))
      const [unit] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }))
      const days = yield* c.schedules({ addressId: unit.id, ...range("2026-12-01", "2026-12-31") })
      assert.isAbove(days.length, 0, "the form's page has 2026 days; the hyphen page has none")
      assert.notInclude([...(yield* asked)], "/0000ZZ-4A-2.html")
      assert.isTrue((yield* asked).every((path) => !path.includes("4A-2")))
    }))

  it.effect("a unit Goes does not know is not found, never answered with its bare number's days, and the bare number is not asked", () =>
    Effect.gen(function*() {
      // Goes knows 1 but not 1-1 (here: the register lists 4A-2; Goes knows 1 and 4, not 4A-2).
      const site = { ...Testing.defaultSite, goes: { "0000ZZ/4": Testing.defaultSite.goes["0000ZZ/1"] ?? {} } }
      const { layer, asked } = yield* counted(site)
      const c = yield* goes.pipe(Effect.provide(layer))
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" })))
      assert.strictEqual(error._tag, "AddressNotFound")
      assert.deepStrictEqual(yield* asked, ["/0000ZZ-4A2.html"])
    }))

  it.effect("a page that links another unit's files, not this unit's, is never this unit's calendar", () =>
    Effect.gen(function*() {
      // Goes's page for 4A2 that links only 4's files.
      const client = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(Testing.goesPage("0000ZZ", "4", ["2026", "2027"]), { status: 200 }))))
      const register = yield* CoreTesting.makeRegister(Testing.defaultSite.register)
      const layer = ICalendar.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(Layer.succeed(AddressRegister.AddressRegister, register))
      )
      const c = yield* goes.pipe(Effect.provide(layer))
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" })))
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }))

  describe("an addition that starts with a letter, and units the site spells alike (21 December 2026)", () => {
    const unit = (houseNumber: string, houseLetter: string, addition: string): AddressRegister.RegisteredAddress => ({
      houseNumber, houseLetter, addition, street: "Teststraat", city: "Testdorp", municipality: Municipality.MunicipalityCode.make("0664")
    })
    // 7 with addition B1 (Goes's form sends it to 7B1); 8 with C3 and 8C with 3 (both spelled 8C3); 9 with D and 9D (both 9D).
    const register = { "0000ZZ": [...CoreTesting.testAddresses, unit("7", "", "B1"), unit("8", "", "C3"), unit("8", "C", "3"), unit("9", "", "D"), unit("9", "D", "")] }
    const year = { "2026": Testing.goesYearOf(2026), "2027": Testing.goesYearOf(2027) }
    const site: Testing.FakeSite = {
      ...Testing.defaultSite,
      // Live Goes answers both spellings of such a unit; here the hyphen page has other days (2027 only).
      goes: { ...Testing.defaultSite.goes, "0000ZZ/7B1": year, "0000ZZ/7-B1": { "2027": Testing.goesYearOf(2027) }, "0000ZZ/8C3": year, "0000ZZ/9D": year },
      register
    }

    it.effect("reads it from the page Goes's own form gives it (7B1), never from the hyphen page Goes also answers (7-B1)", () =>
      Effect.gen(function*() {
        const { layer, asked } = yield* counted(site)
        const c = yield* goes.pipe(Effect.provide(layer))
        const [found] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 7, addition: "B1" }))
        assert.deepStrictEqual([found.id, found.houseLetter, found.addition], ["0000ZZ:7::B1", null, "B1"])
        const days = yield* c.schedules({ addressId: found.id, ...range("2026-12-01", "2026-12-31") })
        assert.isAbove(days.length, 0, "the form's page has 2026 days; the hyphen page has none")
        assert.isTrue((yield* asked).every((path) => !path.includes("7-B1")))
      }))

    it.effect("two units the site spells alike are both not found, and their shared page is never asked", () =>
      Effect.gen(function*() {
        const { layer, asked } = yield* counted(site)
        const c = yield* goes.pipe(Effect.provide(layer))
        for (const input of [{ houseNumber: 8, addition: "C3" }, { houseNumber: 8, houseLetter: "C", addition: "3" }, { houseNumber: 9, addition: "D" }, { houseNumber: 9, houseLetter: "D" }]) {
          const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", ...input })))
          assert.strictEqual(error._tag, "AddressNotFound", JSON.stringify(input))
        }
        assert.deepStrictEqual(yield* asked, [])
      }))

    it.effect("Borsele, which never takes an addition, still finds a lettered home beside a unit with that letter as its addition", () =>
      Effect.gen(function*() {
        const beside = { ...Testing.defaultSite, register: { "0000ZZ": [...CoreTesting.testAddresses, unit("2", "", "A")] } }
        const { layer } = yield* counted(beside)
        const c = yield* borsele.pipe(Effect.provide(layer))
        const [found] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))
        assert.strictEqual(found.id, "0000ZZ:2:A:")
      }))
  })

  describe("an empty calendar (the owner's decision of 20 December 2026 for units with a letter and an addition)", () => {
    const empty = { "2026": [], "2027": [] }
    // The register also lists 5-1, a unit with an addition only (2A, with a letter only, is in the default one).
    const fiveOne: AddressRegister.RegisteredAddress = {
      houseNumber: "5", houseLetter: "", addition: "1", street: "Teststraat", city: "Testdorp", municipality: Municipality.MunicipalityCode.make("0664")
    }
    const site = (homes: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<Testing.FakeEntry>>>>>, noDatesList: ReadonlyArray<string>) =>
      ({ ...Testing.defaultSite, goes: homes, noDatesList, register: { "0000ZZ": [...CoreTesting.testAddresses, fiveOne] } })
    const schedulesOf = (s: Testing.FakeSite, input: Address.AddressInput) =>
      Effect.gen(function*() {
        const { layer } = yield* counted(s)
        const c = yield* goes.pipe(Effect.provide(layer))
        const [unit] = yield* c.findAddresses(yield* query(input))
        return yield* Effect.result(c.schedules({ addressId: unit.id, ...range("2026-12-01", "2027-12-31") }))
      })
    const lettered = { postCode: "0000ZZ", houseNumber: 4, houseLetter: "A", addition: "2" }

    it.effect("a unit with a letter and an addition is one collection Kliko cannot date, naming Goes's calendar, never 'no pickups'", () =>
      Effect.gen(function*() {
        const result = yield* schedulesOf(site({ "0000ZZ/4A2": empty }, ["0000ZZ/4A2"]), lettered)
        assert.isTrue(Result.isSuccess(result))
        if (!Result.isSuccess(result)) return
        assert.strictEqual(result.success.length, 1)
        const [only] = result.success
        assert.strictEqual(only?.unresolved, "no_days_published")
        assert.deepStrictEqual(only?.dates, [])
        assert.include(PickupType.key(only!.type), "afvalkalender.goes.nl")
      }))

    it.effect("a plain home is still 'no kerbside pickups'", () =>
      Effect.gen(function*() {
        const result = yield* schedulesOf(site({ "0000ZZ/1": empty }, ["0000ZZ/1"]), { postCode: "0000ZZ", houseNumber: 1 })
        assert.isTrue(Result.isSuccess(result) && result.success.length === 0)
      }))

    it.effect("a unit with an addition only, or a letter only, is still 'no kerbside pickups'", () =>
      Effect.gen(function*() {
        const additionOnly = yield* schedulesOf(site({ "0000ZZ/5-1": empty }, ["0000ZZ/5-1"]), { postCode: "0000ZZ", houseNumber: 5, addition: "1" })
        assert.isTrue(Result.isSuccess(additionOnly) && additionOnly.success.length === 0, "5-1")
        const letterOnly = yield* schedulesOf(site({ "0000ZZ/2A": empty }, ["0000ZZ/2A"]), { postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" })
        assert.isTrue(Result.isSuccess(letterOnly) && letterOnly.success.length === 0, "2A")
      }))

    it.effect("a unit with a letter and an addition with one empty year and days in the other shows those days, never no_days_published", () =>
      Effect.gen(function*() {
        const result = yield* schedulesOf(site({ "0000ZZ/4A2": { "2026": [], "2027": Testing.goesYearOf(2027) } }, ["0000ZZ/4A2"]), lettered)
        assert.isTrue(Result.isSuccess(result))
        if (!Result.isSuccess(result)) return
        assert.isTrue(result.success.length > 0)
        assert.isTrue(result.success.every((schedule) => schedule.unresolved === undefined && schedule.dates.length > 0))
      }))

    it.effect("a unit with a letter and an addition whose page lists collections beside an empty file is still unavailable", () =>
      Effect.gen(function*() {
        const result = yield* schedulesOf(site({ "0000ZZ/4A2": empty }, []), lettered)
        assert.isTrue(Result.isFailure(result) && result.failure._tag === "CollectorUnavailable")
      }))
  })

  describe("a day of another year in a file (kept only when that year's own file lists it too, or the page says a collection moved there)", () => {
    const extra = (date: string) => ({ date, summary: "Papierinzameling" })
    const withYears = (years: Readonly<Record<string, ReadonlyArray<Testing.FakeEntry>>>) => ({ ...Testing.defaultSite, goes: { "0000ZZ/1": years } })

    it.effect("confirmed by the next year's linked file: shown once, from its own year's file", () =>
      Effect.gen(function*() {
        // 2027-01-05 is a paper day in Goes-style 2027 (the first Tuesday after the first Monday).
        const { layer, asked } = yield* counted(withYears({ "2026": [...Testing.goesYearOf(2026), extra("2027-01-05")], "2027": Testing.goesYearOf(2027) }))
        const c = yield* goes.pipe(Effect.provide(layer))
        const across = yield* c.schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-28", "2027-01-10") })
        assert.deepStrictEqual(flat(across).find((s) => s.type === "PAPER")?.dates, ["2027-01-05"])
        // Asked for December 2026 alone, the 2027 file is read to confirm the day, which is not shown.
        const december = yield* c.schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2026-12-31") })
        assert.isFalse(flat(december).some((s) => s.dates.some((d) => d.startsWith("2027"))))
        assert.isTrue((yield* asked).includes("/2027/0000ZZ-1.ics"))
      }))

    // Goes, December 2026: 1 January's collection moved to 30 December, and only the 2027 file lists that day.
    // Goes pads a one-digit day with a second space.
    const MOVED = ["Grijze container", "Vrijdag  1 januari", "Woensdag 30 december"] as const
    const newYear = (moved: ReadonlyArray<readonly [string, string, string]>, day = "2026-12-30") => ({
      ...withYears({ "2026": Testing.goesYearOf(2026), "2027": [{ date: day, summary: "Grijze container" }, ...Testing.goesYearOf(2027)] }),
      moved: { "0000ZZ/1": moved }
    })
    const grey = (site: Testing.FakeSite, from: string, to: string) =>
      Effect.gen(function*() {
        const { layer } = yield* counted(site)
        const c = yield* goes.pipe(Effect.provide(layer))
        const schedules = yield* c.schedules({ addressId: id("0000ZZ:1::"), ...range(from, to) })
        return flat(schedules).find((s) => s.type === "GREY")?.dates ?? []
      })

    it.effect("moved there from the file's own year, as the page says: shown, also when only December is asked for", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual(yield* grey(newYear([MOVED]), "2026-12-29", "2027-01-05"), ["2026-12-30", "2027-01-04"])
        assert.deepStrictEqual(yield* grey(newYear([MOVED]), "2026-12-29", "2026-12-31"), ["2026-12-30"])
      }))

    it.effect("shown on the day itself, which the page still lists", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 30, 12))
        assert.deepStrictEqual(yield* grey(newYear([MOVED]), "2026-12-30", "2027-01-05"), ["2026-12-30", "2027-01-04"])
        // Were it not listed, today's collection would be an error, never silently gone.
        assert.strictEqual((yield* Effect.flip(grey(newYear([]), "2026-12-30", "2027-01-05")))._tag, "CollectorUnavailable")
      }))

    it.effect("left out once past, when the page no longer lists it: the rest of the calendar stays", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2027, 0, 4, 12))
        assert.deepStrictEqual(yield* grey(newYear([]), "2026-12-29", "2027-01-05"), ["2027-01-04"])
        // Only the week beside the file's year: an older day is another year's file, not a moved collection.
        assert.strictEqual((yield* Effect.flip(grey(newYear([], "2026-12-09"), "2026-12-01", "2027-01-05")))._tag, "CollectorUnavailable")
      }))

    it.effect("a cancelled day the old year's file still holds is never shown once past", () =>
      Effect.gen(function*() {
        const both = {
          ...newYear([]),
          goes: { "0000ZZ/1": {
            "2026": [...Testing.goesYearOf(2026), { date: "2027-01-01", summary: "Grijze container" }],
            "2027": [{ date: "2026-12-30", summary: "Grijze container" }, ...Testing.goesYearOf(2027)]
          } }
        }
        yield* TestClock.setTime(Date.UTC(2026, 11, 31, 12))
        assert.strictEqual((yield* Effect.flip(grey(both, "2026-12-29", "2027-01-05")))._tag, "CollectorUnavailable")
        yield* TestClock.setTime(Date.UTC(2027, 0, 4, 12))
        assert.deepStrictEqual(yield* grey(both, "2026-12-29", "2027-01-05"), ["2027-01-04"])
      }))

    it.effect("a file that still lists the day the page cancels is an error, never both days", () =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 23, 12))
        const still = (summary: string) => {
          const base = newYear([MOVED])
          return { ...base, goes: { "0000ZZ/1": { ...base.goes["0000ZZ/1"], "2027": [...(base.goes["0000ZZ/1"]["2027"] ?? []), { date: "2027-01-01", summary }] } } }
        }
        assert.strictEqual((yield* Effect.flip(grey(still("Grijze container"), "2026-12-29", "2027-01-05")))._tag, "CollectorUnavailable")
        // Another stream's collection that day is not the one that moved.
        assert.deepStrictEqual(yield* grey(still("Papierinzameling"), "2026-12-29", "2027-01-05"), ["2026-12-30", "2027-01-04"])
      }))

    it("reads a move only within one line, and any page in one pass", () => {
      const list = (lines: string) => `<h3 class="t">Grijze container</h3><ul class="garbage-dates-list">${lines}</ul>`
      const cancelled = "<li><del>Vrijdag  1 januari</del> Vervalt</li>"
      const moved = "<li><del>Maandag  4 januari</del> <ins>Woensdag 30 december</ins></li>"
      // A line without a new day never borrows the next line's.
      assert.deepStrictEqual(Page.movedCollections(list(cancelled + moved)).map(({ from }) => from.day), [4])
      // Each took seconds or minutes when every match searched the rest of the page again.
      const started = performance.now()
      for (const page of ["<h3".repeat(170_000), list("<li><del>a</del>".repeat(32_000)), list("<li><del>".repeat(56_000))]) {
        assert.deepStrictEqual(Page.movedCollections(page), [])
      }
      assert.isBelow(performance.now() - started, 2_000)
    })

    it.effect("reads the other year's file only when the page says a collection moved into the range", () =>
      Effect.gen(function*() {
        const files = (moved: ReadonlyArray<readonly [string, string, string]>, from: string, to: string) =>
          Effect.gen(function*() {
            const { layer, asked } = yield* counted(newYear(moved))
            yield* Effect.flatMap(goes, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...range(from, to) })).pipe(Effect.provide(layer))
            return (yield* asked).filter((path) => path.endsWith(".ics"))
          })
        assert.deepStrictEqual(yield* files([], "2026-12-01", "2026-12-31"), ["/2026/0000ZZ-1.ics"])
        assert.deepStrictEqual(yield* files([MOVED], "2026-12-01", "2026-12-26"), ["/2026/0000ZZ-1.ics"])
        assert.deepStrictEqual(yield* files([MOVED], "2026-12-01", "2026-12-30"), ["/2026/0000ZZ-1.ics", "/2027/0000ZZ-1.ics"])
      }))

    it.effect.each([
      ["the page says nothing moved", []],
      ["another stream moved there", [["Groene container", "Vrijdag 1 januari", "Woensdag 30 december"]]],
      ["it moved to another day", [["Grijze container", "Vrijdag 1 januari", "Donderdag 31 december"]]],
      ["the weekday is another year's", [["Grijze container", "Vrijdag 1 januari", "Donderdag 30 december"]]],
      ["the struck-out day is not in the file's year", [["Grijze container", "Donderdag 1 januari", "Woensdag 30 december"]]],
      ["the struck-out day is more than a week away", [["Grijze container", "Vrijdag 8 januari", "Woensdag 30 december"]]]
    ] as ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string, string]>]>)("not confirmed when %s: an error, never a calendar", ([, moved]) =>
      Effect.gen(function*() {
        yield* TestClock.setTime(Date.UTC(2026, 11, 23, 12))
        assert.strictEqual((yield* Effect.flip(grey(newYear(moved), "2026-12-29", "2027-01-05")))._tag, "CollectorUnavailable")
      }))

    it.effect.each([
      ["not listed in its own year's file", { "2026": [...Testing.goesYearOf(2026), extra("2027-01-06")], "2027": Testing.goesYearOf(2027) }],
      ["its own year's file is not linked", { "2026": [...Testing.goesYearOf(2026), extra("2027-01-05")] }],
      ["listed there under another stream", { "2026": [...Testing.goesYearOf(2026), { date: "2027-01-05", summary: "Grijze container" }], "2027": Testing.goesYearOf(2027) }]
    ] as const)("%s: an error, never a calendar", ([, years]) =>
      Effect.gen(function*() {
        const { layer } = yield* counted(withYears(years))
        const c = yield* goes.pipe(Effect.provide(layer))
        const error = yield* Effect.flip(c.schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2026-12-31") }))
        assert.strictEqual(error._tag, "CollectorUnavailable")
      }))
  })

  it.effect("an empty file is no kerbside pickups only where Goes's page lists no next collections either; otherwise an error", () =>
    Effect.gen(function*() {
      const empty = { "0000ZZ/1": { "2026": [], "2027": [] } }
      const pass = yield* counted({ ...Testing.defaultSite, goes: empty, noDatesList: ["0000ZZ/1"] })
      const withPass = yield* Effect.flatMap(goes, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2027-12-31") })).pipe(Effect.provide(pass.layer))
      assert.deepStrictEqual(withPass, [])
      const none = yield* counted({ ...Testing.defaultSite, goes: empty })
      const error = yield* Effect.flip(Effect.flatMap(goes, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-01", "2027-12-31") })).pipe(Effect.provide(none.layer)))
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }))

  it.effect("lists the Christmas tree as its own collection, and puts the containers out from 22.00 the evening before", () =>
    Effect.gen(function*() {
      const c = yield* goes
      const schedules = yield* c.schedules({ addressId: id("0000ZZ:4:A:2"), ...range("2027-01-01", "2027-01-31") })
      assert.deepStrictEqual(flat(schedules), [
        { type: "GREEN", dates: ["2027-01-11", "2027-01-25"] },
        { type: "GREY", dates: ["2027-01-04", "2027-01-18"] },
        { type: "PAPER", dates: ["2027-01-05"] },
        { type: "TREE", dates: ["2027-01-25"] }
      ])
      const green = schedules[0]
      assert.deepStrictEqual([green?.putOut?.from, green?.putOut?.earliest], ["EveningBefore", "22:00"])
      assert.isUndefined(schedules[3]?.putOut)
    }).pipe(Effect.provide(ICalendar.layerTest())))

  it.effect.each([
    "/maintenance",
    "/onderhoud?errorGarbageAddress=true",
    "/?next=/&errorGarbageAddress=false",
    "https://elsewhere.example/?errorGarbageAddress=true"
  ])("a Goes page that redirects to %s is an error, never 'not found'", (location) =>
    Effect.gen(function*() {
      const client = HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 302, headers: { location } }))))
      const register = yield* CoreTesting.makeRegister(Testing.defaultSite.register)
      const layer = ICalendar.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(Layer.succeed(AddressRegister.AddressRegister, register))
      )
      const c = yield* goes.pipe(Effect.provide(layer))
      const error = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
      assert.strictEqual(error._tag, "CollectorUnavailable")
    }))
})

describe("toSchedules", () => {
  it("maps Borsele's names whatever their case, and shows an unknown name as 'check with your collector', without a put-out rule", () => {
    const schedules = toSchedules(entry("borsele"), [
      { date: PlainDate.PlainDate.make("2027-01-04"), summary: "Grijze container" },
      { date: PlainDate.PlainDate.make("2027-01-11"), summary: "Groene Container" },
      { date: PlainDate.PlainDate.make("2027-01-12"), summary: "PAPIERINZAMELING" },
      { date: PlainDate.PlainDate.make("2027-01-09"), summary: "Kerstboom" }
    ])
    assert.deepStrictEqual(
      Arr.map(schedules, (s) => [PickupType.key(s.type), PickupType.isUnverified(s.type), s.putOut?.from ?? null]),
      [["GREEN", false, "SameDay"], ["GREY", false, "SameDay"], ["Kerstboom", true, null], ["PAPER", false, "SameDay"]]
    )
  })
})

describe("collectors", () => {
  it.effect("one per entry: Borsele serves 0654, Goes 0664; Edam-Volendam is left out with a reason and refuses if asked", () =>
    Effect.gen(function*() {
      const all = yield* collectors
      assert.deepStrictEqual(
        Arr.map(all, (c) => [c.id, Arr.map(c.coverage.served, (m) => m.code), Arr.map(c.coverage.excluded, (x) => x.municipality.code)]),
        [["borsele", ["0654"], []], ["goes", ["0664"], []], ["edamvolendam", [], ["0385"]]]
      )
      const edam = Option.getOrThrow(Arr.findFirst(all, (c) => c.id === "edamvolendam"))
      const error = yield* Effect.flip(edam.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 })))
      assert.deepStrictEqual([error._tag, error._tag === "CollectorUnavailable" && error.transient], ["CollectorUnavailable", false])
    }).pipe(Effect.provide(ICalendar.layerTest())))

  it.effect("every answer credits the Gemeente Borsele", () =>
    Effect.gen(function*() {
      assert.include((yield* borsele).attribution ?? "", "Gemeente Borsele")
    }).pipe(Effect.provide(ICalendar.layerTest())))
})
