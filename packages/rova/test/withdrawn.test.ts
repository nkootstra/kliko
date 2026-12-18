/**
 * The watch on a municipality left out while ROVA refuses its addresses (`withdrawn.ts`), offline: only ROVA's own
 * refusal counts as "still refused", and a watch that judged nothing (a PDOK or ROVA outage) fails as
 * "could not judge", never passes.
 */
import { assert, describe, it } from "@effect/vitest"
import { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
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
