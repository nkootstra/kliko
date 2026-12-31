/**
 * The cross-check per plan, offline: one invented home at a time over both SDKs' fakes (`judgeHome`), De Bilt's verdict
 * over invented tallies, and the choice of plan. Leusden's own judgements are in `leusdenCrossCheck.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import { MijnAfvalwijzer, Testing as MawTesting } from "@kliko/mijnafvalwijzer"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { HttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { Rova, Testing } from "../src/index.ts"
import { DE_BILT, extra, type Judged, judgeHome, LEUSDEN, planFor, reported, runResult, streamCounts, strictVerdict, unnamedStreams } from "./crossCheck.ts"
import { type Home, MIN_BASELINE, tally, verdict } from "./leusdenCrossCheck.ts"

const YEAR = 2027
const DE_BILT_ID = 26

/** PreZero's page for a home: rest, GFT, paper and PMD through 2026, from October back to September. */
const page2026 = (extra: ReadonlyArray<MawTesting.FakeEntry> = []): MawTesting.FakePage => ({
  street: "Teststraat",
  town: "TESTDORP",
  entries: [
    ...Arr.map(MawTesting.every("2026-09-04", 28, "2026-12-31"), (date) => ({ date, code: "restafval", label: "Restafval" })),
    ...Arr.map(MawTesting.every("2026-09-07", 14, "2026-12-31"), (date) => ({ date, code: "gft", label: "Groente, Fruit en Tuinafval" })),
    ...Arr.map(MawTesting.every("2026-09-16", 28, "2026-12-31"), (date) => ({ date, code: "papier", label: "Papier en karton" })),
    ...Arr.map(MawTesting.every("2026-09-11", 14, "2026-12-31"), (date) => ({ date, code: "pmd", label: "Plastic, Metalen en Drankkartons" })),
    ...extra
  ]
})

/** ROVA's 2027 calendar for a home with all four streams. */
const rova2027: ReadonlyArray<Testing.FakeEntry> = [
  ...Arr.map(Testing.every("2027-01-07", 28, "2027-12-31"), (date) => ({ date, code: "RST", title: "Restafval" })),
  ...Arr.map(Testing.every("2027-01-04", 14, "2027-12-31"), (date) => ({ date, code: "GFT", title: "Gft" })),
  ...Arr.map(Testing.every("2027-01-13", 28, "2027-12-31"), (date) => ({ date, code: "PAP", title: "Oud papier en karton" })),
  ...Arr.map(Testing.every("2027-01-15", 14, "2027-12-31"), (date) => ({ date, code: "PMD", title: "Pmd" }))
]

const home = (entries: ReadonlyArray<Testing.FakeEntry>): Testing.FakeAddress => ({ street: "Teststraat", city: "TESTDORP", rovaId: DE_BILT_ID, entries })

/**
 * ROVA's fake, but GRIP refuses the homes in `refused` (500 `ADDRESS_INVALID`) though the address endpoint knows them,
 * as for the De Bilt home in `VERIFICATION.md`; and from the `calendarFailsAfter`-th calendar request on, the calendar
 * answers 503.
 */
const rovaClient = (rova: Testing.FakeRova, refused: ReadonlyArray<string> = [], calendarFailsAfter = Infinity) => {
  let calendars = 0
  return HttpClient.make((request, url) => {
    const key = `${url.searchParams.get("postalCode") ?? url.searchParams.get("postalcode")}:${url.searchParams.get("housenumber") ?? url.searchParams.get("houseNumber")}:`
    if (url.pathname === "/api/my-rova/grip/location" && refused.includes(key)) {
      return Effect.succeed(Testing.jsonResponse(request, 500, { error: "Invalid address", code: "ADDRESS_INVALID" }))
    }
    if (url.pathname === "/api/waste-calendar/year" && ++calendars >= calendarFailsAfter) {
      return Effect.succeed(Testing.jsonResponse(request, 503, { status: 503 }))
    }
    return Testing.respond(rova)(request, url)
  })
}

const sites = (site: MawTesting.FakeSite, client: HttpClient.HttpClient) =>
  Layer.mergeAll(
    MijnAfvalwijzer.layerTest(site),
    Rova.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
    Layer.succeed(HttpClient.HttpClient, client)
  )

const judge = (plan = DE_BILT, number = 1) => judgeHome(plan, YEAR, DE_BILT_ID, { postCode: "0000ZZ", houseNumber: String(number) }, Effect.void)

const outcome = (j: Judged) => ("miss" in j.home ? j.home.miss : j.home.outcome)

describe("judgeHome: one invented De Bilt home at both sites", () => {
  it.effect("a home with every 2026 stream at ROVA in 2027 is complete, nothing unmapped", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "complete")
      assert.isFalse(j.unmapped)
      assert.isUndefined(j.gripRefused)
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": page2026() }, rovaClient({ "0000ZZ:1:": home(rova2027) })))))

  it.effect("GRIP refuses a home ROVA knows with an empty calendar: read raw, it is the gap (empty at ROVA), never a stop", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "emptyAtRova")
      assert.strictEqual(j.gripRefused, "unpublished")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": page2026() }, rovaClient({ "0000ZZ:1:": home([]) }, ["0000ZZ:1:"])))))

  it.effect("GRIP refuses a home ROVA has days for: compared on the raw calendar, and counted as refused with days", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "complete")
      assert.strictEqual(j.gripRefused, "published")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": page2026() }, rovaClient({ "0000ZZ:1:": home(rova2027) }, ["0000ZZ:1:"])))))

  it.effect("GRIP refuses and the raw calendar cannot be read: the check stops", () =>
    Effect.gen(function*() {
      const stopped = yield* Effect.flip(judge())
      assert.strictEqual(stopped.reason, "rova calendar after a GRIP refusal: unreadable")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": page2026() }, rovaClient({ "0000ZZ:1:": home([]) }, ["0000ZZ:1:"], 2)))))

  it.effect("Leusden's plan is unchanged: a GRIP refusal stops the check", () =>
    Effect.gen(function*() {
      const stopped = yield* Effect.flip(judge(LEUSDEN))
      assert.strictEqual(stopped.reason, "rova schedules: UpstreamDecodeError")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": page2026() }, rovaClient({ "0000ZZ:1:": home([]) }, ["0000ZZ:1:"])))))

  it.effect("a 2026 stream MijnAfvalwijzer cannot name is counted unmapped, though the home reads complete", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "complete")
      assert.isTrue(j.unmapped)
    }).pipe(Effect.provide(sites(
      { "/nl/0000ZZ/1/": page2026([{ date: "2026-11-20", code: "zzzonbekend", label: "Onbekende stroom" }]) },
      rovaClient({ "0000ZZ:1:": home(rova2027) })
    ))))

  it.effect("a 2027 stream ROVA names but no rule maps is counted unmapped", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.isTrue(j.unmapped)
    }).pipe(Effect.provide(sites(
      { "/nl/0000ZZ/1/": page2026() },
      rovaClient({ "0000ZZ:1:": home([...rova2027, { date: "2027-02-01", code: "ZZZ", title: "Onbekende stroom" }]) })
    ))))

  it.effect("a home ROVA does not know is unknown at ROVA; one in another ROVA municipality is elsewhere", () =>
    Effect.gen(function*() {
      assert.strictEqual(outcome(yield* judge(DE_BILT, 1)), "unknownAtRova")
      assert.strictEqual(outcome(yield* judge(DE_BILT, 2)), "elsewhereAtRova")
    }).pipe(Effect.provide(sites(
      { "/nl/0000ZZ/1/": page2026(), "/nl/0000ZZ/2/": page2026() },
      rovaClient({ "0000ZZ:2:": { ...home(rova2027), rovaId: 21 } })
    ))))

  it.effect("a home MijnAfvalwijzer does not know is not compared", () =>
    Effect.gen(function*() {
      assert.strictEqual(outcome(yield* judge()), "notAtMaw")
    }).pipe(Effect.provide(sites({}, rovaClient({ "0000ZZ:1:": home(rova2027) })))))
})

const complete: Judged = { home: { outcome: "complete", lost: [], earliest: "2026-09-04" }, unmapped: false }
const times = (n: number, j: Judged): ReadonlyArray<Judged> => Arr.makeBy(n, () => j)
const judgeAll = (judged: ReadonlyArray<Judged>) => strictVerdict(tally(Arr.map(judged, (j): Home => j.home)), extra(judged))

/** A page that drops the year's past dates: only December 2026 is left, so the home is a short baseline. */
const december2026: MawTesting.FakePage = {
  street: "Teststraat",
  town: "TESTDORP",
  entries: [
    { date: "2026-12-04", code: "restafval", label: "Restafval" },
    { date: "2026-12-07", code: "gft", label: "Groente, Fruit en Tuinafval" },
    { date: "2026-12-16", code: "papier", label: "Papier en karton" },
    { date: "2026-12-11", code: "pmd", label: "Plastic, Metalen en Drankkartons" }
  ]
}

/** A page whose only late-2026 streams carry labels no rule maps. */
const unmappedOnly: MawTesting.FakePage = {
  street: "Teststraat",
  town: "TESTDORP",
  entries: Arr.map(MawTesting.every("2026-10-02", 14, "2026-12-31"), (date) => ({ date, code: "zzzonbekend", label: "Onbekende stroom" }))
}

const treeOnly: MawTesting.FakePage = { street: "Teststraat", town: "TESTDORP", entries: [{ date: "2026-12-28", code: "kerstbomen", label: "Kerstbomen" }] }
const noDays: MawTesting.FakePage = { street: "Teststraat", town: "TESTDORP", entries: [] }

/** 30 complete homes and this one, judged as De Bilt's run would. */
const withThirty = (j: Judged) => judgeAll([...times(MIN_BASELINE, complete), j])

/** ROVA's 2027 calendar without PMD, a stream December's page shows. */
const rova2027NoPmd = Arr.filter(rova2027, (e) => e.code !== "PMD")

describe("judgeHome: a short baseline ROVA lacks a shown stream for is a short gap, never counted towards the 30", () => {
  it.effect("December only, GRIP refused, ROVA's calendar empty: a short gap, empty at ROVA; the run has gaps", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "shortEmptyAtRova")
      assert.strictEqual(j.gripRefused, "unpublished")
      assert.strictEqual(withThirty(j), "gaps")
      assert.strictEqual(tally([...times(MIN_BASELINE, complete), j].map((x) => x.home)).baseline, MIN_BASELINE)
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({ "0000ZZ:1:": home([]) }, ["0000ZZ:1:"])))))

  it.effect("December only, ROVA knows the home with no 2027 day: a short gap, empty at ROVA; gaps", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "shortEmptyAtRova")
      assert.strictEqual(withThirty(j), "gaps")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({ "0000ZZ:1:": home([]) })))))

  it.effect("December only, ROVA has days but not for PMD, which the page shows: a short gap, losing a type; gaps", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "shortLoseType")
      assert.strictEqual(withThirty(j), "gaps")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({ "0000ZZ:1:": home(rova2027NoPmd) })))))

  it.effect("December only, ROVA does not know the home: a short gap, unknown at ROVA; gaps", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "shortUnknownAtRova")
      assert.strictEqual(withThirty(j), "gaps")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({})))))

  it.effect("December only, ROVA places the home in another of its municipalities: a short gap, elsewhere; gaps", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "shortElsewhereAtRova")
      assert.strictEqual(withThirty(j), "gaps")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({ "0000ZZ:1:": { ...home(rova2027), rovaId: 21 } })))))

  it.effect("December only, ROVA has every shown stream: a short baseline, no gap, not counted; the run passes", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "shortBaseline")
      assert.strictEqual(withThirty(j), "pass")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({ "0000ZZ:1:": home(rova2027) })))))

  it.effect("Leusden's plan shares the rule: December only and empty at ROVA is a short gap, and its run has gaps", () =>
    Effect.gen(function*() {
      const j = yield* judge(LEUSDEN)
      assert.strictEqual(outcome(j), "shortEmptyAtRova")
      assert.strictEqual(verdict(tally([...times(MIN_BASELINE, complete), j].map((x) => x.home))), "gaps")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": december2026 }, rovaClient({ "0000ZZ:1:": home([]) })))))
})

describe("judgeHome: unmapped late-2026 streams block a pass even when nothing else is compared", () => {
  it.effect("only unmapped streams, ROVA does not know the home: unmapped, and the run is unknown", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.strictEqual(outcome(j), "noBaseline")
      assert.isTrue(j.unmapped)
      assert.strictEqual(withThirty(j), "unknown")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": unmappedOnly }, rovaClient({})))))

  it.effect("only unmapped streams, ROVA knows the home with no 2027 day: unmapped, unknown", () =>
    Effect.gen(function*() {
      const j = yield* judge()
      assert.isTrue(j.unmapped)
      assert.strictEqual(withThirty(j), "unknown")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": unmappedOnly }, rovaClient({ "0000ZZ:1:": home([]) })))))

  it.effect("a home with no days, or with only a Christmas-tree round, does not block a pass", () =>
    Effect.gen(function*() {
      const none = yield* judge(DE_BILT, 1)
      const tree = yield* judge(DE_BILT, 2)
      assert.deepStrictEqual([outcome(none), none.unmapped, outcome(tree), tree.unmapped], ["noBaseline", false, "noBaseline", false])
      assert.strictEqual(judgeAll([...times(MIN_BASELINE, complete), none, tree]), "pass")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": noDays, "/nl/0000ZZ/2/": treeOnly }, rovaClient({ "0000ZZ:1:": home([]) })))))
})

describe("De Bilt's verdict", () => {
  it("30 complete homes, each side read in full: pass", () => assert.strictEqual(judgeAll(times(MIN_BASELINE, complete)), "pass"))

  it("one compared home with an unmapped type: unknown, never pass", () =>
    assert.strictEqual(judgeAll([...times(MIN_BASELINE - 1, complete), { ...complete, unmapped: true }]), "unknown"))

  it("one home GRIP refused though ROVA has days for it: unknown, never pass", () =>
    assert.strictEqual(judgeAll([...times(MIN_BASELINE - 1, complete), { ...complete, gripRefused: "published" }]), "unknown"))

  it("one home GRIP refused with an empty calendar is a gap", () =>
    assert.strictEqual(
      judgeAll([...times(MIN_BASELINE, complete), {
        home: { outcome: "emptyAtRova", lost: ["GREY"], earliest: "2026-09-04" },
        unmapped: false,
        gripRefused: "unpublished"
      }]),
      "gaps"
    ))

  it("a home ROVA does not know is a gap, as for Leusden", () =>
    assert.strictEqual(
      judgeAll([...times(MIN_BASELINE, complete), { home: { outcome: "unknownAtRova", lost: ["GREY"], earliest: "2026-09-04" }, unmapped: false }]),
      "gaps"
    ))

  it("fewer than 30 compared homes: no baseline, whatever else", () => {
    assert.strictEqual(judgeAll(times(MIN_BASELINE - 1, complete)), "noBaseline")
    assert.strictEqual(judgeAll([...times(MIN_BASELINE - 2, complete), { ...complete, unmapped: true }]), "noBaseline")
  })

  it("counts the unmapped and refused homes for the report", () =>
    assert.deepStrictEqual(
      extra([
        complete,
        { ...complete, unmapped: true },
        { ...complete, gripRefused: "published" },
        { ...complete, gripRefused: "unpublished" }
      ]),
      { unmapped: 1, gripRefused: { unpublished: 1, published: 1 } }
    ))
})

describe("planFor", () => {
  it("runs only with KLIKO_LIVE=1 and a plan named exactly", () => {
    assert.deepStrictEqual(planFor({ live: "1", crosscheck: "debilt" }), Option.some(DE_BILT))
    assert.deepStrictEqual(planFor({ live: "1", crosscheck: "leusden" }), Option.some(LEUSDEN))
    assert.isTrue(Option.isNone(planFor({ live: undefined, crosscheck: "debilt" })))
    assert.isTrue(Option.isNone(planFor({ live: "1", crosscheck: undefined })))
    assert.isTrue(Option.isNone(planFor({ live: "1", crosscheck: "DeBilt" })))
  })

  it("keeps Leusden's plan as #388 ran it, and names De Bilt's", () => {
    assert.deepStrictEqual(LEUSDEN, { id: "leusden", code: "0327", name: "Leusden", before: "Remondis", gripRefusal: "stop", strict: false })
    assert.deepStrictEqual(DE_BILT, { id: "debilt", code: "0310", name: "De Bilt", before: "PreZero", gripRefusal: "readCalendar", strict: true })
  })
})

describe("Leusden's report: homes with a stream MijnAfvalwijzer cannot name", () => {
  // Each home: rest, GFT, paper and PMD through 2026 plus a stream no rule maps, all at ROVA in 2027 but that one.
  // The unnamed stream is left out of the baseline, so every home reads complete and the mapped verdict alone is pass.
  it.effect("are counted in Leusden's report, and the mapped verdict is unchanged", () =>
    Effect.gen(function*() {
      const judged = yield* Effect.forEach(Arr.makeBy(30, (i) => i + 1), (n) => judge(LEUSDEN, n))
      const homes = Arr.map(judged, (j): Home => j.home)
      assert.deepStrictEqual(Arr.dedupe(Arr.map(judged, outcome)), ["complete"])
      assert.strictEqual(verdict(tally(homes)), "pass")
      assert.deepStrictEqual(reported(LEUSDEN, extra(judged)), { unmapped: 30 })
      // The strict verdict blocks admission for both plans.
      assert.strictEqual(strictVerdict(tally(homes), extra(judged)), "unknown")
      assert.deepStrictEqual(reported(DE_BILT, extra(judged)), { unmapped: 30, gripRefused: { unpublished: 0, published: 0 } })
    }).pipe(Effect.provide(sites(
      Object.fromEntries(Arr.makeBy(30, (i) => [`/nl/0000ZZ/${i + 1}/`, page2026([{ date: "2026-11-20", code: "zzzonbekend", label: "Onbekende stroom" }])])),
      rovaClient(Object.fromEntries(Arr.makeBy(30, (i) => [`0000ZZ:${i + 1}:`, home(rova2027)])))
    ))))

  it.effect("blocks Leusden when a complete home also has an unmapped baseline stream", () =>
    Effect.gen(function*() {
      const mixed = yield* judge(LEUSDEN)
      assert.strictEqual(outcome(mixed), "complete")
      const run = [...times(MIN_BASELINE - 1, complete), mixed]
      assert.strictEqual(runResult(LEUSDEN, tally(run.map((j) => j.home)), extra(run), false).verdict, "unknown")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": page2026(unmappedOnly.entries) }, rovaClient({ "0000ZZ:1:": home(rova2027) })))))

  it.effect("blocks Leusden when a dropped home has only unmapped streams alongside 30 complete homes", () =>
    Effect.gen(function*() {
      const dropped = yield* judge(LEUSDEN)
      assert.strictEqual(outcome(dropped), "noBaseline")
      const run = [dropped, ...times(MIN_BASELINE, complete)]
      assert.strictEqual(runResult(LEUSDEN, tally(run.map((j) => j.home)), extra(run), false).verdict, "unknown")
    }).pipe(Effect.provide(sites({ "/nl/0000ZZ/1/": unmappedOnly }, rovaClient({ "0000ZZ:1:": home([]) })))))

  it("reports none for Leusden when every stream is named", () => {
    assert.deepStrictEqual(reported(LEUSDEN, extra(times(30, complete))), { unmapped: 0 })
  })
})

describe("unnamedStreams: which stream no rule maps, by name and never an address", () => {
  const day = (key: string, date: string, unverified = false) => ({ key, unverified, dates: [date] })

  it("names the stream at MijnAfvalwijzer and what ROVA has besides the named ones", () =>
    assert.strictEqual(
      unnamedStreams(
        [day("PAPER", "2026-11-03"), day("Onbekende stroom", "2026-11-20", true)],
        { kind: "known", days: [day("PAPER", "2027-01-05"), day("GREY", "2027-01-12"), day("Andere stroom", "2027-02-01", true)] },
        YEAR
      ),
      "MijnAfvalwijzer: unmapped Onbekende stroom; ROVA adds: GREY + unmapped Andere stroom"
    ))

  it("says when ROVA has nothing in its place, or does not know the home", () => {
    const maw = [day("PAPER", "2026-11-03"), day("Onbekende stroom", "2026-11-20", true)]
    assert.strictEqual(
      unnamedStreams(maw, { kind: "known", days: [day("PAPER", "2027-01-05")] }, YEAR),
      "MijnAfvalwijzer: unmapped Onbekende stroom; ROVA adds: nothing"
    )
    assert.strictEqual(unnamedStreams(maw, { kind: "unknown" }, YEAR), "MijnAfvalwijzer: unmapped Onbekende stroom; ROVA adds: (unknown)")
  })

  it("names a stream only ROVA has, also for a home with no baseline", () =>
    assert.strictEqual(
      unnamedStreams([], { kind: "known", days: [day("Andere stroom", "2027-02-01", true)] }, YEAR),
      "MijnAfvalwijzer: nothing; ROVA adds: unmapped Andere stroom"
    ))

  it("withholds a label with a digit, and leaves out days outside the period and homes with every stream named", () => {
    assert.strictEqual(
      unnamedStreams([day("Teststraat 1", "2026-11-20", true)], { kind: "known", days: [] }, YEAR),
      "MijnAfvalwijzer: unmapped (withheld); ROVA adds: nothing"
    )
    assert.isUndefined(unnamedStreams([day("Onbekende stroom", "2026-09-30", true)], { kind: "known", days: [] }, YEAR))
    assert.isUndefined(unnamedStreams([day("PAPER", "2026-11-03")], { kind: "known", days: [day("PAPER", "2027-01-05")] }, YEAR))
  })

  it.effect("a judged home carries them, and the report counts homes per combination", () =>
    Effect.gen(function*() {
      const judged = [yield* judge(LEUSDEN, 1), yield* judge(LEUSDEN, 2), complete]
      assert.deepStrictEqual(streamCounts(judged), { "MijnAfvalwijzer: unmapped Onbekende stroom; ROVA adds: nothing": 2 })
    }).pipe(Effect.provide(sites(
      Object.fromEntries(Arr.map([1, 2], (n) => [`/nl/0000ZZ/${n}/`, page2026([{ date: "2026-11-20", code: "zzzonbekend", label: "Onbekende stroom" }])])),
      rovaClient({ "0000ZZ:1:": home(rova2027), "0000ZZ:2:": home(rova2027) })
    ))))
})
