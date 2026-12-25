/**
 * The production smoke test (`scripts/smoke.ts`) counts an answer the owner accepted for some homes apart,
 * never as a failure, only when all three pickup tools give it, and only for the platform it was accepted for.
 * The smoke asks the pickup tools only after a lookup succeeded, so a failed lookup is never accepted here.
 */
import { assert, describe, it } from "@effect/vitest"
import { type Table, UNPROVEN } from "../../../packages/burgerportaal/test/emptyShare.ts"
import * as Arr from "effect/Array"
import { Registry as MontferlandRegistry } from "@kliko/montferland"
import { Registry as StraatbeeldRegistry } from "@kliko/straatbeeld"
import { type CoverageReport, Municipality } from "@kliko/core"
import {
  acceptedAnswer,
  admittedWithEmpty,
  CONFIRM_DRAWS,
  coveredOn,
  expectedCollectors,
  EXPECTED_ON,
  expectedRefusal,
  type HomeOutcome,
  judgeLookup,
  lookupStep,
  notProven,
  PLATFORMS,
  sampleOnce,
  smokeVerdict
} from "../../../scripts/smoke.ts"

/** Breda (0758): 15 of 30 random homes with no days at admission, so its empty calendars are accepted. */
const ADMITTED_EMPTY = "0758"
/** The reason of an address with no day (BurgerPortaal's empty calendar, Reinis's noData). */
const noDays = "noDays"

/** The day the registries are read on in the tests below. */
const DAY = "2026-12-25"

describe("smoke: answers accepted for some homes", () => {
  it("BurgerPortaal's empty calendar (noDays) on all three pickup tools is accepted", () => {
    assert.isDefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [noDays, noDays, noDays]))
  })

  it("is not accepted when any pickup tool answered otherwise", () => {
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [noDays, undefined, noDays]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [noDays, noDays, "upstreamError"]))
  })

  it("is not accepted for another platform, nor for a temporary outage", () => {
    assert.isUndefined(acceptedAnswer("Opzet", ADMITTED_EMPTY, [noDays, noDays, noDays]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, ["upstreamError", "upstreamError", "upstreamError"]))
  })

  it("BurgerPortaal's other lasting faults, which say \"cannot read\" too, are never accepted", () => {
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, ["unreadable", "unreadable", "unreadable"]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, ["outOfArea", "outOfArea", "outOfArea"]))
  })

  it("BurgerPortaal's empty calendar is never accepted where the admission recorded no empty home (Moerdijk, 0 of 120)", () => {
    assert.isUndefined(acceptedAnswer("BurgerPortaal", "1709", [noDays, noDays, noDays]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", "0855", [noDays, noDays, noDays]), "Tilburg: none either")
    assert.isUndefined(acceptedAnswer("BurgerPortaal", "9999", [noDays, noDays, noDays]), "nor anywhere not admitted")
    assert.isFalse(admittedWithEmpty("1709"))
    assert.isTrue(admittedWithEmpty("0489"), "Barendrecht: 2 of 10 units with a letter and an addition")
    // A municipality whose only accepted stratum is unproven, all others at none: the unproven stratum alone counts.
    const unprovenOnly: Table = { testcollector: { "9999": { "random homes": { empty: 0, of: 30 }, "units with an addition": UNPROVEN } } }
    assert.isTrue(admittedWithEmpty("9999", unprovenOnly), "a stratum accepted unproven counts")
    const noneAtAll: Table = { testcollector: { "9999": { "random homes": { empty: 0, of: 30 } } } }
    assert.isFalse(admittedWithEmpty("9999", noneAtAll), "none recorded and nothing unproven")
  })

  it("the smoke's own BurgerPortaal municipality accepts no empty calendar", () => {
    const [code] = PLATFORMS.find(([, platform]) => platform === "BurgerPortaal") ?? [""]
    assert.isUndefined(acceptedAnswer("BurgerPortaal", code, [noDays, noDays, noDays]))
  })

  it("Reinis's no data (noDays) on all three pickup tools is accepted", () => {
    assert.isDefined(acceptedAnswer("Reinis", "1992", [noDays, noDays, noDays]))
  })

  it("Reinis's is not accepted on fewer than three tools, for an outage with the same words, or for another platform", () => {
    assert.isUndefined(acceptedAnswer("Reinis", "1992", [noDays, undefined, noDays]))
    assert.isUndefined(acceptedAnswer("Reinis", "1992", [noDays, noDays]))
    assert.isUndefined(acceptedAnswer("Reinis", "1992", ["upstreamError", "upstreamError", "upstreamError"]))
    assert.isUndefined(acceptedAnswer("Reinis", "1992", ["timeout", "timeout", "timeout"]))
    assert.isUndefined(acceptedAnswer("Irado", "0606", [noDays, noDays, noDays]))
  })
})

describe("smoke: an accepted answer is confirmed at one more home", () => {
  const accepted = { refused: false, accepted: "cannot read" } as const
  const answered = { refused: false, accepted: undefined } as const
  const refused = { refused: true } as const
  /** A scripted platform: each ask takes the next outcome; returns the failure and how many homes were asked. */
  const run = async (outcomes: ReadonlyArray<HomeOutcome>) => {
    let asked = 0
    const failure = await sampleOnce(async () => outcomes[asked++] ?? answered)
    return { failure, asked }
  }

  it("asks no second home when the first answered or was refused", async () => {
    assert.deepStrictEqual(await run([answered]), { failure: undefined, asked: 1 })
    assert.deepStrictEqual(await run([refused]), { failure: undefined, asked: 1 })
  })

  it("passes when the second home answers", async () => {
    assert.deepStrictEqual(await run([accepted, answered]), { failure: undefined, asked: 2 })
  })

  it("fails when the second home gives the accepted answer too", async () => {
    const { failure, asked } = await run([accepted, accepted])
    assert.include(failure ?? "", "acceptedTwice")
    assert.strictEqual(asked, 2)
  })

  it("draws again past refused lookups, at most three times, so the confirmation reaches the pickup tools", async () => {
    assert.deepStrictEqual(await run([accepted, refused, refused, answered]), { failure: undefined, asked: 4 })
    assert.include((await run([accepted, refused, accepted])).failure ?? "", "acceptedTwice")
    const unreached = await run([accepted, refused, refused, refused, answered])
    assert.include(unreached.failure ?? "", "confirmUnreached")
    assert.strictEqual(unreached.asked, 1 + CONFIRM_DRAWS)
  })
})

describe("smoke: BurgerPortaal's municipality", () => {
  it("is Moerdijk (1709), where no home of 120 had an empty calendar at admission", () => {
    assert.deepStrictEqual(PLATFORMS.filter(([, platform]) => platform === "BurgerPortaal"), [["1709", "BurgerPortaal"]])
  })
})

describe("smoke: refusals expected on one platform only", () => {
  /** The registries of the platforms whose smoke municipality may be left out; a platform not here may not be. */
  const SERVED: Record<string, ReadonlyArray<{ readonly served: ReadonlyArray<{ readonly code: string }> }>> = {
    "Montferland afvalwijzer": MontferlandRegistry.entries,
    Straatbeeld: StraatbeeldRegistry.entries
  }
  const left = "Gemeente Drimmelen collects in Drimmelen, but Kliko does not answer"

  it("are expected only where the platform's smoke municipality is not served", () => {
    Arr.forEach(Object.keys(EXPECTED_ON), (platform) => {
      const [code] = PLATFORMS.find(([, p]) => p === platform) ?? [""]
      const entries = SERVED[platform]
      assert.isDefined(entries, `${platform}: no registry to check its smoke municipality against`)
      assert.isFalse((entries ?? []).some((e) => e.served.some((m) => m.code === code)), `${platform}: ${code} is served, so its refusal must fail the smoke`)
    })
  })

  it("Drimmelen at Straatbeeld is served, so \"Kliko does not answer\" there fails the smoke; Montferland's is still expected", () => {
    assert.isTrue(StraatbeeldRegistry.entries.some((e) => e.served.some((m) => m.code === "1719")))
    assert.isFalse(expectedRefusal("Straatbeeld", "1719", left))
    assert.isTrue(expectedRefusal("Montferland afvalwijzer", "1955", "Kliko does not answer"))
    assert.isTrue(expectedRefusal("Straatbeeld", "1719", "No address found"))
  })
})

describe("smoke: \"Kliko does not cover\"", () => {
  const entry = (rest: Partial<CoverageReport.Entry>): CoverageReport.Entry => ({
    platform: "Test", name: "Test", website: "https://example.invalid", verifiedAt: "2026-12-25", served: [], excluded: [], ...rest
  })
  const testdorp = Municipality.make("9999", "Testdorp")
  const served = [entry({ served: [testdorp] })]
  const neighbour = "Kliko does not cover Andergemeente (yet)."

  it("at a served smoke municipality draws another home, from the registries; every one but Montferland's is served", () => {
    assert.deepStrictEqual(PLATFORMS.filter(([code]) => !coveredOn(code)).map(([, platform]) => platform), ["Montferland afvalwijzer"])
    PLATFORMS.filter(([code]) => coveredOn(code)).forEach(([code, platform]) =>
      assert.deepStrictEqual(judgeLookup(platform, code, neighbour), { kind: "neighbour", municipality: "Andergemeente" }, `${platform} (${code})`))
  })

  it("is a refusal where no collector serves the municipality", () => {
    assert.deepStrictEqual(judgeLookup("Test", "9999", neighbour, [entry({})]), { kind: "refused" })
  })

  it("counts a collector that starts later as serving: the Calendar answers with its days from then", () => {
    const starting = [entry({ served: [testdorp], starts: [{ municipality: testdorp, firstDay: "2027-01-04" }] })]
    assert.strictEqual(judgeLookup("Test", "9999", neighbour, starting).kind, "neighbour")
  })

  it("fails at once when it names the smoke municipality itself, by its registry name; another spelling is a neighbour", () => {
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Kliko does not cover Testdorp (yet).", served), { kind: "failed" })
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Kliko does not cover testdorp (yet).", served), { kind: "neighbour", municipality: "testdorp" })
    const drimmelen = PLATFORMS.find(([, p]) => p === "Straatbeeld")
    assert.deepStrictEqual(drimmelen, ["1719", "Straatbeeld"])
    assert.deepStrictEqual(judgeLookup("Straatbeeld", "1719", "Kliko does not cover Drimmelen (yet)."), { kind: "failed" })
    // Only the smoke municipality's own name: another municipality's name keeps the second draw.
    const both = [entry({ served: [testdorp, Municipality.make("9998", "Andergemeente")] })]
    assert.strictEqual(judgeLookup("Test", "9999", neighbour, both).kind, "neighbour")
    const step = lookupStep("Test", "9999", { error: "Kliko does not cover Testdorp (yet)." }, DAY, served)
    assert.deepStrictEqual([step.unexpected, step.reached, step.outcome], [1, false, { refused: true }])
  })

  it("keeps a neighbour whose name only contains the smoke municipality's name", () => {
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Kliko does not cover Testdorp-Noord (yet).", served), { kind: "neighbour", municipality: "Testdorp-Noord" })
  })

  it("names the neighbour only when it reads as a municipality's name", () => {
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Kliko does not cover 's-Hertogenbosch (yet).", served), { kind: "neighbour", municipality: "'s-Hertogenbosch" })
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Kliko does not cover <b>x</b> (yet).", served), { kind: "neighbour", municipality: "a neighbouring municipality" })
  })

  it("never changes the refusals expected anywhere, and anything else fails", () => {
    assert.deepStrictEqual(judgeLookup("Test", "9999", "No address found for that postcode", served), { kind: "refused" })
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Not listed on the calendar", served), { kind: "refused" })
    assert.deepStrictEqual(judgeLookup("Test", "9999", "Kliko cannot read Test's calendar", served), { kind: "failed" })
    assert.deepStrictEqual(judgeLookup("Test", "9999", undefined, served), { kind: "answered" })
  })

  describe("one other home is drawn after it, and only a second one fails", () => {
    const answered = { refused: false, accepted: undefined } as const
    const accepted = { refused: false, accepted: "cannot read" } as const
    const atNeighbour = { refused: true, neighbour: "Andergemeente" } as const
    const run = async (outcomes: ReadonlyArray<HomeOutcome>) => {
      let asked = 0
      const failure = await sampleOnce(async () => outcomes[asked++] ?? answered)
      return { failure, asked }
    }

    it("passes when the other home answers", async () => {
      assert.deepStrictEqual(await run([atNeighbour, answered]), { failure: undefined, asked: 2 })
    })

    it("fails when the other home gets it too", async () => {
      const { failure, asked } = await run([atNeighbour, atNeighbour])
      assert.include(failure ?? "", "notCoveredTwice")
      assert.strictEqual(asked, 2)
    })

    it("judges the other home like a first one: an accepted answer there is confirmed at one more", async () => {
      assert.deepStrictEqual(await run([atNeighbour, accepted, answered]), { failure: undefined, asked: 3 })
      assert.include((await run([atNeighbour, accepted, accepted])).failure ?? "", "acceptedTwice")
    })
  })
})

describe("smoke: one lookup's part in the night", () => {
  const served = [{ platform: "Test", name: "Test", website: "https://example.invalid", verifiedAt: "2026-12-25", served: [Municipality.make("9999", "Testdorp")], excluded: [] }]

  it("proves the platform only when the lookup answered", () => {
    assert.deepStrictEqual(lookupStep("Test", "9999", { collector: "Test" }, DAY, served), { reached: true, unexpected: 0 })
    assert.isFalse(lookupStep("Test", "9999", { error: "No address found" }, DAY, served).reached)
    assert.isFalse(lookupStep("Test", "9999", { error: "Kliko does not cover Andergemeente (yet)." }, DAY, served).reached)
    assert.isFalse(lookupStep("Test", "9999", { error: "Kliko cannot read Test's calendar" }, DAY, served).reached)
  })

  it("counts only a failed lookup as unexpected, and a neighbour's \"does not cover\" as a note", () => {
    const failed = lookupStep("Test", "9999", { error: "Kliko cannot read Test's calendar" }, DAY, served)
    assert.deepStrictEqual([failed.unexpected, failed.line, failed.outcome], [1, "Test: lookup FAILED: Kliko cannot read Test's calendar", { refused: true }])
    const note = lookupStep("Test", "9999", { error: "Kliko does not cover Andergemeente (yet)." }, DAY, served)
    assert.deepStrictEqual([note.unexpected, note.outcome], [0, { refused: true, neighbour: "Andergemeente" }])
    assert.include(note.line ?? "", "note: a home filed under Andergemeente")
    assert.strictEqual(lookupStep("Test", "9999", { error: "No address found" }, DAY, served).unexpected, 0)
  })
})

describe("smoke: platforms not proven tonight", () => {
  it("lists each platform none of whose homes got past the lookup, once, in order, and never one refused by design", () => {
    assert.deepStrictEqual(notProven(["Ximmio", "Opzet", "Rd4", "Opzet"], ["Ximmio"]), ["Opzet", "Rd4"])
    assert.deepStrictEqual(notProven(["Ximmio", "Montferland afvalwijzer"], ["Ximmio"]), [])
  })

  it("puts the number in the last line, and passes with some not proven", () => {
    assert.deepStrictEqual(smokeVerdict(0, ["Ximmio", "Opzet"], ["Ximmio"]), { unproven: ["Opzet"], line: "smoke test passed, 1 not proven", exitCode: 0 })
    assert.deepStrictEqual(smokeVerdict(2, ["Ximmio", "Opzet"], ["Ximmio"]), { unproven: ["Opzet"], line: "2 unexpected answers, 1 not proven", exitCode: 1 })
    assert.strictEqual(smokeVerdict(0, ["Ximmio", "Montferland afvalwijzer"], ["Ximmio"]).line, "smoke test passed, 0 not proven")
  })

  it("fails when no platform was proven: nothing was tested", () => {
    const none = smokeVerdict(0, ["Ximmio", "Opzet", "Montferland afvalwijzer"], [])
    assert.strictEqual(none.exitCode, 1)
    assert.include(none.line, "nothing was tested")
  })
})

describe("smoke: \"lookup ok\" counts only from the platform's own collector", () => {
  const entry = (rest: Partial<CoverageReport.Entry>): CoverageReport.Entry => ({
    platform: "Test", name: "Test", website: "https://example.invalid", verifiedAt: DAY, served: [], excluded: [], ...rest
  })
  const testdorp = Municipality.make("9999", "Testdorp")
  const step = (collector: string | null, today: string, entries: ReadonlyArray<CoverageReport.Entry>) =>
    lookupStep("Test", "9999", { collector }, today, entries)

  it("every smoke platform but the one refused by design has a collector of its own today, from the registries", () => {
    PLATFORMS.filter(([, platform]) => EXPECTED_ON[platform] === undefined).forEach(([code, platform]) =>
      assert.isNotEmpty(expectedCollectors(platform, code, DAY).filter((n) => n !== null), `${platform} (${code})`))
    // Helmond: "Blink" is a DeAfvalApp and a Ximmio collector, so a misroute to Ximmio's Blink would pass here.
    assert.deepStrictEqual(expectedCollectors("DeAfvalApp", "0794", DAY), ["Blink"])
    assert.deepStrictEqual(expectedCollectors("Amsterdam", "0363", DAY), ["Gemeente Amsterdam"])
  })

  it("fails on another collector, printing collector names only", () => {
    const entries = [entry({ served: [testdorp] }), entry({ platform: "Other", name: "Andere Inzamelaar", served: [testdorp] })]
    assert.deepStrictEqual(step("Test", DAY, entries), { reached: true, unexpected: 0 })
    const wrong = step("Andere Inzamelaar", DAY, entries)
    assert.deepStrictEqual([wrong.reached, wrong.unexpected, wrong.outcome], [false, 1, { refused: true }])
    assert.strictEqual(wrong.line, "Test: lookup FAILED: answered by Andere Inzamelaar, expected Test")
    assert.strictEqual(step(null, DAY, entries).unexpected, 1)
  })

  it("before a later start takes no collector, or the one named until then, and nothing else", () => {
    const starting = [entry({ served: [testdorp], starts: [{ municipality: testdorp, firstDay: "2027-01-04" }] })]
    assert.isTrue(step(null, DAY, starting).reached)
    assert.isFalse(step("Test", DAY, starting).reached)
    assert.isTrue(step("Test", "2027-01-04", starting).reached)
    const named = [entry({ served: [testdorp], starts: [{ municipality: testdorp, firstDay: "2027-01-04", previous: { collector: "Vorige", website: "https://example.invalid" } }] })]
    assert.isTrue(step("Vorige", DAY, named).reached)
    assert.isFalse(step(null, DAY, named).reached)
  })

  it("across a dated switch within the platform, takes each collector on its own days only", () => {
    const switching = [
      entry({ name: "Oud", served: [testdorp], handovers: [{ municipality: testdorp, lastDay: "2026-12-31", to: "Nieuw" }] }),
      entry({ name: "Nieuw", served: [testdorp], starts: [{ municipality: testdorp, firstDay: "2027-01-01" }] })
    ]
    assert.isTrue(step("Oud", "2026-12-31", switching).reached)
    assert.isFalse(step("Nieuw", "2026-12-31", switching).reached)
    assert.isTrue(step("Nieuw", "2027-01-01", switching).reached)
    assert.isFalse(step("Oud", "2027-01-01", switching).reached)
  })
})
