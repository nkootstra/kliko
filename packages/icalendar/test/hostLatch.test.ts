/**
 * The iCalendar live test's stop per site host (`LiveRefusal`), offline (`hostFakes.ts`): a site that refuses (403),
 * drops every packet, or whose oracle or form requests fail that way is stopped after its first refusal or three homes
 * in a row it could not be reached for; the other site keeps all its homes. Any answer resets the count: the site's
 * redirect for a home it does not know, its form's "unknown", and a PDF the oracle cannot read. Once stopped, a sample
 * (a recheck included) draws and asks nothing, and every home it wanted fails. Each case has latches of its own; the
 * live test's default latch is `hostLatchDefault.test.ts`'s.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address } from "@kliko/core"
import { LiveOutcome, LiveRefusal } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import { TestClock } from "effect/testing"
import { readFileSync } from "node:fs"
import { ICalendar, type Registry, toCollector } from "../src/index.ts"
import { borsele, client, goes, hostOf, type Mode, nameOf, sampled, sdkLayer, setUp } from "./hostFakes.ts"
import { contractSignals, nightCounts, signalsSection } from "../../../scripts/live-signals.ts"
import { controlFailures, failedOf } from "./liveClassify.ts"
import { type Control, FORMS, formKnows } from "./siteForm.ts"

const fresh = () => LiveRefusal.makeLatches((host) => `iCalendar at ${new URL(host).hostname}`)

const at = (modes: Partial<Record<string, Mode>>, house = { number: 2 }) => {
  const asked: Record<string, number> = {}
  return { modes, asked, house, http: client(modes, asked, house), latches: fresh() }
}

const host = hostOf(goes)
const other = hostOf(borsele)
const isNetwork = (f: string) => /^failed:network: /.test(f)

describe("iCalendar's live test stops a site's host, never the other", () => {
  it.effect.each([["refuses", 403, "refused", 1], ["throttles", 429, "rateLimited", 4]] as const)("a host that %s (%i) is stopped after its first lookup; the other site keeps every home", ([mode, status, reason, requests]) =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: mode })
      const refused = yield* sampled(goes, 3, http, latches(host))
      assert.deepStrictEqual(refused.failed, [`failed:${reason}: address: HTTP ${status}`, ...Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(goes), status))])
      // A 429 is tried again within the one lookup by the SDK itself (`Upstream`), a 403 is not.
      assert.strictEqual(asked[host], requests, "the refused home's second try and every later home ask nothing")
      const kept = yield* sampled(borsele, 3, http, latches(other))
      assert.deepStrictEqual([kept.tried, kept.failed, kept.missedPlain], [3, [], 3])
    }))

  it.effect("a refused calendar file stops the host at once, and nothing more is asked to explain it", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "filesRefused" }, { number: 1 })
      const refused = yield* sampled(goes, 3, http, latches(host))
      assert.deepStrictEqual(refused.failed, ["failed:refused: calendar: HTTP 403", ...Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(goes), 403))])
      assert.strictEqual(asked[host], 2, "the page and the refused file: no oracle page, file or SDK year asked after the refusal")
    }))

  it.effect("calendar files it cannot reach stop the host after three homes, and nothing more is asked to explain them", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "filesDown" }, { number: 1 })
      const down = yield* sampled(goes, 4, http, latches(host))
      assert.deepStrictEqual(down.failed, [...Arr.makeBy(3, () => "failed:network: calendar: network"), LiveRefusal.unreachableAfter(nameOf(goes), "network")])
      assert.strictEqual(asked[host], 30, "each try the SDK's page and its tries at a file: no oracle page, file or SDK year asked after it")
    }))

  it.effect("three homes in a row unreachable stop the host; later samples draw and ask nothing; the other site is not stopped", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "down" })
      const first = yield* sampled(goes, 2, http, latches(host))
      yield* sampled(borsele, 1, http, latches(other))
      assert.isFalse(latches(host).halted(), "two in a row")
      const third = yield* sampled(goes, 2, http, latches(host))
      assert.isTrue(Arr.every([...first.failed, third.failed[0] ?? ""], isNetwork))
      assert.deepStrictEqual(third.failed.slice(1), [LiveRefusal.unreachableAfter(nameOf(goes), "network")])
      const before = { host: asked[host], pdok: asked["pdok"] }
      const later = yield* sampled(goes, 2, http, latches(host))
      assert.deepStrictEqual(later.failed, Arr.makeBy(2, () => LiveRefusal.unreachableAfter(nameOf(goes), "network")))
      assert.deepStrictEqual({ host: asked[host], pdok: asked["pdok"] }, before, "nothing drawn, nothing asked of the stopped host")
      assert.isFalse(latches(other).halted())
    }))

  it.effect("a 30-home recheck asks nothing once the host has stopped, and its 30 homes fail", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "down" })
      const night = yield* sampled(goes, 4, http, latches(host))
      assert.strictEqual(night.nextYear, 0)
      const before = { host: asked[host], pdok: asked["pdok"] }
      const recheck = yield* sampled(goes, 30, http, latches(host))
      assert.deepStrictEqual([recheck.tried, recheck.failed], [30, Arr.makeBy(30, () => LiveRefusal.unreachableAfter(nameOf(goes), "network"))])
      assert.deepStrictEqual({ host: asked[host], pdok: asked["pdok"] }, before)
    }))

  it.effect("any answer resets the count: the site's redirect and its form for an unknown home, and a PDF the oracle cannot read", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, house, http, latches } = at({ [host]: "down" })
      const latch = latches(host)
      yield* sampled(goes, 2, http, latch)
      modes[host] = "up"
      const unknown = yield* sampled(goes, 1, http, latch)
      assert.deepStrictEqual([unknown.failed, unknown.missedPlain], [[], 1], "an unknown home is an answer, not a failure")
      modes[host] = "down"
      yield* sampled(goes, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after the unknown home, not three")
      modes[host] = "up"
      house.number = 1
      assert.deepStrictEqual((yield* sampled(goes, 1, http, latch)).failed, ["failed:oracle pdf HTTP 404"])
      modes[host] = "down"
      yield* sampled(goes, 2, http, latch)
      assert.isFalse(latch.halted(), "two in a row after the unreadable PDF, not three")
      yield* sampled(goes, 1, http, latch)
      assert.isTrue(latch.halted())
    }))

  it.effect("the oracle's own refusal stops the host: its result page's, and the address form's", () =>
    Effect.gen(function*() {
      yield* setUp
      for (const [number, first] of [[1, "failed:refused: oracle: HTTP 403"], [2, "failed:refused: oracle: HTTP 403"]] as const) {
        const { http, latches } = at({ [host]: "oracleRefuses" }, { number })
        const refused = yield* sampled(goes, 3, http, latches(host))
        assert.deepStrictEqual(refused.failed, [first, ...Arr.makeBy(2, () => LiveRefusal.stoppedAfter(nameOf(goes), 403))])
        const kept = yield* sampled(borsele, 2, http, latches(other))
        assert.isTrue(kept.tried === 2 && kept.failed.every((f) => !f.startsWith("failed:stopped")) && !latches(other).halted(), `home ${number}: the other site asked`)
      }
    }))

  it.effect("an oracle or form request that hangs times out, and three such homes stop the host", () =>
    Effect.gen(function*() {
      yield* setUp
      for (const number of [1, 2]) {
        const { http, latches } = at({ [host]: "oracleHangs" }, { number })
        const hung = yield* sampled(goes, 4, http, latches(host))
        assert.deepStrictEqual(hung.failed, [
          ...Arr.makeBy(3, () => "failed:timeout: oracle: no answer within 30 seconds"),
          LiveRefusal.unreachableAfter(nameOf(goes), "timeout")
        ], `home ${number}`)
      }
    }))

  it.effect("neighbour and own-answer lookups: a redirect is AddressNotFound, a refusal stops the host, and once stopped nothing is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, asked, http, latches } = at({})
      const latch = latches(host)
      const lookup = () => latch.guard(findOne(goes, http))
      assert.strictEqual(yield* lookup(), "AddressNotFound")
      modes[host] = "refuses"
      assert.strictEqual(yield* lookup(), "failed:refused: address: HTTP 403")
      assert.isTrue(latch.refused())
      const before = asked[host]
      assert.strictEqual(yield* lookup(), LiveRefusal.stoppedAfter(nameOf(goes), 403))
      assert.strictEqual(asked[host], before)
    }))

  it.effect("the run's form control asks through the host's latch: a refused or hung form counts there, and once stopped nothing is asked", () =>
    Effect.gen(function*() {
      yield* setUp
      const { modes, asked, http, latches } = at({ [host]: "oracleRefuses" })
      const latch = latches(host)
      assert.strictEqual(yield* control(latch, http), "error: failed:refused: oracle: HTTP 403")
      assert.isTrue(latch.refused())
      const before = asked[host]
      assert.strictEqual(yield* control(latch, http), `error: ${LiveRefusal.stoppedAfter(nameOf(goes), 403)}`)
      assert.strictEqual(asked[host], before)
      const hung = latches(other)
      modes[other] = "oracleHangs"
      const words = [yield* control(hung, http, borsele), yield* control(hung, http, borsele), yield* control(hung, http, borsele)]
      assert.deepStrictEqual(words, Arr.makeBy(3, () => "error: failed:timeout: oracle: no answer within 30 seconds"))
      assert.isTrue(hung.halted())
    }))

  it.effect("the form's own page refusing a home the form knows reads as a refusal and stops the host", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({ [host]: "formPageRefused" })
      const latch = latches(host)
      assert.strictEqual(yield* control(latch, http), "error: failed:refused: oracle: HTTP 403")
      assert.isTrue(latch.refused())
      const before = asked[host]
      assert.strictEqual(yield* control(latch, http), `error: ${LiveRefusal.stoppedAfter(nameOf(goes), 403)}`)
      assert.strictEqual(asked[host], before)
    }))

  it.effect("while every host answers, nothing changes: every home asked, none stopped, two requests a home", () =>
    Effect.gen(function*() {
      yield* setUp
      const { asked, http, latches } = at({})
      for (const entry of [borsele, goes]) {
        const all = yield* sampled(entry, 3, http, latches(hostOf(entry)))
        assert.deepStrictEqual([all.tried, all.failed, all.missedPlain, all.formControl], [3, [], 3, ["none found"]], entry.id)
        // Each home twice: PDOK's register pages aside, the SDK's page (a redirect) and the form (unknown).
        assert.strictEqual(asked[hostOf(entry)], 6, entry.id)
      }
      assert.isFalse(latches(host).halted() || latches(other).halted())
    }))
})

/** One lookup as `live.test.ts`'s neighbours and own answers make it: the SDK's `findAddresses`, reduced to a tag. */
const findOne = (entry: Registry.Entry, http: HttpClient.HttpClient) =>
  Effect.gen(function*() {
    const c = toCollector(entry, yield* ICalendar)
    return yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "2" })).pipe(
      Effect.flatMap(c.findAddresses),
      Effect.map(() => "found"),
      Effect.catch((e) => Effect.succeed(e._tag === "CollectorUnavailable" ? LiveOutcome.failed(e) : e._tag))
    )
  }).pipe(Effect.provide(sdkLayer(http)))

/** The run's form control as `sample` asks it (pinned below), about a home Kliko found, on TestClock. */
const control = (latch: LiveRefusal.Latch, http: HttpClient.HttpClient, entry: Registry.Entry = goes) =>
  Effect.gen(function*() {
    const form = FORMS[entry.id]
    if (form === undefined) return assert.fail(`no form for ${entry.id}`)
    const asking = yield* Effect.forkChild(formKnows(form, { postCode: "0000ZZ", houseNumber: 1 }).pipe(
      Effect.map((known) => (known ? "known" : "unknown")),
      Effect.catch((e) => Effect.succeed(e._tag === "OracleFailure" ? e.outcome : e.reason)),
      (word) => Effect.map(latch.guard(word), (w): Control => (w === "known" || w === "unknown" ? w : `error: ${w}`)),
      Effect.provideService(HttpClient.HttpClient, http)
    ))
    yield* TestClock.adjust("31 seconds")
    return yield* Fiber.join(asking)
  })

/**
 * The live test is skipped offline, so its wiring of the latch is pinned in its source: every sample through `sample`
 * (whose default is `latchOf`), the neighbours, own answers and the form control through the host's latch.
 */
describe("the live test asks each site through its host's latch", () => {
  const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
  const classify = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8")

  it("every sample goes through `sample`, and nothing draws past it", () => {
    assert.include(live, "const tally = yield* sample(collector, { code: municipality.code }, samples)")
    assert.include(live, "LiveSample.recheckSample((n) => sample(collector, { code: municipality.code }, n))")
    assert.include(live, "const tally = yield* sample(\"goes\", area, samples)")
    assert.include(live, "const recheck = yield* sample(\"goes\", area, LiveSample.RECHECK_HOMES)")
    assert.notInclude(live, "LiveSample.randomAddresses(area")
  })

  it("the neighbours and own answers ask through the host's latch, mapping an unavailable site to its outcome", () => {
    assert.strictEqual(live.split("const latch = latchOf(collectorId)").length - 1, 2)
    assert.strictEqual(live.split("latch.guard(Effect.orDie(Address.toQuery(").length - 1, 2)
    assert.strictEqual(live.split("=== \"CollectorUnavailable\" ? LiveOutcome.failed(").length - 1, 2)
    assert.include(live, "Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(\"2 seconds\"))")
    assert.include(live, "Effect.tap(() => latch.halted() ? Effect.void : Effect.sleep(\"1 second\"))")
  })

  it("the form control asks through the host's latch", () => {
    assert.include(classify, "(word) => Effect.map(latch.guard(word), (w): Control => (w === \"known\" || w === \"unknown\" ? w : `error: ${w}`))")
  })
})

/** The nightly summary's contract signals (`scripts/live-signals.ts`, which `scripts/live-summary.ts` prints) for report lines. */
const summary = (reports: ReadonlyArray<Record<string, unknown>>) => signalsSection(contractSignals(reports, (text) => text)).join("\n")

const code = goes.served[0]!.code

/**
 * A 403 or 429 the oracle meets refuses the whole host, so the summary files it under [refused], never [oracle]: the
 * result page's and the form's for a sampled home, the form control's (a failed lookup in the sample's line), and an
 * own-answer or neighbour lookup's, which `live.test.ts` reports as failed.
 */
describe("the nightly summary files the oracle's refusal under [refused]", () => {
  it.effect.each([["oracleRefuses", 403, 1], ["oracleRefuses", 403, 2], ["oracleThrottles", 429, 1], ["oracleThrottles", 429, 2]] as const)(
    "a sampled home the oracle's %s (%i) failed, home %i (1: result page, 2: form)",
    ([mode, status, number]) =>
      Effect.gen(function*() {
        yield* setUp
        const { http, latches } = at({ [host]: mode }, { number })
        const tally = yield* sampled(goes, 1, http, latches(host))
        const text = summary([{ entry: "icalendar", code, ...tally }])
        assert.include(text, `[refused] icalendar: refused HTTP ${status} (1 failed)`)
        assert.notInclude(text, "[oracle]")
      })
  )

  it.effect.each([["oracleRefuses", 403], ["oracleThrottles", 429], ["formPageRefused", 403]] as const)("a form control the form's %s (%i) refused is a failed lookup on its own line", ([mode, status]) =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: mode })
      const asked = yield* control(latches(host), http)
      const text = summary([{ entry: "icalendar", code, stratum: "form control", failed: controlFailures(asked) }])
      assert.include(text, `[refused] icalendar: refused HTTP ${status} (1 failed)`)
      assert.deepStrictEqual([controlFailures("known"), controlFailures("none found"), controlFailures("error: form 200 without its not-found error")], [[], [], []])
    }))

  it.effect("a failed control is its own failure, never a home: the night's counts judge every home the sample tried", () =>
    Effect.gen(function*() {
      yield* setUp
      // The fakes serve no PDF, so no sampled home passes and `sample` asks no control here: the control is asked as
      // `sample` asks it, and the lines are the ones `reportSample` writes (both pinned below).
      const { http, latches } = at({ [host]: "formPageRefused" })
      const controlFailed = controlFailures(yield* control(latches(host), http))
      const lines = [
        { entry: "icalendar", code, tried: 2, nextYear: 2, failed: [], controlFailed },
        { entry: "icalendar", code, stratum: "form control", failed: controlFailed }
      ]
      assert.deepStrictEqual(nightCounts(lines, (text) => text, "december").areas.map((a) => [a.tried, a.failed]), [[2, 0]])
      assert.include(summary(lines), "[refused] icalendar: refused HTTP 403 (1 failed)")
    }))

  it.effect("an own-answer lookup the site refused is reported as failed", () =>
    Effect.gen(function*() {
      yield* setUp
      const { http, latches } = at({ [host]: "refuses" })
      const outcome = yield* latches(host).guard(findOne(goes, http))
      const text = summary([{ entry: "icalendar", code, stratum: "own answers", failed: failedOf([outcome]) }])
      assert.include(text, "[refused] icalendar: refused HTTP 403 (1 failed)")
    }))

  it("the sample keeps a failed control apart from its homes, and the live test reports it, its own answers and neighbours with the lookups that failed", () => {
    const live = readFileSync(new URL("./live.test.ts", import.meta.url), "utf8")
    const classify = readFileSync(new URL("./liveClassify.ts", import.meta.url), "utf8")
    assert.include(classify, "failed: Arr.filter(outcomes, (o) => o.startsWith(\"failed:\") && !isUpstream302(o)),")
    assert.include(classify, "controlFailed: controlFailures(control),")
    assert.strictEqual(live.split("reportSample({ code: ").length - 1, 4, "every sample line, first and recheck, through reportSample")
    assert.include(live, "if (tally.controlFailed.length > 0) report({ code: line[\"code\"], stratum: \"form control\", failed: tally.controlFailed })")
    assert.include(live, "report({ code, stratum: \"neighbour\", collector: collectorId, failed: failedOf(outcomes) })\n      assert.isAtLeast(outcomes.length, 3)")
    assert.include(live, "report({ code: municipality.code, stratum: \"own answers\", failed: failedOf(outcomes) })\n      assert.deepStrictEqual(outcomes,")
  })
})
