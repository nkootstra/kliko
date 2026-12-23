/**
 * The SDK and its collector over the in-memory Omrin site: what a person sees
 * for an address, with letters and additions, across the turn of the year, up
 * to the last published day, and how the type rules shape the answer.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectors, Omrin, Registry, Testing, toCollector } from "../src/index.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const d = (s: string) => PlainDate.PlainDate.make(s)
const range = (from: string, to: string) => ({ from: d(from), to: d(to) })
/** The registry, serving the test municipality that `0000ZZ` lies in. */
const testEntry: Registry.Registry = { ...Registry.registry, served: [CoreTesting.testMunicipality], excluded: [] }
const collector = Effect.map(Effect.service(Omrin), (api) => toCollector(testEntry, api))
const flat = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>) =>
  Arr.map(schedules, (s) => ({ type: PickupType.key(s.type), dates: [...s.dates] }))

describe("findAddresses", () => {
  it.effect("finds the address Omrin knows, as typed, with Omrin's street and town", () =>
    Effect.gen(function*() {
      const [address] = yield* (yield* collector).findAddresses(yield* query({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(address, {
        id: id("0000ZZ:1::"),
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("finds exactly the letter and addition typed, and never drops them to find a calendar", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [lettered] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "a" }))
      assert.strictEqual(lettered.id, "0000ZZ:2:A:")
      const [both] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "1" }))
      assert.deepStrictEqual([both.id, both.houseLetter, both.addition], ["0000ZZ:2:A:1", "A", "1"])
      const [added] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3, addition: "2" }))
      assert.strictEqual(added.id, "0000ZZ:3::2")
      // The bare number 2, another letter, a made-up addition, the addition without its number: unknown.
      const unknown = [
        { houseNumber: 2 },
        { houseNumber: 2, houseLetter: "B" },
        { houseNumber: 2, houseLetter: "A", addition: "9" },
        { houseNumber: 1, addition: "2" },
        { houseNumber: 3 },
        { houseNumber: 7 }
      ]
      const errors = yield* Effect.forEach(unknown, (input) =>
        Effect.flatMap(query({ postCode: "0000ZZ", ...input }), (q) => Effect.flip(c.findAddresses(q))))
      assert.deepStrictEqual(Arr.map(errors, (e) => e._tag), Arr.map(unknown, () => "AddressNotFound"))
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("an address the lookup knows but Omrin's calendar answers with its unknown-address page is not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const missing = yield* Effect.flip(c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 9 })))
      assert.strictEqual(missing._tag, "AddressNotFound")
      // Found before, asked again: the calendar can't be read, never "no pickups".
      const later = yield* Effect.flip(c.schedules({ addressId: id("0000ZZ:9::"), ...range("2026-12-28", "2027-01-20") }))
      assert.strictEqual(later._tag, "CollectorUnavailable")
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("a known address whose years list streams but no day is found, and its days are not published, never not found", () =>
    Effect.gen(function*() {
      const c = yield* collector
      const [address] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 8 }))
      assert.strictEqual(address.id, "0000ZZ:8::")
      assert.deepStrictEqual(yield* c.schedules({ addressId: address.id, ...range("2026-12-28", "2027-01-20") }), [])
    }).pipe(Effect.provide(Omrin.layerTest())))
})

describe("schedules", () => {
  it.effect("shows Omrin's days per type in a fixed order, a moved day included", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2026-12-28", "2027-01-20") })
      assert.deepStrictEqual(flat(got), [
        { type: "GREEN", dates: ["2026-12-28", "2027-01-11"] },
        { type: "GREY_PACKAGES", dates: ["2027-01-04", "2027-01-18"] },
        { type: "PAPER", dates: ["2027-01-19"] }
      ])
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("shows the truck for chemical waste as a drop-off and bulky waste as check with your collector", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2027-01-01", "2027-12-31") })
      const types = Arr.map(got, (s) => s.type)
      assert.isTrue(Arr.some(types, (t) => PickupType.key(t) === "MOBILE_DROP_OFF"))
      const bulky = Option.getOrThrow(Arr.findFirst(types, PickupType.PickupType.guards.Unknown))
      assert.strictEqual(PickupType.key(bulky), "Grofvuil aanmelden")
      // A stream without days ("Textiel") is not shown at all.
      assert.isFalse(Arr.some(types, (t) => PickupType.key(t) === "Textiel"))
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("quotes Omrin's put-out sentence for a bin at the door, on the day, and nothing for a drop-off or a booking", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:1::"), ...range("2027-01-01", "2027-12-31") })
      const putOut = (key: string) => Arr.findFirst(got, (s) => PickupType.key(s.type) === key).pipe(Option.flatMap((s) => Option.fromNullishOr(s.putOut)), Option.getOrUndefined)
      assert.deepStrictEqual(putOut("GREY_PACKAGES"), { from: "SameDay", instruction: "Zet de Sortibak op de aangegeven datum voor 7.00 uur aan de weg." })
      // Only the sentence that says when: "Het legen van de Biobak is gratis." is not quoted.
      assert.deepStrictEqual(putOut("GREEN"), { from: "SameDay", instruction: "Zet je Biobak op de aangegeven datum voor 7.00 uur aan de weg." })
      assert.isUndefined(putOut("MOBILE_DROP_OFF"))
      assert.isUndefined(putOut("Grofvuil aanmelden"))
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("reads the grey container at the door, both GFT rounds' sentences, and a dated stream at a shared container as check with your collector", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:6::"), ...range("2027-07-01", "2027-08-31") })
      const by = (key: string) => Arr.findFirst(got, (s) => PickupType.key(s.type) === key).pipe(Option.getOrUndefined)
      assert.strictEqual(by("GREY")?.putOut?.instruction, "Zet de grijze container op de aangegeven datum voor 7.00 uur aan de weg.")
      assert.strictEqual(
        by("GREEN")?.putOut?.instruction,
        "Zet je Biobak op de aangegeven datum voor 7.00 uur aan de weg. Zet de Biobak op de aangegeven datum voor 7.00 uur aan de weg."
      )
      assert.include(Arr.map(by("GREEN")?.dates ?? [], String), "2027-07-07")
      // Paper here goes to a shared container: never a bin to put out, and no put-out rule.
      assert.isUndefined(by("PAPER"))
      const paper = by("Oud papier en karton")
      assert.isTrue(paper !== undefined && PickupType.PickupType.guards.Unknown(paper.type) && paper.putOut === undefined)
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("gives no put-out rule to a type when one of its streams states none", () =>
    Effect.gen(function*() {
      const homes: Testing.FakeOmrin = [{
        postCode: "0000ZZ",
        houseNumber: 2,
        houseLetter: "A",
        street: "Teststraat",
        city: "TESTDORP",
        years: { "2027": { "Biobak": ["2027-01-05"], "GFT afval": ["2027-01-12"] } }
      }]
      const c = toCollector(testEntry, yield* Effect.provide(Effect.service(Omrin), Omrin.layerTest(homes)))
      const [green] = yield* c.schedules({ addressId: id("0000ZZ:2:A:"), ...range("2027-01-01", "2027-01-31") })
      assert.deepStrictEqual([...(green?.dates ?? [])], ["2027-01-05", "2027-01-12"])
      assert.isUndefined(green?.putOut)
    }))

  it.effect("a flat whose chemical waste must be booked shows it as check with your collector, never a drop-off", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:5::"), ...range("2027-01-01", "2027-12-31") })
      assert.deepStrictEqual(Arr.map(got, (s) => PickupType.key(s.type)), ["Chemisch afval"])
    }).pipe(Effect.provide(Omrin.layerTest())))

  it.effect("gives each unit its own calendar, the unit asked for and no other", () =>
    Effect.gen(function*() {
      const homes: Testing.FakeOmrin = [
        { postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", street: "Teststraat", city: "TESTDORP", years: { "2027": { "Biobak": ["2027-01-05"] } } },
        { postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "1", street: "Teststraat", city: "TESTDORP", years: { "2027": { "Biobak": ["2027-01-06"] } } }
      ]
      const c = toCollector(testEntry, yield* Effect.provide(Effect.service(Omrin), Omrin.layerTest(homes)))
      const letter = yield* c.schedules({ addressId: id("0000ZZ:2:A:"), ...range("2027-01-01", "2027-01-31") })
      const unit = yield* c.schedules({ addressId: id("0000ZZ:2:A:1"), ...range("2027-01-01", "2027-01-31") })
      assert.deepStrictEqual(flat(letter), [{ type: "GREEN", dates: ["2027-01-05"] }])
      assert.deepStrictEqual(flat(unit), [{ type: "GREEN", dates: ["2027-01-06"] }])
    }))

  it.effect("never shows a year Omrin lists without a single day for the home", () =>
    Effect.gen(function*() {
      const got = yield* (yield* collector).schedules({ addressId: id("0000ZZ:4::"), ...range("2026-12-01", "2027-12-31") })
      assert.deepStrictEqual(flat(got), [{ type: "GREY_PACKAGES", dates: ["2026-12-07", "2026-12-21"] }])
    }).pipe(Effect.provide(Omrin.layerTest())))

  describe("Ermelo's paper, left out of Omrin's 2027 calendar for some homes", () => {
    const text = "Oud papier en karton (Ermelo): geen ophaaldagen voor 2027 in de kalender van Omrin"
    const paper2026 = { "Oud papier en karton": ["2026-11-09", "2026-12-07"], "Grofvuil": ["2026-12-09"] }
    const ask = (years: Testing.FakeHome["years"], at = range("2026-10-22", "2027-12-24"), extra: Partial<Testing.FakeHome> = {}) =>
      Effect.gen(function*() {
        const home = { postCode: "0000ZZ", houseNumber: 1, street: "Teststraat", city: "ERMELO", years, ...extra }
        const c = toCollector(testEntry, yield* Effect.provide(Effect.service(Omrin), Omrin.layerTest([home])))
        return yield* c.schedules({ addressId: id("0000ZZ:1::"), ...at })
      })
    const said = (got: Effect.Success<ReturnType<typeof ask>>) =>
      Arr.map(Arr.filter(got, (s) => s.unresolved !== undefined), (s) => [PickupType.key(s.type), s.unresolved, s.dates.length])

    it.effect("says so beside the days Omrin does list", () =>
      Effect.gen(function*() {
        const got = yield* ask({ "2026": paper2026, "2027": { "Grofvuil": ["2027-01-06"] } })
        assert.deepStrictEqual(said(got), [[text, "no_days_published", 0]])
        assert.deepStrictEqual(flat(Arr.filter(got, (s) => s.unresolved === undefined)), [
          { type: "Grofvuil", dates: ["2026-12-09", "2027-01-06"] },
          { type: "PAPER", dates: ["2026-11-09", "2026-12-07"] }
        ])
      }))

    it.effect("still says so once Omrin has dropped 2026, and when it lists paper without a day", () =>
      Effect.gen(function*() {
        const january = range("2027-01-04", "2027-12-31")
        assert.lengthOf(said(yield* ask({ "2027": { "Grofvuil": ["2027-01-06"] } }, january)), 1)
        assert.lengthOf(said(yield* ask({ "2027": { "Grofvuil": ["2027-01-06"], "Oud papier en karton": [] } }, january)), 1)
      }))

    it.effect.each([
      ["paper has a day in 2027", { "2026": paper2026, "2027": { "Grofvuil": ["2027-01-06"], "Oud papier en karton": ["2027-01-08"] } }, {}],
      ["only 2026 lacks paper", { "2026": { "Grofvuil": ["2026-12-09"] }, "2027": { "Oud papier en karton": ["2027-01-08"] } }, {}],
      ["2027 has no day at all yet", { "2026": paper2026, "2027": { "Grofvuil": [] } }, {}],
      ["2027 is not listed", { "2026": paper2026 }, {}],
      ["paper goes to a shared container", { "2027": { "Grofvuil": ["2027-01-06"], "Oud papier en karton": [] } }, {
        notes: { "Oud papier en karton": "Papier en karton kan in de dichtstbijzijnde verzamelvoorziening." }
      }],
      ["the home is in another town", { "2026": paper2026, "2027": { "Grofvuil": ["2027-01-06"] } }, { city: "TESTDORP" }]
    ] as const)("says nothing when %s", ([, years, extra]) =>
      Effect.gen(function*() {
        assert.deepStrictEqual(said(yield* ask(years, undefined, extra)), [])
      }))

    it.effect("says nothing for a question that does not reach 2027, or starts after it", () =>
      Effect.gen(function*() {
        const years = { "2026": paper2026, "2027": { "Grofvuil": ["2027-01-06"] } }
        assert.deepStrictEqual(said(yield* ask(years, range("2026-12-01", "2026-12-31"))), [])
        assert.deepStrictEqual(said(yield* ask(years, range("2028-01-01", "2028-01-31"))), [])
      }))
  })

  it.effect("refuses an id it did not build, and a range that ends before it starts", () =>
    Effect.gen(function*() {
      const api = yield* Effect.service(Omrin)
      const bad = yield* Effect.flip(api.schedules({ addressId: id("0000ZZ:1:A2"), ...range("2027-01-01", "2027-01-31") }))
      assert.strictEqual(bad._tag, "InvalidParameters")
      const backwards = yield* Effect.flip(api.schedules({ addressId: id("0000ZZ:1::"), ...range("2027-02-01", "2027-01-01") }))
      assert.strictEqual(backwards._tag, "InvalidParameters")
    }).pipe(Effect.provide(Omrin.layerTest())))
})

describe("the Calendar over Omrin", () => {
  const calendar = Calendar.layer(Effect.map(Effect.service(Omrin), (api) => Arr.of(toCollector(testEntry, api)))).pipe(
    Layer.provide(Omrin.layerTest()),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator())
  )
  const setNow = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

  it.effect("knows a home's calendar until its last published day within a year, and a home whose next year is not dated until this year's end", () =>
    Effect.gen(function*() {
      yield* setNow("2026-12-15T12:00:00Z")
      const cal = yield* Effect.service(Calendar.Calendar)
      const home = yield* cal.resolve({ postCode: "0000ZZ", houseNumber: 1 })
      assert.deepStrictEqual(yield* cal.knownUntil(home), Option.some(d("2027-12-13")))
      const undated = yield* cal.resolve({ postCode: "0000ZZ", houseNumber: 4 })
      assert.deepStrictEqual(yield* cal.knownUntil(undated), Option.some(d("2026-12-21")))
    }).pipe(Effect.provide(calendar)))

  it.effect("the shipped collector serves only what the registry lists", () =>
    Effect.gen(function*() {
      const [omrin] = yield* collectors
      assert.strictEqual(omrin.id, "omrin")
      assert.deepStrictEqual(omrin.coverage.served, Registry.registry.served)
    }).pipe(Effect.provide(Omrin.layerTest())))

  // The owner's decision of 16 December 2026: proceed under Omrin's terms, crediting Omrin on every answer (README).
  it.effect("the credit shown with every answer names Omrin and omrin.nl", () =>
    Effect.gen(function*() {
      const [omrin] = yield* collectors
      assert.include(omrin.attribution ?? "", "Omrin (omrin.nl)")
    }).pipe(Effect.provide(Omrin.layerTest())))
})
