/**
 * Opt-in survey, never part of the nightly run (`scripts/live-run.ts` runs `test/live.test.ts` only): random homes in
 * one municipality, or one town of it, each home's 2027 types against its October to December 2026 types
 * (`typeSurvey.ts`). For the dated ACV rechecks (`rechecks.ts`). Skipped unless `KLIKO_SURVEY_CODE` is set.
 *
 *   KLIKO_SURVEY_CODE=0289 KLIKO_LIVE_REPORT=/tmp/survey.jsonl bunx vitest run --project ximmio test/live-survey.test.ts
 *   KLIKO_SURVEY_CODE=0228 KLIKO_SURVEY_TOWN=Otterlo ...                  # one town
 *   KLIKO_SURVEY_HOMES=60 KLIKO_SURVEY_YEAR=2027 KLIKO_LIVE_SEED=<seed> ... # defaults 30, 2027, a random seed
 *
 * The municipality may be served or excluded: Ximmio is asked directly, past the registry. A code-164 answer counts as
 * "not found" without the three refusals the SDK asks for (`notFound164`), to save requests; eight in a row stop the
 * survey, as an outage would read as unknown addresses. Any other failure stops it at once. About one request a
 * second. Run it under the platform lock. Counts only: one line for the area, one per 4-digit postcode area with at
 * least 10 homes; addresses stay in memory.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Collector, PickupType, PlainDate } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Retry, Tenant, type TenantApi, Ximmio } from "../src/index.ts"
import { type Home, MAX_REFUSALS_IN_A_ROW, profile, tally, verdict } from "./typeSurvey.ts"

const http = FetchHttpClient.layer
const sdk = Ximmio.layer.pipe(Layer.provide(Retry.layer(Retry.noRetries)), Layer.provide(Pdok.layerRegister()), Layer.provide(http))

const PACE = "1100 millis"

/** Why the survey stopped: a tag or a fixed text, never an address. */
class Stopped extends Schema.TaggedError<Stopped>()("Stopped", { reason: Schema.String }) {}

/** One home: drawn, looked up, and its calendar read, or the miss. The postcode area is kept in memory for the tally. */
const surveyHome = (api: TenantApi, area: LiveSample.Area, year: number, refusals: Ref.Ref<number>) =>
  Effect.gen(function*() {
    const drawn = yield* LiveSample.randomAddress(area).pipe(Effect.mapError((e) => new Stopped({ reason: `pdok: ${e.reason}` })))
    yield* Effect.sleep(PACE)
    if (Option.isNone(drawn)) return { pc4: "", home: { miss: "drawEmpty" } as Home }
    const s = drawn.value
    const pc4 = s.input.postCode.slice(0, 4)
    const query = yield* Address.toQuery({ ...s.input, houseNumber: String(s.input.houseNumber) }).pipe(
      Effect.mapError(() => new Stopped({ reason: "a drawn address is not a valid query" }))
    )
    const rows = yield* api.fetchAddress(query).pipe(
      Effect.map(Option.some),
      Effect.catch((e) =>
        e._tag === "AddressNotFound"
          ? Effect.as(Ref.set(refusals, 0), Option.none())
          : e._tag === "UpstreamRejected" && e.messageCode === 164
          ? Effect.flatMap(Ref.updateAndGet(refusals, (n) => n + 1), (n) =>
            n >= MAX_REFUSALS_IN_A_ROW ? Effect.fail(new Stopped({ reason: `${n} code-164 answers in a row` })) : Effect.succeed(Option.none()))
          : Effect.fail(new Stopped({ reason: `fetchAddress: ${e._tag}` }))
      )
    )
    yield* Effect.sleep(PACE)
    if (Option.isNone(rows)) {
      return { pc4, home: { miss: (yield* Ref.get(refusals)) > 0 ? "notFound164" : "notFound" } as Home }
    }
    yield* Ref.set(refusals, 0)
    const picked = yield* Effect.option(Collector.selectAddress(query, rows.value))
    if (Option.isNone(picked)) return { pc4, home: { miss: "unitMissing" } as Home }
    const schedules = yield* api.getCalendar({
      addressId: picked.value.id,
      from: PlainDate.addDays(PlainDate.lastOfYear(year - 1), -91),
      to: PlainDate.lastOfYear(year)
    }).pipe(Effect.mapError((e) => new Stopped({ reason: `getCalendar: ${e._tag}` })))
    yield* Effect.sleep(PACE)
    const days = Arr.map(schedules, (sch) => ({
      key: PickupType.key(sch.type),
      unverified: PickupType.isUnverified(sch.type),
      dates: sch.dates
    }))
    return { pc4, home: profile(days, year) as Home }
  })

describe.skipIf(process.env["KLIKO_SURVEY_CODE"] === undefined)("live survey: a year's types against the year before's", () => {
  const homes = Number(process.env["KLIKO_SURVEY_HOMES"] ?? "30")

  it.live("one municipality or town", () =>
    Effect.gen(function*() {
      const code = yield* Config.String("KLIKO_SURVEY_CODE")
      const town = yield* Config.option(Config.String("KLIKO_SURVEY_TOWN"))
      const year = yield* Config.Int("KLIKO_SURVEY_YEAR").pipe(Config.withDefault(2027))
      const tenant = Arr.findFirst(Tenant.tenants, (t) =>
        Arr.some([...t.served, ...Arr.map(t.excluded, (e) => e.municipality)], (m) => m.code === code))
      assert.isTrue(Option.isSome(tenant), `no Ximmio tenant lists municipality ${code}`)
      if (Option.isNone(tenant)) return
      const api = (yield* Ximmio).forTenant({ host: tenant.value.host, companyCode: tenant.value.companyCode })
      const area: LiveSample.Area = Option.match(town, { onNone: () => ({ code }), onSome: (t) => LiveSample.inTown(code, t) })
      const refusals = yield* Ref.make(0)
      const done: Array<{ readonly pc4: string; readonly home: Home }> = []
      const stopped = yield* Effect.forEach(Arr.range(1, homes), () =>
        Effect.map(surveyHome(api, area, year, refusals), (h) => {
          done.push(h)
        }), { discard: true }).pipe(Effect.as(Option.none<string>()), Effect.catchTag("Stopped", (s) => Effect.succeed(Option.some(s.reason))))
      const label = { survey: `types ${year} against ${year - 1}`, code, ...(Option.isSome(town) ? { town: town.value } : {}) }
      const all = tally(Arr.map(done, (h) => h.home))
      LiveSample.report({ ...label, verdict: verdict(all), ...all, ...Option.match(stopped, { onNone: () => ({}), onSome: (r) => ({ stopped: r }) }) })
      const areas = Arr.groupBy(Arr.filter(done, (h) => h.pc4 !== ""), (h) => h.pc4)
      for (const [pc4, list] of Object.entries(areas)) {
        if (list.length >= 10) LiveSample.report({ ...label, pc4, ...tally(Arr.map(list, (h) => h.home)) })
      }
      assert.isTrue(Option.isNone(stopped), `stopped: ${Option.getOrElse(stopped, () => "")}`)
      const v = verdict(all)
      assert.notStrictEqual(
        v,
        "noBaseline",
        `no home had days in October to December ${year - 1}: the collector no longer returns them (or starts in ${year}), ` +
          "so the type comparison is impossible. Never admit on it: keep the municipality excluded, or judge it against " +
          `another publication (see .github/live-check.md). Outcomes: ${JSON.stringify(all.outcomes)}`
      )
      assert.strictEqual(v, "complete", `homes without ${year} days or losing a type: ${JSON.stringify(all.outcomes)}`)
    }).pipe(Effect.provide(Layer.merge(sdk, http))), Number(process.env["KLIKO_SURVEY_HOMES"] ?? "30") * 15_000 + 30_000)
})
