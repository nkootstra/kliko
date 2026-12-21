/**
 * The watch on a municipality left out while ROVA refuses its addresses (`withdrawn.ts`), offline: only ROVA's own
 * refusal counts as "still refused", and a watch that judged nothing (a PDOK or ROVA outage) fails as
 * "could not judge", never passes.
 */
import { assert, describe, it } from "@effect/vitest"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import { readFileSync } from "node:fs"
import * as Withdrawn from "./withdrawn.ts"

const refusal = { status: 500, error: "adres_niet_in_werkgebied" }

describe("ROVA's refusal", () => {
  it.each([
    ["ROVA's own refusal", 500, refusal, true],
    ["an empty 500", 500, {}, false],
    ["a 500 that is not JSON", 500, null, false],
    ["the unknown-address answer", 500, { status: 500, error: "adres_niet_gevonden" }, false],
    ["the refusal's body under another status", 502, refusal, false]
  ] as const)("%s", (_, status, body, expected) => {
    assert.strictEqual(Withdrawn.isRefusal(status, body), expected)
  })
})

describe("the watch's verdict", () => {
  const counts = (seen: ReadonlyArray<Withdrawn.Seen>, failed: ReadonlyArray<string> = []) =>
    PublicationWatch.tally(Arr.map(seen, Withdrawn.judge), failed)

  it("is 'not yet' only when ROVA still refuses and nothing failed", () => {
    assert.strictEqual(PublicationWatch.verdict(counts(["refused", "refused", "refused", "notFound"])), "notYet")
  })

  it("is 'due' once a home resolves at ROVA again, whatever else happened", () => {
    assert.strictEqual(PublicationWatch.verdict(counts(["found", "refused"], ["SampleFailed"])), "due")
  })

  it.each([
    ["a PDOK outage", [], ["SampleFailed", "SampleFailed", "SampleFailed", "SampleFailed"]],
    ["a ROVA outage", [], ["CollectorUnavailable", "CollectorUnavailable", "CollectorUnavailable", "CollectorUnavailable"]],
    ["500s that are not ROVA's refusal", [], ["NotRovaRefusal", "NotRovaRefusal", "NotRovaRefusal", "NotRovaRefusal"]],
    ["only units ROVA does not know", ["notFound", "notFound", "notFound", "notFound"], []],
    ["refusals beside a failed lookup", ["refused", "refused", "refused"], ["CollectorUnavailable"]]
  ] as const)("fails as 'could not judge' on %s", (_, seen, failed) => {
    const c = counts(seen, failed)
    assert.strictEqual(PublicationWatch.verdict(c), "unjudged")
    assert.match(PublicationWatch.message("unjudged", c, "unused"), /^could not judge/)
  })

  it("reports a count for each outcome and failure tag", () => {
    assert.deepStrictEqual(Withdrawn.byTag(counts(["refused", "refused", "notFound"], ["SampleFailed"])), {
      found: 0,
      refused: 2,
      notFound: 1,
      SampleFailed: 1
    })
  })
})

describe("the live watch's wiring", () => {
  // The live test can't run offline, so this pins, in its source, that the watch reaches the judgement above the way
  // these tests assume: only the SDK's 500 is asked again raw, only `isRefusal` makes it "refused", anything else is
  // a failure by its tag, and the verdict is PublicationWatch's.
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const start = source.indexOf('"live: left out until ROVA answers again"')
  const watch = source.slice(start, source.indexOf("describe.skipIf", start + 1))
  const squashed = watch.replace(/\s+/g, " ")

  it("is found", () => {
    assert.isAbove(start, -1)
  })

  it("asks again raw only on the SDK's 500, and counts 'refused' only when isRefusal says so, otherwise fails", () => {
    assert.include(squashed, "e.detail === Withdrawn.REFUSAL_DETAIL ? Effect.flatMap(refusedRaw(home.input), (refused) =>")
    assert.include(squashed, 'refused ? Effect.succeed<Withdrawn.Seen>("refused") : Effect.fail(new Withdrawn.NotRovaRefusal()))')
    assert.include(squashed, ": Effect.fail(e)")
    assert.include(squashed, "Withdrawn.isRefusal(response.status, body)), Effect.orElseSucceed(() => false)")
  })

  it("judges each home with judge, through PublicationWatch.probe, and asserts PublicationWatch's verdict", () => {
    assert.include(squashed, "PublicationWatch.probe({")
    assert.include(squashed, "Effect.map(Withdrawn.judge)")
    assert.include(squashed, "const verdict = PublicationWatch.verdict(counts)")
    assert.include(squashed, 'assert.strictEqual( verdict, "notYet",')
  })

  it("runs the watch on its plan, and takes its time limit from the same plan", () => {
    assert.include(squashed, "...WITHDRAWN_WATCH,")
    assert.include(squashed, "PublicationWatch.testTimeout(WITHDRAWN_WATCH))")
    assert.include(source.replace(/\s+/g, " "), "probeTimeout: Duration.sum(PublicationWatch.sendBound(RovaConfig.DEFAULT_REQUEST_TIMEOUT), RovaConfig.DEFAULT_REQUEST_TIMEOUT)")
    // The raw re-ask is one attempt at ROVA's own request timeout, which the probe's limit counts.
    assert.include(squashed, "Effect.timeout(RovaConfig.DEFAULT_REQUEST_TIMEOUT)")
  })

  it("counts a unit ROVA does not know as unjudged, never as refused", () => {
    assert.include(squashed, 'AddressNotFound: () => Effect.succeed<Withdrawn.Seen>("notFound")')
  })
})
