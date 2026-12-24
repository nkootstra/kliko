/**
 * The opt-in cross-check of a municipality moving to ROVA (`live-crosscheck.test.ts`), per plan: Leusden (#388, from
 * Remondis) and De Bilt (from PreZero), both of whose 2026 calendars are on MijnAfvalwijzer until 31 December. One home
 * at a time, after the PDOK draw: MijnAfvalwijzer's year before against ROVA's year, judged by `leusdenCrossCheck.ts`.
 * Offline tests drive it over both SDKs' fakes (`crossCheck.test.ts`). Counts in, counts out: never an address.
 *
 * Leusden's plan keeps #388's behaviour exactly: any failure at ROVA stops the check, and its report line is unchanged.
 * De Bilt's plan adds three rules, because the home it exists to find looks different there, because a type
 * MijnAfvalwijzer cannot name would leave the baseline unseen, and because a trimmed page must not hide a gap:
 *
 * - **GRIP's refusal.** The De Bilt home ROVA knew with no 2027 day was refused by ROVA's GRIP endpoint (500
 *   `ADDRESS_INVALID`, `VERIFICATION.md`, "De Bilt"), and the SDK fails such a home, which under Leusden's plan would stop
 *   the check as `incomplete`. De Bilt's plan reads that home's calendar once, raw (as the live test's GRIP diagnostic
 *   does): an empty list is the home known without a day (`emptyAtRova`, a gap); a list with days is compared, but the
 *   home is counted `gripRefusedPublished`, and the check cannot pass, since Kliko could not answer that home either; an
 *   answer that cannot be read stops the check.
 * - **Unmapped types.** A label no rule maps is `Unknown` (unverified) and left out of the baseline, so a home losing that
 *   stream at ROVA would read `complete`. A compared home with an unmapped type in the baseline (MijnAfvalwijzer) or in
 *   the year (ROVA) is counted `unmapped`, and the check cannot pass. At MijnAfvalwijzer this holds for every home found
 *   there, also one with no or a short baseline.
 * - **Short baselines.** A page that shows no regular day before 1 December is not compared (`REACH`), but the types it
 *   shows must each have a day at ROVA in the year, or the home is a short gap (`shortGaps`), and the check has gaps.
 *   Such a home never counts towards the 30.
 */
import { Address, Collector, PickupType, PlainDate } from "@kliko/core"
import { MijnAfvalwijzer, Registry as MawRegistry } from "@kliko/mijnafvalwijzer"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { Rova, RovaPickupType, Wire } from "../src/index.ts"
import { type AtRova, baseline, compare, type Days, type Home, type Tally, typesWithin, type Verdict, verdict } from "./leusdenCrossCheck.ts"

/** What to do when ROVA's GRIP endpoint refuses a home the address endpoint knows. */
export type GripRefusal = "stop" | "readCalendar"

export interface Plan {
  /** `KLIKO_CROSSCHECK`'s value. */
  readonly id: "leusden" | "debilt"
  readonly code: string
  readonly name: string
  /** The collector until 31 December, whose calendar MijnAfvalwijzer shows. */
  readonly before: string
  readonly gripRefusal: GripRefusal
  /** Count unmapped types and GRIP-refused homes, and let neither pass. */
  readonly strict: boolean
}

export const LEUSDEN: Plan = { id: "leusden", code: "0327", name: "Leusden", before: "Remondis", gripRefusal: "stop", strict: false }
export const DE_BILT: Plan = { id: "debilt", code: "0310", name: "De Bilt", before: "PreZero", gripRefusal: "readCalendar", strict: true }
export const PLANS: ReadonlyArray<Plan> = [LEUSDEN, DE_BILT]

/** The plan to run: only with `KLIKO_LIVE=1` and `KLIKO_CROSSCHECK` naming a plan exactly. */
export const planFor = (env: { readonly live?: string | undefined; readonly crosscheck?: string | undefined }): Option.Option<Plan> =>
  env.live === "1" ? Arr.findFirst(PLANS, (p) => p.id === env.crosscheck) : Option.none()

/** The municipality as a MijnAfvalwijzer entry with the shared type rules only, as the live test's candidates. */
export const entryFor = (plan: Plan) =>
  Schema.decodeSync(MawRegistry.Entry)({
    ...Arr.headNonEmpty(MawRegistry.entries),
    id: `crosscheck${plan.id}`,
    name: `${plan.name} (cross-check)`,
    served: [{ code: plan.code, name: plan.name }],
    excluded: [],
    types: {}
  })

/** Stops the check: a reason in fixed words, never an address. */
export class Stopped extends Schema.TaggedError<Stopped>()("Stopped", { reason: Schema.String }) {}

const toDays = (schedules: ReadonlyArray<{ readonly type: PickupType.PickupType; readonly dates: ReadonlyArray<string> }>): ReadonlyArray<Days> =>
  Arr.map(schedules, (s) => ({ key: PickupType.key(s.type), unverified: PickupType.isUnverified(s.type), dates: s.dates }))

const unmappedWithin = (days: ReadonlyArray<Days>, from: string, to: string): boolean =>
  Arr.some(days, (d) => d.unverified && Arr.some(d.dates, (x) => x >= from && x <= to))

/**
 * A home with a type no rule maps: at MijnAfvalwijzer in October to December of the year before, for every home found
 * there (also one left with no baseline or a short one: its unnamed stream may be all it had); at ROVA in the year,
 * for a compared home. A home with no days, or only a tree or textile round, has none.
 */
export const hasUnmapped = (home: Home, maw: ReadonlyArray<Days>, rova: AtRova, year: number): boolean =>
  !("miss" in home) &&
  (unmappedWithin(maw, `${year - 1}-10-01`, `${year - 1}-12-31`) ||
    (home.outcome !== "noBaseline" && home.outcome !== "shortBaseline" && rova.kind === "known" &&
      unmappedWithin(rova.days, `${year}-01-01`, `${year}-12-31`)))

/** A short-baseline home that ROVA lacks a shown regular stream for, by ROVA's answer: a gap, apart from full ones. */
export type ShortGap = "shortEmptyAtRova" | "shortLoseType" | "shortUnknownAtRova" | "shortElsewhereAtRova"

/**
 * A short baseline (`leusdenCrossCheck.ts`, `REACH`) is not compared because types whose last pickup has passed may
 * be missing from it. That guards only against missing a loss; the types it does show are real. So for a strict plan
 * every shown regular type needs a day at ROVA in the year, as for a full baseline, or the home is a short gap. It
 * still never counts towards the 30 compared homes.
 */
export const shortGap = (home: Home, maw: ReadonlyArray<Days>, rova: AtRova, year: number): ShortGap | undefined => {
  if ("miss" in home || home.outcome !== "shortBaseline") return undefined
  if (rova.kind === "unknown") return "shortUnknownAtRova"
  if (rova.kind === "elsewhere") return "shortElsewhereAtRova"
  const has = typesWithin(rova.days, `${year}-01-01`, `${year}-12-31`)
  if (has.length === 0) return "shortEmptyAtRova"
  return Arr.some(baseline(maw, year), (k) => !Arr.contains(has, k)) ? "shortLoseType" : undefined
}

/** One home's judgement, with what a strict plan counts besides. */
export interface Judged {
  readonly home: Home
  readonly unmapped: boolean
  readonly gripRefused?: "unpublished" | "published"
  /** A strict plan only. */
  readonly shortGap?: ShortGap
}

/** A strict plan's counts besides Leusden's tally. */
export interface Extra {
  /** Homes with an unmapped type (see {@link hasUnmapped}). */
  readonly unmapped: number
  /** Homes GRIP refused, by whether ROVA's calendar held days for them. */
  readonly gripRefused: { readonly unpublished: number; readonly published: number }
  /** Short-baseline homes ROVA lacks a shown stream for (see {@link shortGap}), by kind; never among the 30. */
  readonly shortGaps: Readonly<Record<string, number>>
}

export const extra = (judged: ReadonlyArray<Judged>): Extra => ({
  unmapped: Arr.filter(judged, (j) => j.unmapped).length,
  gripRefused: {
    unpublished: Arr.filter(judged, (j) => j.gripRefused === "unpublished").length,
    published: Arr.filter(judged, (j) => j.gripRefused === "published").length
  },
  shortGaps: Arr.reduce(judged, {} as Readonly<Record<string, number>>, (all, j) =>
    j.shortGap === undefined ? all : { ...all, [j.shortGap]: (all[j.shortGap] ?? 0) + 1 })
})

/**
 * - `noBaseline`: as Leusden's: fewer than 30 compared homes. Never a pass.
 * - `gaps`: Leusden's gaps, or a short gap ({@link shortGap}).
 * - `unknown`: it would pass, but a home had a type no rule maps, or GRIP refused a home ROVA has days for: one side
 *   could not be read in full, so never a pass.
 * - `pass`: otherwise.
 */
export type StrictVerdict = Verdict | "unknown"

export const strictVerdict = (t: Tally, x: Extra): StrictVerdict => {
  const v = verdict(t)
  if (v !== "pass") return v
  if (Arr.some(Object.values(x.shortGaps), (n) => n > 0)) return "gaps"
  return x.unmapped > 0 || x.gripRefused.published > 0 ? "unknown" : v
}

/** A GRIP refusal: the SDK's `addressGone` from the GRIP request. */
const isGripRefusal = (e: { readonly _tag: string }): boolean =>
  e._tag === "UpstreamDecodeError" && "operation" in e && e.operation === "grip" && "reason" in e && e.reason === "addressGone"

/** The refused home's calendar for the year, read once and raw; `None` when the answer cannot be read. */
const rawCalendar = (addressId: string, year: number) =>
  Effect.gen(function*() {
    const [postalcode = "", houseNumber = "", addition = ""] = addressId.split(":")
    const client = yield* HttpClient.HttpClient
    const response = yield* client.get("https://www.rova.nl/api/waste-calendar/year", {
      urlParams: { postalcode, houseNumber, addition, year: String(year) },
      headers: { Accept: "application/json" }
    })
    if (response.status !== 200) return Option.none<ReadonlyArray<Days>>()
    // The answer holds the next year too, once published: only the year asked counts.
    const entries = Arr.filter(yield* HttpClientResponse.schemaBodyJson(Wire.CalendarResponse)(response), (e) => String(e.date).startsWith(`${year}-`))
    const byKey = Arr.groupBy(entries, (e) => PickupType.key(RovaPickupType.fromWasteType(e.wasteType)))
    return Option.some(Arr.map(Object.values(byKey), (group): Days => {
      const type = RovaPickupType.fromWasteType(Arr.headNonEmpty(group).wasteType)
      return { key: PickupType.key(type), unverified: PickupType.isUnverified(type), dates: Arr.map(group, (e) => String(e.date)) }
    }))
  }).pipe(Effect.timeout("10 seconds"), Effect.catchCause(() => Effect.succeedNone))

/**
 * One drawn home: asked at MijnAfvalwijzer for the year before, and at ROVA for the year. `pace` runs after each
 * request that may reach a site (the live test sleeps; offline tests pass `Effect.void`).
 */
export const judgeHome = (plan: Plan, year: number, rovaId: number, input: Address.AddressInput, pace: Effect.Effect<void>) =>
  Effect.gen(function*() {
    const maw = (yield* MijnAfvalwijzer).forEntry(entryFor(plan))
    const rova = yield* Rova
    const query = yield* Address.toQuery(input).pipe(
      Effect.mapError(() => new Stopped({ reason: "a drawn address is not a valid query" }))
    )
    const atMaw = yield* maw.findAddresses(query).pipe(
      Effect.map(Option.some),
      Effect.catchTag("AddressNotFound", () => Effect.succeedNone),
      Effect.mapError((e) => new Stopped({ reason: `mijnafvalwijzer findAddresses: ${e._tag}` }))
    )
    yield* pace
    if (Option.isNone(atMaw)) return { home: { miss: "notAtMaw" }, unmapped: false } satisfies Judged
    const picked = yield* Effect.option(Collector.selectAddress(query, atMaw.value))
    if (Option.isNone(picked)) return { home: { miss: "unitMissing" }, unmapped: false } satisfies Judged
    const before = toDays(
      yield* maw.schedules({
        addressId: picked.value.id,
        // The whole year before, so the report shows how far back the page reaches; the baseline is October on.
        from: PlainDate.PlainDate.make(`${year - 1}-01-01`),
        to: PlainDate.lastOfYear(year - 1)
      }).pipe(Effect.mapError((e) => new Stopped({ reason: `mijnafvalwijzer schedules: ${e._tag}` })))
    )
    // MijnAfvalwijzer's page was read once for both (`PAGE_TTL`): no pause needed before ROVA.
    const found = yield* rova.findAddresses(query).pipe(
      Effect.map(Option.some),
      Effect.catchTag("AddressNotFound", () => Effect.succeedNone),
      Effect.mapError((e) => new Stopped({ reason: `rova findAddresses: ${e._tag}` }))
    )
    yield* pace
    const judged = (rovaSide: AtRova, gripRefused?: "unpublished" | "published"): Judged => {
      const home = compare(before, rovaSide, year)
      const gap = plan.strict ? shortGap(home, before, rovaSide, year) : undefined
      return {
        home,
        unmapped: hasUnmapped(home, before, rovaSide, year),
        ...(gripRefused === undefined ? {} : { gripRefused }),
        ...(gap === undefined ? {} : { shortGap: gap })
      }
    }
    if (Option.isNone(found)) return judged({ kind: "unknown" })
    if (found.value.rovaMunicipalityId !== rovaId) return judged({ kind: "elsewhere" })
    const addressId = found.value.address.id
    const after = yield* rova.schedules({
      addressId,
      from: PlainDate.PlainDate.make(`${year}-01-01`),
      to: PlainDate.lastOfYear(year)
    }).pipe(
      Effect.map((s) => Option.some(toDays(s))),
      Effect.catchIf(
        (e) => plan.gripRefusal === "readCalendar" && isGripRefusal(e),
        () => Effect.succeedNone
      ),
      Effect.mapError((e) => new Stopped({ reason: `rova schedules: ${e._tag}` }))
    )
    yield* pace
    if (Option.isSome(after)) return judged({ kind: "known", days: after.value })
    // GRIP refused a home ROVA's address endpoint knows (a `readCalendar` plan only): its calendar, once, raw.
    const raw = yield* rawCalendar(addressId, year)
    yield* pace
    if (Option.isNone(raw)) return yield* new Stopped({ reason: "rova calendar after a GRIP refusal: unreadable" })
    return judged({ kind: "known", days: raw.value }, Arr.some(raw.value, (d) => d.dates.length > 0) ? "published" : "unpublished")
  })
