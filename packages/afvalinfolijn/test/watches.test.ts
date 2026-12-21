/**
 * The Texel and Landsmeer watches' judgements, across the turn of the year.
 * GSD's window runs from today, so the fake answers list only days from
 * "now" (TestClock) on: on 2 January a Landsmeer home without 2027 lists none.
 */
import { readFileSync } from "node:fs"
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import * as Watches from "./watches.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** A home's whole calendar, weekly from 1 December 2026, through `through`. */
const calendar = (through: string) => Arr.filter(Arr.makeBy(70, (i) => PlainDate.addDays(PlainDate.PlainDate.make("2026-12-01"), i * 7)), (d) => d <= through)

/** What GSD lists today for a home it knows: the days from today on, as counts. */
const listed = (days: ReadonlyArray<string>) =>
  Effect.map(PlainDate.today(), (today) => {
    const ahead = Arr.filter(days, (d) => d >= today)
    return Option.some({ days: ahead.length, december: Arr.filter(ahead, (d) => d.startsWith("2027-12")).length })
  })

const counts = (judgements: ReadonlyArray<PublicationWatch.Judgement>) => PublicationWatch.tally(judgements)

describe("Landsmeer's watch", () => {
  it.effect("a known home without 2027 is not yet, in December and after the turn, when it lists no day", () =>
    Effect.gen(function*() {
      const home = calendar("2026-12-31")
      yield* at("2026-12-15T12:00:00Z")
      assert.strictEqual(Watches.landsmeer(yield* listed(home)), "notYet")
      yield* at("2027-01-02T12:00:00Z")
      const after = yield* listed(home)
      assert.deepStrictEqual(after, Option.some({ days: 0, december: 0 }), "GSD lists nothing ahead")
      assert.strictEqual(Watches.landsmeer(after), "notYet", "still judged: GSD knows the home")
    }))

  it.effect("is published once a December 2027 day is listed, before or after the turn", () =>
    Effect.gen(function*() {
      const home = calendar("2027-12-31")
      yield* at("2026-12-15T12:00:00Z")
      assert.strictEqual(Watches.landsmeer(yield* listed(home)), "published")
      yield* at("2027-01-02T12:00:00Z")
      assert.strictEqual(Watches.landsmeer(yield* listed(home)), "published")
    }))

  it("a home GSD does not know exactly is never judged", () => {
    assert.strictEqual(Watches.landsmeer(Option.none()), "unjudged")
  })

  it.effect("the control needs days: after the turn a served home still lists its new year", () =>
    Effect.gen(function*() {
      yield* at("2027-01-02T12:00:00Z")
      assert.strictEqual(Watches.servedControl(yield* listed(calendar("2027-12-31"))), "notYet")
      assert.strictEqual(Watches.servedControl(yield* listed(calendar("2026-12-31"))), "unjudged", "no days ahead: GSD's day service proves nothing")
      assert.strictEqual(Watches.servedControl(Option.none()), "unjudged")
    }))

  it("without a judged control, Landsmeer's homes are not judged either", () => {
    const watch = counts(["notYet", "notYet", "notYet", "unjudged"])
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.controlled(watch, counts(["notYet", "unjudged"]))), "notYet")
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.controlled(watch, counts(["unjudged", "unjudged"]))), "unjudged")
  })
})

describe("Texel's watch", () => {
  it("a Texel address GSD knows is published; an empty answer is not yet only beside a known control", () => {
    assert.strictEqual(Watches.texel([42]), "published")
    assert.strictEqual(Watches.texel([]), "notYet")
    const empty = counts(Arr.makeBy(4, () => Watches.texel([])))
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.controlled(empty, counts([Watches.knownControl([7]), Watches.knownControl([])]))), "notYet")
    assert.strictEqual(PublicationWatch.verdict(PublicationWatch.controlled(empty, counts([Watches.knownControl([]), Watches.knownControl([])]))), "unjudged")
  })
})

/**
 * The live watches can't run offline: their source is pinned here, so each takes its time limit from the plan it
 * draws on (`PublicationWatch.testTimeout`), never a number of its own.
 */
describe("the live watches' time limits", () => {
  const squashed = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8").replace(/\s+/g, " ")

  it("Texel and Landsmeer each draw a control and a watch on their plans, and take their limit from both", () => {
    for (const plan of ["TEXEL_CONTROL", "TEXEL_WATCH", "LANDSMEER_CONTROL", "LANDSMEER_WATCH"]) {
      assert.strictEqual(squashed.split(`...${plan},`).length - 1, 1, plan)
    }
    assert.include(squashed, "PublicationWatch.testTimeout(TEXEL_CONTROL, TEXEL_WATCH))")
    assert.include(squashed, "PublicationWatch.testTimeout(LANDSMEER_CONTROL, LANDSMEER_WATCH))")
  })

  it("each probe's time limit counts its raw requests: one to find who knows a home, two for its December days", () => {
    assert.include(squashed, 'const TEXEL_CONTROL: PublicationWatch.Plan = { homes: 2, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(1) }')
    assert.include(squashed, 'const TEXEL_WATCH: PublicationWatch.Plan = { homes: 4, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(1) }')
    assert.include(squashed, 'const LANDSMEER_CONTROL: PublicationWatch.Plan = { homes: 2, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(2) }')
    assert.include(squashed, 'const LANDSMEER_WATCH: PublicationWatch.Plan = { homes: 4, pace: "2 seconds", probeTimeout: PublicationWatch.rawRequests(2) }')
    // decemberDays: one request for the address, one for its days.
    const december = squashed.slice(squashed.indexOf("const decemberDays ="), squashed.indexOf("interface", squashed.indexOf("const decemberDays =")))
    assert.strictEqual(december.split("yield* ask(").length - 1, 2)
  })
})
