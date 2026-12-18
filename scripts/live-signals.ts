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
 *   schedule, is not found, or has nothing next year. A half-empty area is
 *   ordinary (flats with shared containers); five in six is not;
 * - values Kliko leaves out that the "Waste types without a mapping" table
 *   does not list: Amsterdam's reasons for leaving a schedule out
 *   (`unresolved`) and BurgerPortaal's code pairs (`unknownCodePairs`).
 *
 * It compares nothing with earlier nights: a signal says what tonight shows,
 * not that it is new. Every printed label goes through the summary's `scrub`.
 */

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
  "UpstreamDecodeError", "UpstreamHttpError", "UpstreamRejected", "WireProblem", "NoSuchElementError", "TimeoutError"
]

/** A failure outcome's kind: a fixed word, an HTTP status or a known error tag, never the outcome's text. */
export const failureKind = (outcome: string): string => {
  const text = outcome.replace(/^(failed|flaky):/, "").replace(/^stopped: ?/, "")
  if (/^oracle\b/.test(text)) return "oracle"
  if (outcome.startsWith("stopped:")) return /^timeout\b/.test(text) ? "stopped: timeout" : "stopped"
  const status = text.match(/\bHTTP ([1-5]\d\d)(?!\d)/)?.[1]
  if (status !== undefined) return `HTTP ${status}`
  if (/: timeout\b/.test(text) || /^timeout\b/.test(text)) return "timeout"
  if (/: network\b/.test(text) || /^network\b/.test(text)) return "network"
  if (/unreadable|not in the expected form|cut off|has no heading|not JSON|another shape/i.test(text)) return "unreadable"
  return KNOWN_TAGS.includes(text) ? text : "other"
}

/** The class a failure kind most likely belongs to. */
export const classOfKind = (kind: string): SignalClass => {
  if (kind === "oracle") return "oracle"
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

/** Areas where nearly every sampled home has no schedule, is not found, or has nothing next year. */
const nearTotalSignals = (reports: ReadonlyArray<Report>, scrub: Scrub): ReadonlyArray<Signal> => {
  const out: Array<Signal & { entry: string }> = []
  for (const r of reports) {
    // A recheck is the same municipality asked again; it is judged on its own line by its test.
    if (typeof r["tried"] !== "number" || r["recheck"] === true || notASample(r)) continue
    const tried = r["tried"]
    const missed = num(r, "missed") + num(r, "missedPlain") + num(r, "missedSuffix")
    const next = typeof r["nextYear"] === "number" ? r["nextYear"] : typeof r["dated"] === "number" ? r["dated"] : undefined
    const failed = list(r, "failed").length
    const area = areaOf(r, scrub)
    if (nearlyAll(num(r, "noSchedule"), tried)) {
      out.push({ entry: entryOf(r, scrub), class: "contract change", line: `${area}: no schedule for ${num(r, "noSchedule")} of ${tried} homes` })
    } else if (nearlyAll(missed, tried)) {
      out.push({ entry: entryOf(r, scrub), class: "contract change", line: `${area}: not found for ${missed} of ${tried} homes` })
    } else if (next !== undefined && next === 0 && tried >= 5 && failed < tried) {
      out.push({ entry: entryOf(r, scrub), class: "publication", line: `${area}: none of ${tried} homes with days next year` })
    }
  }
  // Two or more areas of one entry on the same night: likely the whole entry, not one municipality.
  const byEntry = new Map<string, number>()
  for (const s of out) byEntry.set(s.entry, (byEntry.get(s.entry) ?? 0) + 1)
  const wide = [...byEntry].filter(([, n]) => n > 1).map(([entry, n]): Signal => ({ class: "look at it", line: `${entry}: ${n} areas at once (one change across the entry?)` }))
  return [...wide, ...out.map(({ entry: _, ...s }) => s)]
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

/** Every signal tonight's reports show, failures first. */
export const contractSignals = (reports: ReadonlyArray<Report>, scrub: Scrub): ReadonlyArray<Signal> => [
  ...failureSignals(reports, scrub),
  ...nearTotalSignals(reports, scrub),
  ...leftOutSignals(reports, scrub)
]

/** The summary section: one line per signal, led by its likely class; nothing when there is none. */
export const signalsSection = (signals: ReadonlyArray<Signal>): ReadonlyArray<string> =>
  signals.length === 0
    ? []
    : [
      "## Contract signals",
      "",
      "What tonight's counts point at, by likely class (see `.github/live-check.md`). Counts and fixed labels only; a signal is not a verdict, and it compares nothing with earlier nights.",
      "",
      ...signals.map((s) => `- [${s.class}] ${s.line}`),
      ""
    ]
