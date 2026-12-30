/**
 * A first sample cut off before it is judged (`LiveSample.firstSample`) writes the homes judged so far, marked
 * incomplete. The nightly summary, its signals and the next nights' baseline must read that line as a sample that
 * judged nothing, never its counts so far. Fixtures use the fake CBS code 9999.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Option from "effect/Option"
import { LiveSample } from "../../../packages/pdok/testing/index.ts"
import { contractSignals, nightCounts } from "../../../scripts/live-signals.ts"
import { scrub, summarise } from "../../../scripts/live-summary.ts"

const results = {
  testResults: [{ name: "/x/packages/opzet/test/live.test.ts", assertionResults: [{ fullName: "live: every served municipality testdeployment: Testdorp", status: "failed" }] }]
}

/**
 * 99 of 100 homes judged when the limit cut the sample off, none with next year yet: read as a sample, these counts
 * would raise a publication signal ("none of 86 homes with a schedule have days next year").
 */
const sofar = { tried: 99, nextYear: 0, thisYearOnly: 86, noSchedule: 13, elsewhere: 0, missedPlain: 0, missedSuffix: 0, failed: [], unknownTypes: ["testdeployment:Nieuw"] }
const line = { deployment: "testdeployment", code: "9999", ...LiveSample.incompleteLine("timeout", 100, Option.some(sofar)) }

describe("an incomplete first sample in the nightly summary", () => {
  it("is a failure that judged no home: its counts so far appear nowhere", () => {
    const { markdown, passed } = summarise(results, [line])
    assert.isFalse(passed)
    assert.include(markdown, "| testdeployment | 9999 | 0 |  |  |  | 0 |  | stopped: timeout |")
    assert.notInclude(markdown, "| 99 |")
    assert.notInclude(markdown, "86")
    assert.notInclude(markdown, "Nieuw", "an unmapped type seen so far is no finding of a completed sample")
  })

  it("stays out of the next nights' baseline areas, never as 99 homes nor as minus one, but keeps its failure kind", () => {
    const night = nightCounts([line], scrub, "december")
    assert.deepStrictEqual(night.areas, [])
    assert.deepStrictEqual(night.labels, [])
    assert.deepStrictEqual(night.kinds, ["testdeployment: stopped: timeout"])
  })

  it("is still a failure tonight in the signals", () => {
    const lines = contractSignals([line], scrub).map((s) => s.line)
    assert.isTrue(lines.some((l) => l.startsWith("testdeployment: stopped: timeout")), lines.join("; "))
  })

  it("a stopped night in the baseline does not hide a real change: two 6-home nights and one stopped still make 12 judged homes", () => {
    const sixHomes = { deployment: "testdeployment", code: "9999", tried: 6, nextYear: 6, thisYearOnly: 0, noSchedule: 0, failed: [] }
    const nights = [nightCounts([sixHomes], scrub, "december"), nightCounts([sixHomes], scrub, "december"), nightCounts([line], scrub, "december")]
    // BurgerPortaal's stopped line, which judged nothing too.
    const stopped = { entry: "burgerportaal", code: "9998", tried: 0, failed: ["stopped: timeout"] }
    assert.deepStrictEqual(nightCounts([stopped], scrub, "december").areas, [])
    const tonight = [{ ...sixHomes, nextYear: 1, noSchedule: 5 }]
    const lines = contractSignals(tonight, scrub, nights, "december").map((s) => s.line)
    assert.isTrue(lines.some((l) => /^changed: testdeployment, CBS 9999: no schedule for 5 of 6 judged homes \(0 of 12 before\)/.test(l)), lines.join("; "))
    // A baseline kept before stopped lines were left out still holds the area as `tried: 0, failed: 1`: read as no night.
    const kept = { version: 2 as const, bar: "december" as const, areas: [{ area: "testdeployment, CBS 9999", tried: 0, noSchedule: 0, missed: 0, thisYearOnly: 0, failed: 1, next: 0 }], labels: [], kinds: [] }
    const fromKept = contractSignals(tonight, scrub, [nights[0]!, nights[1]!, kept], "december").map((s) => s.line)
    assert.isTrue(fromKept.some((l) => /^changed: testdeployment, CBS 9999: no schedule for 5 of 6 judged homes \(0 of 12 before\)/.test(l)), fromKept.join("; "))
  })

  it("raises no publication or contract signal from its counts so far", () => {
    const lines = contractSignals([line], scrub).map((s) => s.line)
    assert.isFalse(lines.some((l) => l.includes("next year") || l.includes("no schedule") || l.includes("86") || l.includes("99")), lines.join("; "))
    // The same counts read as a completed sample do raise one: the check above has teeth.
    const asSample = contractSignals([{ deployment: "testdeployment", code: "9999", ...sofar }], scrub).map((s) => s.line)
    assert.isTrue(asSample.some((l) => l.includes("none of 86 homes with a schedule have days next year")), asSample.join("; "))
  })
})
