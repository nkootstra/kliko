/**
 * The GRIP diagnostic (`gripDiagnostic.ts`), offline: it counts a refused home's calendar, asks at most once per home,
 * and never turns the home's failure into anything else.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, CollectorUnavailable, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { readFileSync } from "node:fs"
import { Registry, Retry, Rova, Testing, toCollector } from "../src/index.ts"
import * as GripDiagnostic from "./gripDiagnostic.ts"

const refused = new CollectorUnavailable({
  collector: "ROVA",
  transient: false,
  reason: "addressGone",
  detail: "grip: unreadable response (address invalid, yet the address endpoint knows it)"
})

describe("what it counts", () => {
  it.each([
    ["a list with days", 200, [{ date: "2027-01-05T00:00:00Z" }], "published"],
    ["an empty list", 200, [], "unpublished"],
    ["another status", 500, [], "unread"],
    ["a body that is not a list", 200, { error: "x" }, "unread"],
    ["no body", 200, undefined, "unread"]
  ] as const)("%s", (_, status, body, expected) => {
    assert.strictEqual(GripDiagnostic.calendarSeen(status, body), expected)
  })

  it("asks for the year the next-year rule judges: next year in December, this year otherwise", () => {
    assert.strictEqual(GripDiagnostic.diagnosticYear(PlainDate.PlainDate.make("2026-12-19")), 2027)
    assert.strictEqual(GripDiagnostic.diagnosticYear(PlainDate.PlainDate.make("2027-01-04")), 2027)
  })

  it.effect("runs for the error the SDK gives when GRIP refuses a home, as the live test sees it", () =>
    Effect.gen(function*() {
      const collector = toCollector(Registry.registry, yield* Rova)
      const error = yield* Effect.flip(collector.schedules({
        addressId: Address.AddressId.make("0000ZZ:1:"),
        from: PlainDate.PlainDate.make("2026-12-14"),
        to: PlainDate.PlainDate.make("2027-01-31")
      }))
      assert.isTrue(error._tag === "CollectorUnavailable" && GripDiagnostic.isGripRefusal(error))
    }).pipe(Effect.provide(Rova.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make((request, url) =>
        url.pathname === "/api/my-rova/grip/location"
          ? Effect.succeed(Testing.jsonResponse(request, 500, { error: "Invalid address", code: "ADDRESS_INVALID" }))
          : Testing.respond(Testing.defaultRova)(request, url)))),
      Layer.provide(Retry.layer(Retry.noRetries))
    ))))

  it("runs only for GRIP's refusal, never for another failure", () => {
    assert.isTrue(GripDiagnostic.isGripRefusal(refused))
    assert.isFalse(GripDiagnostic.isGripRefusal(new CollectorUnavailable({ ...refused, detail: "calendar: ROVA no longer knows this address" })))
    assert.isFalse(GripDiagnostic.isGripRefusal(new CollectorUnavailable({ ...refused, reason: "unreadable" })))
  })
})

describe("never a verdict", () => {
  const probes: ReadonlyArray<readonly [string, Effect.Effect<GripDiagnostic.CalendarSeen, unknown>, GripDiagnostic.CalendarSeen]> = [
    ["a published calendar", Effect.succeed("published"), "published"],
    ["an unpublished calendar", Effect.succeed("unpublished"), "unpublished"],
    ["a probe that fails", Effect.fail("down"), "unread"],
    ["a probe that dies", Effect.die("boom"), "unread"]
  ]

  it.effect.each(probes)("after %s, the home fails with the same error, and the count is kept", ([, probe, expected]) =>
    Effect.gen(function*() {
      const home = GripDiagnostic.slot()
      const exit = yield* Effect.exit(GripDiagnostic.recordThenFail(refused, home, probe))
      assert.deepStrictEqual(exit, Exit.fail(refused))
      assert.strictEqual(home.seen, expected)
    }))

  it.effect("asks once per home, across the test's retry, and still fails the second time", () =>
    Effect.gen(function*() {
      const home = GripDiagnostic.slot()
      const asked: Array<number> = []
      const probe = Effect.sync((): GripDiagnostic.CalendarSeen => {
        asked.push(1)
        return "unpublished"
      })
      const first = yield* Effect.exit(GripDiagnostic.recordThenFail(refused, home, probe))
      const second = yield* Effect.exit(GripDiagnostic.recordThenFail(refused, home, probe))
      assert.strictEqual(asked.length, 1)
      assert.deepStrictEqual([first, second], [Exit.fail(refused), Exit.fail(refused)])
    }))

  it("tallies the homes it asked about, counts only", () => {
    const homes = [GripDiagnostic.slot(), GripDiagnostic.slot(), GripDiagnostic.slot(), GripDiagnostic.slot()]
    homes[0]!.seen = "published"
    homes[1]!.seen = "unpublished"
    homes[2]!.seen = "unread"
    assert.deepStrictEqual(GripDiagnostic.tally(homes), { published: 1, unpublished: 1, unread: 1 })
  })
})

describe("the live test's wiring", () => {
  // The live test can't run offline, so this pins, in its classifier's source (`liveClassify.ts`), that a refused home goes through recordThenFail
  // (which always fails) and every other failure is passed on unchanged, with one slot per home across the retry.
  const source = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8").replace(/\s+/g, " ")

  it("routes only GRIP's refusal through recordThenFail, and fails every other way as before", () => {
    assert.include(source, "return GripDiagnostic.isGripRefusal(error) ? GripDiagnostic.recordThenFail(named, home, refusedCalendar(at, today, latch)) : Effect.fail(named)")
    assert.include(source, ": Effect.fail(error))")
  })

  it("gives each sampled home one slot, shared by its retry, and reports the tally", () => {
    assert.include(source, "const homes = Arr.map(sampled, () => GripDiagnostic.slot())")
    assert.include(source, "latch.ask(classify(s, seen, fidelity, early, stopped, homes[i] ?? GripDiagnostic.slot(), latch))")
    assert.include(source, "gripRefused: GripDiagnostic.tally(homes)")
  })
})
