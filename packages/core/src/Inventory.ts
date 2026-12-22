/**
 * The national coverage inventory (`docs/INVENTORY.md`): every Dutch
 * municipality once, with Kliko's own columns generated from the provider
 * registries and the research columns (who collects, on which platform, what
 * blocks it, what comes next) from a hand-kept data file,
 * `docs/inventory/municipalities.json`, that nothing at runtime reads.
 * `bun run inventory` rewrites the page; a test keeps it in step.
 *
 * Kliko's status per municipality, counted once even when several collectors
 * list it (a dated switch, a left-out entry beside a served one), in this order:
 *
 * - `admitted`: a collector serves it today, its calendar lists every address.
 * - `partial`: served, but its calendar lists some addresses only (`unlisted`).
 * - `future-dated`: no collector serves it today, but one starts on a recorded date
 *   (`starts`).
 * - `upcoming-unverified`: an announced move (`upcoming`) without a registered start.
 * - `sdk-not-admitted`: a platform Kliko reads knows it (left out, paused, or the
 *   research names that platform), but no live check has admitted it.
 * - `unsupported-platform`: its calendar runs on a platform Kliko does not read.
 * - `unknown`: nobody has found out yet.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import type { Entry } from "./CoverageReport.ts"

export const START = "<!-- inventory:start (generated from the provider registries and docs/inventory/municipalities.json; run `bun run inventory`) -->"
export const END = "<!-- inventory:end -->"

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, { expected: "a YYYY-MM-DD date" }))

/** One municipality's research columns: what was found out about it, and where. */
export const Research = Schema.Struct({
  /** CBS code, from CBS's "Gebieden in Nederland" for the year. */
  code: Schema.String.check(Schema.isPattern(/^\d{4}$/, { expected: "a four-digit CBS municipality code" })),
  /** The CBS name. */
  name: Schema.NonEmptyString,
  /** Inhabitants, CBS StatLine 37230ned (end of the month given in the file). */
  population: Schema.Int,
  /** Who collects household waste (and who next, "A -> B"). */
  collector: Schema.optionalKey(Schema.String),
  /** The calendar platform or format residents use. */
  platform: Schema.optionalKey(Schema.String),
  /** The group it is ranked with on the roadmap: one platform, or one tenant or deployment of it. */
  cluster: Schema.optionalKey(Schema.String),
  /** Set when `platform` is one Kliko reads: its name as the registries spell it. */
  klikoPlatform: Schema.optionalKey(Schema.String),
  /** The official calendar page: a public page, never one that holds an address. */
  calendar: Schema.optionalKey(Schema.String),
  /** The next change of collector or calendar, with its date. */
  transition: Schema.optionalKey(Schema.String),
  /** Whether next year's calendar is out, as far as seen. */
  publication: Schema.optionalKey(Schema.String),
  blocker: Schema.optionalKey(Schema.String),
  nextAction: Schema.optionalKey(Schema.String),
  /** Read on an official page (`verified`) or inferred (`hypothesis`). */
  evidence: Schema.optionalKey(Schema.Literals(["verified", "hypothesis"])),
  checked: Schema.optionalKey(Day),
  /** The official source(s) the row rests on, space-separated URLs. */
  source: Schema.optionalKey(Schema.String)
})
export interface Research extends Schema.Schema.Type<typeof Research> {}

export const File = Schema.Struct({
  /** Where the list of municipalities and their codes comes from. */
  municipalities: Schema.String,
  /** Where the population figures come from. */
  population: Schema.String,
  rows: Schema.Array(Research)
})
export interface File extends Schema.Schema.Type<typeof File> {}

/** The data file, read from its JSON text. */
export const FileFromJson = Schema.fromJsonString(File)

export const Status = Schema.Literals(["admitted", "partial", "future-dated", "upcoming-unverified", "sdk-not-admitted", "unsupported-platform", "unknown"])
export type Status = typeof Status.Type

const STATUSES: ReadonlyArray<Status> = Status.literals

/** What the registries say about one municipality: the generated columns. */
export interface Kliko {
  readonly status: Status
  readonly platform?: string
  /** Each collector that lists it, with its platform and how. */
  readonly collectors: ReadonlyArray<string>
  /** Why it is left out, or the dated change the registries record. */
  readonly note: string
}

const has = (code: string) => (m: { readonly municipality: { readonly code: string } }) => m.municipality.code === code
const serves = (code: string) => (entry: Entry) => Arr.some(entry.served, (m) => m.code === code)

/** The registries' view of one municipality. */
export const klikoOf = (entries: ReadonlyArray<Entry>, research: Research): Kliko => {
  const code = research.code
  const live = Arr.filter(entries, (e) => e.paused === undefined && serves(code)(e))
  const paused = Arr.filter(entries, (e) => e.paused !== undefined && serves(code)(e))
  const startOf = (e: Entry) => Arr.findFirst(e.starts ?? [], has(code))
  const current = Arr.filter(live, (e) => Option.isNone(startOf(e)))
  const upcoming = Arr.flatMap(entries, (e) => Arr.map(Arr.filter(e.upcoming ?? [], has(code)), (u) => ({ e, u })))
  const excluded = Arr.flatMap(entries, (e) => Arr.map(Arr.filter(e.excluded, has(code)), (x) => ({ e, x })))

  const servedText = (e: Entry) => {
    const start = Option.map(startOf(e), (s) => `from ${s.firstDay}`)
    const until = Option.map(Arr.findFirst(e.handovers ?? [], has(code)), (h) => `until ${h.lastDay}, then ${h.to}`)
    const unlisted = Option.map(Arr.findFirst(e.unlisted ?? [], has(code)), (u) => u.listed)
    const notes = Arr.getSomes([unlisted, start, until])
    return `${e.name} (${e.platform})${Arr.isReadonlyArrayNonEmpty(notes) ? `, ${Arr.join(notes, "; ")}` : ""}`
  }
  const collectors = [
    ...Arr.map(live, servedText),
    ...Arr.map(paused, (e) => `${e.name} (${e.platform}), paused`),
    ...Arr.map(upcoming, ({ e, u }) => `${e.name} (${e.platform}), announced from ${u.from}`),
    ...Arr.map(Arr.filter(excluded, ({ e }) => !serves(code)(e)), ({ e }) => `${e.name} (${e.platform}), left out`)
  ]
  const status: Status = Arr.isReadonlyArrayNonEmpty(current)
    ? Arr.some(current, (e) => Arr.some(e.unlisted ?? [], has(code))) ? "partial" : "admitted"
    : Arr.isReadonlyArrayNonEmpty(live)
    ? "future-dated"
    : Arr.isReadonlyArrayNonEmpty(upcoming)
    ? "upcoming-unverified"
    : Arr.isReadonlyArrayNonEmpty(paused) || Arr.isReadonlyArrayNonEmpty(excluded) || research.klikoPlatform !== undefined
    ? "sdk-not-admitted"
    : research.platform !== undefined && research.platform !== "unknown"
    ? "unsupported-platform"
    : "unknown"
  const note = Arr.isReadonlyArrayNonEmpty(current)
    ? ""
    : Arr.join(
      [
        ...Arr.map(upcoming, ({ u }) => `until then ${u.until}; not routed until verified`),
        ...Arr.map(Arr.filter(excluded, ({ e }) => !serves(code)(e)), ({ x }) => x.reason)
      ],
      " "
    )
  const platforms = Arr.dedupe(Arr.map(
    Arr.isReadonlyArrayNonEmpty(current) ? current : Arr.isReadonlyArrayNonEmpty(live) ? live : Arr.map(upcoming, ({ e }) => e),
    (e) => e.platform
  ))
  const platform = platforms.length > 1 ? "Multiple platforms" : platforms[0]
  return { status, collectors, note, ...(platform === undefined ? {} : { platform }) }
}

/** Markdown table cell text: no pipes or line breaks. */
const cell = (text: string | undefined): string => (text ?? "").replaceAll("|", "/").replaceAll("\n", " ")

const evidenceOf = (r: Research) =>
  r.checked === undefined ? cell(r.evidence) : `${r.checked}${r.evidence === undefined ? "" : ` (${r.evidence})`}`

const thousands = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")

interface Row {
  readonly research: Research
  readonly kliko: Kliko
}

/** The research cluster, with registry fallbacks for dated starts and announced moves. */
const clusterOf = (row: Row): string =>
  row.research.cluster ?? row.research.klikoPlatform ?? (
    row.kliko.status === "future-dated"
      ? "dated start in a registry"
      : row.kliko.status === "upcoming-unverified"
      ? row.kliko.platform ?? "unknown"
      : "unknown"
  )

const unsupported = (row: Row) =>
  row.kliko.status === "sdk-not-admitted" || row.kliko.status === "unsupported-platform" || row.kliko.status === "unknown"

const uncovered = (row: Row) => row.kliko.status !== "admitted" && row.kliko.status !== "partial"

/** Every row, the research joined with the registries, by CBS code. */
export const rows = (entries: ReadonlyArray<Entry>, file: File): ReadonlyArray<Row> =>
  Arr.sort(
    Arr.map(file.rows, (research) => ({ research, kliko: klikoOf(entries, research) })),
    Order.mapInput(Order.String, (row: Row) => row.research.code)
  )

/** The status counts, in the order of {@link Status}. */
export const counts = (all: ReadonlyArray<Row>): ReadonlyArray<readonly [Status, number, number]> =>
  Arr.map(STATUSES, (status) => {
    const these = Arr.filter(all, (row) => row.kliko.status === status)
    return [status, these.length, Arr.reduce(these, 0, (sum, row) => sum + row.research.population)] as const
  })

interface Cluster {
  readonly name: string
  readonly rows: ReadonlyArray<Row>
  readonly population: number
}

/** The municipalities Kliko does not serve, grouped by platform: most municipalities first, then most people. */
export const clusters = (all: ReadonlyArray<Row>): ReadonlyArray<Cluster> =>
  Arr.sort(
    Arr.map(
      Record.toEntries(Arr.groupBy(Arr.filter(all, uncovered), clusterOf)),
      ([name, members]): Cluster => ({ name, rows: members, population: Arr.reduce(members, 0, (sum, row) => sum + row.research.population) })
    ),
    Order.combine(
      Order.combine(
        Order.flip(Order.mapInput(Order.Number, (c: Cluster) => c.rows.length)),
        Order.flip(Order.mapInput(Order.Number, (c: Cluster) => c.population))
      ),
      Order.mapInput(Order.String, (c: Cluster) => c.name)
    )
  )

/** The generated section, markers included. */
export const markdown = (entries: ReadonlyArray<Entry>, file: File): string => {
  const all = rows(entries, file)
  const total = Arr.reduce(all, 0, (sum, row) => sum + row.research.population)
  const unsupportedRows = Arr.filter(all, unsupported)
  const unsupportedPopulation = Arr.reduce(unsupportedRows, 0, (sum, row) => sum + row.research.population)
  const byPlatform = Arr.sort(
    Record.toEntries(Arr.groupBy(Arr.filter(all, (row) => row.kliko.platform !== undefined), (row) => row.kliko.platform ?? "")),
    Order.mapInput(Order.String, ([platform]: readonly [string, ReadonlyArray<Row>]) => platform)
  )
  return [
    START,
    "",
    `${all.length} municipalities (${file.municipalities}), ${thousands(total)} inhabitants (${file.population}).`,
    "",
    "| Kliko status | Municipalities | Inhabitants |",
    "| --- | ---: | ---: |",
    ...Arr.map(counts(all), ([status, n, people]) => `| ${status} | ${n} | ${thousands(people)} |`),
    "",
    "| Coverage subtotal | Municipalities | Inhabitants |",
    "| --- | ---: | ---: |",
    `| Without registered coverage or an announced move | ${unsupportedRows.length} | ${thousands(unsupportedPopulation)} |`,
    "",
    "### Registered coverage and announced moves, by provider platform",
    "",
    "| Provider platform | Kliko status | Municipalities | Inhabitants |",
    "| --- | --- | ---: | ---: |",
    ...Arr.flatMap(byPlatform, ([platform, members]) =>
      Arr.map(Arr.filter(counts(members), ([, n]) => n > 0), ([status, n, people]) =>
        `| ${cell(platform)} | ${status} | ${n} | ${thousands(people)} |`)),
    "",
    "### Not served, by cluster",
    "",
    "| Cluster | Municipalities | Inhabitants | Which |",
    "| --- | ---: | ---: | --- |",
    ...Arr.map(clusters(all), (c) =>
      `| ${cell(c.name)} | ${c.rows.length} | ${thousands(c.population)} | ${
        Arr.join(Arr.map(c.rows, (row) => `${row.research.name} (${row.kliko.status})`), ", ")
      } |`),
    "",
    "### Every municipality",
    "",
    "Kliko status and Kliko collectors come from the registries; the other columns from the data file.",
    "",
    "| CBS | Municipality | Inhabitants | Kliko status | Kliko collectors | Registry note | Collector | Platform | Calendar | Next transition | Next year's calendar | Blocker | Next action | Checked | Source |",
    "| --- | --- | ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...Arr.map(all, ({ kliko, research: r }) =>
      `| ${r.code} | ${cell(r.name)} | ${thousands(r.population)} | ${kliko.status} | ${cell(Arr.join(kliko.collectors, "; "))} | ${
        cell(kliko.note)
      } | ${cell(r.collector)} | ${cell(r.platform)} | ${cell(r.calendar)} | ${cell(r.transition)} | ${cell(r.publication)} | ${cell(r.blocker)} | ${
        cell(r.nextAction)
      } | ${evidenceOf(r)} | ${cell(r.source)} |`),
    "",
    END
  ].join("\n")
}

/** `page` with its inventory section replaced; unchanged if it has no markers. */
export const replaceIn = (page: string, entries: ReadonlyArray<Entry>, file: File): string => {
  const start = page.indexOf(START)
  const end = page.indexOf(END)
  return start === -1 || end === -1 ? page : page.slice(0, start) + markdown(entries, file) + page.slice(end + END.length)
}
