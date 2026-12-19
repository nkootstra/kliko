/**
 * The dated rechecks of left-out municipalities: due only after their date,
 * and only for a municipality the registry really leaves out.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import { Registry } from "../src/index.ts"
import { RECHECKS, recheckDue } from "./rechecks.ts"

describe("rechecks", () => {
  it("is not due on or before its date, and due from the day after", () => {
    assert.isFalse(recheckDue("2027-01-01", "2026-12-18"))
    assert.isFalse(recheckDue("2027-01-01", "2027-01-01"))
    assert.isTrue(recheckDue("2027-01-01", "2027-01-02"))
  })

  it("names only municipalities the registry leaves out, never one it serves", () => {
    const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
    const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))
    Arr.forEach(RECHECKS, (r) => {
      assert.include(excluded, r.code, `${r.name} is left out`)
      assert.notInclude(served, r.code, `${r.name} is not served`)
    })
  })

  it("keeps Edam-Volendam's date in step with its reason", () => {
    const edam = Arr.findFirst(Arr.flatMap(Registry.entries, (e) => e.excluded), (x) => x.municipality.code === "0385")
    assert.isTrue(Option.exists(edam, (x) => x.reason.includes("only on 1 January")))
    assert.deepStrictEqual(Arr.map(Arr.filter(RECHECKS, (r) => r.code === "0385"), (r) => r.from), ["2027-01-01"])
  })
})
