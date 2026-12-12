/**
 * The coverage list in the root README, rendered from the registry. A test
 * keeps the README in step: change `Tenant.ts`, then run
 * `bun run coverage` to rewrite the section.
 */
import * as Arr from "effect/Array"
import * as Order from "effect/Order"
import { type Tenant, tenants } from "./Tenant.ts"

export const START = "<!-- coverage:start (generated from packages/ximmio/src/Tenant.ts; run `bun run coverage`) -->"
export const END = "<!-- coverage:end -->"

interface Row {
  readonly municipality: string
  readonly tenant: Tenant
}

const byMunicipality: Order.Order<Row> = Order.mapInput(Order.String, (row) => row.municipality)

const link = (tenant: Tenant) => `[${tenant.name}](${tenant.website})`

/** The section between {@link START} and {@link END}, markers included. */
export const markdown = (list: ReadonlyArray<Tenant> = tenants): string => {
  const served = Arr.sort(
    Arr.flatMap(list, (tenant) => Arr.map(tenant.served, (m) => ({ municipality: m.name, tenant }))),
    byMunicipality
  )
  const excluded = Arr.sort(
    Arr.flatMap(list, (tenant) =>
      Arr.map(tenant.excluded, (e) => ({ municipality: e.municipality.name, tenant, reason: e.reason }))),
    byMunicipality
  )
  const verified = Arr.dedupe(Arr.map(list, (t) => t.verifiedAt))
  return [
    START,
    "",
    `Kliko answers for ${served.length} municipalities through ${list.length} collectors, ` +
    `last verified on ${Arr.join(verified, ", ")}.`,
    "",
    "| Municipality | Collector |",
    "| --- | --- |",
    ...Arr.map(served, (row) => `| ${row.municipality} | ${link(row.tenant)} |`),
    "",
    "Left out, though the collector uses the same system:",
    "",
    "| Municipality | Collector | Why |",
    "| --- | --- | --- |",
    ...Arr.map(excluded, (row) => `| ${row.municipality} | ${link(row.tenant)} | ${row.reason} |`),
    "",
    END
  ].join("\n")
}

/** `readme` with its coverage section replaced; unchanged if it has no markers. */
export const replaceIn = (readme: string): string => {
  const start = readme.indexOf(START)
  const end = readme.indexOf(END)
  return start === -1 || end === -1 ? readme : readme.slice(0, start) + markdown() + readme.slice(end + END.length)
}
