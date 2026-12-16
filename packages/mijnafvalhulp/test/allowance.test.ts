/**
 * Terneuzen's allowance (`allowance.ts`, the owner's decision of 16 December
 * 2026): at most 1 in 30 sampled homes may be shown Afvalhulp's other page
 * in place of their calendar; a nightly sample that breaks it is rechecked
 * at 30 fresh homes; nothing else is admitted.
 */
import { assert, describe, it } from "@effect/vitest"
import { allowanceVerdict, diagnosable, isNoCalendar } from "./allowance.ts"

const homes = (nextYear: number, noCalendar: number) => ({ nextYear, noCalendar })

describe("Terneuzen's allowance", () => {
  it("passes 1 home without a calendar in 30, and fails 2 in a proof run of 30", () => {
    assert.strictEqual(allowanceVerdict(homes(29, 1), 30, "first"), "pass")
    assert.strictEqual(allowanceVerdict(homes(28, 2), 30, "first"), "fail")
    assert.strictEqual(allowanceVerdict(homes(30, 0), 30, "first"), "pass")
  })

  it("counts homes, not addresses asked: 1 in 24 homes fails a proof run", () => {
    assert.strictEqual(allowanceVerdict(homes(23, 1), 30, "first"), "fail")
  })

  it("rechecks a nightly sample that breaks it, and judges the recheck alone", () => {
    assert.strictEqual(allowanceVerdict(homes(5, 1), 6, "first"), "recheck")
    assert.strictEqual(allowanceVerdict(homes(29, 1), 90, "recheck"), "pass")
    assert.strictEqual(allowanceVerdict(homes(28, 2), 90, "recheck"), "fail")
  })

  it("a recheck with fewer than 30 homes is too few to judge", () => {
    assert.strictEqual(allowanceVerdict(homes(20, 0), 90, "recheck"), "tooFew")
  })

  it("diagnoses only a calendar page the collector could not read", () => {
    assert.isTrue(diagnosable({ _tag: "CollectorUnavailable", detail: "page: unreadable response" }))
    // Another operation, an HTTP status or a timeout on the page: drift or an outage, never the allowance.
    assert.isFalse(diagnosable({ _tag: "CollectorUnavailable", detail: "calendar: unreadable response" }))
    assert.isFalse(diagnosable({ _tag: "CollectorUnavailable", detail: "page: HTTP 500" }))
    assert.isFalse(diagnosable({ _tag: "CollectorUnavailable", detail: "page: timed out" }))
    assert.isFalse(diagnosable({ _tag: "CollectorUnavailable", detail: "submit: unreadable response (page: unreadable response)" }))
    assert.isFalse(diagnosable({ _tag: "AddressNotFound" }))
  })

  it("counts only Afvalhulp's other page, seen now and again 30 seconds later", () => {
    assert.isTrue(isNoCalendar({ now: "not a calendar page", later: "not a calendar page" }))
    // Read 30 seconds later: transient, not this home's missing calendar.
    assert.isFalse(isNoCalendar({ now: "not a calendar page", later: "found" }))
    assert.isFalse(isNoCalendar({ now: "found", later: "not a calendar page" }))
    // A calendar page in a form the SDK does not know, or about another address: drift, never admitted.
    assert.isFalse(isNoCalendar({ now: "the page's address heading is not in the form the SDK knows", later: "the page's address heading is not in the form the SDK knows" }))
    assert.isFalse(isNoCalendar({ now: "the page's title names no municipality", later: "the page's title names no municipality" }))
    assert.isFalse(isNoCalendar({ now: "the page names another number or postcode", later: "the page names another number or postcode" }))
    assert.isFalse(isNoCalendar({ now: "TransportError", later: "TransportError" }))
  })
})
