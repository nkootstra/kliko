/**
 * The latch the Ximmio live test really uses: `sample` called as `live.test.ts` calls it, with no latch, takes its
 * host's from `latchOf`, kept for the whole test file. A file of its own, so the file's latches start fresh and no
 * other case's stop carries in: Ximmio's hosts are two fixed ones (`Tenant.Host`), so a case cannot take a host of
 * its own. Offline (`hostFakes.ts`); only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { client, meerlanden, nameOf, sampled, setUp, twente, waardlanden } from "./hostFakes.ts"
import { latchOf } from "./liveClassify.ts"

describe("the Ximmio live test's own latch", () => {
  it.effect("is the host's: a 403 at one tenant stops the next tenant of that host unasked, and the other host keeps every home", () =>
    Effect.gen(function*() {
      yield* setUp
      const asked: Record<string, number> = {}
      const http = client({ [twente.host]: "refuses" }, asked)
      const atFirst = yield* sampled(twente, 3, http)
      const atSecond = yield* sampled(waardlanden, 3, http)
      assert.match(atFirst.failed[0] ?? "", /^failed:refused: .*\bHTTP 403\b/)
      assert.deepStrictEqual([atSecond.tried, atSecond.failed], [3, Arr.makeBy(3, () => LiveRefusal.stoppedAfter(nameOf(twente), 403))])
      assert.strictEqual(asked[twente.host], 1, "the second tenant asks the stopped host nothing")
      const other = yield* sampled(meerlanden, 3, http)
      assert.deepStrictEqual([other.tried, other.failed, other.sameDaysAsPublished], [3, [], 3])
      assert.isTrue(latchOf(waardlanden).refused())
      assert.isFalse(latchOf(meerlanden).halted())
    }))
})
