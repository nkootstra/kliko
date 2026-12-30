/**
 * The coverage list in the root README, rendered from the provider
 * registries. Each provider package exports its registry as `Entry`s; a test
 * keeps the README in step, and `bun run coverage` rewrites the section.
 *
 * Counts are of distinct municipalities, so a municipality listed twice can
 * never inflate them (the `Calendar` refuses to start if one is served twice,
 * except on a dated switch, where both collectors are listed with their days).
 * A municipality one collector leaves out but another serves is listed only
 * as served.
 */
import * as Arr from "effect/Array"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Inventory from "./Inventory.ts"
import type { Exclusion, Municipality } from "./Municipality.ts"

export const START = "<!-- coverage:start (generated from the provider registries; run `bun run coverage`) -->"
export const END = "<!-- coverage:end -->"

/** One collector, as its provider's registry describes it. */
export interface Entry {
  /** The provider platform, e.g. `Ximmio`. */
  readonly platform: string
  readonly name: string
  /** Where residents find the collector's own calendar. */
  readonly website: string
  /** `YYYY-MM-DD`: when the served list was last proven against the live API. */
  readonly verifiedAt: string
  readonly served: ReadonlyArray<Municipality>
  readonly excluded: ReadonlyArray<Exclusion>
  /**
   * Municipalities announced to move to this collector. Listed as coming,
   * never counted or routed until they are verified and served.
   */
  readonly upcoming?: ReadonlyArray<Upcoming> | undefined
  /** Served municipalities this collector hands over on a known date: shown as served "until" then. */
  readonly handovers?: ReadonlyArray<{
    readonly municipality: Municipality
    readonly lastDay: string
    readonly to: string
    /** Only the calendar moves to `to`'s; the collector stays. */
    readonly sameCollector?: true | undefined
  }> | undefined
  /** Served municipalities this collector starts serving on a known date: shown as served "from" then. */
  readonly starts?: ReadonlyArray<{
    readonly municipality: Municipality
    readonly firstDay: string
    /** Who collects until then, when no collector in Kliko does. */
    readonly previous?: { readonly collector: string; readonly website: string; readonly calendar?: string | undefined } | undefined
  }> | undefined
  /** Served municipalities whose calendar lists some addresses only: shown with who it lists (`listed`). */
  readonly unlisted?: ReadonlyArray<{ readonly municipality: Municipality; readonly listed: string }> | undefined
  /**
   * The platform is switched off in code (the owner's pause): its served municipalities are listed apart as
   * "paused (not served)", never counted or shown as served, and its verification date is not counted either.
   */
  readonly paused?: { readonly since: string; readonly reason: string } | undefined
}

/** A municipality announced to move to a collector. */
export interface Upcoming {
  readonly municipality: Municipality
  /** `YYYY-MM-DD`: the first day the new collector collects there. */
  readonly from: string
  /** Who collects until then. */
  readonly until: string
}

interface UpcomingRow extends Upcoming {
  readonly entry: Entry
}

interface Row {
  readonly municipality: Municipality
  readonly entry: Entry
}

const startOf = (row: Row) => Arr.findFirst(row.entry.starts ?? [], (s) => s.municipality.code === row.municipality.code)

const firstDayOf = (row: Row): Option.Option<string> => Option.map(startOf(row), (s) => s.firstDay)

/** By municipality, then (on a switch) the collector serving first, then by collector. */
const byName: Order.Order<Row> = Order.combine(
  Order.combine(
    Order.mapInput(Order.String, (row: Row) => row.municipality.name),
    Order.mapInput(Order.String, (row: Row) => Option.getOrElse(firstDayOf(row), () => ""))
  ),
  Order.mapInput(Order.String, (row: Row) => row.entry.name)
)

const link = (entry: Entry) => `[${entry.name}](${entry.website})`

/**
 * " (from …)", " (until …, then …)", " (homes with their own bins only)", several, or nothing: the days the
 * collector serves the municipality, and who its calendar lists there when that is some addresses only.
 */
const untilOf = (row: Row): string => {
  const handover = Arr.findFirst(row.entry.handovers ?? [], (h) => h.municipality.code === row.municipality.code)
  const unlisted = Arr.findFirst(row.entry.unlisted ?? [], (u) => u.municipality.code === row.municipality.code)
  const parts = [
    ...Option.match(unlisted, { onNone: () => [], onSome: (u) => [u.listed] }),
    ...Option.match(startOf(row), {
      onNone: () => [],
      onSome: (s) => [
        s.previous === undefined
          ? `from ${s.firstDay}`
          : `from ${s.firstDay}; ${s.previous.calendar ?? s.previous.collector} until then`
      ]
    }),
    ...Option.match(handover, {
      onNone: () => [],
      onSome: (h) => [h.sameCollector === true ? `until ${h.lastDay}; only the calendar moves, to ${h.to}'s own` : `until ${h.lastDay}, then ${h.to}`]
    })
  ]
  return Arr.isReadonlyArrayNonEmpty(parts) ? ` (${Arr.join(parts, "; ")})` : ""
}

/** The served rows, one per collector and municipality, sorted by municipality. */
export const servedRows = (entries: ReadonlyArray<Entry>): ReadonlyArray<Row> =>
  Arr.sort(Arr.flatMap(entries, (entry) => Arr.map(entry.served, (municipality) => ({ municipality, entry }))), byName)

/** The distinct municipalities served: a paused platform's are not. */
export const municipalityCount = (entries: ReadonlyArray<Entry>): number =>
  Arr.dedupe(Arr.map(servedRows(Arr.filter(entries, (entry) => entry.paused === undefined)), (row) => row.municipality.code)).length

/** How many municipalities the registries know, by what Kliko does for them today. */
export interface Breakdown {
  /** A collector serves it today and its calendar lists every address. */
  readonly served: number
  /** Served today, but its calendar lists some addresses only (`unlisted`). */
  readonly partial: number
  /** No collector today; one serves it from a recorded date (`starts`): answered for that date on. */
  readonly fromDate: number
  /** An announced move to a served collector (`upcoming`): not routed until verified. */
  readonly announced: number
  /** Proven, but its platform is paused in code: answered as not covered. */
  readonly paused: number
  /** Left out by every platform that knows it (`excluded`): answered as not covered, with the reason. */
  readonly leftOut: number
}

/**
 * Each municipality the registries name, counted once, by the status the inventory gives it
 * (`Inventory.klikoOf`), with a platform
 * that knows it but serves it nowhere split into paused and left out.
 */
export const breakdown = (entries: ReadonlyArray<Entry>): Breakdown => {
  const named = Arr.dedupeWith(
    Arr.flatMap(entries, (e): ReadonlyArray<Municipality> => [
      ...e.served,
      ...Arr.map(e.excluded, (x) => x.municipality),
      ...Arr.map(e.upcoming ?? [], (u) => u.municipality)
    ]),
    (a: Municipality, b: Municipality) => a.code === b.code
  )
  const statuses = Arr.map(named, (m): keyof Breakdown => {
    const { status } = Inventory.klikoOf(entries, { code: m.code, name: m.name, population: 0 })
    const servedByPaused = () =>
      Arr.some(entries, (e) => e.paused !== undefined && Arr.some(e.served, (s) => s.code === m.code))
    return Match.value(status).pipe(
      Match.when("admitted", (): keyof Breakdown => "served"),
      Match.when("partial", (): keyof Breakdown => "partial"),
      Match.when("future-dated", (): keyof Breakdown => "fromDate"),
      Match.when("upcoming-unverified", (): keyof Breakdown => "announced"),
      Match.when("sdk-not-admitted", (): keyof Breakdown => servedByPaused() ? "paused" : "leftOut"),
      // A municipality a registry names always has a platform Kliko reads, so the inventory never calls it
      // either of these; if it ever did, it is not answered today: left out, never served.
      Match.when("unsupported-platform", (): keyof Breakdown => "leftOut"),
      Match.when("unknown", (): keyof Breakdown => "leftOut"),
      Match.exhaustive
    )
  })
  const count = (key: keyof Breakdown) => Arr.filter(statuses, (s) => s === key).length
  return {
    served: count("served"),
    partial: count("partial"),
    fromDate: count("fromDate"),
    announced: count("announced"),
    paused: count("paused"),
    leftOut: count("leftOut")
  }
}

/** The breakdown as a Markdown table, each line saying what Kliko answers. */
const breakdownTable = (b: Breakdown): ReadonlyArray<string> => [
  "| What Kliko does | Municipalities |",
  "| --- | ---: |",
  `| Answers today, for every address | ${b.served} |`,
  `| Answers today, for the addresses its calendar lists (others: not listed, with the reason) | ${b.partial} |`,
  `| Answers from a recorded first day, when a new collector starts (before it: no data) | ${b.fromDate} |`,
  `| Announced move to a collector Kliko serves: not covered until verified | ${b.announced} |`,
  `| Paused: proven, but answered as not covered for now | ${b.paused} |`,
  `| Left out, with the reason | ${b.leftOut} |`,
  "",
  "Only municipalities a registry names are counted here. The inventory's \"sdk-not-admitted\" also counts those its research places on a platform Kliko reads that no registry lists yet, so it is larger than \"left out\" (see docs/INVENTORY.md)."
]

/** A province and its municipalities, from the inventory's data (`docs/inventory/`), so the list can show those no registry names too. */
export interface Province {
  readonly name: string
  readonly municipalities: ReadonlyArray<Inventory.Research>
}

/** One municipality as a resident looks it up: its rows, and whether Kliko answers for it (from a recorded first day counts, as in {@link municipalityCount}). */
interface Lookup {
  readonly name: string
  readonly covered: boolean
  readonly rows: ReadonlyArray<string>
}

/** Where a resident of a municipality no registry names finds their pickup days instead. */
const officialPage = (research: Inventory.Research): string =>
  Option.match(Option.fromUndefinedOr(research.calendar), { onNone: () => "|", onSome: (page) => `[official calendar page](${page}) |` })

const lookup = (entries: ReadonlyArray<Entry>, served: ReadonlyArray<Row>, research: Inventory.Research): Lookup => {
  const rows = Arr.filter(served, (row) => row.municipality.code === research.code)
  const paused = Arr.filter(entries, (e) => e.paused !== undefined && Arr.some(e.served, (s) => s.code === research.code))
  const named = Arr.flatMap(entries, (e) => [
    ...(Arr.contains(paused, e) ? [{ municipality: research, entry: e, from: "" }] : []),
    ...Arr.map(e.excluded, (x) => ({ municipality: x.municipality, entry: e, from: "" })),
    ...Arr.map(e.upcoming ?? [], (u) => ({ municipality: u.municipality, entry: e, from: ` (from ${u.from}, not verified yet)` }))
  ]).filter((row) => row.municipality.code === research.code)
  const name = Option.match(Arr.head([...rows, ...named]), { onNone: () => research.name, onSome: (row) => row.municipality.name })
  const firstDay = Arr.head(Arr.sort(Arr.getSomes(Arr.map(rows, firstDayOf)), Order.String))
  const uncovered = (answer: string): Lookup => ({
    name,
    covered: false,
    rows: Arr.isReadonlyArrayNonEmpty(named)
      ? Arr.map(named, (row) => `| ${name} | ${answer} | ${link(row.entry)}${row.from} | ${row.entry.platform} |`)
      : [`| ${name} | ${answer} | ${officialPage(research)} |`]
  })
  const covered = (answer: string): Lookup => ({
    name,
    covered: true,
    rows: Arr.map(rows, (row) => `| ${name} | ${answer} | ${link(row.entry)}${untilOf(row)} | ${row.entry.platform} |`)
  })
  return Match.value(Inventory.klikoOf(entries, research).status).pipe(
    Match.when("admitted", () => covered("Yes")),
    Match.when("partial", () => covered("Some addresses")),
    Match.when("future-dated", () => covered(Option.match(firstDay, { onNone: () => "Later", onSome: (day) => `From ${day}` }))),
    Match.when("upcoming-unverified", () => uncovered("Not yet ([planned](#announced-moves))")),
    Match.when("sdk-not-admitted", () =>
      uncovered(
        Arr.isReadonlyArrayNonEmpty(paused)
          ? "No ([paused](#left-out-and-why))"
          : Arr.isReadonlyArrayNonEmpty(named) ? "No ([why](#left-out-and-why))" : "No ([details](docs/INVENTORY.md))"
      )),
    Match.when("unsupported-platform", () => uncovered("No ([details](docs/INVENTORY.md))")),
    Match.when("unknown", () => uncovered("No ([details](docs/INVENTORY.md))")),
    Match.exhaustive
  )
}

/** Every municipality under its province, covered or not, so a resident finds theirs either way. */
const provinceList = (entries: ReadonlyArray<Entry>, served: ReadonlyArray<Row>, provinces: ReadonlyArray<Province>): ReadonlyArray<string> => {
  const sections = Arr.map(
    Arr.sort(provinces, Order.mapInput(Order.String, (p: Province) => p.name)),
    (p) => ({
      name: p.name,
      members: Arr.sort(Arr.map(p.municipalities, (m) => lookup(entries, served, m)), Order.mapInput(Order.String, (m: Lookup) => m.name))
    })
  )
  return [
    "### Find your municipality",
    "",
    "Each province lists all its municipalities, including the ones Kliko does not cover.",
    "",
    "| Province | Covered | Municipalities |",
    "| --- | ---: | ---: |",
    ...Arr.map(sections, ({ name, members }) =>
      `| [${name}](#${name.toLowerCase()}) | ${Arr.filter(members, (m) => m.covered).length} | ${members.length} |`),
    ...Arr.flatMap(sections, ({ name, members }) => [
      "",
      `### ${name}`,
      "",
      "| Municipality | Covered | Collector | Platform |",
      "| --- | --- | --- | --- |",
      ...Arr.flatMap(members, (m) => m.rows)
    ])
  ]
}

/** The section between {@link START} and {@link END}, markers included. With `provinces`, the municipalities stand under theirs. */
export const markdown = (all: ReadonlyArray<Entry>, provinces: ReadonlyArray<Province> = []): string => {
  const entries = Arr.filter(all, (entry) => entry.paused === undefined)
  const pausedRows = servedRows(Arr.filter(all, (entry) => entry.paused !== undefined))
  const served = servedRows(entries)
  const servedCodes = Arr.map(served, (row) => row.municipality.code)
  // A paused platform's left-out municipalities are left out all the same.
  const excluded = Arr.sort(
    Arr.flatMap(all, (entry) =>
      Arr.map(
        Arr.filter(entry.excluded, (e) => !Arr.contains(servedCodes, e.municipality.code)),
        (e) => ({ municipality: e.municipality, entry, reason: e.reason })
      )),
    byName
  )
  const upcoming = Arr.sort(
    Arr.flatMap(entries, (entry) => Arr.map(entry.upcoming ?? [], (u) => ({ ...u, entry }))),
    Order.combine(
      Order.mapInput(Order.String, (row: UpcomingRow) => row.from),
      Order.mapInput(Order.String, (row: UpcomingRow) => row.municipality.name)
    )
  )
  // A collector whose every municipality is left out appears only in the second table.
  const serving = Arr.filter(entries, (entry) => Arr.isReadonlyArrayNonEmpty(entry.served))
  const platforms = Arr.dedupe(Arr.map(serving, (entry) => entry.platform))
  const verified = Arr.dedupe(Arr.sort(Arr.map(entries, (entry) => entry.verifiedAt), Order.String))
  const collectorCount = (platform: string) => Arr.filter(serving, (entry) => entry.platform === platform).length
  return [
    START,
    "",
    `Kliko answers for ${municipalityCount(entries)} municipalities through ${serving.length} collectors ` +
    `on ${platforms.length} platforms (${Arr.join(Arr.map(platforms, (p) => `${p}: ${collectorCount(p)}`), ", ")}), ` +
    `last verified on ${Arr.join(verified, ", ")}.`,
    "",
    ...(Arr.isReadonlyArrayNonEmpty(provinces)
      ? [...provinceList(all, served, provinces), "", "### In numbers", "", ...breakdownTable(breakdown(all))]
      : [
        ...breakdownTable(breakdown(all)),
        "",
        "| Municipality | Collector | Platform |",
        "| --- | --- | --- |",
        ...Arr.map(served, (row) => `| ${row.municipality.name} | ${link(row.entry)}${untilOf(row)} | ${row.entry.platform} |`)
      ]),
    "",
    "### Left out, and why",
    "",
    "Left out, though the collector uses the same system:",
    "",
    "| Municipality | Collector | Why |",
    "| --- | --- | --- |",
    ...Arr.map(excluded, (row) => `| ${row.municipality.name} | ${link(row.entry)} | ${row.reason} |`),
    ...(Arr.isReadonlyArrayNonEmpty(pausedRows)
      ? [
        "",
        "Paused (not served): proven against the collector's calendar, but switched off in Kliko for now, so answered as not covered:",
        "",
        "| Municipality | Collector | Platform | Why |",
        "| --- | --- | --- | --- |",
        ...Arr.map(pausedRows, (row) =>
          `| ${row.municipality.name} | ${link(row.entry)}${untilOf(row)} | ${row.entry.platform} | ` +
          `paused since ${row.entry.paused?.since ?? ""}: ${row.entry.paused?.reason ?? ""} |`)
      ]
      : []),
    ...(Arr.isReadonlyArrayNonEmpty(upcoming)
      ? [
        "",
        "### Announced moves",
        "",
        "Coming: announced moves to a collector Kliko serves, added once the new collector's calendar is verified:",
        "",
        "| Municipality | From | Collector | Until then |",
        "| --- | --- | --- | --- |",
        ...Arr.map(upcoming, (row) => `| ${row.municipality.name} | ${row.from} | ${link(row.entry)} | ${row.until} |`)
      ]
      : []),
    "",
    END
  ].join("\n")
}

/** `readme` with its coverage section replaced; unchanged if it has no markers. */
export const replaceIn = (readme: string, entries: ReadonlyArray<Entry>, provinces: ReadonlyArray<Province> = []): string => {
  const start = readme.indexOf(START)
  const end = readme.indexOf(END)
  return start === -1 || end === -1 ? readme : readme.slice(0, start) + markdown(entries, provinces) + readme.slice(end + END.length)
}

/** The distinct platforms with a collector that serves somewhere: a paused platform does not count. */
export const platformCount = (entries: ReadonlyArray<Entry>): number =>
  Arr.dedupe(
    Arr.map(Arr.filter(entries, (e) => e.paused === undefined && Arr.isReadonlyArrayNonEmpty(e.served)), (e) => e.platform)
  ).length

/** A count in running text: `<!-- count:municipalities -->306<!-- /count -->`. */
const COUNT = /<!-- count:([^>]+?) -->[^<]*<!-- \/count -->/g

/** `municipalities`, `platforms`, or a platform's own number of municipalities by its name (`ROVA`). */
const countOf = (key: string, entries: ReadonlyArray<Entry>): Option.Option<number> => {
  if (key === "municipalities") return Option.some(municipalityCount(entries))
  if (key === "platforms") return Option.some(platformCount(entries))
  const own = Arr.filter(entries, (e) => e.platform === key)
  return Arr.isReadonlyArrayNonEmpty(own) ? Option.some(municipalityCount(own)) : Option.none()
}

/** `text` with every marked count written from the registries. A key that names nothing reads `unknown`, so a test sees it. */
export const fillCounts = (text: string, entries: ReadonlyArray<Entry>): string =>
  text.replace(COUNT, (_, key: string) =>
    `<!-- count:${key} -->${Option.match(countOf(key, entries), { onNone: () => "unknown", onSome: String })}<!-- /count -->`)

/** The repository's description on GitHub, which allows 350 characters (`bun run coverage:github` sets it). */
export const repositoryDescription = (entries: ReadonlyArray<Entry>): string =>
  `MCP server that tells your AI assistant when your bins are collected, for ${municipalityCount(entries)} Dutch municipalities ` +
  `across ${platformCount(entries)} collection platforms (Ximmio, Opzet, MijnAfvalwijzer, ROVA, BurgerPortaal, Omrin, Kliko Groep and more). ` +
  "Effect-native, on Cloudflare Workers."
