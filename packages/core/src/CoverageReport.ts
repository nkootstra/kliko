/**
 * The coverage list in the root README, rendered from the provider
 * registries. Each provider package exports its registry as `Entry`s; a test
 * keeps the README in step, and `bun run coverage` rewrites the section.
 *
 * Counts are of distinct municipalities, so a municipality listed twice can
 * never inflate them (and the `Calendar` refuses to start if one is served
 * twice). A municipality one collector leaves out but another serves is
 * listed only as served.
 */
import * as Arr from "effect/Array"
import * as Order from "effect/Order"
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
}

interface Row {
  readonly municipality: Municipality
  readonly entry: Entry
}

const byName: Order.Order<Row> = Order.combine(
  Order.mapInput(Order.String, (row: Row) => row.municipality.name),
  Order.mapInput(Order.String, (row: Row) => row.entry.name)
)

const link = (entry: Entry) => `[${entry.name}](${entry.website})`

/** The served rows, one per collector and municipality, sorted by municipality. */
export const servedRows = (entries: ReadonlyArray<Entry>): ReadonlyArray<Row> =>
  Arr.sort(Arr.flatMap(entries, (entry) => Arr.map(entry.served, (municipality) => ({ municipality, entry }))), byName)

/** The distinct municipalities served. */
export const municipalityCount = (entries: ReadonlyArray<Entry>): number =>
  Arr.dedupe(Arr.map(servedRows(entries), (row) => row.municipality.code)).length

/** The section between {@link START} and {@link END}, markers included. */
export const markdown = (entries: ReadonlyArray<Entry>): string => {
  const served = servedRows(entries)
  const servedCodes = Arr.map(served, (row) => row.municipality.code)
  const excluded = Arr.sort(
    Arr.flatMap(entries, (entry) =>
      Arr.map(
        Arr.filter(entry.excluded, (e) => !Arr.contains(servedCodes, e.municipality.code)),
        (e) => ({ municipality: e.municipality, entry, reason: e.reason })
      )),
    byName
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
    "| Municipality | Collector | Platform |",
    "| --- | --- | --- |",
    ...Arr.map(served, (row) => `| ${row.municipality.name} | ${link(row.entry)} | ${row.entry.platform} |`),
    "",
    "Left out, though the collector uses the same system:",
    "",
    "| Municipality | Collector | Why |",
    "| --- | --- | --- |",
    ...Arr.map(excluded, (row) => `| ${row.municipality.name} | ${link(row.entry)} | ${row.reason} |`),
    "",
    END
  ].join("\n")
}

/** `readme` with its coverage section replaced; unchanged if it has no markers. */
export const replaceIn = (readme: string, entries: ReadonlyArray<Entry>): string => {
  const start = readme.indexOf(START)
  const end = readme.indexOf(END)
  return start === -1 || end === -1 ? readme : readme.slice(0, start) + markdown(entries) + readme.slice(end + END.length)
}
