/** `pairUnknown`: offline, no addresses. */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { pairUnknown } from "./pairing.ts"

const weekly = (name: string, weeks: number, from = 4) =>
  Array.from({ length: weeks }, (_, i) => ({ date: `2027-${String(1 + Math.floor((from + 7 * i) / 28)).padStart(2, "0")}-${String(1 + ((from + 7 * i) % 28)).padStart(2, "0")}`, name }))

describe("pairUnknown", () => {
  it("names the portal's stream on an unknown code's days, with how many of them", () => {
    assert.deepStrictEqual(pairUnknown(weekly("RESTHB", 52), weekly("Restafval", 52)), ["RESTHB≈Restafval (52/52 days)"])
  })

  it("lists every portal stream on those days, most days first, and only on those days", () => {
    const unknown = weekly("RESTHB", 4)
    const portal = [...weekly("Restafval", 4), ...weekly("GFT", 2), ...weekly("PMD", 4, 5)]
    assert.deepStrictEqual(pairUnknown(unknown, portal), ["RESTHB≈Restafval (4/4 days)", "RESTHB≈GFT (2/4 days)"])
  })

  it("counts a portal stream only on the code's days, never its other days", () => {
    const unknown = weekly("RESTHB", 4)
    const portal = [...weekly("Restafval", 4), ...weekly("Restafval", 3, 6)]
    assert.deepStrictEqual(pairUnknown(unknown, portal), ["RESTHB≈Restafval (4/4 days)"])
  })

  it("says so when the portal shows nothing on those days, and pairs each code apart", () => {
    const unknown = [...weekly("RESTHB", 3), ...weekly("Kerstboom", 1, 9)]
    assert.deepStrictEqual(pairUnknown(unknown, weekly("PMD", 3, 5)), ["Kerstboom≈nothing (0/1 days)", "RESTHB≈nothing (0/3 days)"])
  })

  it("counts a day once, however often it is listed", () => {
    const twice = [...weekly("RESTHB", 2), ...weekly("RESTHB", 2)]
    assert.deepStrictEqual(pairUnknown(twice, [...weekly("Restafval", 2), ...weekly("Restafval", 2)]), ["RESTHB≈Restafval (2/2 days)"])
  })

  it("no unknown code, nothing", () => {
    assert.deepStrictEqual(pairUnknown([], weekly("Restafval", 2)), [])
  })

  it("is reported as unknownCodePairs, never unknownPairs: the nightly summary would list each pairing as an unmapped label", () => {
    const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
    assert.include(live, "unknownCodePairs: Arr.dedupe(tallies.pairs)")
    assert.notInclude(live, "unknownPairs")
  })
})
