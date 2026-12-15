/**
 * The GAD watch's judgements: a home with no pickups left is judged only when
 * GAD had regular days for it the year before, and next year under a new,
 * unmapped icon reads as published. The last part runs the real Opzet SDK and
 * Calendar over a fake deployment with "now" from TestClock (adapted from the
 * GAD review's scratch test): a calendar that has run out is no pickups, never
 * a gap or an error, across the turn of the year.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { collectorsFor, Opzet, Testing } from "../src/index.ts"
import { firstServed, hvc } from "./helpers.ts"
import * as Watches from "./watches.ts"

const tally = (t: Partial<Watches.GadTally>): Watches.GadTally => ({
  tried: 6,
  nextYear: 0,
  thisYearOnly: 0,
  noSchedule: 0,
  noScheduleLastYear: 0,
  unknownAhead: 0,
  missedPlain: 0,
  missedSuffix: 0,
  elsewhere: 0,
  failed: [],
  differentDays: [],
  ...t
})

const verdict = (t: Partial<Watches.GadTally>) => PublicationWatch.verdict(Watches.gadCounts(tally(t)))

describe("GAD's watch: one home", () => {
  it("a run-out home is judged only when it had regular days last year", () => {
    assert.strictEqual(Watches.watchOutcome("noSchedule", { unknownAhead: false, hadLastYear: true }), "noScheduleLastYear")
    assert.strictEqual(Watches.watchOutcome("noSchedule", { unknownAhead: false, hadLastYear: false }), "noSchedule")
  })

  it("a stream no icon maps, dated past the bar, is next year under a new name", () => {
    assert.strictEqual(Watches.watchOutcome("noSchedule", { unknownAhead: true, hadLastYear: false }), "unknownAhead")
    assert.strictEqual(Watches.watchOutcome("thisYearOnly", { unknownAhead: true, hadLastYear: false }), "unknownAhead")
    assert.strictEqual(Watches.watchOutcome("nextYear", { unknownAhead: true, hadLastYear: true }), "nextYear")
    assert.strictEqual(Watches.watchOutcome("thisYearOnly", { unknownAhead: false, hadLastYear: false }), "thisYearOnly")
  })

  it("last year's regular days are mapped bins only: no tree round, no unmapped stream", () => {
    const streams = [...Testing.defaultStreams, { id: 40, title: "kerstbomen", icon: "kerstboom" }, { id: 41, title: "Nieuw", icon: "gad-nieuw" }]
    const icons = { ...hvc.icons, kerstboom: "TREE" as const }
    const listed = (ids: ReadonlyArray<number>) =>
      Watches.hasRegularDay({ icons, titles: hvc.titles }, streams, Arr.map(ids, (afvalstroom_id) => ({ afvalstroom_id })))
    assert.isTrue(listed([2]), "residual waste")
    assert.isFalse(listed([40]), "a Christmas tree round is no kerbside calendar")
    assert.isFalse(listed([41]), "an unmapped stream is never proof of a collection")
    assert.isFalse(listed([]), "no entries")
  })
})

describe("GAD's watch: the verdict", () => {
  it("flats and offices GAD never had a calendar for judge nothing, even after the year turns", () => {
    assert.strictEqual(verdict({ noSchedule: 6 }), "unjudged")
    assert.strictEqual(verdict({ noSchedule: 5, noScheduleLastYear: 1 }), "notYet")
    assert.strictEqual(verdict({ thisYearOnly: 1, noSchedule: 5 }), "notYet")
  })

  it("is due for a regular pickup past the bar, or an unmapped one", () => {
    assert.strictEqual(verdict({ nextYear: 1, noScheduleLastYear: 5 }), "due")
    assert.strictEqual(verdict({ unknownAhead: 1, noScheduleLastYear: 5 }), "due")
  })

  it("homes GAD does not know, a failed lookup or differing days are never judged", () => {
    assert.strictEqual(verdict({ missedPlain: 6 }), "unjudged")
    assert.strictEqual(verdict({ noScheduleLastYear: 5, failed: ["failed:CollectorUnavailable"] }), "unjudged")
    assert.strictEqual(verdict({ thisYearOnly: 6, differentDays: ["differs:1 missing, 0 extra"] }), "unjudged")
  })
})

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A GAD-like deployment over the fake: one home (0000ZZ 1) with these streams and days. */
const gadLike = (calendar: ReadonlyArray<Testing.FakeEntry>, streams = Testing.defaultStreams): Testing.FakeDeployment => ({
  ...Testing.defaultData,
  streams: { ...Testing.defaultData.streams, "0000010000000001": streams },
  calendar: { ...Testing.defaultData.calendar, "0000010000000001": calendar }
})

/** A Friday route: weekly through Saturday 19 December (GAD's Christmas shift), nothing in 2027. */
const friday2026: ReadonlyArray<Testing.FakeEntry> = [
  ...Arr.map(Testing.every("2026-11-06", 7, "2026-12-18"), (date) => ({ streamId: 2, date })),
  { streamId: 2, date: "2026-12-19" }
]

const layer = (data: Testing.FakeDeployment) =>
  Calendar.layer(collectorsFor([hvc])).pipe(
    Layer.provide(Opzet.layerTest(data)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(hvc)] }))
  )

/** On `iso`, the home's days from today, as the live test asks for them, and how the watch reads it. */
const homeAt = (iso: string, data: Testing.FakeDeployment, hadLastYear: boolean) =>
  Effect.gen(function*() {
    yield* at(iso)
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
    const pickups = yield* calendar.pickups(home, { from: today, to: PlainDate.addDays(today, 400) })
    const reach = CoreTesting.reach(today)
    const regular = Arr.filter(pickups, (p) => !PickupType.isUnverified(p.type) && !Arr.contains(Watches.NOT_REGULAR, PickupType.key(p.type)))
    const base = regular.length === 0 ? "noSchedule" : Arr.some(regular, (p) => p.date > reach) ? "nextYear" : "thisYearOnly"
    const unknownAhead = Arr.some(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type) && p.date > reach)
    return { pickups: pickups.length, outcome: Watches.watchOutcome(base, { unknownAhead, hadLastYear }) }
  }).pipe(Effect.provide(layer(data)))

describe("a GAD-like calendar across the turn of the year", () => {
  it.effect("a run-out calendar is no pickups, never a gap or an error, 20 December through 5 January: a home waiting", () =>
    Effect.forEach(["2026-12-20", "2026-12-23", "2026-12-24", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-05"], (day) =>
      Effect.map(homeAt(`${day}T11:00:00Z`, gadLike(friday2026), true), (home) => {
        assert.strictEqual(home.pickups, 0, day)
        assert.strictEqual(home.outcome, "noScheduleLastYear", day)
      })))

  it.effect("2027 under a new icon is published, though never a regular bin", () =>
    Effect.gen(function*() {
      const streams = [...Testing.defaultStreams, { id: 99, title: "Restafval 2027", icon: "gad-rest-2027" }]
      const next = Arr.map(Testing.every("2027-01-08", 7, "2027-12-31"), (date) => ({ streamId: 99, date }))
      const home = yield* homeAt("2027-01-02T11:00:00Z", gadLike([...friday2026, ...next], streams), true)
      assert.isAbove(home.pickups, 0)
      assert.strictEqual(home.outcome, "unknownAhead")
    }))
})
