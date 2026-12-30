/**
 * The latch the iCalendar live test really uses: `sample` called as `live.test.ts` calls it, with no latch, takes its
 * site host's from `latchOf`, kept for the whole test file. A file of its own, so the file's latches start fresh and
 * no other case's stop carries in. Offline (`hostFakes.ts`); only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { borsele, client, goes, hostOf, nameOf, sampled, setUp } from "./hostFakes.ts"
import { latchOf } from "./liveClassify.ts"

describe("the iCalendar live test's own latch", () => {
  it.effect("is the host's: a 403 stops the site's later samples unasked, a 30-home recheck included; the other site keeps every home", () =>
    Effect.gen(function*() {
      yield* setUp
      const asked: Record<string, number> = {}
      const http = client({ [hostOf(goes)]: "refuses" }, asked)
      const first = yield* sampled(goes, 3, http)
      const recheck = yield* sampled(goes, 30, http)
      assert.strictEqual(first.failed[0], "failed:refused: address: HTTP 403")
      assert.deepStrictEqual([recheck.tried, recheck.failed], [30, Arr.makeBy(30, () => LiveRefusal.stoppedAfter(nameOf(goes), 403))])
      assert.strictEqual(asked[hostOf(goes)], 1, "the stopped host is asked nothing more")
      const other = yield* sampled(borsele, 3, http)
      assert.deepStrictEqual([other.tried, other.failed, other.missedPlain], [3, [], 3])
      assert.isTrue(latchOf(goes.id).refused())
      assert.isFalse(latchOf(borsele.id).halted())
    }))
})
