/**
 * Contract test against the real site: the proof behind the registry and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the Circulus collector) about
 * them. Addresses are never written down or logged: only counts are, and
 * Circulus's own names for streams no rule covers.
 *
 * The oracle is Circulus's calendar export (`/afvalkalender.ics`), the file
 * its site offers residents to import: another endpoint and another format
 * than the JSON the SDK reads, read here with nothing of the SDK's, in its
 * own session. Every day Kliko shows must be there under the name Circulus
 * gives it, and no other: that checks the code-to-type rules too. Its limit:
 * it is the same collector, not a second source.
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test              # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/circulus.jsonl ...       # counts per municipality, one JSON line each
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import { Circulus, Registry, toCollector } from "../src/index.ts"
import { KNOWN_UNMAPPED, ownAnswer, sample, type Tally } from "./liveClassify.ts"
import * as Limits from "./liveLimits.ts"

const http = FetchHttpClient.layer
const sdk = Circulus.layer.pipe(Layer.provide(http))

const stack = Calendar.layer(Effect.map(Effect.service(Circulus), (api) => Arr.of(toCollector(Registry.registry, api)))).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** `KLIKO_LIVE_SAMPLES` addresses per municipality (6 nightly, 30 or more to admit): read here too, for the test's timeout. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

const report = (line: Record<string, unknown>) =>
  LiveSample.report({ entry: "circulus", ...line })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  it.live.each(Registry.registry.served)("Circulus: $municipality.name", ({ municipality }) =>
    Effect.gen(function*() {
      const samples = yield* LiveSample.samplesWanted
      // Cut off, it writes the homes judged so far, marked incomplete, and fails (`LiveSample.firstSample`).
      const tally = yield* LiveSample.firstSample(
        samples,
        Limits.firstLimit(samples),
        (progress: (sofar: Tally) => void) => sample(municipality.code, samples, progress),
        (line) => report({ code: municipality.code, ...line })
      )
      report({ code: municipality.code, ...tally })
      assert.deepStrictEqual(tally.failed, [], "no lookup failed")
      assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days, under the names, Circulus exports")
      assert.strictEqual(tally.elsewhere, 0, "no address resolves at another collector")
      assert.isAbove(tally.nextYear, 0, "random addresses here resolve with next year's pickups")
      assert.strictEqual(tally.thisYearOnly, 0, "no address has pickups this year but none next year")
      assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every stream Circulus lists is mapped or known")
    }).pipe(Effect.provide(stack)), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: Circulus's own answers", () => {
  const collector = Effect.map(Effect.service(Circulus), (api) => toCollector(Registry.registry, api))

  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      // Through the host's latch (`ownAnswer`): stopped, unasked, once the host has stopped.
      assert.strictEqual(yield* ownAnswer((yield* collector).findAddresses(query)), "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const sampled = yield* LiveSample.someAddress({ code: "0200" }) // Apeldoorn
      // No real address has the addition ZZ9: Circulus must not answer for it.
      const query = yield* Effect.orDie(
        Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" })
      )
      assert.strictEqual(yield* ownAnswer((yield* collector).findAddresses(query)), "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
