/**
 * Katwijk's redraw (`redraw.ts`): what each home means for it, and the live test's own first sample running it
 * offline over the in-memory host (`hostFakes.ts`), the real SDK and Calendar. It stops at the first home with next
 * year's days and leaves the night red at the cap of 12. It never draws away an outage, a refusal, a home with other
 * days than the page, or one with this year's days only. Only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Effect from "effect/Effect"
import { first, HOST_NAME, hostFor, katwijk, type Mode, sampled, setUp } from "./hostFakes.ts"
import * as Redraw from "./redraw.ts"

const home = (outcome: string, faithful = true): Redraw.Home => ({ outcome, faithful })

describe("what one home means for Katwijk's redraw", () => {
  it("draws again only after a home without a schedule or not found, and stops at one with next year's days", () => {
    for (const outcome of ["noSchedule", "missedPlain", "missedSuffix"]) assert.strictEqual(Redraw.judge(home(outcome)), "again", outcome)
    assert.strictEqual(Redraw.judge(home("nextYear")), "found")
  })

  it("stops at every other home as failing: this year only, an outage, a refusal, elsewhere, NotListed", () => {
    for (const outcome of ["thisYearOnly", "failed:network: page: network", "failed:refused: page: HTTP 403", "elsewhere", "notListed", "notListedButShown"]) {
      assert.strictEqual(Redraw.judge(home(outcome)), "unfaithful", outcome)
    }
  })

  it("stops at a home that broke a rule as failing, even one with next year's days or none", () => {
    assert.strictEqual(Redraw.judge(home("nextYear", false)), "unfaithful")
    assert.strictEqual(Redraw.judge(home("noSchedule", false)), "unfaithful")
  })

  it("reads every rule `strict` holds a full calendar to", () => {
    const clean: Redraw.Counts = {
      tried: 6,
      failed: [],
      uncarriedShown: 0,
      noTownPages: 0,
      stoppedTypes: {},
      notListedButShown: 0,
      differentDays: [],
      differentTypes: [],
      unknownPairs: []
    }
    assert.isTrue(Redraw.kept(clean, "0537"))
    const broken: ReadonlyArray<Partial<Redraw.Counts>> = [
      { failed: ["failed:network: page: network"] },
      { uncarriedShown: 1 },
      { notListedButShown: 1 },
      { differentDays: ["page only 2027-01-07"] },
      { differentTypes: ["2027-01-07"] },
      { unknownPairs: ["nieuw|Nieuw afval"] }
    ]
    for (const fault of broken) assert.isFalse(Redraw.kept({ ...clean, ...fault }, "0537"), JSON.stringify(fault))
  })
})

/** Katwijk's first sample of 6, as the live test runs it, over a host that answers `mode`, then `later` from the given home on. */
const night = (now: Mode, later?: { readonly fromHome: number; readonly now: Mode }) =>
  Effect.gen(function*() {
    yield* setUp
    const site = hostFor(katwijk, now)
    if (later !== undefined) site.mode.later = later
    return yield* sampled(katwijk, 6, site.http, LiveRefusal.makeLatch(HOST_NAME), true)
  })

describe("Katwijk's first sample with the redraw (`sample`, offline)", () => {
  it.effect("draws one home at a time after 6 without a schedule, and stops at the first with next year's days", () =>
    Effect.gen(function*() {
      const t = yield* night("empty", { fromHome: 9, now: "up" })
      assert.deepStrictEqual([t.tried, t.noSchedule, t.nextYear, t.redrawCap, t.redrawn, t.redrawStop], [9, 8, 1, 12, 3, "found"])
      // Every home drawn is compared with the page like the night's own.
      assert.deepStrictEqual([t.sameDaysAsPublished, t.differentDays, t.failed], [9, [], []])
    }))

  it.effect("draws at most 12 homes in all, the night's 6 included, and at the cap has none with days: the night stays red", () =>
    Effect.gen(function*() {
      const t = yield* night("empty")
      assert.deepStrictEqual([t.tried, t.noSchedule, t.nextYear, t.redrawn, t.redrawStop], [12, 12, 0, 6, "cap"])
    }))

  it.effect("stops at a redrawn home whose days differ from the page, though it has next year's days", () =>
    Effect.gen(function*() {
      const t = yield* night("empty", { fromHome: 7, now: "oracleUnreadable" })
      assert.deepStrictEqual([t.tried, t.nextYear, t.differentDays.length, t.redrawn, t.redrawStop], [7, 1, 1, 1, "unfaithful"])
    }))

  it.effect("stops at a redrawn home with this year's days only: never drawn away", () =>
    Effect.gen(function*() {
      const t = yield* night("empty", { fromHome: 7, now: "thisYearOnly" })
      assert.deepStrictEqual([t.tried, t.thisYearOnly, t.nextYear, t.redrawn, t.redrawStop], [7, 1, 0, 1, "unfaithful"])
    }))

  it.effect("stops at an outage or a refusal, counted as failed, never as a home without a schedule", () =>
    Effect.gen(function*() {
      for (const now of ["down", "refuses"] as const) {
        const t = yield* night("empty", { fromHome: 7, now })
        assert.deepStrictEqual([t.tried, t.noSchedule, t.failed.length, t.redrawn, t.redrawStop], [7, 6, 1, 1, "unfaithful"], now)
      }
    }))

  it.effect("does not redraw when Kliko reads every page as empty and the page has days: the night fails as it is", () =>
    Effect.gen(function*() {
      const t = yield* night("emptyToSdk")
      assert.deepStrictEqual([t.tried, t.noSchedule, t.differentDays.length, t.redrawCap, t.redrawn], [6, 6, 6, 12, undefined])
    }))

  it.effect("does not redraw when the night's homes have next year's days", () =>
    Effect.gen(function*() {
      const t = yield* night("up")
      assert.deepStrictEqual([t.tried, t.nextYear, t.sameDaysAsPublished, t.redrawCap, t.redrawn], [6, 6, 6, 12, undefined])
    }))

  it.effect("never redraws a recheck, nor anywhere without a cap", () =>
    Effect.gen(function*() {
      yield* setUp
      // As the recheck calls it: no redraw.
      const recheck = yield* sampled(katwijk, 6, hostFor(katwijk, "empty").http, LiveRefusal.makeLatch(HOST_NAME))
      assert.deepStrictEqual([recheck.tried, recheck.redrawCap, recheck.redrawn], [6, undefined, undefined])
      const elsewhere = yield* sampled(first, 6, hostFor(first, "empty").http, LiveRefusal.makeLatch(HOST_NAME), true)
      assert.deepStrictEqual([elsewhere.tried, elsewhere.redrawCap, elsewhere.redrawn], [6, undefined, undefined])
    }))
})
