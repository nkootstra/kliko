/**
 * The GAD watch's counts across the turn of the year, with "now" from
 * TestClock: on 30 December and after, a GAD home without 2027 has no
 * pickups left, and the watch must still judge it rather than fail as
 * "could not judge" every night until GAD publishes.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { TestClock } from "effect/testing"
import * as Watches from "./watches.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const tally = (t: Partial<Watches.GadTally>): Watches.GadTally => ({
  tried: 6, nextYear: 0, thisYearOnly: 0, noSchedule: 0, missedPlain: 0, missedSuffix: 0, elsewhere: 0, failed: [], differentDays: [], ...t
})

/** The verdict on `iso` (Amsterdam noon) for a sample of six. */
const verdictAt = (iso: string, t: Watches.GadTally) =>
  Effect.gen(function*() {
    yield* at(iso)
    return PublicationWatch.verdict(Watches.gadCounts(t, yield* PlainDate.today(), 2027))
  })

describe("GAD's watch across the turn of the year", () => {
  // Every home known to GAD, none with a pickup left: what GAD answers from the last days of 2026 if 2027 is missing.
  const known = tally({ noSchedule: 6 })

  it.effect("homes GAD knows with no pickups left are judged from 24 December, not before", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* verdictAt("2026-12-15T11:00:00Z", known), "unjudged", "mid-December: a calendar-less GAD is not 'not yet'")
      assert.strictEqual(yield* verdictAt("2026-12-23T11:00:00Z", known), "unjudged")
      assert.strictEqual(yield* verdictAt("2026-12-24T11:00:00Z", known), "notYet")
      assert.strictEqual(yield* verdictAt("2026-12-31T11:00:00Z", known), "notYet")
      assert.strictEqual(yield* verdictAt("2027-01-02T11:00:00Z", known), "notYet")
    }))

  it.effect("is due on either side of the turn once a home has 2027", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* verdictAt("2026-12-15T11:00:00Z", tally({ nextYear: 1, thisYearOnly: 5 })), "due")
      assert.strictEqual(yield* verdictAt("2027-01-02T11:00:00Z", tally({ nextYear: 1, noSchedule: 5 })), "due")
    }))

  it.effect("homes GAD does not know, a failed lookup or differing days are never judged", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* verdictAt("2027-01-02T11:00:00Z", tally({ missedPlain: 6 })), "unjudged")
      assert.strictEqual(yield* verdictAt("2027-01-02T11:00:00Z", tally({ noSchedule: 5, failed: ["failed:CollectorUnavailable"] })), "unjudged")
      assert.strictEqual(yield* verdictAt("2026-12-15T11:00:00Z", tally({ thisYearOnly: 6, differentDays: ["differs:1 missing, 0 extra"] })), "unjudged")
    }))
})
