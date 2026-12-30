/**
 * The live test's judgement of next year's calendar reads only a home's regular bins. PreZero's "Inleveren citybin"
 * in Arnhem is one day on which a resident puts the old 40-litre citybin out to be taken away: Kliko shows it as
 * something to put out, but it is no collection that comes back, so it says nothing about next year. On 25 December
 * 2026 a home with no regular bin day whose only day at the door was that one, in January 2027, read as "pickups this
 * year, none next year" and failed the night. Over the real Opzet SDK and Calendar and the in-memory deployment,
 * "now" from TestClock. Only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import type { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectorsFor, Deployment, Opzet, Testing } from "../src/index.ts"
import { firstServed } from "./helpers.ts"
import { classify } from "./liveClassify.ts"
import { windowOf } from "./liveStart.ts"

const registered = Arr.findFirst(Deployment.deployments, (d) => d.id === "prezero").pipe(Option.getOrThrow)
/** PreZero as registered, plus one made-up icon mapped `KERBSIDE` like the citybin: a bin under its own name. */
const prezero: Deployment.Deployment = { ...registered, icons: { ...registered.icons, "test-duobak": "KERBSIDE" } }
const arnhem = firstServed(prezero)

const citybin: Testing.FakeStream = { id: 20, title: "Inleveren citybin", icon: "kca-logo" }
const milieubak: Testing.FakeStream = { id: 21, title: "De Milieubak", icon: "suez-transport" }
const gft: Testing.FakeStream = { id: 5, title: "Groente-, fruit en tuinafval", icon: "gft" }
const duobak: Testing.FakeStream = { id: 22, title: "Duobak", icon: "test-duobak" }
const at = (streamId: number, dates: ReadonlyArray<string>) => Arr.map(dates, (date) => ({ streamId, date }))

/**
 * Five homes at 0000ZZ: no bin of its own (1), bins that stop at New Year (2A), bins through June (2B), bins whose
 * last day was two days ago (3-1), and a bin under the collector's own name through June (4).
 */
const data: Testing.FakeDeployment = {
  ...Testing.defaultData,
  host: prezero.host,
  addresses: Arr.map(
    [...Testing.defaultData.addresses, { bagid: "0000010000000005", postcode: "0000ZZ", huisnummer: 4, straat: "Teststraat", woonplaats: "Testdorp" }],
    (a) => ({ ...a, gemeenteId: Number(arnhem.code) })
  ),
  streams: {
    "0000010000000001": [citybin, milieubak, gft],
    "0000010000000002": [citybin, milieubak, gft],
    "0000010000000003": [citybin, milieubak, gft],
    "0000010000000004": [citybin, milieubak, gft],
    "0000010000000005": [citybin, duobak]
  },
  calendar: {
    // No bin of its own: the drop-off vehicle a few times a year, and the one day the old citybin goes out.
    "0000010000000001": [...at(21, ["2026-11-04", "2027-03-03", "2027-05-19"]), ...at(20, ["2027-01-14"])],
    // Garden waste every week through 30 December, nothing after, and the citybin day: a calendar that ran out.
    "0000010000000002": [...at(5, Testing.every("2026-11-04", 7, "2026-12-30")), ...at(20, ["2027-01-14"])],
    // Garden waste every week through June, and the citybin day.
    "0000010000000003": [...at(5, Testing.every("2026-11-04", 7, "2027-06-30")), ...at(20, ["2027-01-14"])],
    // Garden waste every week, the last on 23 December (inside the look back), and the citybin day still ahead.
    "0000010000000004": [...at(5, Testing.every("2026-11-04", 7, "2026-12-23")), ...at(20, ["2027-01-14"])],
    // A bin Kliko has no word for, every two weeks through June, and the citybin day.
    "0000010000000005": [...at(22, Testing.every("2026-11-05", 14, "2027-06-24")), ...at(20, ["2027-01-14"])]
  }
}

const layer = Calendar.layer(collectorsFor([prezero])).pipe(
  Layer.provide(Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data))))),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [arnhem] })),
  Layer.merge(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data)))
)

/** On 25 December 2026, one home as the live test's `sample` judges it. */
const judged = (houseNumber: number, houseLetter: string, addition = "") =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-25T09:00:00Z")))
    const home: LiveSample.Sampled = { input: { postCode: "0000ZZ", houseNumber, houseLetter, addition }, hasSuffix: houseLetter !== "" || addition !== "" }
    const fidelity: Array<string> = []
    const outcome = yield* classify(prezero, windowOf(prezero, arnhem), home, [], [], [], fidelity)
    return { outcome, fidelity }
  })

describe("Opzet's live judgement of next year: a one-off citybin day is no regular collection", () => {
  it.effect("a home with no bin of its own whose only day at the door is the citybin day has no schedule", () =>
    Effect.gen(function*() {
      // Kliko still shows the citybin day and every other published day: the comparison with the API is unchanged.
      assert.deepStrictEqual(yield* judged(1, ""), { outcome: "noSchedule", fidelity: ["same"] })
    }).pipe(Effect.provide(layer)))

  it.effect("a home whose bins stop at New Year is still this year only, citybin day or not", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* judged(2, "A"), { outcome: "thisYearOnly", fidelity: ["same"] })
    }).pipe(Effect.provide(layer)))

  it.effect("a home with bins after January has next year's calendar", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* judged(2, "B"), { outcome: "nextYear", fidelity: ["same"] })
    }).pipe(Effect.provide(layer)))

  it.effect("a home whose last bin day has just passed is this year only, with the citybin day still ahead", () =>
    Effect.gen(function*() {
      // Its regular days are read from the look back: from today only, it would have none and pass as without a schedule.
      assert.deepStrictEqual(yield* judged(3, "", "1"), { outcome: "thisYearOnly", fidelity: ["same"] })
    }).pipe(Effect.provide(layer)))

  it.effect("another bin under the collector's own name (KERBSIDE) still counts as regular", () =>
    Effect.gen(function*() {
      // Only the citybin is left out by name: leaving out every such type would read this home as without a schedule.
      assert.deepStrictEqual(yield* judged(4, ""), { outcome: "nextYear", fidelity: ["same"] })
    }).pipe(Effect.provide(layer)))
})
