/**
 * The adapter as `@kliko/core` uses it: deployments under a real `Calendar`,
 * over the in-memory Opzet. What a person sees: which address a query means,
 * which pickups fall in a range (across years), how streams are named, and
 * which deployment an address goes to.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as References from "effect/References"
import { TestClock } from "effect/testing"
import { collectors, collectorsFor, Deployment, Opzet, Testing } from "../src/index.ts"
import { dar, firstServed, hvc, hvcCollector, voorschoten } from "./helpers.ts"

const NOW = "2026-12-10T12:00:00Z"
const setNow = (iso: string = NOW) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
const d = (s: string) => PlainDate.PlainDate.make(s)

/** A Calendar over HVC alone, with `0000ZZ` in a municipality HVC serves. */
const calendarOver = (...data: ReadonlyArray<Testing.FakeDeployment>) =>
  Calendar.layer(collectorsFor([hvc])).pipe(
    Layer.provide(Opzet.layerTest(...data)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(hvc)] }))
  )

const withCalendar = <A, E>(
  body: (calendar: Calendar.Calendar["Service"]) => Effect.Effect<A, E>,
  ...data: ReadonlyArray<Testing.FakeDeployment>
) => Effect.flatMap(Effect.service(Calendar.Calendar), body).pipe(Effect.provide(calendarOver(...data)))

/** Default data with one address's streams and calendar replaced. */
const withSchedule = (
  streams: ReadonlyArray<Testing.FakeStream>,
  calendar: ReadonlyArray<Testing.FakeEntry>
): Testing.FakeDeployment => ({
  ...Testing.defaultData,
  streams: { ...Testing.defaultData.streams, "0000010000000001": streams },
  calendar: { ...Testing.defaultData.calendar, "0000010000000001": calendar }
})

const keys = (pickups: ReadonlyArray<{ readonly date: string; readonly type: PickupType.PickupType }>) =>
  Arr.map(pickups, (p) => `${p.date} ${PickupType.key(p.type)}`)

describe("which address a query means", () => {
  it.effect("the bare number, when the building also has lettered units", () =>
    withCalendar((calendar) =>
      Effect.gen(function*() {
        const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        assert.strictEqual(at.address.id, "0000010000000001")
        assert.strictEqual(at.collector.id, "hvc")
      })
    ))

  it.effect("the unit with that letter, case-insensitively", () =>
    withCalendar((calendar) =>
      Effect.gen(function*() {
        const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "b" })
        assert.strictEqual(at.address.id, "0000010000000003")
        assert.strictEqual(at.address.houseLetter, "B")
      })
    ))

  it.effect("the unit with that addition", () =>
    withCalendar((calendar) =>
      Effect.gen(function*() {
        const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 3, addition: "1" })
        assert.strictEqual(at.address.id, "0000010000000004")
      })
    ))

  it.effect("ambiguous, listing the units, when the number has only lettered units", () =>
    withCalendar((calendar) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 2 }))
        assert.strictEqual(error._tag, "AmbiguousAddress")
        assert.deepStrictEqual(error._tag === "AmbiguousAddress" ? [...error.candidates] : [], ["2A", "2B"])
      })
    ))

  it.effect("not found, never the first result, when the letter or addition does not exist", () =>
    withCalendar((calendar) =>
      Effect.gen(function*() {
        const letter = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "C" }))
        const addition = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 3, addition: "9" }))
        const number = yield* Effect.flip(calendar.resolve({ postCode: "0000ZZ", houseNumber: 99 }))
        assert.deepStrictEqual([letter._tag, addition._tag, number._tag], ["AddressNotFound", "AddressNotFound", "AddressNotFound"])
      })
    ))
})

describe("pickups in a range", () => {
  it.effect("spans December to January from two calendar years, each pickup once", () =>
    Effect.gen(function*() {
      yield* setNow()
      const pickups = yield* withCalendar((calendar) =>
        Effect.flatMap(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (at) =>
          calendar.pickups(at, { from: d("2026-12-20"), to: d("2027-01-20") }))
      )
      // The fake's 2026 and 2027 calendars overlap from 25 December to 7 January, like the live API.
      assert.deepStrictEqual(keys(pickups), [
        "2026-12-22 GREEN",
        "2026-12-29 PACKAGES",
        "2027-01-05 GREEN",
        "2027-01-07 PAPER",
        "2027-01-12 GREY",
        "2027-01-19 GREEN"
      ])
    }))

  it.effect("ends where the published calendar ends: nothing is extrapolated", () =>
    Effect.gen(function*() {
      yield* setNow("2027-11-20T12:00:00Z")
      const { known, after } = yield* withCalendar((calendar) =>
        Effect.gen(function*() {
          const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
          return {
            known: yield* calendar.knownUntil(at),
            after: yield* calendar.pickups(at, { from: d("2027-12-29"), to: d("2028-06-30") })
          }
        })
      )
      assert.deepStrictEqual(known, Option.some(d("2027-12-28")))
      assert.deepStrictEqual(after, [])
    }))

  it.effect("is empty for an address with no calendar (communal containers), not an error", () =>
    Effect.gen(function*() {
      yield* setNow()
      const result = yield* withCalendar(
        (calendar) =>
          Effect.gen(function*() {
            const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
            return { upcoming: yield* calendar.upcoming(at, { days: 30 }), known: yield* calendar.knownUntil(at) }
          }),
        withSchedule(Testing.defaultStreams, [])
      )
      assert.deepStrictEqual(result, { upcoming: [], known: Option.none() })
    }))

  it.effect("lists two streams on one day as two pickups, and merges two streams of one type", () =>
    Effect.gen(function*() {
      yield* setNow()
      const streams: ReadonlyArray<Testing.FakeStream> = [
        { id: 6, title: "plastic, blik & drinkpakken", icon: "plastic-blik-drinkpak" },
        { id: 43, title: "Plastic gemeente Hoorn", icon: "plastic-blik-drinkpak" },
        { id: 5, title: "gft & etensresten", icon: "gft" }
      ]
      const pickups = yield* withCalendar(
        (calendar) =>
          Effect.flatMap(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (at) =>
            calendar.pickups(at, { from: d("2026-12-01"), to: d("2026-12-31") })),
        withSchedule(streams, [
          { streamId: 6, date: "2026-12-15" },
          { streamId: 43, date: "2026-12-15" },
          { streamId: 43, date: "2026-12-29" },
          { streamId: 5, date: "2026-12-15" }
        ])
      )
      assert.deepStrictEqual(keys(pickups), ["2026-12-15 GREEN", "2026-12-15 PACKAGES", "2026-12-29 PACKAGES"])
    }))

  it.effect("keeps a leap day", () =>
    Effect.gen(function*() {
      yield* setNow("2028-02-20T12:00:00Z")
      const pickups = yield* withCalendar(
        (calendar) =>
          Effect.flatMap(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (at) =>
            calendar.pickups(at, { from: d("2028-02-28"), to: d("2028-03-01") })),
        withSchedule(Testing.defaultStreams, [{ streamId: 2, date: "2028-02-29" }])
      )
      assert.deepStrictEqual(keys(pickups), ["2028-02-29 GREY"])
    }))
})

describe("how streams are named", () => {
  it.effect("an unknown stream keeps its own title; an entry for a missing stream is kept, not guessed", () =>
    Effect.gen(function*() {
      yield* setNow()
      const pickups = yield* withCalendar(
        (calendar) =>
          Effect.flatMap(calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (at) =>
            calendar.pickups(at, { from: d("2026-12-01"), to: d("2026-12-31") })),
        withSchedule([{ id: 11, title: "Grof afval", icon: "grof-restafval" }], [
          { streamId: 11, date: "2026-12-14" },
          { streamId: 77, date: "2026-12-15" }
        ])
      )
      assert.deepStrictEqual(keys(pickups), ["2026-12-14 Grof afval", "2026-12-15 stream 77"])
    }))

  it.effect("streams it cannot map are logged at debug by their key, so they can be mapped", () =>
    Effect.gen(function*() {
      yield* setNow()
      const logged: Array<{ readonly level: string; readonly message: unknown; readonly annotations: Record<string, unknown> }> = []
      const recorder = Logger.make((options) => {
        logged.push({ level: options.logLevel, message: options.message, annotations: { ...options.fiber.getRef(References.CurrentLogAnnotations) } })
      })
      const unmapped = (streams: ReadonlyArray<Testing.FakeStream>, calendar: ReadonlyArray<Testing.FakeEntry>) =>
        Effect.gen(function*() {
          logged.length = 0
          yield* withCalendar(
            (c) => Effect.flatMap(c.resolve({ postCode: "0000ZZ", houseNumber: 1 }), (at) => c.pickups(at, { from: d("2026-12-01"), to: d("2026-12-31") })),
            withSchedule(streams, calendar)
          ).pipe(Effect.provideService(References.MinimumLogLevel, "All"), Effect.provide(Logger.layer([recorder])))
          return logged
            .filter((line) => JSON.stringify(line.message).includes("unmapped"))
            .map((line) => [line.level, line.annotations.collector, line.annotations.streams])
        })
      const rest = { id: 2, title: "restafval", icon: "restafval" }
      assert.deepStrictEqual(
        yield* unmapped([rest, { id: 11, title: "Teststroom", icon: "nieuw-icoon" }], [
          { streamId: 2, date: "2026-12-14" },
          { streamId: 11, date: "2026-12-15" },
          { streamId: 77, date: "2026-12-16" }
        ]),
        [["Debug", "hvc", "Teststroom, stream 77"]]
      )
      assert.deepStrictEqual(yield* unmapped([rest], [{ streamId: 2, date: "2026-12-14" }]), [], "every stream mapped: no line")
    }))

  it.effect("a deployment's own icon meaning wins over the shared table", () =>
    Effect.gen(function*() {
      yield* setNow()
      const icon = "blik-metaal-melkpak-drankpak-zak-oranje-plastic"
      const data: Testing.FakeDeployment = {
        ...withSchedule([{ id: 1, title: "Restafval", icon }], [{ streamId: 1, date: "2026-12-14" }]),
        host: voorschoten.host,
        addresses: Testing.defaultData.addresses.map((a) => ({ ...a, gemeenteId: Number(firstServed(voorschoten).code) }))
      }
      const elsewhere = { ...data, host: hvc.host, addresses: Testing.defaultData.addresses }
      const read = (deployment: Deployment.Deployment, fake: Testing.FakeDeployment) =>
        Effect.gen(function*() {
          const calendar = yield* Calendar.Calendar
          const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
          return keys(yield* calendar.pickups(at, { from: d("2026-12-01"), to: d("2026-12-31") }))
        }).pipe(
          Effect.provide(
            Calendar.layer(collectorsFor([deployment])).pipe(
              Layer.provide(Opzet.layerTest(fake)),
              Layer.provide(ResponseCache.layerNone),
              Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(deployment)] }))
            )
          )
        )
      assert.deepStrictEqual(yield* read(voorschoten, data), ["2026-12-14 GREY"])
      assert.deepStrictEqual(yield* read(hvc, elsewhere), [`2026-12-14 Restafval`], "unmapped elsewhere: its title")
    }))
})

describe("routing between deployments", () => {
  it.effect("sends each address only to the deployment serving its municipality, on that deployment's host", () =>
    Effect.gen(function*() {
      yield* setNow()
      const darData: Testing.FakeDeployment = {
        ...Testing.defaultData,
        host: dar.host,
        addresses: Testing.defaultData.addresses.map((a) => ({ ...a, postcode: "0001ZZ", gemeenteId: Number(firstServed(dar).code) }))
      }
      const ids = yield* Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        const a = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
        const b = yield* calendar.resolve({ postCode: "0001ZZ", houseNumber: 1 })
        return [a.collector.id, b.collector.id]
      }).pipe(
        Effect.provide(
          Calendar.layer(collectors).pipe(
            // Each fake deployment answers only on its own host, as live.
            Layer.provide(Opzet.layerTest(Testing.defaultData, darData)),
            Layer.provide(ResponseCache.layerNone),
            Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(hvc)], "0001ZZ": [firstServed(dar)] }))
          )
        )
      )
      assert.deepStrictEqual(ids, ["hvc", "dar"])
    }))

  it.effect("builds a calendar over every deployment: no municipality is claimed twice", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(
        Effect.service(Calendar.Calendar).pipe(
          Effect.provide(
            Calendar.layer(collectors).pipe(
              Layer.provide(Opzet.layerTest()),
              Layer.provide(ResponseCache.layerNone),
              Layer.provide(CoreTesting.layerLocator())
            )
          )
        )
      )
      assert.isTrue(Exit.isSuccess(exit))
    }))
})

describe("the cache window", () => {
  it.effect("asks three calendar years for the cache's window; a year not yet published costs nothing", () =>
    Effect.gen(function*() {
      // ResponseCache used to ask through the first of this month plus 430 days (2026-12-01 to 2028-02-04); it now stops
      // at the end of next year in November and December, but a range into the year after next must still work.
      // Every live host answers an unpublished 2028 with [] (checked 2026-12-12); here 2028 is empty too.
      const collector = yield* hvcCollector
      const schedules = yield* collector.schedules({
        addressId: Address.Address.fields.id.make("0000010000000001"),
        from: d("2026-12-01"),
        to: d("2028-02-04")
      })
      const dates = Arr.flatMap(schedules, (s) => s.dates)
      assert.isTrue(Arr.isReadonlyArrayNonEmpty(dates))
      assert.strictEqual(Arr.reduce(dates, d("2026-12-01"), (a, b) => (b > a ? b : a)), d("2027-12-28"))
    }).pipe(Effect.provide(Opzet.layerTest())))
})

describe("a host that ignores the year it is asked for", () => {
  // Middelburg's host answers `kalender/2026`, `/2027` and `/2028` with the same whole list (checked
  // 2026-12-14), late 2026 and all of 2027 at once. Each day is shown by its own date, once.
  const yearBlind: Testing.FakeDeployment = {
    ...withSchedule(Testing.defaultStreams, [
      { streamId: 2, date: "2026-12-16" },
      { streamId: 2, date: "2027-01-13" },
      { streamId: 5, date: "2027-06-02" },
      { streamId: 2, date: "2027-12-29" }
    ]),
    ignoresYear: true
  }
  const pickupsIn = (from: string, to: string) =>
    Effect.gen(function*() {
      const collector = yield* hvcCollector
      const schedules = yield* collector.schedules({
        addressId: Address.Address.fields.id.make("0000010000000001"),
        from: d(from),
        to: d(to)
      })
      return Arr.sort(Arr.flatMap(schedules, (s) => Arr.map(s.dates, (date) => `${date} ${PickupType.key(s.type)}`)), Order.String)
    }).pipe(Effect.provide(Opzet.layerTest(yearBlind)))

  it.effect("a range in 2026 shows no 2027 day, though the 2026 answer lists them", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* pickupsIn("2026-12-01", "2026-12-31"), ["2026-12-16 GREY"])
    }))

  it.effect("a range in 2027 shows no 2026 day", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* pickupsIn("2027-01-01", "2027-12-31"), ["2027-01-13 GREY", "2027-06-02 GREEN", "2027-12-29 GREY"])
    }))

  it.effect("across three years, asked three times, each day appears once", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* pickupsIn("2026-12-01", "2028-02-04"), [
        "2026-12-16 GREY",
        "2027-01-13 GREY",
        "2027-06-02 GREEN",
        "2027-12-29 GREY"
      ])
    }))
})

describe("an undated stream across the turn of the year", () => {
  // HVC with paper listed as not dated yet; paper was dated last December, not this year.
  const undatedPaper: Deployment.Deployment = { ...hvc, undated: ["papier-en-karton"] }
  const data = withSchedule(Testing.defaultStreams, [
    { streamId: 3, date: "2026-12-10" },
    { streamId: 2, date: "2026-12-15" },
    { streamId: 2, date: "2027-01-12" }
  ])
  /** Paper's answer over the window the cache reads (from the first of the month 62 days back): its reasons and dates. */
  const paperAt = (iso: string, from: string) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
      const [collector] = yield* collectorsFor([undatedPaper])
      const schedules = yield* collector.schedules({ addressId: Address.Address.fields.id.make("0000010000000001"), from: d(from), to: d("2027-12-31") })
      return Arr.map(Arr.filter(schedules, (s) => PickupType.key(s.type) === "PAPER"), (s) => [s.unresolved ?? "dated", s.dates.length])
    }).pipe(Effect.provide(Opzet.layerTest(data)))

  it.effect("in January, last December's paper day does not date it: still not published", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* paperAt("2027-01-10T10:00:00Z", "2026-11-01"), [["dated", 1], ["not_published", 0]])
    }))

  it.effect("in December, its own year's day dates it", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* paperAt("2026-12-14T10:00:00Z", "2026-10-01"), [["dated", 1]])
    }))
})
