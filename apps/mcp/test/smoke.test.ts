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
  EXPECTED_ON,
  expectedRefusal,
  type HomeOutcome,
  notProven,
  PLATFORMS,
  sampleOnce
} from "../../../scripts/smoke.ts"

/** Breda (0758): 15 of 30 random homes with no days at admission, so its empty calendars are accepted. */
const ADMITTED_EMPTY = "0758"
/** The reason of an address with no day (BurgerPortaal's empty calendar, Reinis's noData). */
const noDays = "noDays"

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

/** A day the registries below are read on. */
const DAY = "2026-12-25"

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
    assert.isFalse(expectedRefusal("Straatbeeld", "1719", left, DAY))
    assert.isTrue(expectedRefusal("Montferland afvalwijzer", "1955", "Kliko does not answer", DAY))
    assert.isTrue(expectedRefusal("Straatbeeld", "1719", "No address found", DAY))
  })
})

describe("smoke: \"Kliko does not cover\" only where no collector in Kliko answers today", () => {
  const entry = (rest: Partial<CoverageReport.Entry>): CoverageReport.Entry => ({
    platform: "Test", name: "Test", website: "https://example.invalid", verifiedAt: DAY, served: [], excluded: [], ...rest
  })
  const testdorp = Municipality.make("9999", "Testdorp")
  const notCovered = "Kliko does not cover Testdorp (yet)."

  it("is a failure at every platform's smoke municipality served today, from the registries", () => {
    const served = PLATFORMS.filter(([code]) => coveredOn(code, DAY))
    // Every smoke municipality but Montferland's, which is left out (and refused in other words, `EXPECTED_ON`).
    assert.deepStrictEqual(PLATFORMS.filter(([code]) => !coveredOn(code, DAY)).map(([, platform]) => platform), ["Montferland afvalwijzer"])
    served.forEach(([code, platform]) =>
      assert.isFalse(expectedRefusal(platform, code, `Kliko does not cover ${platform} (yet).`, DAY), `${platform} (${code}) is served today`))
  })

  it("is expected where no collector serves the municipality", () => {
    assert.isTrue(expectedRefusal("Test", "9999", notCovered, DAY, [entry({})]))
  })

  it("is expected after a collector's last day there, and a failure up to and on that day", () => {
    const handing = [entry({ served: [testdorp], handovers: [{ municipality: testdorp, lastDay: "2026-12-31", to: "Other" }] })]
    assert.isFalse(expectedRefusal("Test", "9999", notCovered, "2026-12-31", handing))
    assert.isTrue(expectedRefusal("Test", "9999", notCovered, "2027-01-01", handing))
    // Unless the next collector serves it from then.
    const next = entry({ served: [testdorp], starts: [{ municipality: testdorp, firstDay: "2027-01-01" }] })
    assert.isFalse(expectedRefusal("Test", "9999", notCovered, "2027-01-01", [...handing, next]))
  })

  it("is a failure where a collector starts later with none before it: the Calendar answers with its days from then", () => {
    const starting = [entry({ served: [testdorp], starts: [{ municipality: testdorp, firstDay: "2027-01-04" }] })]
    assert.isFalse(expectedRefusal("Test", "9999", notCovered, DAY, starting))
  })

  it("never changes the refusals expected anywhere", () => {
    assert.isTrue(expectedRefusal("Test", "9999", "No address found for that postcode", DAY, [entry({ served: [testdorp] })]))
    assert.isTrue(expectedRefusal("Test", "9999", "Not listed on the calendar", DAY, [entry({ served: [testdorp] })]))
  })
})

describe("smoke: a platform whose every home was refused is not proven tonight", () => {
  it("lists each platform none of whose homes got past the lookup, once, in order", () => {
    assert.deepStrictEqual(notProven(["Ximmio", "Opzet", "Rd4", "Opzet"], ["Ximmio"]), ["Opzet", "Rd4"])
    assert.deepStrictEqual(notProven(["Ximmio"], ["Ximmio"]), [])
  })
})
