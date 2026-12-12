/**
 * ROVA's JSON as the SDK reads it: a day is the date part of a midnight
 * timestamp, and anything else fails rather than shifting a day.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import { Wire } from "../src/index.ts"

const entry = (date: string) => [{ id: 1, date, wasteType: { id: 1, code: "GFT", title: "Gft" }, isIrregular: false }]
const decode = Schema.decodeUnknownExit(Wire.CalendarResponse)

describe("CalendarResponse", () => {
  it("reads a midnight timestamp as that day", () => {
    const exit = decode(entry("2027-01-13T00:00:00Z"))
    assert.isTrue(Exit.isSuccess(exit))
    if (Exit.isSuccess(exit)) assert.strictEqual(exit.value[0]?.date, "2027-01-13")
  })

  it.each(["2027-01-13T23:00:00Z", "2027-01-13T00:00:00+01:00", "2027-01-13", "2027-02-30T00:00:00Z", "13-01-2027"])(
    "refuses %s",
    (date) => assert.isTrue(Exit.isFailure(decode(entry(date))))
  )
})
