/**
 * The redraw behind the live test's Capelle aan den IJssel check (`redraw.ts`): it stops at the first home with next
 * year's days, fails at the cap, never passes a home that differs from the website, and never counts an outage as an
 * empty calendar.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Redraw from "./redraw.ts"

const home = (outcome: string, faithful = true): Redraw.Home => ({ outcome, faithful })

/** A scripted draw: the homes in order, and how many were asked for. Asking past the script is a bug in the redraw. */
const scripted = (homes: ReadonlyArray<Redraw.Home>) =>
  Effect.map(Ref.make(0), (asked) => ({
    asked,
    next: Ref.getAndUpdate(asked, (n) => n + 1).pipe(
      Effect.flatMap((n) => n < homes.length ? Effect.succeed(homes[n] as Redraw.Home) : Effect.die("drawn past the script"))
    )
  }))

describe("redraw", () => {
  it.effect("stops at the first home with next year's days", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted([home("noSchedule"), home("missedPlain"), home("nextYear"), home("noSchedule")])
      const got = yield* Redraw.untilFound(next, 74)
      assert.strictEqual(got.stop, "found")
      assert.strictEqual(yield* Ref.get(asked), 3)
      assert.deepStrictEqual(got.homes.map((h) => h.outcome), ["noSchedule", "missedPlain", "nextYear"])
    }))

  it.effect("fails at the cap, having drawn exactly that many, and draws none when there is no room", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted(Array.from({ length: 10 }, () => home("noSchedule")))
      const got = yield* Redraw.untilFound(next, 5)
      assert.strictEqual(got.stop, "cap")
      assert.strictEqual(yield* Ref.get(asked), 5)
      const none = yield* Redraw.untilFound(next, 0)
      assert.deepStrictEqual(none, { homes: [], stop: "cap" })
      assert.strictEqual(yield* Ref.get(asked), 5)
    }))

  it.effect("a home with next year's days that differs from the website stops it as failing, never as found", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted([home("noSchedule"), home("nextYear", false), home("nextYear")])
      const got = yield* Redraw.untilFound(next, 74)
      assert.strictEqual(got.stop, "unfaithful")
      assert.strictEqual(yield* Ref.get(asked), 2)
      // So does an empty calendar the website fills, and a home the website finds but Kliko does not.
      assert.strictEqual(Redraw.judge(home("noSchedule", false)), "unfaithful")
      assert.strictEqual(Redraw.judge(home("siteFindsKlikoMisses")), "unfaithful")
    }))

  it.effect("an outage stops it as failing and is never counted as an empty calendar", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted([home("noSchedule"), home("failed:unavailable"), home("nextYear")])
      const got = yield* Redraw.untilFound(next, 74)
      assert.strictEqual(got.stop, "unfaithful")
      assert.strictEqual(yield* Ref.get(asked), 2)
      assert.strictEqual(got.homes.filter((h) => h.outcome === "noSchedule").length, 1)
      // A night whose own homes include an outage is not redrawn at all: it fails as it is.
      assert.isFalse(Redraw.needed([home("noSchedule"), home("failed:unavailable")]))
    }))

  it.effect("a failed draw fails the redraw, never passes as the cap", () =>
    Effect.gen(function*() {
      class DrawFailed extends Schema.TaggedError<DrawFailed>()("DrawFailed", {}) {}
      const exit = yield* Effect.exit(Redraw.untilFound(Effect.fail(new DrawFailed()), 74))
      assert.isTrue(exit._tag === "Failure")
    }))

  it("applies only where a cap is set, counting the night's own homes", () => {
    assert.strictEqual(Redraw.room("0502", 6), 74)
    assert.strictEqual(Redraw.room("0502", 90), 0)
    assert.strictEqual(Redraw.room("0606", 6), 0)
    assert.isTrue(Redraw.needed([home("noSchedule"), home("missedSuffix")]))
    assert.isFalse(Redraw.needed([home("noSchedule"), home("nextYear")]))
  })
})

/** Vlaardingen (0622): the redraw at a cap of 12 homes in all, as the live test runs it (`Redraw.forNight`). */
describe("redraw in Vlaardingen", () => {
  const empty = (n: number) => Array.from({ length: n }, () => home("noSchedule"))

  it.effect("draws at most 12 homes in all, and at the cap has found none with days: the night stays red", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted([...empty(6), home("nextYear")])
      const got = yield* Redraw.forNight("0622", empty(6), next)
      assert.strictEqual(yield* Ref.get(asked), 6, "6 more after the night's 6")
      assert.strictEqual(got?.stop, "cap")
      assert.strictEqual([...empty(6), ...(got?.homes ?? [])].filter((h) => h.outcome === "nextYear").length, 0)
    }))

  it.effect("counts the night's own homes against the cap: after 4, it draws 8", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted(empty(20))
      yield* Redraw.forNight("0622", empty(4), next)
      assert.strictEqual(yield* Ref.get(asked), 8)
    }))

  it.effect("draws nothing when one of the night's homes has days", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted(empty(12))
      const got = yield* Redraw.forNight("0622", [...empty(5), home("nextYear")], next)
      assert.isUndefined(got)
      assert.strictEqual(yield* Ref.get(asked), 0)
    }))

  it.effect("stops at the first home with days", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted([home("missedPlain"), home("nextYear"), ...empty(10)])
      const got = yield* Redraw.forNight("0622", empty(6), next)
      assert.strictEqual(got?.stop, "found")
      assert.strictEqual(yield* Ref.get(asked), 2)
    }))

  it.effect("holds every extra home to the night's rules: one that differs from the website fails it, even with days", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted([home("noSchedule"), home("nextYear", false), home("nextYear")])
      const got = yield* Redraw.forNight("0622", empty(6), next)
      assert.strictEqual(got?.stop, "unfaithful")
      assert.strictEqual(yield* Ref.get(asked), 2)
      yield* Effect.forEach(["thisYearOnly", "elsewhere", "siteFindsKlikoMisses", "failed:unavailable"], (outcome) =>
        Effect.gen(function*() {
          const again = yield* scripted([home(outcome), home("nextYear")])
          assert.strictEqual((yield* Redraw.forNight("0622", empty(6), again.next))?.stop, "unfaithful", outcome)
        }))
    }))

  it.effect("draws nothing when a night's own home already fails a rule", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted(empty(12))
      assert.isUndefined(yield* Redraw.forNight("0622", [...empty(5), home("noSchedule", false)], next))
      assert.strictEqual(yield* Ref.get(asked), 0)
    }))

  it.effect("Schiedam has no redraw", () =>
    Effect.gen(function*() {
      const { asked, next } = yield* scripted(empty(12))
      assert.isUndefined(yield* Redraw.forNight("0606", empty(6), next))
      assert.strictEqual(yield* Ref.get(asked), 0)
    }))
})
