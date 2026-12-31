/**
 * Contract signals for the nightly live check's public summary: what kind of
 * upstream change the night's counts point at, before anyone reruns a test.
 * Reads only the live tests' `KLIKO_LIVE_REPORT` lines (counts, fixed labels
 * and the tests' own failure wording), so it costs no upstream request.
 *
 * Three signals, each line led by its likely class:
 *
 * - failure kinds: every `failed:`/`flaky:`/`stopped:` outcome reduced to a
 *   kind from a fixed list (an HTTP status, timeout, network, unreadable, the
 *   live test's own oracle, an error tag), never its text;
 * - near-total rows: an area where (nearly) every sampled home has no
 *   schedule, is not found, has no data, or has nothing next year. A half-empty area is
 *   ordinary (flats with shared containers); five in six is not;
 * - values Kliko leaves out that the "Waste types without a mapping" table
 *   does not list: Amsterdam's reasons for leaving a schedule out
 *   (`unresolved`) and BurgerPortaal's code pairs (`unknownCodePairs`).
 *
 * With a baseline (the counts of the last nights, `NightCounts`, kept by the
 * workflow as an artifact) it also says what is new or unusual: a label or a
 * failure kind not seen on any of those nights, and an area whose share of
 * homes without a schedule, not found, with this year only, or with days next
 * year is improbable against its own share on those nights (a one-sided
 * binomial tail, the share smoothed so no area's share is ever 0 or 1:
 * `unusual` below 1%, `changed` below 0.1%). Without one (the first nights, an
 * expired or missing artifact) it says only what tonight shows.
 *
 * Every printed label goes through the summary's `scrub`, and so does every
 * label kept in `NightCounts`: the artifact holds only what the summary prints.
 */

import { FailureReason } from "../packages/core/src/index.ts"

type Report = Record<string, unknown>
type Scrub = (text: string) => string

/** The likely class of a signal, as `.github/live-check.md` names them. */
export type SignalClass = "contract change" | "outage" | "refused" | "publication" | "oracle" | "look at it"

/**
 * Error tags a live test may record as its whole outcome (`failed:${error._tag}`): the typed errors of
 * `@kliko/core`, the SDKs and the sampler, plus Effect's own. Anything else is printed as "other", so a
 * capitalised word from an upstream (a street, a town) can never be.
 */
const KNOWN_TAGS: ReadonlyArray<string> = [
  "AddressNotFound", "AmbiguousAddress", "ApiKeyRefused", "BadSeed", "CollectorUnavailable", "IcsParseError",
  "InvalidParameters", "LocatorUnavailable", "NotConfigured", "NotCovered", "NotListed", "NotPublished", "PageNotFound",
  "PageProblem", "PdokFailure", "PostcodeNotServed", "SampleFailed", "SampleShort", "TransportError", "UnknownAddress",
  "UpstreamDecodeError", "UpstreamHttpError", "UpstreamRejected", "WireProblem", "NoSuchElementError", "TimeoutError",
  // The live tests' own errors: a watch's probe (its own section; listed for completeness).
  "ProbeFailed"
]

/**
 * The live tests' own error tags that name a kind of their own: an oracle's (each live test's independent
 * reading, and iCalendar's site form) and BurgerPortaal's sample limit. Not listed: `Busy` and `Refused`
 * (a unit test of `Upstream.send` only) and `NotADate`, `NotALine`, `TooLong` (the inner reason of
 * DeAfvalApp's `WireProblem`, whose tag is the outcome).
 */
const TAG_KINDS: Readonly<Record<string, string>> = {
  OracleError: "oracle",
  OracleHttpError: "oracle",
  FormError: "oracle",
  SampleTimeout: "timeout"
}

/**
 * The class of each typed failure reason (`CollectorUnavailable.reason`, `@kliko/core`), as live outcomes
 * carry it: `failed:<reason>: <detail>`. `refused` by HTTP 403 or 429 is a refusal, otherwise (Ximmio's
 * `status:false`, a refused Amsterdam key, another 4xx) a contract change. `addressGone` (the upstream no
 * longer knows an address it found before) is listed before it exists, so it is read the night it appears.
 * A reason with no row here (one added later) is "look at it", never a contract change.
 */
export const REASON_CLASSES: Readonly<Record<string, SignalClass>> = {
  timeout: "outage",
  network: "outage",
  upstreamError: "outage",
  waitedTooLong: "outage",
  rateLimited: "refused",
  refused: "contract change",
  unreadable: "contract change",
  outOfArea: "contract change",
  noDays: "publication",
  notPublished: "publication",
  tooManyAddresses: "look at it",
  switchedOff: "look at it",
  addressGone: "look at it",
  unitUnclear: "look at it"
}

/** A reason Kliko's errors carry today, or one listed above ahead of its arrival. */
const isReason = (token: string): boolean =>
  FailureReason.literals.some((r) => r === token) || Object.hasOwn(REASON_CLASSES, token)

/** A reason's class from `table`; a reason with no row of its own is "look at it", never a contract change. */
export const reasonClass = (reason: string, status: string | undefined, table: Readonly<Record<string, SignalClass>>): SignalClass => {
  if (reason === "refused" && (status === "403" || status === "429")) return "refused"
  return Object.hasOwn(table, reason) ? (table[reason] ?? "look at it") : "look at it"
}

/** Amsterdam refused or wants its API key (`ApiKeyRefused`'s message, or the detail `Client.ts` gives it): renewing the key, not a contract change. */
const API_KEY = /Amsterdam (refused the|wants an) API key|\bAPI key (refused|required)\b/

/** A failure outcome's kind: a typed reason, a fixed word, an HTTP status or a known error tag, never the outcome's text. */
export const failureKind = (outcome: string): string => {
  // An SDK's `; issue: …` after the detail (`LiveOutcome`) says where an answer broke: never read for a kind, a status
  // or the API key, so the kinds stay what the reason and the detail say.
  const text = outcome.replace(/; issue: .*$/s, "").replace(/^(failed|flaky):/, "").replace(/^stopped: ?/, "")
  if (/^oracle\b/.test(text)) return "oracle"
  if (API_KEY.test(text)) return "API key"
  // `<reason>: <detail>`: the reason, and the detail's HTTP status when it has one (a refusal by 403 differs from one by 404).
  const reason = text.match(/^([a-zA-Z]+): /)?.[1]
  if (reason !== undefined && isReason(reason)) {
    const status = text.match(/\bHTTP ([1-5]\d\d)(?!\d)/)?.[1]
    return status === undefined ? reason : `${reason} HTTP ${status}`
  }
  if (outcome.startsWith("stopped:")) return /^timeout\b/.test(text) ? "stopped: timeout" : "stopped"
  const status = text.match(/\bHTTP ([1-5]\d\d)(?!\d)/)?.[1]
  if (status !== undefined) return `HTTP ${status}`
  if (/: timeout\b/.test(text) || /^timeout\b/.test(text)) return "timeout"
  if (/: network\b/.test(text) || /^network\b/.test(text)) return "network"
  if (/unreadable|not in the expected form|cut off|has no heading|not JSON|another shape/i.test(text)) return "unreadable"
  return TAG_KINDS[text] ?? (KNOWN_TAGS.includes(text) ? text : "other")
}

/** The class a failure kind most likely belongs to. */
export const classOfKind = (kind: string): SignalClass => {
  if (kind === "oracle") return "oracle"
  if (kind === "API key") return "look at it"
  const [reason, , reasonStatus] = kind.split(" ")
  if (reason !== undefined && isReason(reason)) return reasonClass(reason, reasonStatus, REASON_CLASSES)
  if (kind === "unreadable") return "contract change"
  const status = Number(kind.match(/^HTTP (\d{3})$/)?.[1] ?? "0")
  if (status === 403 || status === 429) return "refused"
  if (status >= 500 || kind === "timeout" || kind === "network" || kind === "stopped: timeout") return "outage"
  if (status >= 400) return "contract change"
  return "look at it"
}

const num = (r: Report, k: string): number => (typeof r[k] === "number" ? r[k] : 0)
const list = (r: Report, k: string): ReadonlyArray<string> => (Array.isArray(r[k]) ? r[k].map(String) : [])

/** The area a report line is about: entry (or tenant, deployment), stratum, CBS code (printed only as four digits). */
const areaOf = (r: Report, scrub: Scrub): string =>
  `${scrub(String(r["entry"] ?? r["tenant"] ?? r["deployment"] ?? "?"))}${typeof r["stratum"] === "string" ? `: ${scrub(r["stratum"])}` : ""}${typeof r["code"] === "string" && /^\d{4}$/.test(r["code"]) ? `, CBS ${r["code"]}` : ""}`

/**
 * Lines that are not a sample of a served area's homes: a publication watch (its own section), an Opzet
 * stream that must stay undated (`undated`: counts of homes listing it, never days next year) and a
 * survey of a candidate municipality (`candidate`: not served, so its counts say nothing about Kliko).
 */
const notASample = (r: Report): boolean => typeof r["watch"] === "string" || "undated" in r || r["candidate"] === true
const entryOf = (r: Report, scrub: Scrub): string => scrub(String(r["entry"] ?? r["tenant"] ?? r["deployment"] ?? "?"))

/** At least five in six of at least five tried homes. */
const nearlyAll = (n: number, tried: number) => tried >= 5 && n * 6 >= tried * 5

export interface Signal {
  readonly class: SignalClass
  /** The Markdown line, without the bullet. */
  readonly line: string
}

/** Failure kinds by entry: one line per entry and kind, with homes and areas counted. */
const failureSignals = (reports: ReadonlyArray<Report>, scrub: Scrub): ReadonlyArray<Signal> => {
  const tally = new Map<string, { entry: string; kind: string; homes: number; flaky: number; areas: Set<string> }>()
  for (const r of reports) {
    // A watch's `failed` are its own probes; a candidate is not served.
    if (notASample(r)) continue
    const outcomes = [...list(r, "failed"), ...list(r, "flaky"), ...(typeof r["stopped"] === "string" ? [`stopped: ${r["stopped"]}`] : [])]
    for (const outcome of outcomes) {
      const kind = failureKind(outcome)
      const key = `${entryOf(r, scrub)}\u0000${kind}`
      const t = tally.get(key) ?? { entry: entryOf(r, scrub), kind, homes: 0, flaky: 0, areas: new Set<string>() }
      if (outcome.startsWith("flaky:")) t.flaky++
      else t.homes++
      t.areas.add(areaOf(r, scrub))
      tally.set(key, t)
    }
  }
  return [...tally.values()]
    .sort((a, b) => b.homes - a.homes || a.entry.localeCompare(b.entry))
    .map((t) => {
      const cls = classOfKind(t.kind)
      const wide = t.areas.size > 1 && t.homes > 0 ? `, in ${t.areas.size} areas` : ""
      const counted = [t.homes > 0 ? `${t.homes} failed` : "", t.flaky > 0 ? `${t.flaky} flaky` : ""].filter((s) => s !== "").join(", ")
      // The kind is from failureKind's fixed list (a status is three digits by construction), so it is not scrubbed.
      return { class: cls, line: `${t.entry}: ${t.kind} (${counted}${wide})` }
    })
}

/**
 * Only a regular schedule can show a gap next year. Subtract disjoint outcomes once.
 * A declined unit (unitRefused), an empty calendar (noDays) and a calendar without
 * regular pickups (seasonalOnly) count separately from noSchedule. Keep notListedButShown
 * in the count because a schedule was shown in error.
 */
const withSchedule = (r: Report, tried: number, missed: number, failed: number): number =>
  tried - failed - missed - num(r, "noSchedule") - num(r, "noData") - num(r, "notListed") - num(r, "notListedPlain") - num(r, "notListedSuffix") -
  num(r, "unitRefused") - num(r, "noDays") - num(r, "seasonalOnly")

/**
 * A row whose test redrew more homes until one had next year's days (Irado's Capelle aan den IJssel and Vlaardingen,
 * MijnAfvalwijzer's Katwijk: `Redraw` in `packages/pdok/testing`), and found it: its empty homes are said by
 * {@link redrawSignals} instead of "no schedule for N of M", and its shares are not set against earlier nights
 * (`baselineSignals`). Only when the redraw ran (`redrawn`; `redrawCap` alone is reported every night and says
 * nothing), stopped at a home with next year's days, nothing failed, and no home differs from the collector's page:
 * no empty home in Kliko has days there (`emptyInKlikoOnly`), and no home has other days or bins (`differentDays`,
 * `differentTypes`). Every other row, and such a row on any other night, is judged as before.
 */
const emptyExpected = (r: Report): boolean =>
  typeof r["redrawn"] === "number" && r["redrawStop"] === "found" && num(r, "nextYear") > 0 && num(r, "emptyInKlikoOnly") === 0 &&
  list(r, "differentDays").length === 0 && list(r, "differentTypes").length === 0 && list(r, "failed").length === 0

/** Why a redraw stopped, in fixed words: never the report's own text. */
const REDRAW_STOPS: Readonly<Record<string, string>> = {
  found: "stopped at a home with next year's days",
  cap: "reached its cap without one",
  unfaithful: "stopped at a home that broke a rule"
}

/**
 * Every night a redraw was needed, a signal, never a verdict: none of the night's first homes had next year's days, so
 * the test drew more. One such night is chance; several in a row are the early sign that homes with days are going
 * empty at the collector and in Kliko alike, which the redraw would otherwise pass on most nights.
 */
const redrawSignals = (reports: ReadonlyArray<Report>, scrub: Scrub): ReadonlyArray<Signal> =>
  reports.flatMap((r): ReadonlyArray<Signal> => {
    const redrawn = r["redrawn"]
    if (typeof redrawn !== "number" || typeof r["tried"] !== "number" || r["recheck"] === true) return []
    const tried = r["tried"]
    const missed = num(r, "missed") + num(r, "missedPlain") + num(r, "missedSuffix")
    const stop = REDRAW_STOPS[String(r["redrawStop"])] ?? "stopped for a reason not known here"
    return [{
      class: "look at it",
      line: `${areaOf(r, scrub)}: redraw needed: none of the first ${tried - redrawn} homes had next year's days; ${tried} homes in all ` +
        `(${num(r, "noSchedule")} without a schedule, ${missed} not found), ${stop}`
    }]
  })

/** Areas where nearly every sampled home has no schedule, is not found or has no data, or where none has days next year. */
const nearTotalSignals = (reports: ReadonlyArray<Report>, scrub: Scrub): ReadonlyArray<Signal> => {
  const out: Array<Signal> = []
  const byEntry = new Map<string, Set<string>>()
  for (const r of reports) {
    // A recheck is the same municipality asked again; it is judged on its own line by its test.
    if (typeof r["tried"] !== "number" || r["recheck"] === true || notASample(r)) continue
    const tried = r["tried"]
    const missed = num(r, "missed") + num(r, "missedPlain") + num(r, "missedSuffix")
    const next = typeof r["nextYear"] === "number" ? r["nextYear"] : typeof r["dated"] === "number" ? r["dated"] : undefined
    const failed = list(r, "failed").length
    const area = areaOf(r, scrub)
    const entry = entryOf(r, scrub)
    const scheduled = withSchedule(r, tried, missed, failed)
    const before = out.length
    if (nearlyAll(num(r, "noDays"), tried)) {
      out.push({ class: "publication", line: `${area}: no days listed for ${num(r, "noDays")} of ${tried} homes` })
    } else if (nearlyAll(num(r, "seasonalOnly"), tried)) {
      out.push({ class: "publication", line: `${area}: no regular pickups for ${num(r, "seasonalOnly")} of ${tried} homes` })
    }
    if (nearlyAll(num(r, "noSchedule"), tried) && !emptyExpected(r)) {
      out.push({ class: "contract change", line: `${area}: no schedule for ${num(r, "noSchedule")} of ${tried} homes` })
    } else if (nearlyAll(missed, tried)) {
      out.push({ class: "contract change", line: `${area}: not found for ${missed} of ${tried} homes` })
    } else if (nearlyAll(num(r, "noData"), tried)) {
      // Kliko answers "not answering right now" (`noDays`) for nearly every home: the collector lost or has not published its data.
      out.push({ class: "publication", line: `${area}: no data for ${num(r, "noData")} of ${tried} homes` })
    } else if (next === 0 && tried >= 5 && scheduled > 0) {
      out.push({ class: "publication", line: `${area}: none of ${scheduled} homes with a schedule have days next year` })
    }
    if (out.length > before) {
      const areas = byEntry.get(entry) ?? new Set<string>()
      areas.add(area)
      byEntry.set(entry, areas)
    }
  }
  // An area can have both a near-total outcome and a gap in its remaining schedules.
  const wide = [...byEntry].filter(([, areas]) => areas.size > 1).map(([entry, areas]): Signal => ({ class: "look at it", line: `${entry}: ${areas.size} areas at once (one change across the entry?)` }))
  return [...wide, ...out]
}

/** Values Kliko leaves out that the mapping table does not list, by label, with the areas they were seen in. */
const leftOutSignals = (reports: ReadonlyArray<Report>, scrub: Scrub): ReadonlyArray<Signal> => {
  const seen = new Map<string, Set<string>>()
  const add = (label: string, area: string) => seen.set(label, (seen.get(label) ?? new Set<string>()).add(area))
  for (const r of reports.filter((r) => !notASample(r))) {
    const unresolved = r["unresolved"]
    if (unresolved !== null && typeof unresolved === "object" && !Array.isArray(unresolved)) {
      for (const reason of Object.keys(unresolved)) add(`${entryOf(r, scrub)}: left out, "${scrub(reason)}"`, areaOf(r, scrub))
    }
    for (const pair of list(r, "unknownCodePairs")) add(`${entryOf(r, scrub)}: code without a mapping, ${scrub(pair).replace(/\|/g, " / ")}`, areaOf(r, scrub))
  }
  return [...seen].sort((a, b) => b[1].size - a[1].size).map(([label, areas]) => ({
    class: "contract change",
    line: `${label} (${areas.size} ${areas.size === 1 ? "area" : "areas"})`
  }))
}

/** One area's counts for one night, as kept in the baseline. */
export interface AreaCounts {
  readonly area: string
  readonly tried: number
  readonly noSchedule: number
  readonly missed: number
  readonly thisYearOnly: number
  /** Homes whose lookup failed: not judged, so every share is over `tried - failed`. */
  readonly failed: number
  /** Homes with days next year (`nextYear`, or Amsterdam's `dated`); absent when the area's test does not count them. */
  readonly next?: number
}

/**
 * The bar the live tests hold "next year" to: from 1 December a pickup after January next year,
 * the rest of the year one more than two weeks out (`today.slice(5) >= "12-01"` in each live test).
 * This-year-only and next-year counts are compared only between nights under the same bar.
 */
export type Bar = "december" | "twoWeeks"
export const barOn = (isoDay: string): Bar => (isoDay.slice(5, 10) >= "12-01" ? "december" : "twoWeeks")

/**
 * One night's counts, scrubbed: what the summary prints, and what the workflow keeps as the
 * `live-counts` artifact for the next nights to compare with. `version` changes with the shape.
 */
export interface NightCounts {
  readonly version: 2
  readonly bar: Bar
  readonly areas: ReadonlyArray<AreaCounts>
  /** Unmapped labels and left-out reasons, each with its entry. */
  readonly labels: ReadonlyArray<string>
  /** Failure kinds, each with its entry (`rova: HTTP 404`). */
  readonly kinds: ReadonlyArray<string>
}

const labelsOf = (r: Report, scrub: Scrub): ReadonlyArray<string> => {
  const entry = entryOf(r, scrub)
  const unresolved = r["unresolved"]
  const reasons = unresolved !== null && typeof unresolved === "object" && !Array.isArray(unresolved) ? Object.keys(unresolved) : []
  return [
    ...[...list(r, "unknownTypes"), ...list(r, "unknownPairs"), ...list(r, "unknownCodePairs")].map((l) => `${entry}: ${scrub(l).replace(/\|/g, " / ")}`),
    ...reasons.map((reason) => `${entry}: left out, "${scrub(reason)}"`)
  ]
}

const kindsOf = (r: Report, scrub: Scrub): ReadonlyArray<string> =>
  notASample(r)
    ? []
    : [...list(r, "failed"), ...list(r, "flaky"), ...(typeof r["stopped"] === "string" ? [`stopped: ${r["stopped"]}`] : [])]
      .map((o) => `${entryOf(r, scrub)}: ${failureKind(o)}`)

/**
 * Tonight's counts, scrubbed, for the baseline. Rechecks and lines that are not a sample are left out, as in the
 * signals, and so is a line that judged no home (`tried: 0`: a sample stopped before it was judged, BurgerPortaal's
 * stopped line or `LiveSample.incompleteLine`): as `tried: 0, failed: 1` it would count as minus one judged home in
 * every later night's baseline. Its failure still counts tonight, in the signals and in `kinds`.
 */
export const nightCounts = (reports: ReadonlyArray<Report>, scrub: Scrub, bar: Bar): NightCounts => ({
  version: 2,
  bar,
  areas: reports
    .filter((r) => typeof r["tried"] === "number" && r["tried"] > 0 && r["recheck"] !== true && !notASample(r))
    .map((r): AreaCounts => {
      const next = typeof r["nextYear"] === "number" ? r["nextYear"] : typeof r["dated"] === "number" ? r["dated"] : undefined
      return {
        area: areaOf(r, scrub),
        tried: num(r, "tried"),
        noSchedule: num(r, "noSchedule"),
        missed: num(r, "missed") + num(r, "missedPlain") + num(r, "missedSuffix"),
        thisYearOnly: num(r, "thisYearOnly"),
        failed: list(r, "failed").length,
        ...(next === undefined ? {} : { next })
      }
    }),
  labels: [...new Set(reports.filter((r) => !notASample(r)).flatMap((r) => labelsOf(r, scrub)))].sort(),
  kinds: [...new Set(reports.flatMap((r) => kindsOf(r, scrub)))].sort()
})

/** A baseline file's content when it is a `NightCounts` of this version; anything else is no baseline. */
export const readNight = (value: unknown): NightCounts | undefined => {
  if (value === null || typeof value !== "object") return undefined
  const v = value as Record<string, unknown>
  const strings = (x: unknown) => Array.isArray(x) && x.every((s) => typeof s === "string")
  const areas = Array.isArray(v["areas"]) && v["areas"].every((a) =>
    a !== null && typeof a === "object" && typeof (a as Record<string, unknown>)["area"] === "string" &&
    ["tried", "noSchedule", "missed", "thisYearOnly", "failed"].every((k) => typeof (a as Record<string, unknown>)[k] === "number"))
  return v["version"] === 2 && (v["bar"] === "december" || v["bar"] === "twoWeeks") && areas && strings(v["labels"]) && strings(v["kinds"]) ? (value as NightCounts) : undefined
}

/** Fewest baseline nights before "new" means anything, and fewest homes an area needs in them before its share does. */
export const MIN_NIGHTS = 3
export const MIN_HOMES = 12

/** P(X >= x) for X ~ Binomial(n, p). */
const upperTail = (x: number, n: number, p: number) => {
  const terms = Array.from({ length: n - x + 1 }, (_, i) => x + i)
  return terms.reduce((sum, k) => sum + choose(n, k) * p ** k * (1 - p) ** (n - k), 0)
}
const choose = (n: number, k: number): number => (k === 0 || k === n ? 1 : Array.from({ length: k }, (_, i) => (n - i) / (i + 1)).reduce((a, b) => a * b, 1))

/** How improbable tonight's share is against the area's own: `changed` below 0.1%, `unusual` below 1%, otherwise none. */
export const verdictOf = (x: number, n: number, baseCount: number, baseTried: number): "changed" | "unusual" | undefined => {
  if (n === 0 || x === 0) return undefined
  // Smoothed (Laplace), so a share never seen is small but not 0, and one always seen is high but not 1.
  const p = (baseCount + 1) / (baseTried + 2)
  const tail = upperTail(x, n, p)
  return tail < 0.001 ? "changed" : tail < 0.01 ? "unusual" : undefined
}

/**
 * What is new or unusual tonight against the baseline nights. For an `explained` area (a redraw that found a home with
 * next year's days, {@link emptyExpected}) the shares without a schedule and without days next year are not compared:
 * the redraw ran because its first homes had no days, so those shares are improbable by construction, and
 * {@link redrawSignals} says that night instead. Its other shares (not found, this year only) are compared as any
 * area's: a home not found is not compared with the collector's page, so the redraw explains none. The area is still
 * kept in `NightCounts` for later nights.
 */
const baselineSignals = (tonight: NightCounts, nights: ReadonlyArray<NightCounts>, explained: ReadonlySet<string> = new Set()): ReadonlyArray<Signal> => {
  if (nights.length < MIN_NIGHTS) return []
  const seenLabels = new Set(nights.flatMap((n) => n.labels))
  const seenKinds = new Set(nights.flatMap((n) => n.kinds))
  const newLabels = tonight.labels.filter((l) => !seenLabels.has(l)).map((l): Signal => ({ class: "contract change", line: `new: ${l} (not seen on the last ${nights.length} nights)` }))
  const newKinds = tonight.kinds.filter((k) => !seenKinds.has(k)).map((k): Signal => ({ class: classOfKind(k.slice(k.indexOf(": ") + 2)), line: `new: ${k} (not seen on the last ${nights.length} nights)` }))
  const shifts = tonight.areas.flatMap((a): ReadonlyArray<Signal> => {
    // Shares are over judged homes: a home whose lookup failed says nothing about the calendar, so an
    // outage (every home failing) is a failure line, never a fall in homes with next year.
    const judged = a.tried - a.failed
    if (judged <= 0) return []
    // A past night's area that judged no home (a stopped line kept by a baseline written before `nightCounts` left it out) is no baseline.
    const past = nights.flatMap((n) => n.areas.filter((b) => b.area === a.area && b.tried > 0).map((b) => ({ ...b, bar: n.bar })))
    const judgedOf = (b: AreaCounts) => b.tried - b.failed
    const sum = (f: (b: AreaCounts) => number, of: ReadonlyArray<AreaCounts>) => of.reduce((s, b) => s + f(b), 0)
    // This year only and next year depend on the bar: compared only with nights under tonight's.
    const sameBar = past.filter((b) => b.bar === tonight.bar)
    const counted = sameBar.filter((b) => b.next !== undefined)
    type Measure = { what: string; cls: SignalClass; x: number; base: number; baseJudged: number }
    const measures: ReadonlyArray<Measure> = ([
      { what: "no schedule", cls: "contract change", x: a.noSchedule, base: sum((b) => b.noSchedule, past), baseJudged: sum(judgedOf, past) },
      { what: "not found", cls: "contract change", x: a.missed, base: sum((b) => b.missed, past), baseJudged: sum(judgedOf, past) },
      { what: "this year only", cls: "publication", x: a.thisYearOnly, base: sum((b) => b.thisYearOnly, sameBar), baseJudged: sum(judgedOf, sameBar) },
      ...(a.next === undefined ? [] : [{
        what: "without days next year",
        cls: "publication" as const,
        x: judged - a.next,
        base: sum((b) => judgedOf(b) - (b.next ?? 0), counted),
        baseJudged: sum(judgedOf, counted)
      }])
    ] satisfies ReadonlyArray<Measure>).filter((m) =>
      m.baseJudged >= MIN_HOMES && !(explained.has(a.area) && (m.what === "no schedule" || m.what === "without days next year"))
    )
    // One line per area: the measures that are improbable tonight, the area's verdict the worst of them.
    const fired = measures.flatMap((m) => {
      const verdict = verdictOf(m.x, judged, m.base, m.baseJudged)
      return verdict === undefined ? [] : [{ ...m, verdict }]
    })
    const [first] = fired
    if (first === undefined) return []
    const verdict = fired.some((m) => m.verdict === "changed") ? "changed" : "unusual"
    const what = fired.map((m) => `${m.what} for ${m.x} of ${judged} judged homes (${m.base} of ${m.baseJudged} before)`).join("; ")
    return [{ class: first.cls, line: `${verdict}: ${a.area}: ${what}, against the last ${nights.length} nights` }]
  })
  return [...newLabels, ...newKinds, ...shifts]
}

/** Every signal tonight's reports show, failures first; with baseline nights, also what is new or unusual. */
export const contractSignals = (
  reports: ReadonlyArray<Report>,
  scrub: Scrub,
  nights: ReadonlyArray<NightCounts> = [],
  bar: Bar = "twoWeeks"
): ReadonlyArray<Signal> => [
  ...failureSignals(reports, scrub),
  ...nearTotalSignals(reports, scrub),
  ...redrawSignals(reports, scrub),
  ...leftOutSignals(reports, scrub),
  ...baselineSignals(
    nightCounts(reports, scrub, bar),
    nights,
    new Set(reports.filter((r) => r["recheck"] !== true && !notASample(r) && emptyExpected(r)).map((r) => areaOf(r, scrub)))
  )
]

/** The summary section: one line per signal, led by its likely class; nothing when there is none. */
export const signalsSection = (signals: ReadonlyArray<Signal>, nights = 0): ReadonlyArray<string> =>
  signals.length === 0
    ? []
    : [
      "## Contract signals",
      "",
      `What tonight's counts point at, by likely class (see \`.github/live-check.md\`). Counts and fixed labels only; a signal is not a verdict. ${
        nights >= MIN_NIGHTS ? `Compared with the last ${nights} nights: "new" was not seen on any of them, "unusual" and "changed" are improbable against the area's own share (below 1% and 0.1%).` : "No baseline tonight (fewer than " + MIN_NIGHTS + " earlier nights kept), so nothing is compared with earlier nights."
      }`,
      "",
      ...signals.map((s) => `- [${s.class}] ${s.line}`),
      ""
    ]
