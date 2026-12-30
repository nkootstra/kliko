/**
 * The latch the MijnAfvalwijzer live test really uses: `sample` called as `live.test.ts` calls it, with no latch,
 * takes `siteLatch`, kept for the whole test file. A file of its own, so that latch starts fresh: the site has one
 * host, so a case cannot take a host of its own. Offline (`hostFakes.ts`); only 0000ZZ, Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { first, HOST_NAME, hostFor, rotterdam, sampled, second, setUp } from "./hostFakes.ts"
import { siteLatch } from "./liveClassify.ts"

describe("the MijnAfvalwijzer live test's own latch", () => {
  it.effect("is the host's: a 403 in one municipality stops every later one, Rotterdam's partial path too, unasked", () =>
    Effect.gen(function*() {
      yield* setUp
      const site = hostFor(first, "refuses")
      const atFirst = yield* sampled(first, 2, site.http)
      assert.isTrue(Arr.every(atFirst.failed, (f) => /\bHTTP 403\b/.test(f)), atFirst.failed.join("; "))
      const later = [hostFor(second), hostFor(rotterdam)] as const
      const atSecond = yield* sampled(second, 3, later[0].http)
      const atRotterdam = yield* sampled(rotterdam, 3, later[1].http)
      for (const tally of [atSecond, atRotterdam]) {
        assert.deepStrictEqual([tally.tried, tally.failed], [3, Arr.makeBy(3, () => LiveRefusal.stoppedAfter(HOST_NAME, 403))])
      }
      assert.deepStrictEqual([later[0].asked.count, later[1].asked.count], [0, 0], "nothing more asked of the host")
      assert.isTrue(siteLatch.refused())
    }))
})
