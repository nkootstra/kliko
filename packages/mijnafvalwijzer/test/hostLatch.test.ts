/**
 * The MijnAfvalwijzer live test's stop (`LiveRefusal`), offline (`hostFakes.ts`): one host for every entry, stopped
 * after its first refusal or three homes in a row it could not be reached for, whichever entry they belong to. Any
 * answer resets the count: a page no reader can read, a 404 from the oracle, the site's own answer behind Rotterdam's
 * `NotListed`. Every read path has a case: the SDK, the page read again, and the site's answer behind `NotListed`.
 * Each case has a latch of its own; the live test's default is `hostLatchDefault.test.ts`'s.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { first, HOST_NAME, hostFor, rotterdam, sampled, second, setUp } from "./hostFakes.ts"

const fresh = () => LiveRefusal.makeLatch(HOST_NAME)
const isNetwork = (f: string) => /^failed:network: /.test(f)
const refused = LiveRefusal.stoppedAfter(HOST_NAME, 403)

describe("MijnAfvalwijzer's live test stops its one host", () => {
  it.effect("a 403 stops the host for every entry; homes asked at once each fail, and no more is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const latch = fresh()
      const site = hostFor(first, "refuses")
      // Two homes at a time, as the live test judges a full calendar: both may be under way when the 403 falls.
      const atFirst = yield* sampled(first, 4, site.http, latch)
      assert.strictEqual(atFirst.tried, 4)
      assert.match(atFirst.failed[0] ?? "", /^failed:refused: page: HTTP 403\b/)
      assert.isTrue(Arr.every(atFirst.failed, (f) => /^failed:refused: page: HTTP 403\b/.test(f) || f === refused), atFirst.failed.join("; "))
      assert.strictEqual(atFirst.failed.length, 4, "every home is counted as failed")
      assert.isAtMost(site.asked.count, 2, "at most the two homes already under way asked")
      const other = hostFor(second, "up")
      const atSecond = yield* sampled(second, 3, other.http, latch)
      assert.deepStrictEqual([atSecond.tried, atSecond.failed], [3, Arr.makeBy(3, () => refused)])
      assert.strictEqual(other.asked.count, 0, "the next entry asks the stopped host nothing")
    }))

  it.effect("three homes in a row unreachable stop the host, counted across entries", () =>
    Effect.gen(function*() {
      yield* setUp
      const latch = fresh()
      const down = hostFor(first, "down")
      const atFirst = yield* sampled(first, 2, down.http, latch)
      assert.isTrue(Arr.every(atFirst.failed, isNetwork))
      assert.isFalse(latch.halted(), "two in a row")
      // Two homes at a time: the home under way beside the third still fails on its own network failure.
      const atSecond = yield* sampled(second, 4, hostFor(second, "down").http, latch)
      const own = Arr.filter(atSecond.failed, isNetwork).length
      assert.isTrue(own >= 1 && own <= 2, atSecond.failed.join("; "))
      assert.deepStrictEqual(atSecond.failed.slice(own), Arr.makeBy(4 - own, () => LiveRefusal.unreachableAfter(HOST_NAME, "network")))
      assert.isTrue(latch.halted())
      const after = hostFor(rotterdam, "up")
      const atRotterdam = yield* sampled(rotterdam, 2, after.http, latch)
      assert.deepStrictEqual(atRotterdam.failed, Arr.makeBy(2, () => LiveRefusal.unreachableAfter(HOST_NAME, "network")))
      assert.strictEqual(after.asked.count, 0)
    }))

  it.effect("any answer resets the count: two unreachable homes, one that answers, two more, and the host still runs", () =>
    Effect.gen(function*() {
      yield* setUp
      const latch = fresh()
      const site = hostFor(first, "down")
      yield* sampled(first, 2, site.http, latch)
      site.mode.now = "up"
      assert.deepStrictEqual((yield* sampled(first, 1, site.http, latch)).failed, [])
      site.mode.now = "down"
      yield* sampled(first, 2, site.http, latch)
      assert.isFalse(latch.halted(), "two in a row after an answer, not three")
      yield* sampled(first, 1, site.http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("a page no reader can read is an answer: it fails the home and resets the count", () =>
    Effect.gen(function*() {
      yield* setUp
      const latch = fresh()
      const site = hostFor(first, "down")
      yield* sampled(first, 2, site.http, latch)
      site.mode.now = "unreadable"
      const unreadable = yield* sampled(first, 1, site.http, latch)
      assert.match(unreadable.failed[0] ?? "", /^failed:unreadable: page: /)
      site.mode.now = "oracleUnreadable"
      const oracleUnreadable = yield* sampled(first, 1, site.http, latch)
      assert.deepStrictEqual([oracleUnreadable.failed, oracleUnreadable.differentDays.length], [[], 1], "the oracle reads no day: a difference, not a failure")
      site.mode.now = "down"
      yield* sampled(first, 2, site.http, latch)
      assert.isFalse(latch.halted(), "two in a row after the unreadable pages, not three")
      yield* sampled(first, 1, site.http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("the page read again for the oracle: its 403 stops the host, its 404 resets the count, and a hang times out", () =>
    Effect.gen(function*() {
      yield* setUp
      const site = hostFor(first, "oracle404")
      const latch = fresh()
      assert.deepStrictEqual((yield* sampled(first, 1, site.http, latch)).failed, ["failed:oracle HTTP 404"])
      site.mode.now = "oracleHangs"
      const hung = yield* sampled(first, 2, site.http, latch)
      assert.deepStrictEqual(hung.failed, Arr.makeBy(2, () => "failed:timeout: oracle: no answer within 30 seconds"))
      assert.isFalse(latch.halted())
      site.mode.now = "oracleRefuses"
      const stopped = yield* sampled(first, 2, site.http, latch)
      assert.strictEqual(stopped.failed[0], "failed:refused: oracle: HTTP 403")
      assert.isTrue(latch.refused())
    }))

  it.effect("Rotterdam's NotListed path: the site's own answer, its 404 an answer, its 403 the host's refusal, a hang the host's timeout", () =>
    Effect.gen(function*() {
      yield* setUp
      const site = hostFor(rotterdam, "up")
      const latch = fresh()
      const listed = yield* sampled(rotterdam, 2, site.http, latch)
      assert.deepStrictEqual([listed.notListed, listed.failed], [2, []], "the site itself does not know the home")
      site.mode.now = "down"
      yield* sampled(rotterdam, 2, site.http, latch)
      site.mode.now = "oracle404"
      assert.deepStrictEqual((yield* sampled(rotterdam, 1, site.http, latch)).failed, ["failed:oracle status 404"])
      site.mode.now = "down"
      yield* sampled(rotterdam, 2, site.http, latch)
      assert.isFalse(latch.halted(), "the oracle's 404 reset the count")
      site.mode.now = "oracleHangs"
      const hung = yield* sampled(rotterdam, 2, site.http, latch)
      assert.deepStrictEqual(hung.failed, ["failed:timeout: oracle: no answer within 30 seconds", LiveRefusal.unreachableAfter(HOST_NAME, "timeout")])
      const refusing = fresh()
      site.mode.now = "oracleRefuses"
      const stopped = yield* sampled(rotterdam, 3, site.http, refusing)
      assert.deepStrictEqual(stopped.failed, ["failed:refused: oracle: HTTP 403", refused, refused])
    }))

  it.effect("while the host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const latch = fresh()
      for (const entry of [first, second]) {
        const all = yield* sampled(entry, 3, hostFor(entry).http, latch)
        assert.deepStrictEqual([all.tried, all.failed, all.nextYear], [3, [], 3], entry.id)
      }
      assert.strictEqual((yield* sampled(rotterdam, 3, hostFor(rotterdam).http, latch)).notListed, 3)
      assert.isFalse(latch.halted())
    }))
})
