/**
 * The production smoke test (`scripts/smoke.ts`) counts an answer the owner accepted for some homes apart,
 * never as a failure, only when all three pickup tools give it, and only for the platform it was accepted for.
 * The smoke asks the pickup tools only after a lookup succeeded, so a failed lookup is never accepted here.
 */
import { assert, describe, it } from "@effect/vitest"
import { acceptedAnswer } from "../../../scripts/smoke.ts"

const cannotRead = "Kliko cannot read Testcollector's calendar"

describe("smoke: answers accepted for some homes", () => {
  it("BurgerPortaal's lasting \"cannot read\" on all three pickup tools is accepted", () => {
    assert.isDefined(acceptedAnswer("BurgerPortaal", [cannotRead, cannotRead, cannotRead]))
  })

  it("is not accepted when any pickup tool answered otherwise", () => {
    assert.isUndefined(acceptedAnswer("BurgerPortaal", [cannotRead, undefined, cannotRead]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", [cannotRead, cannotRead, "Testcollector's calendar service is not answering right now."]))
  })

  it("is not accepted for another platform, nor for a temporary outage", () => {
    assert.isUndefined(acceptedAnswer("Opzet", [cannotRead, cannotRead, cannotRead]))
    const outage = "Testcollector's calendar service is not answering right now."
    assert.isUndefined(acceptedAnswer("BurgerPortaal", [outage, outage, outage]))
  })

  it("Reinis's exact \"not answering right now\" on all three pickup tools is accepted", () => {
    const noData = "Reinis's calendar service is not answering right now."
    assert.isDefined(acceptedAnswer("Reinis", [noData, noData, noData]))
  })

  it("Reinis's is not accepted on fewer than three tools, with other words, or for another platform", () => {
    const noData = "Reinis's calendar service is not answering right now."
    assert.isUndefined(acceptedAnswer("Reinis", [noData, undefined, noData]))
    assert.isUndefined(acceptedAnswer("Reinis", [noData, noData]))
    assert.isUndefined(acceptedAnswer("Reinis", [cannotRead, cannotRead, cannotRead]))
    const other = "Irado's calendar service is not answering right now."
    assert.isUndefined(acceptedAnswer("Reinis", [other, other, other]))
    assert.isUndefined(acceptedAnswer("Irado", [other, other, other]))
    assert.isUndefined(acceptedAnswer("BurgerPortaal", [noData, noData, noData]))
  })
})
