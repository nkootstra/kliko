/**
 * The Ximmio live test's stop per host (`LiveRefusal`), offline (`hostFakes.ts`): a host that refuses (403 or 429),
 * drops every packet, or whose oracle requests fail that way is stopped after its first refusal or three homes in a
 * row it could not be reached for, whichever of its tenants they belong to; the other host keeps all its homes. Any
 * answer resets the count, a tenant's own `status: false` and an oracle answer it cannot read included. Each case has
 * latches of its own (`LiveRefusal.makeLatches`); the live test's default latch is `hostLatchDefault.test.ts`'s.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { client, meerlanden, type Mode, nameOf, sampled, setUp, twente, waardlanden } from "./hostFakes.ts"

const fresh = () => LiveRefusal.makeLatches((host) => `Ximmio at ${new URL(host).hostname}`)

const at = (modes: Partial<Record<string, Mode>>) => {
  const asked: Record<string, number> = {}
  return { modes, asked, http: client(modes, asked), latches: fresh() }
}

const isNetwork = (f: string) => /^failed:network: /.test(f)

describe("Ximmio's live test stops a host, never the other", () => {
  it.effect("a 403 stops the host after one request, for its other tenants too; the other host keeps every home", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [twente.host]: "refuses" })
      const refused = yield* sampled(twente, 3, http, latches(twente.host))
      assert.match(refused.failed[0] ?? "", /^failed:refused: .*\bHTTP 403\b/)
      assert.deepStrictEqual(refused.failed.slice(1), Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(twente), 403)))
      const sameHost = yield* sampled(waardlanden, 3, http, latches(waardlanden.host))
      assert.deepStrictEqual([sameHost.tried, sameHost.failed], [3, Arr.makeBy(3, () => LiveRefusal.stoppedAfter(nameOf(twente), 403))])
      assert.strictEqual(asked[twente.host], 1, "the refused home's second try and every later home ask nothing")
      const other = yield* sampled(meerlanden, 3, http, latches(meerlanden.host))
      assert.deepStrictEqual([other.tried, other.failed, other.sameDaysAsPublished], [3, [], 3])
    }))

  it.effect("three homes in a row unreachable stop the host, counted across its tenants with the other host's homes between", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [twente.host]: "down" })
      // As the live test runs them: one municipality after another, the hosts' tenants in the registry's order.
      const first = yield* sampled(twente, 1, http, latches(twente.host))
      yield* sampled(meerlanden, 1, http, latches(meerlanden.host))
      const second = yield* sampled(waardlanden, 1, http, latches(waardlanden.host))
      yield* sampled(meerlanden, 1, http, latches(meerlanden.host))
      assert.isFalse(latches(twente.host).halted(), "two in a row")
      const third = yield* sampled(twente, 1, http, latches(twente.host))
      assert.isTrue(Arr.every([...first.failed, ...second.failed, ...third.failed], isNetwork))
      assert.isTrue(latches(twente.host).halted(), "the third in a row stops it, whichever tenant it was")
      const before = asked[twente.host]
      const stopped = yield* sampled(waardlanden, 2, http, latches(waardlanden.host))
      assert.deepStrictEqual(stopped.failed, Arr.makeBy(2, () => LiveRefusal.unreachableAfter(nameOf(twente), "network")))
      assert.strictEqual(asked[twente.host], before, "nothing more asked of the stopped host")
      const other = yield* sampled(meerlanden, 3, http, latches(meerlanden.host))
      assert.deepStrictEqual([other.tried, other.failed], [3, []])
      assert.isFalse(latches(meerlanden.host).halted())
    }))

  it.effect("any answer resets the count: two unreachable homes, one that answers, two more, and the host still runs", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, http, latches } = at({ [twente.host]: "down" })
      const latch = latches(twente.host)
      yield* sampled(twente, 2, http, latch)
      modes[twente.host] = "up"
      assert.deepStrictEqual((yield* sampled(waardlanden, 1, http, latch)).failed, [])
      modes[twente.host] = "down"
      yield* sampled(twente, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after an answer, not three")
      yield* sampled(twente, 1, http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("a tenant's own status:false is the host's answer: it fails the home, resets the count and never stops the host", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, http, latches } = at({ [twente.host]: "down" })
      const latch = latches(twente.host)
      yield* sampled(twente, 2, http, latch)
      modes[twente.host] = "rejects164"
      const unknownCode = yield* sampled(twente, 3, http, latch)
      assert.deepStrictEqual(unknownCode.failed, Arr.makeBy(3, () => "failed:upstreamError: fetchAddress: rejected (code 164, the company code is unknown)"))
      modes[twente.host] = "rejects102"
      const rejected = yield* sampled(waardlanden, 3, http, latch)
      assert.deepStrictEqual(rejected.failed, Arr.makeBy(3, () => "failed:refused: fetchAddress: rejected (code 102, a required parameter is missing)"))
      assert.isFalse(latch.halted(), "six rejected homes stop nothing")
      modes[twente.host] = "down"
      yield* sampled(twente, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after the rejections, not three")
    }))

  it.effect("the oracle's own refusal stops the host too, named as the oracle's", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [twente.host]: "oracleRefuses" })
      const refused = yield* sampled(twente, 3, http, latches(twente.host))
      assert.deepStrictEqual(refused.failed, ["failed:refused: oracle: HTTP 403", ...Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(twente), 403))])
      assert.deepStrictEqual((yield* sampled(meerlanden, 2, http, latches(meerlanden.host))).failed, [])
    }))

  it.effect("an oracle request that hangs times out, and three such homes stop the host", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [twente.host]: "oracleHangs" })
      const hung = yield* sampled(twente, 4, http, latches(twente.host))
      assert.deepStrictEqual(hung.failed, [
        ...Arr.makeBy(3, () => "failed:timeout: oracle: no answer within 30 seconds"),
        LiveRefusal.unreachableAfter(nameOf(twente), "timeout")
      ])
    }))

  it.effect("an oracle answer it cannot read resets the count, like any answer", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, http, latches } = at({ [twente.host]: "down" })
      const latch = latches(twente.host)
      yield* sampled(twente, 2, http, latch)
      modes[twente.host] = "oracleUnreadable"
      assert.deepStrictEqual((yield* sampled(twente, 1, http, latch)).failed, ["failed:oracle unreadable"])
      modes[twente.host] = "down"
      yield* sampled(twente, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after the unreadable answer, not three")
      yield* sampled(twente, 1, http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("while every host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({})
      for (const tenant of [twente, waardlanden, meerlanden]) {
        const all = yield* sampled(tenant, 3, http, latches(tenant.host))
        assert.deepStrictEqual([all.tried, all.failed, all.sameDaysAsPublished], [3, [], 3], tenant.id)
      }
      assert.isFalse(latches(twente.host).halted() || latches(meerlanden.host).halted())
    }))
})
