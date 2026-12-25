/**
 * The latch the Kliko Groep live test really uses: `sample` called as `live.test.ts` calls it, with no latch, takes its
 * portal host's from `latchOf`, kept for the whole test file. A file of its own, so the file's latches start fresh and
 * no other case's stop carries in. Offline (`hostFakes.ts`); only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { client, maassluis, nameOf, oij, sampled, setUp } from "./hostFakes.ts"
import { latchOf } from "./liveClassify.ts"

describe("the Kliko Groep live test's own latch", () => {
  it.effect("is the host's: a 403 stops the portal's later samples unasked, the 30-home recheck included; the other portal keeps every home", () =>
    Effect.gen(function*() {
      yield* setUp
      const asked: Record<string, number> = {}
      const http = client({ [oij.portal.host]: "refuses" }, asked)
      const first = yield* sampled(oij, 3, http)
      const recheck = yield* sampled(oij, 30, http)
      assert.strictEqual(first.failed[0], "failed:refused: address: HTTP 403")
      assert.deepStrictEqual([recheck.tried, recheck.failed], [30, Arr.makeBy(30, () => LiveRefusal.stoppedAfter(nameOf(oij), 403))])
      assert.strictEqual(asked[oij.portal.host], 1, "the stopped host is asked nothing more")
      const other = yield* sampled(maassluis, 3, http)
      assert.deepStrictEqual([other.tried, other.failed, other.nextYear], [3, [], 3])
      assert.isTrue(latchOf(oij.id).refused())
      assert.isFalse(latchOf(maassluis.id).halted())
    }))
})
