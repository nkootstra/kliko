/**
 * The GAD watch's judgements: a home with no pickups left is judged only when
 * GAD had regular days for it the year before, and next year under a new,
 * unmapped icon reads as published. The last part runs the live test's own
 * `classify` (and its oracle's look-back) over the real Opzet SDK and Calendar
 * and a fake deployment, with "now" from TestClock (adapted from the GAD
 * review's scratch test): a calendar that has run out is no pickups, never a
 * gap or an error, across the turn of the year.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import { LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectorsFor, Deployment, Opzet, Testing } from "../src/index.ts"
import { firstServed, hvc } from "./helpers.ts"
import { classify } from "./liveClassify.ts"
import { windowOf } from "./liveStart.ts"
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

/** The live test's stack over the fake: the Calendar and the SDK, and the oracle's raw HTTP to the same fake. */
const layer = (data: Testing.FakeDeployment, deployment = hvc) =>
  Calendar.layer(collectorsFor([deployment])).pipe(
    Layer.provide(Opzet.layerTest(data)),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [firstServed(hvc)] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data)))
  )

const home: LiveSample.Sampled = { input: { postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" }, hasSuffix: false }

/**
 * On `iso`, the live test's own `classify` for the home, as the GAD watch calls it (looking back on 2026):
 * its outcome, how many pickups the Calendar showed from today, and whether they match the oracle's days.
 */
const classifiedAt = (iso: string, data: Testing.FakeDeployment, deployment = hvc) =>
  Effect.gen(function*() {
    yield* at(iso)
    const fidelity: Array<string> = []
    const outcome = yield* classify(deployment, windowOf(deployment, firstServed(deployment)), home, [], [], [], fidelity, Option.some(2026))
    return { outcome, fidelity }
  }).pipe(Effect.provide(layer(data, deployment)))

describe("the GAD watch's classify across the turn of the year, over the fake", () => {
  it.effect("a run-out calendar is no pickups, never a gap or an error, 20 December through 5 January: a home waiting", () =>
    Effect.forEach(["2026-12-20", "2026-12-23", "2026-12-24", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-05"], (day) =>
      Effect.map(classifiedAt(`${day}T11:00:00Z`, gadLike(friday2026)), (r) => {
        assert.strictEqual(r.outcome, "noScheduleLastYear", day)
        assert.deepStrictEqual(r.fidelity, ["same"], `${day}: Kliko shows what the oracle reads`)
      })))

  it.effect("the oracle reads what Kliko shows: a pickup on the first day asked counts, a stream the registry skips does not", () =>
    Effect.gen(function*() {
      // HVC with one more icon it skips (a repair café), dated on Wednesdays, through 30 December.
      const deployment = { ...hvc, icons: { ...hvc.icons, "test-repair-cafe": "SKIP" as const } }
      const streams = [...Testing.defaultStreams, { id: 88, title: "Repair Café", icon: "test-repair-cafe" }]
      const repair = Arr.map(Testing.every("2026-11-04", 7, "2026-12-30"), (date) => ({ streamId: 88, date }))
      // Friday 18 December, a pickup day: the first day asked holds a pickup.
      const r = yield* classifiedAt("2026-12-18T06:00:00Z", gadLike([...friday2026, ...repair], streams), deployment)
      assert.deepStrictEqual(r.fidelity, ["same"])
    }))

  it.effect("a home whose 2026 held only an unmapped stream judges nothing: its look-back has no regular day", () =>
    Effect.gen(function*() {
      const streams = [...Testing.defaultStreams, { id: 77, title: "Ondergronds", icon: "gad-ondergronds" }]
      const only = Arr.map(Testing.every("2026-11-06", 7, "2026-12-18"), (date) => ({ streamId: 77, date }))
      const r = yield* classifiedAt("2027-01-02T11:00:00Z", gadLike(only, streams))
      assert.strictEqual(r.outcome, "noSchedule")
    }))

  it.effect("2027 under a new icon is published, though never a regular bin", () =>
    Effect.gen(function*() {
      const streams = [...Testing.defaultStreams, { id: 99, title: "Restafval 2027", icon: "gad-rest-2027" }]
      const next = Arr.map(Testing.every("2027-01-08", 7, "2027-12-31"), (date) => ({ streamId: 99, date }))
      const r = yield* classifiedAt("2027-01-02T11:00:00Z", gadLike([...friday2026, ...next], streams))
      assert.strictEqual(r.outcome, "unknownAhead")
    }))
})

describe("partly published municipalities", () => {
  const partly = (t: Partial<Watches.GadTally>) => PublicationWatch.verdict(Watches.partlyCounts(tally(t)))

  it("is not yet while any home waits, however many have next year", () => {
    assert.strictEqual(partly({ nextYear: 5, thisYearOnly: 1 }), "notYet")
    assert.strictEqual(partly({ nextYear: 3, noSchedule: 2, thisYearOnly: 1 }), "notYet")
  })

  it("after the year turns, a home with no pickups left after last year's days still waits", () => {
    assert.strictEqual(partly({ nextYear: 5, noScheduleLastYear: 1 }), "notYet")
    assert.strictEqual(partly({ noScheduleLastYear: 6 }), "notYet")
  })

  it("is due only when every judged home has next year", () => {
    assert.strictEqual(partly({ nextYear: 4, noSchedule: 2 }), "due")
    assert.strictEqual(partly({ nextYear: 3, unknownAhead: 1, missedSuffix: 2 }), "due")
  })

  it("a failed lookup or differing days are never due, even when every other home has next year", () => {
    assert.strictEqual(partly({ nextYear: 5, failed: ["failed:CollectorUnavailable"] }), "unjudged")
    assert.strictEqual(partly({ nextYear: 6, differentDays: ["different"] }), "unjudged")
  })

  it("homes with nothing to judge are never due nor not yet", () => {
    assert.strictEqual(partly({ noSchedule: 4, missedPlain: 1, elsewhere: 1 }), "unjudged")
    assert.strictEqual(partly({ tried: 0 }), "unjudged")
  })

  it("watches only municipalities its deployment still leaves out as partly published, for 2027", () => {
    Arr.forEach(Watches.PARTLY_PUBLISHED, (w) => {
      const deployment = Arr.findFirst(Deployment.deployments, (d) => d.id === w.deployment)
      const excluded = Option.flatMap(deployment, (d) => Arr.findFirst(d.excluded, (e) => e.municipality.code === w.code))
      assert.isTrue(Option.exists(excluded, (e) => e.reason.includes(`published the ${w.year} `) && e.reason.includes("for only some addresses")), `${w.code} at ${w.deployment}`)
      assert.isFalse(Arr.some(Deployment.deployments, (d) => Arr.some(d.served, (m) => m.code === w.code)), `${w.code} is served nowhere`)
    })
    assert.deepStrictEqual(Arr.map(Watches.PARTLY_PUBLISHED, (w) => w.code), ["0717"])
  })
})
