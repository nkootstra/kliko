/**
 * The live test's `classify` counts a home once when a read fails once and the retry answers (`retryFailedOnce`
 * judges the home again from the start), and exactly as before when nothing fails: the handover's read across the
 * switch and a watch's look back on last year are a home's last reads. Over the real Opzet SDK and Calendar and the
 * in-memory deployment, "now" from TestClock. Only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import type { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectorsFor, type Deployment, Opzet, Testing } from "../src/index.ts"
import { firstServed, hvc } from "./helpers.ts"
import { classify } from "./liveClassify.ts"
import { windowOf } from "./liveStart.ts"

const muni = firstServed(hvc)
/** HVC handing the municipality over after 31 December: within its last fortnight the judgement reads across. */
const handingOver: Deployment.Deployment = {
  ...hvc,
  served: [muni],
  handovers: [{ municipality: muni, lastDay: PlainDate.PlainDate.make("2026-12-31"), to: "Dar" }],
  starts: []
}

/** A Friday route through 18 December 2026, nothing in 2027: a watch's home with no pickups left. */
const runOut: Testing.FakeDeployment = {
  ...Testing.defaultData,
  calendar: { ...Testing.defaultData.calendar, "0000010000000001": Arr.map(Testing.every("2026-11-06", 7, "2026-12-18"), (date) => ({ streamId: 2, date })) }
}

/** A request to fail once: the `nth` whose path ends in `path`. */
interface FailOnce {
  readonly path: string
  readonly nth: number
}

/** The fake deployment, except that the request `failOnce` names gets an HTML page: unreadable, never retried by the SDK. */
const clientOf = (data: Testing.FakeDeployment, failOnce: FailOnce | undefined) => {
  let seen = 0
  return HttpClient.make((request, url) => {
    if (failOnce !== undefined && url.pathname.endsWith(failOnce.path) && ++seen === failOnce.nth) {
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("<!DOCTYPE html><html></html>", { status: 200, headers: { "content-type": "text/html" } })))
    }
    return Testing.fakeHttpClient(data).execute(request)
  })
}

/** The live test's stack: the SDK (under the Calendar) and the oracle's raw reads each with their own client. */
const layer = (deployment: Deployment.Deployment, data: Testing.FakeDeployment, fail: { readonly sdk?: FailOnce; readonly oracle?: FailOnce }) =>
  Calendar.layer(collectorsFor([deployment])).pipe(
    Layer.provide(Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, clientOf(data, fail.sdk))))),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [muni] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, clientOf(data, fail.oracle)))
  )

const home: LiveSample.Sampled = { input: { postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" }, hasSuffix: false }

/** On `iso`, one home through `classify` as the live test's `sample` judges it, retry included: its outcome and the counts it left. */
const judged = (iso: string, deployment: Deployment.Deployment, lookBack: Option.Option<number>) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))
    const [last, unknown, thisYear, fidelity, dated, stopped] = [[], [], [], [], [], []] as [Array<string>, Array<string>, Array<number>, Array<string>, Array<string>, Array<ReadonlyArray<string>>]
    const fiber = yield* Effect.forkChild(
      CoreTesting.retryFailedOnce(classify(deployment, windowOf(deployment, muni), home, last, unknown, thisYear, fidelity, lookBack, dated, stopped))
    )
    yield* TestClock.adjust("3 seconds")
    const retried = yield* Fiber.join(fiber)
    return { outcome: retried.outcome, flaky: Option.isSome(retried.flaky), fidelity, thisYear: thisYear.length, last: last.length, stopped: stopped.length, dated }
  })

describe("Opzet's classify counts a home once", () => {
  it.effect("in a handover's last fortnight: nothing fails, one count of each", () =>
    Effect.gen(function*() {
      const r = yield* judged("2026-12-24T09:00:00Z", handingOver, Option.none())
      assert.deepStrictEqual(r, { outcome: "nextYear", flaky: false, fidelity: ["same"], thisYear: 1, last: 1, stopped: 1, dated: ["plastic, blik & drinkpakken"] })
    }).pipe(Effect.provide(layer(handingOver, Testing.defaultData, {}))))

  it.effect("in a handover's last fortnight: the read across the switch fails once, the retry answers, still one count of each", () =>
    Effect.gen(function*() {
      const r = yield* judged("2026-12-24T09:00:00Z", handingOver, Option.none())
      assert.deepStrictEqual(r, { outcome: "nextYear", flaky: true, fidelity: ["same"], thisYear: 1, last: 1, stopped: 1, dated: ["plastic, blik & drinkpakken"] })
    }).pipe(Effect.provide(layer(handingOver, Testing.defaultData, { sdk: { path: "/kalender/2026", nth: 2 } }))))

  it.effect("in a watch: nothing fails, one count of each", () =>
    Effect.gen(function*() {
      const r = yield* judged("2027-01-02T11:00:00Z", hvc, Option.some(2026))
      assert.deepStrictEqual(r, { outcome: "noScheduleLastYear", flaky: false, fidelity: ["same"], thisYear: 0, last: 0, stopped: 1, dated: [] })
    }).pipe(Effect.provide(layer(hvc, runOut, {}))))

  it.effect("in a watch: the look back on last year fails once, the retry answers, still one count of each", () =>
    Effect.gen(function*() {
      const r = yield* judged("2027-01-02T11:00:00Z", hvc, Option.some(2026))
      assert.deepStrictEqual(r, { outcome: "noScheduleLastYear", flaky: true, fidelity: ["same"], thisYear: 0, last: 0, stopped: 1, dated: [] })
    }).pipe(Effect.provide(layer(hvc, runOut, { oracle: { path: "/kalender/2026", nth: 1 } }))))

  // A home whose first read fails and whose second shows days this year and none next: the verdict the admission rule
  // forbids. Judged as that, never only as flaky (before 25 December 2026 it read "flaky" and passed).
  it.effect("a run-out calendar whose first read fails once is judged thisYearOnly by the retry's answer, and is flaky", () =>
    Effect.gen(function*() {
      const r = yield* judged("2026-12-24T09:00:00Z", hvc, Option.none())
      assert.strictEqual(r.outcome, "thisYearOnly")
      assert.isTrue(r.flaky)
      assert.strictEqual(r.fidelity.length, 1, "counted once")
    }).pipe(Effect.provide(layer(hvc, runOut, { sdk: { path: "/kalender/2026", nth: 1 } }))))
})
