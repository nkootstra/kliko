/**
 * The Maashorst watch's judgement, across the turn of the year. DeAfvalApp
 * lists a home's whole calendar, past days too, so the fake answer is the
 * same on either side of "now" (TestClock); an empty answer is its "unknown
 * address" and is never judged.
 */
import { readFileSync } from "node:fs"
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import { TestClock } from "effect/testing"
import * as Watches from "./watches.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A home's calendar as DeAfvalApp writes it (`dd-mm-yyyy`), weekly from 1 January 2026 through `through`. */
const listed = (through: string) =>
  Arr.map(
    Arr.filter(Arr.makeBy(110, (i) => PlainDate.addDays(PlainDate.PlainDate.make("2026-01-01"), i * 7)), (d) => d <= through),
    (d) => `${d.slice(8)}-${d.slice(5, 7)}-${d.slice(0, 4)}`
  )

describe("Maashorst's watch", () => {
  it.effect("a home with 2026 only (and a run-over day in January) is not yet, before and after the turn", () =>
    Effect.gen(function*() {
      const home = listed("2027-01-07")
      yield* at("2026-12-15T12:00:00Z")
      assert.strictEqual(Watches.maashorst(home, 2027), "notYet")
      yield* at("2027-02-02T12:00:00Z")
      assert.isTrue((yield* PlainDate.today()) > "2027-01-07", "its last day is behind it")
      assert.strictEqual(Watches.maashorst(home, 2027), "notYet", "still judged: DeAfvalApp keeps its past days")
    }))

  it("is published once a December 2027 day is listed", () => {
    assert.strictEqual(Watches.maashorst(listed("2027-12-31"), 2027), "published")
  })

  it("an empty answer is never judged, before or after the turn", () => {
    assert.strictEqual(Watches.maashorst([], 2027), "unjudged")
  })
})

/**
 * The live watches can't run offline: their source is pinned here, so each takes its time limit from the plan it
 * draws on (`PublicationWatch.testTimeout`), never a number of its own.
 */
describe("the live watches' time limits", () => {
  const squashed = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8").replace(/\s+/g, " ")

  it("Maashorst draws on its plan and takes its limit from it", () => {
    assert.include(squashed, "...MAASHORST_WATCH, area: { code: \"1991\" },")
    assert.include(squashed, "PublicationWatch.testTimeout(MAASHORST_WATCH))")
    assert.include(squashed, 'const MAASHORST_WATCH: PublicationWatch.Plan = { homes: 4, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(1) }')
  })
})
