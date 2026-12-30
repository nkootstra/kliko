/**
 * Contract test against the real site: the proof behind the registry, and the
 * canary for upstream drift. Skipped unless `KLIKO_LIVE=1`.
 *
 * For every served municipality it picks random addresses from PDOK at run
 * time and asks the full stack (PDOK locator, the MijnAfvalwijzer collectors)
 * about them. Addresses are never written down or logged: only counts are,
 * and the collector's own labels for types no rule covers (a label such as
 * "Grofvuil" is the collector's, not the resident's).
 *
 *   KLIKO_LIVE=1 bun run test
 *   KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bun run test               # more addresses per municipality
 *   KLIKO_LIVE=1 KLIKO_LIVE_REPORT=/tmp/maw.jsonl ...             # counts per municipality, one JSON line each
 *   KLIKO_LIVE=1 KLIKO_LIVE_CODES=0014,0758 ...                   # also survey these CBS codes (candidates)
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PlainDate, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveOutcome, LiveSample, PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Limits from "./liveLimits.ts"
import * as Uncarried from "./uncarried.ts"
import * as Tynaarlo from "./tynaarlo.ts"
import * as Redraw from "./redraw.ts"
import { pendingRechecks, recheckDue } from "./rechecks.ts"
import { KNOWN_UNMAPPED } from "./oracle.ts"
import { nightSample, type RedrawCounts, sample, siteLatch, type Tally } from "./liveClassify.ts"
import { collectorsFor, MijnAfvalwijzer, Registry, toUnavailable } from "../src/index.ts"

const http = FetchHttpClient.layer
const sdk = MijnAfvalwijzer.layer.pipe(Layer.provide(Pdok.layerRegister()), Layer.provide(http))

/** Candidates to survey, as one served entry each, so the same stack answers for them. */
const candidates: ReadonlyArray<Registry.Entry> = Arr.map(
  Arr.filter((process.env["KLIKO_LIVE_CODES"] ?? "").split(","), (code) => /^\d{4}$/.test(code)),
  (code) =>
    Schema.decodeSync(Registry.Entry)({
      ...Arr.headNonEmpty(Registry.entries),
      id: `candidate${code.replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`,
      name: `Candidate ${code}`,
      served: [{ code, name: code }],
      types: {}
    })
)
const entries: Arr.NonEmptyReadonlyArray<Registry.Entry> = Arr.appendAll(Registry.entries, candidates)
const stack = Calendar.layer(collectorsFor(entries)).pipe(
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Pdok.layer().pipe(Layer.provide(http))),
  Layer.provideMerge(sdk),
  Layer.provideMerge(http)
)

/** `KLIKO_LIVE_SAMPLES` addresses per municipality (6 nightly, 30 or more to admit): read here too, for the test's timeout. */
const SAMPLES = Number(process.env["KLIKO_LIVE_SAMPLES"] ?? "4")

/** Every rule but the 1 in 30, which `nextYearVerdict` judges: these fail at once, on the first sample and on a recheck. */
const strict = (tally: Tally & RedrawCounts, partial: boolean, code: string) => {
  assert.deepStrictEqual(tally.failed, [], "no lookup failed")
  Uncarried.check(tally)
  // Tynaarlo only (the owner's decision of 24 December 2026): pages that name no town stay rare, and no paper stops.
  Tynaarlo.check(tally, code)
  assert.strictEqual(tally.notListedButShown, 0, "NotListed only for an address the site itself does not know")
  if (partial) {
    // Where the calendar lists some addresses only, every sampled address (a real one, from PDOK) either has the
    // page's days or is NotListed: never "not found".
    assert.strictEqual(tally.missedPlain + tally.missedSuffix, 0, "a real address is never not found here")
  } else {
    assert.strictEqual(tally.notListed, 0, "NotListed only where the calendar lists some addresses only")
  }
  assert.deepStrictEqual(tally.differentDays, [], "Kliko shows exactly the days the page shows")
  assert.deepStrictEqual(tally.differentTypes, [], "Kliko shows each day under the bins the page names")
  assert.deepStrictEqual(Arr.difference(tally.unknownPairs, KNOWN_UNMAPPED), [], "every dated type is mapped or known")
  assert.isAbove(
    tally.nextYear,
    0,
    tally.redrawStop === "cap"
      ? `no home with next year's pickups in ${tally.tried} random homes, the redraw's cap (see redraw.ts)`
      : "random addresses here resolve with next year's pickups"
  )
}

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: dated candidate rechecks", () => {
  const underTest = Arr.flatMap(entries, (entry) => Arr.map(entry.served, (m) => m.code))

  it.live.each(pendingRechecks(underTest))("$name: recheck after $after", ({ name, code, after, survey }) =>
    Effect.gen(function*() {
      const due = recheckDue(after, yield* PlainDate.today())
      PublicationWatch.remind({ watch: `${name} recheck after ${after}`, code, due })
      assert.isFalse(due, `due: survey ${survey} for ${name} (see .github/live-check.md)`)
    }))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: every served municipality", () => {
  const cases = Arr.flatMap(entries, (entry) => Arr.map(entry.served, (m) => [entry, m] as const))

  it.live.each(Arr.map(cases, ([deployment, municipality]) => ({ deployment, municipality })))("$deployment.id: $municipality.name", ({ deployment, municipality }) =>
    Effect.gen(function*() {
      // Where the calendar lists some addresses only (Rotterdam: about 1 home in 5), 30 at least, so a sample
      // nearly always holds a home with a calendar (none in 30: about 1 night in 400).
      const partial = Arr.some(deployment.unlisted ?? [], (u) => u.municipality.code === municipality.code)
      const wanted = yield* LiveSample.samplesWanted
      const samples = partial ? Limits.partialSamples(wanted) : wanted
      // Cut off, it writes the homes judged so far, marked incomplete, and fails (`LiveSample.firstSample`). Where the
      // redraw applies (`redraw.ts`), it runs inside the first sample, whose limit has room for the redraw's cap.
      const tally = yield* LiveSample.firstSample(
        samples,
        Limits.firstLimit(wanted, partial, Redraw.CAP[municipality.code]),
        (progress: (sofar: Tally) => void) => nightSample(deployment, municipality.code, samples, progress),
        (line) => LiveSample.report({ entry: deployment.id, code: municipality.code, ...line })
      )
      // MijnAfvalwijzer leaves the odd household without next year's calendar in December
      // (about 1 in 200 across the platform). The rule here, agreed for this platform: at most
      // 1 in 30 sampled homes with a calendar may lack next year (see VERIFICATION.md). A nightly
      // sample that breaks it is rechecked at 30 fresh homes and judged on those alone.
      // Counts only: one JSON line per municipality (and one per recheck), for VERIFICATION.md and the nightly summary.
      LiveSample.report({ entry: deployment.id, code: municipality.code, ...tally })
      strict(tally, partial, municipality.code)
      // Where the calendar lists some addresses only, 30 addresses hold far fewer homes with a calendar (about 10 in
      // Rotterdam): recheck-or-fail is decided on those homes, so one home without next year among ten is rechecked,
      // never failed at once, and the recheck draws until it has 30 such homes.
      const homes = tally.nextYear + tally.thisYearOnly
      const first = LiveSample.nextYearVerdict({ asked: partial ? homes : samples, ...tally }, "first")
      if (first !== "recheck") return assert.strictEqual(first, "pass", LiveSample.verdictMessage(first))
      const draws = partial ? Limits.PARTIAL_DRAW_FACTOR : 1
      const recheck = yield* LiveSample.recheckSample((n) => sample(deployment, municipality.code, n * draws)).pipe(
        Effect.timeout(partial ? Limits.PARTIAL_RECHECK_LIMIT : Limits.RECHECK_LIMIT)
      )
      LiveSample.report({ entry: deployment.id, code: municipality.code, recheck: true, ...recheck })
      strict(recheck, partial, municipality.code)
      const verdict = LiveSample.nextYearVerdict({ asked: LiveSample.RECHECK_DRAWS * draws, ...recheck }, "recheck")
      assert.strictEqual(verdict, "pass", LiveSample.verdictMessage(verdict))
    }).pipe(Effect.provide(stack)), Limits.testTimeout(SAMPLES))
})

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: excluded municipalities", () => {
  const servedCodes = Arr.flatMap(entries, (e) => Arr.map(e.served, (m) => m.code))
  const cases = Arr.flatMap(Registry.entries, (entry) => Arr.map(entry.excluded, (e) => [entry, e.municipality] as const))

  it.live.each(Arr.map(cases, ([entry, municipality]) => ({ entry, municipality })))("$entry.id: $municipality.name never reaches the entry that leaves it out", ({ entry, municipality }) =>
    Effect.gen(function*() {
      const calendar = yield* Calendar.Calendar
      // PDOK sometimes returns no address for a random offset: draw again rather than fail.
      const sampled = yield* LiveSample.someAddress({ code: municipality.code })
      // Reduced to a tag or collector id first: a surprise success would otherwise print the address.
      const outcome = yield* calendar.resolve(sampled.input).pipe(
        Effect.map((at) => `resolved:${at.collector.id}`),
        Effect.catch((error) => Effect.succeed(error._tag))
      )
      assert.notStrictEqual(outcome, `resolved:${entry.id}`)
      if (!Arr.contains(servedCodes, municipality.code)) assert.strictEqual(outcome, "NotCovered")
    }).pipe(Effect.provide(stack)), 60_000)
})

/**
 * What the site answers for an address that cannot exist, asked through the host's latch (`siteLatch`): the error's
 * tag (PDOK's register by its own), the site's failure in the words the latch reads, or a fixed word for a surprise success (never the address).
 */
const notFound = (query: Address.AddressQuery) =>
  Effect.gen(function*() {
    const api = (yield* MijnAfvalwijzer).forEntry(Arr.headNonEmpty(Registry.entries))
    return yield* siteLatch.guard(
      Effect.flip(api.findAddresses(query)).pipe(
        Effect.map((error): string =>
          error._tag === "TransportError" || error._tag === "UpstreamHttpError" || error._tag === "UpstreamDecodeError"
          ? LiveOutcome.failed(toUnavailable("MijnAfvalwijzer", error))
          : error._tag),
        Effect.catch(() => Effect.succeed("found"))
      )
    )
  })

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live: the site's own answers", () => {
  it.live("an unknown address is AddressNotFound", () =>
    Effect.gen(function*() {
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      assert.strictEqual(yield* notFound(query), "AddressNotFound")
    }).pipe(Effect.provide(sdk)), 30_000)

  it.live("a unit that does not exist is not confirmed", () =>
    Effect.gen(function*() {
      const code = "0772" // Eindhoven, served by Cure
      const sampled = yield* LiveSample.someAddress({ code })
      // No real address has the addition ZZ9: the site must not answer for it.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: sampled.input.postCode, houseNumber: sampled.input.houseNumber, addition: "ZZ9" }))
      assert.strictEqual(yield* notFound(query), "AddressNotFound")
    }).pipe(Effect.provide(Layer.merge(sdk, http))), 30_000)
})
