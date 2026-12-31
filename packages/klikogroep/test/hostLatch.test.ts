/**
 * The Kliko Groep live test's stop per portal host (`LiveRefusal`), offline (`hostFakes.ts`): a host that refuses (403
 * or 429), drops every packet, or whose oracle requests fail that way is stopped after its first refusal or three homes
 * in a row it could not be reached for; the other portal keeps all its homes. Any answer resets the count, Kliko Groep's
 * exact 412 for an unknown address and an oracle answer it cannot read included. Once stopped, a sample (the 30-home
 * 30-home recheck included) draws and asks nothing, and every home it wanted fails. Each case has latches of
 * its own; the live test's default latch is `hostLatchDefault.test.ts`'s.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import { LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import { readFileSync } from "node:fs"
import { client, maassluis, type Mode, nameOf, oij, sampled, setUp } from "./hostFakes.ts"
import { summarise } from "../../../scripts/live-summary.ts"
import { contractSignals, nightCounts, signalsSection } from "../../../scripts/live-signals.ts"
import { failedOf, oracleDays, oracleWord } from "./liveClassify.ts"

const fresh = () => LiveRefusal.makeLatches((host) => `Kliko Groep at ${new URL(host).hostname}`)

const at = (modes: Partial<Record<string, Mode>>) => {
  const asked: Record<string, number> = {}
  return { modes, asked, http: client(modes, asked), latches: fresh() }
}

const isNetwork = (f: string) => /^failed:network: /.test(f)
const host = oij.portal.host
const municipality = CoreTesting.testMunicipality
const local = { ...oij, served: [municipality], unlisted: oij.unlisted.map((u) => ({ ...u, municipality })) }

describe("Kliko Groep's live test stops a portal's host, never the other", () => {
  it.effect.each([["refuses", 403, "refused", 1], ["throttles", 429, "rateLimited", 4]] as const)("a host that %s (%i) is stopped after its first lookup; the other portal keeps every home", ([mode, status, reason, requests]) =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: mode })
      const refused = yield* sampled(oij, 3, http, latches(host))
      assert.deepStrictEqual(refused.failed, [`failed:${reason}: address: HTTP ${status}`, ...Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(oij), status))])
      // A 429 is tried again within the one lookup by the SDK itself (`Upstream`), a 403 is not.
      assert.strictEqual(asked[host], requests, "the refused home's second try and every later home ask nothing")
      const other = yield* sampled(maassluis, 3, http, latches(maassluis.portal.host))
      assert.deepStrictEqual([other.tried, other.failed, other.nextYear], [3, [], 3])
    }))

  it.effect("three homes in a row unreachable stop the host; the other portal's homes between them neither count nor reset", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "down" })
      const first = yield* sampled(oij, 2, http, latches(host))
      yield* sampled(maassluis, 1, http, latches(maassluis.portal.host))
      assert.isFalse(latches(host).halted(), "two in a row")
      const third = yield* sampled(oij, 2, http, latches(host))
      assert.isTrue(Arr.every([...first.failed, third.failed[0] ?? ""], isNetwork))
      assert.deepStrictEqual(third.failed.slice(1), [LiveRefusal.unreachableAfter(nameOf(oij), "network")])
      assert.isTrue(latches(host).halted())
      const before = { host: asked[host], pdok: asked["pdok"] }
      const later = yield* sampled(oij, 2, http, latches(host))
      assert.deepStrictEqual(later.failed, Arr.makeBy(2, () => LiveRefusal.unreachableAfter(nameOf(oij), "network")))
      assert.deepStrictEqual({ host: asked[host], pdok: asked["pdok"] }, before, "nothing drawn, nothing asked of the stopped host")
      assert.isFalse(latches(maassluis.portal.host).halted())
    }))

  it.effect("a 30-home recheck asks nothing once the host has stopped, and its 30 homes fail", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "down" })
      const night = yield* sampled(oij, 6, http, latches(host))
      // A night without next year's days asks 30 more homes (`live.test.ts`); a host that stopped is asked none of them.
      assert.strictEqual(night.nextYear, 0)
      const before = { host: asked[host], pdok: asked["pdok"] }
      const recheck = yield* sampled(oij, 30, http, latches(host))
      assert.deepStrictEqual([recheck.tried, recheck.failed], [30, Arr.makeBy(30, () => LiveRefusal.unreachableAfter(nameOf(oij), "network"))])
      assert.deepStrictEqual({ host: asked[host], pdok: asked["pdok"] }, before)
    }))

  it.effect("counts each confirmed 412 once in the summary, signals and history", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: "unknown" })
      const tally = yield* sampled(local, 6, http, latches(host))
      const report = { entry: "klikogroep", code: municipality.code, ...tally }
      assert.deepStrictEqual(report.failed, [])
      assert.strictEqual(report.missedPlain, 6)
      const { markdown } = summarise({ testResults: [] }, [report])
      assert.include(markdown, "| klikogroep | 9999 | 6 | 0 | 0 | 0 | 6 | 0 |")
      assert.include(markdown, "not found for 6 of 6 homes")
      assert.strictEqual(nightCounts([report], (s) => s, "december").areas[0]?.missed, 6)
    }))

  it.effect("distinguishes an exact unit in the municipality from a unit outside it without asking the portal", () =>
    Effect.gen(function*() {
      yield* setUp
      const asked: Record<string, number> = {}
      const http = client({}, asked, true)
      const latch = fresh()(host)
      const listed = yield* sampled(local, 1, http, latch)
      const outside = yield* sampled(oij, 1, http, latch)
      assert.deepStrictEqual([listed.unitRefused, listed.missedSuffix, listed.missedPlain], [1, 0, 0])
      assert.deepStrictEqual([outside.unitRefused, outside.missedSuffix, outside.missedPlain], [0, 1, 0])
      assert.isUndefined(asked[host])
    }))

  it.effect("any answer resets the count: Kliko Groep's 412 for unknown homes too", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, http, latches } = at({ [host]: "down" })
      const latch = latches(host)
      yield* sampled(oij, 2, http, latch)
      modes[host] = "unknown"
      assert.deepStrictEqual((yield* sampled(oij, 3, http, latch)).failed, [], "an unknown home is an answer, not a failure")
      modes[host] = "down"
      yield* sampled(oij, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after the 412s, not three")
      modes[host] = "up"
      assert.deepStrictEqual((yield* sampled(oij, 1, http, latch)).failed, [])
      modes[host] = "down"
      yield* sampled(oij, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after a calendar, not three")
      yield* sampled(oij, 1, http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("the oracle's own refusal stops the host too", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: "oracleRefuses" })
      const refused = yield* sampled(oij, 3, http, latches(host))
      assert.isTrue(LiveRefusal.isRefusal(refused.failed[0] ?? ""), refused.failed[0])
      assert.deepStrictEqual(refused.failed.slice(1), Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(oij), 403)))
      assert.deepStrictEqual((yield* sampled(maassluis, 2, http, latches(maassluis.portal.host))).failed, [])
    }))

  it.effect("an oracle request that hangs times out, and three such homes stop the host", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: "oracleHangs" })
      const hung = yield* sampled(oij, 4, http, latches(host))
      assert.deepStrictEqual(hung.failed, [
        ...Arr.makeBy(3, () => "failed:timeout: oracle: no answer within 30 seconds"),
        LiveRefusal.unreachableAfter(nameOf(oij), "timeout")
      ])
    }))

  it.effect("an oracle answer it cannot read resets the count, like any answer", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, http, latches } = at({ [host]: "down" })
      const latch = latches(host)
      yield* sampled(oij, 2, http, latch)
      modes[host] = "oracleUnreadable"
      assert.deepStrictEqual((yield* sampled(oij, 1, http, latch)).failed, ["failed:oracle HTTP 200, not JSON"])
      modes[host] = "down"
      yield* sampled(oij, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after the unreadable answer, not three")
      yield* sampled(oij, 1, http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("neighbour and own-answer lookups of the oracle: a 412 is `none`, a refusal stops the host, and once stopped nothing is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, asked, http, latches } = at({ [host]: "unknown" })
      const latch = latches(host)
      const lookup = () => latch.guard(oracleWord(oracleDays(oij.id, "0000ZZ", "1"), "none")).pipe(Effect.provideService(HttpClient.HttpClient, http))
      assert.strictEqual(yield* lookup(), "none")
      modes[host] = "refuses"
      assert.strictEqual(yield* lookup(), "failed:refused: oracle: HTTP 403")
      assert.isTrue(latch.refused())
      const before = asked[host]
      assert.strictEqual(yield* lookup(), LiveRefusal.stoppedAfter(nameOf(oij), 403))
      assert.strictEqual(asked[host], before)
    }))

  it.effect("while every host answers, nothing changes: every home asked, none stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({})
      for (const entry of [oij, maassluis]) {
        const all = yield* sampled(entry, 3, http, latches(entry.portal.host))
        assert.deepStrictEqual([all.tried, all.failed, all.nextYear, all.sameDaysAsKlikoGroep], [3, [], 3, 3], entry.id)
      }
      assert.isFalse(latches(host).halted() || latches(maassluis.portal.host).halted())
    }))
})

describe("the live test's wiring of the stop", () => {
  const source = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")

  it("samples through `sample`'s default latch, the recheck too, and asks neighbours and its own answers through the host's", () => {
    assert.include(source, "const tally = yield* sample(collector, area, samples)")
    assert.include(source, "yield* sample(collector, area, 30)")
    assert.include(source, "Effect.flatMap((s) => latch.guard(oracleWord(oracleDays(collector, s.input.postCode, String(s.input.houseNumber)), \"none\")))")
    assert.include(source, "latch.halted() ? Effect.void : Effect.sleep(\"2 seconds\")")
    assert.include(source, "const kliko = yield* latch.guard(")
    assert.include(source, "const site = yield* latch.guard(oracleWord(oracleDays(entry.id, sampled.input.postCode, \"99999\"), \"unknown\"))")
    assert.notInclude(source, "LiveSample.randomAddresses")
  })
})

/** The nightly summary's contract signals (`scripts/live-signals.ts`, which `scripts/live-summary.ts` prints) for report lines. */
const summary = (reports: ReadonlyArray<Record<string, unknown>>) => signalsSection(contractSignals(reports, (text) => text)).join("\n")

/**
 * A 403 or 429 the oracle meets refuses the whole host, so the summary files it under [refused], never [oracle]: as the
 * sampled home's failure, and as an own-answer or neighbour lookup's, which `live.test.ts` reports as failed.
 */
describe("the nightly summary files the oracle's refusal under [refused]", () => {
  it.effect.each([["oracleRefuses", 403], ["oracleThrottles", 429]] as const)("a sampled home the oracle's %s (%i) failed", ([mode, status]) =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: mode })
      const tally = yield* sampled(oij, 1, http, latches(host))
      const text = summary([{ entry: "klikogroep", code: "1509", ...tally }])
      assert.include(text, `[refused] klikogroep: refused HTTP ${status} (1 failed)`)
      assert.notInclude(text, "[oracle]")
    }))

  it.effect.each([["oracleRefuses", 403], ["oracleThrottles", 429]] as const)("an own-answer lookup the oracle's %s (%i) failed is reported as failed", ([mode, status]) =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: mode })
      const site = yield* latches(host).guard(oracleWord(oracleDays(oij.id, "0000ZZ", "99999"), "unknown")).pipe(Effect.provideService(HttpClient.HttpClient, http))
      const text = summary([{ entry: "klikogroep", code: "1509", stratum: "own answers", failed: failedOf([site]) }])
      assert.include(text, `[refused] klikogroep: refused HTTP ${status} (1 failed)`)
      assert.deepStrictEqual(failedOf(["unknown", "none", "AddressNotFound"]), [], "an answer is no failure")
    }))

  it("the live test reports its own answers and neighbours with the lookups that failed", () => {
    const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
    assert.include(live, "tried: outcomes.length, failed: failedOf(outcomes) })")
    assert.include(live, "report({ code: \"1509\", stratum: \"own answers\", failed: failedOf([kliko]) })\n      assert.strictEqual(kliko, \"AddressNotFound\")")
    assert.include(live, "report({ code: \"1509\", stratum: \"own answers\", failed: failedOf([site]) })\n      assert.strictEqual(site, \"unknown\"")
  })
})
