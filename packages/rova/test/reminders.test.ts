/** The ROVA reminders' predicates: a move and a dated start, across their dates. */
import { assert, describe, it } from "@effect/vitest"
import { Municipality, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Reminders from "./reminders.ts"

const d = PlainDate.PlainDate.make

describe("ROVA's reminders", () => {
  it("a move is due from its date, or as soon as ROVA lists the municipality", () => {
    assert.isFalse(Reminders.moveDue("2027-07-01", d("2027-06-30"), false))
    assert.isTrue(Reminders.moveDue("2027-07-01", d("2027-07-01"), false))
    assert.isTrue(Reminders.moveDue("2027-07-01", d("2026-12-15"), true), "listed early: due now")
  })

  it("a dated start has passed from the day after its first day, as the shared check counts it", () => {
    assert.isFalse(Reminders.startPassed("2027-01-01", d("2026-12-31")))
    assert.isFalse(Reminders.startPassed("2027-01-01", d("2027-01-01")), "not on the switch day")
    assert.isTrue(Reminders.startPassed("2027-01-01", d("2027-01-02")))
    const testdorp = Municipality.make("9999", "Testdorp")
    const collectors = [{ id: "rova", name: "ROVA", coverage: { served: [testdorp], excluded: [], starts: [{ municipality: testdorp, firstDay: d("2027-01-01") }] } }]
    for (const day of ["2026-12-31", "2027-01-01", "2027-01-02"]) {
      assert.strictEqual(Reminders.startPassed("2027-01-01", d(day)), CoreTesting.startsPassed(collectors, d(day)).length > 0, day)
    }
  })
})
