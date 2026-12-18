/**
 * The production smoke test (`scripts/smoke.ts`) counts an answer the owner accepted for some homes apart,
 * never as a failure, only when all three pickup tools give it, and only for the platform it was accepted for.
 * The smoke asks the pickup tools only after a lookup succeeded, so a failed lookup is never accepted here.
 */
import { assert, describe, it } from "@effect/vitest"
import { type Table, UNPROVEN } from "../../../packages/burgerportaal/test/emptyShare.ts"
import { acceptedAnswer, admittedWithEmpty, CONFIRM_DRAWS, type HomeOutcome, PLATFORMS, sampleOnce } from "../../../scripts/smoke.ts"

const cannotRead = "Kliko cannot read Testcollector's calendar"
/** Breda (0758): 15 of 30 random homes with no days at admission, so its empty calendars are accepted. */
const ADMITTED_EMPTY = "0758"

describe("smoke: answers accepted for some homes", () => {
  it("BurgerPortaal's lasting \"cannot read\" on all three pickup tools is accepted", () => {
    assert.isDefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [cannotRead, cannotRead, cannotRead]))
  })

  it("is not accepted when any pickup tool answered otherwise", () => {
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [cannotRead, undefined, cannotRead]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [cannotRead, cannotRead, "Testcollector's calendar service is not answering right now."]))
  })

  it("is not accepted for another platform, nor for a temporary outage", () => {
    assert.isUndefined(acceptedAnswer("Opzet", ADMITTED_EMPTY, [cannotRead, cannotRead, cannotRead]))
    const outage = "Testcollector's calendar service is not answering right now."
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [outage, outage, outage]))
  })

  it("BurgerPortaal's \"cannot read\" is never accepted where the admission recorded no empty home (Moerdijk, 0 of 120)", () => {
    assert.isUndefined(acceptedAnswer("BurgerPortaal", "1709", [cannotRead, cannotRead, cannotRead]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", "0855", [cannotRead, cannotRead, cannotRead]), "Tilburg: none either")
    assert.isUndefined(acceptedAnswer("BurgerPortaal", "9999", [cannotRead, cannotRead, cannotRead]), "nor anywhere not admitted")
    assert.isFalse(admittedWithEmpty("1709"))
    assert.isTrue(admittedWithEmpty("0489"), "Barendrecht: 2 of 10 units with a letter and an addition")
    // A municipality whose only accepted stratum is unproven, all others at none: the unproven stratum alone counts.
    const unprovenOnly: Table = { testcollector: { "9999": { "random homes": { empty: 0, of: 30 }, "units with an addition": UNPROVEN } } }
    assert.isTrue(admittedWithEmpty("9999", unprovenOnly), "a stratum accepted unproven counts")
    const noneAtAll: Table = { testcollector: { "9999": { "random homes": { empty: 0, of: 30 } } } }
    assert.isFalse(admittedWithEmpty("9999", noneAtAll), "none recorded and nothing unproven")
  })

  it("the smoke's own BurgerPortaal municipality accepts no \"cannot read\"", () => {
    const [code] = PLATFORMS.find(([, platform]) => platform === "BurgerPortaal") ?? [""]
    assert.isUndefined(acceptedAnswer("BurgerPortaal", code, [cannotRead, cannotRead, cannotRead]))
  })

  it("Reinis's exact \"not answering right now\" on all three pickup tools is accepted", () => {
    const noData = "Reinis's calendar service is not answering right now."
    assert.isDefined(acceptedAnswer("Reinis", "1992", [noData, noData, noData]))
  })

  it("Reinis's is not accepted on fewer than three tools, with other words, or for another platform", () => {
    const noData = "Reinis's calendar service is not answering right now."
    assert.isUndefined(acceptedAnswer("Reinis", "1992", [noData, undefined, noData]))
    assert.isUndefined(acceptedAnswer("Reinis", "1992", [noData, noData]))
    assert.isUndefined(acceptedAnswer("Reinis", "1992", [cannotRead, cannotRead, cannotRead]))
    const other = "Irado's calendar service is not answering right now."
    assert.isUndefined(acceptedAnswer("Reinis", "1992", [other, other, other]))
    assert.isUndefined(acceptedAnswer("Irado", "0606", [other, other, other]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", ADMITTED_EMPTY, [noData, noData, noData]))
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
