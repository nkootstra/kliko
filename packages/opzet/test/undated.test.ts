/**
 * The undated-stream judgement, offline: a fault is never filed as a reminder in the nightly summary.
 */
import { assert, describe, it } from "@effect/vitest"
import { judgeUndated, type UndatedTally } from "./undated.ts"

/** The judgement's failure as the nightly summary sees it: the first message, or none when it passes. */
const firstFailure = (tally: UndatedTally): string | undefined => {
  try {
    judgeUndated(tally, "best", "papier")
    return undefined
  } catch (error) {
    return `AssertionError: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** How the nightly summary sorts a failure under "Due" (`isDue` in `scripts/live-summary.ts`): by its first message. */
const filedAsDue = (tally: UndatedTally) => /^AssertionError: due[: ]/.test(firstFailure(tally) ?? "")

describe("judgeUndated", () => {
  it("passes while every home that lists the stream is told it is not published", () => {
    assert.isUndefined(firstFailure({ dated: 0, noted: 3, missing: 0 }))
  })

  it("is due once the deployment dates the stream, and nothing else is wrong", () => {
    assert.isTrue(filedAsDue({ dated: 2, noted: 1, missing: 0 }))
  })

  it("files a home without its note as a fault, even on a night the stream is also dated elsewhere", () => {
    assert.isFalse(filedAsDue({ dated: 1, noted: 0, missing: 1 }))
    assert.match(firstFailure({ dated: 1, noted: 0, missing: 1 }) ?? "", /is told its days are not published yet/)
  })

  it("fails when no home lists the stream at all", () => {
    assert.isFalse(filedAsDue({ dated: 0, noted: 0, missing: 0 }))
  })
})
