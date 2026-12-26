/**
 * docs/HOME-ASSISTANT.md: Kliko beside the Home Assistant and Domoticz reference integrations, one row for each
 * municipality Kliko does not fully serve. Rendered from docs/inventory/home-assistant.json (what the
 * integrations name, extracted by `scripts/home-assistant.ts`), the provider registries,
 * docs/inventory/municipalities.json, and docs/inventory/home-assistant-research.json (the research fields no
 * source file holds). `apps/mcp/test/homeAssistant.test.ts` fails when the page and its sources differ.
 */
import * as Schema from "effect/Schema"
import { CoverageReport, Inventory } from "../packages/core/src/index.ts"
import { ADDRESS_RESOLVED, assertNoSecrets, type Basis, REPOS } from "./home-assistant-extract.ts"

export const PAGE = "docs/HOME-ASSISTANT.md"
export const DATA = "docs/inventory/home-assistant.json"
export const RESEARCH = "docs/inventory/home-assistant-research.json"

// ------------------------------------------------------------------ the extracted data

/** One key: repository, path, line, key, platform, status. */
const Reference = Schema.Tuple([Schema.String, Schema.String, Schema.Int, Schema.String, Schema.String, Schema.String])

export const Data = Schema.Struct({
  about: Schema.String,
  repos: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String, ref: Schema.String, commit: Schema.String })),
  /** Every key a municipality or platform below points at, by id. */
  references: Schema.Record(Schema.String, Reference),
  /** Keys for a platform whose one host resolves the municipality from the address. */
  platforms: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  /** By CBS code: the keys that name the municipality, and those that reach it through a regional collector. */
  municipalities: Schema.Record(Schema.String, Schema.Struct({
    named: Schema.optionalKey(Schema.Array(Schema.String)),
    collector: Schema.optionalKey(Schema.Array(Schema.String))
  })),
  /** Keys that reach no municipality by design, each with its reason. */
  skipped: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  /** Keys the alias table and the name index do not know. */
  unmapped: Schema.Array(Schema.String)
})
export interface Data extends Schema.Schema.Type<typeof Data> {}
export const DataFromJson = Schema.fromJsonString(Data)

/** The data file's text: one reference per line, so a rerun's diff shows what changed. */
export const dataJson = (data: Data): string => {
  const j = (v: unknown) => JSON.stringify(v)
  const block = (entries: ReadonlyArray<readonly [string, unknown]>) =>
    entries.length === 0 ? "{}" : `{\n${entries.map(([k, v]) => `  ${j(k)}: ${j(v)}`).join(",\n")}\n }`
  const text = [
    "{",
    ` "about": ${j(data.about)},`,
    ` "repos": [\n${data.repos.map((r) => `  ${j(r)}`).join(",\n")}\n ],`,
    ` "references": ${block(Object.entries(data.references))},`,
    ` "platforms": ${block(Object.entries(data.platforms))},`,
    ` "municipalities": ${block(Object.entries(data.municipalities))},`,
    ` "skipped": ${block(Object.entries(data.skipped))},`,
    ` "unmapped": ${j(data.unmapped)}`,
    "}",
    ""
  ].join("\n")
  assertNoSecrets(withoutCommits(text))
  return text
}

const withoutCommits = (text: string): string => REPOS.reduce((t, r) => t.replaceAll(r.commit, "<commit>"), text)

// ------------------------------------------------------------------ the hand-written research

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, { expected: "a YYYY-MM-DD date" }))

const ResearchRow = Schema.Struct({
  name: Schema.String,
  category: Schema.Literals([1, 2, 3, 4, 5, 6]),
  complexity: Schema.Literals(["none", "small", "medium", "large", "unknown"]),
  /** The most recent change that bears on it, dated. */
  change: Schema.String,
  /** The earliest recheck: a YYYY-MM-DD date first when there is one. */
  recheck: Schema.String,
  /** Already counted as served today, counted in the realistic or only in the best projection, or in neither. */
  projection: Schema.Literals(["served", "realistic", "best", "none"]),
  /** Category 1 only: the independent evidence that the route works today. */
  evidence: Schema.optionalKey(Schema.String),
  /** Category 4 only: the other data a reference reads, and why Kliko does not. */
  alternative: Schema.optionalKey(Schema.String),
  /** Anything else the category column should say, such as another route to the same data. */
  note: Schema.optionalKey(Schema.String),
  /** Overrides the inventory's columns, for rows it leaves empty. */
  blocker: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(Schema.String)
})

export const Research = Schema.Struct({
  checked: Day,
  rows: Schema.Record(Schema.String, ResearchRow),
  /** Served municipalities that a dated check may take out. */
  risks: Schema.Array(Schema.Struct({ code: Schema.String, name: Schema.String, reason: Schema.String, realistic: Schema.Literals(["lost", "kept"]) })),
  actions: Schema.Array(Schema.String),
  alternatives: Schema.Array(Schema.String),
  exclusions: Schema.Array(Schema.String)
})
export interface Research extends Schema.Schema.Type<typeof Research> {}
export const ResearchFromJson = Schema.fromJsonString(Research)

// ------------------------------------------------------------------ categories

export const CATEGORIES: ReadonlyArray<readonly [number, string, string]> = [
  [1, "Directly supported and currently working", "A reference names the municipality, and evidence independent of that listing shows the upstream gives current calendars: a passing Kliko live run on it, which requires next year's days for every home with days, compared by an oracle that shares no code with Kliko's SDK. Where that oracle reads the same upstream, it proves the route is read correctly, not that the collector's own data is right. A listing alone is never enough."],
  [2, "Listed but not independently verified", "A reference names the municipality, but no independent evidence shows its route gives correct calendars today, or the evidence shows gaps."],
  [3, "Supported through a shared provider", "No reference names it. References reach it only through a regional collector or a platform that resolves the municipality from the address."],
  [4, "Alternative source", "An active reference reads data Kliko does not read for this municipality: another collector's or another system's records. Another endpoint for the same records does not count (see Alternative sources found)."],
  [5, "Outdated or discontinued", "Every reference that reached it is commented out, removed or outdated, and none is active."],
  [6, "Unsupported by both", "No reference reaches it, or a reference says it cannot support it, and Kliko does not serve it in full either."]
]

interface Ref {
  readonly id: string
  readonly repo: string
  readonly path: string
  readonly line: number
  readonly key: string
  readonly platform: string
  readonly status: string
  readonly basis: Basis
}

const refsOf = (data: Data, code: string, platforms: ReadonlyArray<string>): ReadonlyArray<Ref> => {
  const m = data.municipalities[code]
  const make = (basis: Basis) => (id: string): Ref => {
    const r = data.references[id]
    if (r === undefined) throw new Error(`${DATA}: ${code} points at unknown reference ${id}`)
    const [repo, path, line, key, platform, status] = r
    return { id, repo, path, line, key, platform, status, basis }
  }
  return [
    ...(m?.named ?? []).map(make("named")),
    ...(m?.collector ?? []).map(make("collector")),
    ...platforms.flatMap((p) => (data.platforms[p] ?? []).map(make("platform")))
  ]
}

/** The category the rule gives, from the references and the research row's evidence and alternative. */
export const categoryOf = (refs: ReadonlyArray<Ref>, row: { readonly evidence?: string; readonly alternative?: string }): number => {
  const active = refs.filter((r) => r.status === "active")
  if (refs.some((r) => r.status === "known-unsupported")) return 6
  if (active.length === 0) return refs.length > 0 ? 5 : 6
  if (row.alternative !== undefined) return 4
  if (active.some((r) => r.basis === "named")) return row.evidence !== undefined ? 1 : 2
  return 3
}

// ------------------------------------------------------------------ the page

const PACKAGES: Readonly<Record<string, string>> = {
  Ximmio: "ximmio",
  Opzet: "opzet",
  MijnAfvalwijzer: "mijnafvalwijzer",
  ROVA: "rova",
  Circulus: "circulus",
  "Amsterdam open data": "amsterdam",
  Rd4: "rd4",
  DeAfvalApp: "deafvalapp",
  Afvalinfolijn: "afvalinfolijn",
  Irado: "irado",
  Reinis: "reinis",
  BurgerPortaal: "burgerportaal",
  Omrin: "omrin",
  Afvalhulp: "mijnafvalhulp",
  iCalendar: "icalendar",
  "Montferland afvalwijzer": "montferland",
  Straatbeeld: "straatbeeld",
  "Kliko Groep": "klikogroep"
}

const cell = (text: string | undefined): string => (text ?? "").replaceAll("|", "/").replaceAll("\n", " ")
const thousands = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")

const lists = (code: string) => (e: CoverageReport.Entry) =>
  e.served.some((m) => m.code === code) || e.excluded.some((x) => x.municipality.code === code) ||
  (e.upcoming ?? []).some((u) => u.municipality.code === code)

const repoOf = (name: string) => {
  const repo = REPOS.find((r) => r.name === name)
  if (repo === undefined) throw new Error(`Unknown repository ${name}`)
  return repo
}

const link = (r: Ref): string => {
  const repo = repoOf(r.repo)
  const file = r.path.split("/").at(-1) ?? r.path
  return `[${file}:${r.line}](${repo.url}/blob/${repo.commit.slice(0, 7)}/${r.path}#L${r.line})`
}

const STATUS_NOTE: Readonly<Record<string, string>> = {
  "known-unsupported": "lists it as unsupported",
  "commented-out": "commented out",
  removed: "removed",
  outdated: "removed in release/3.0.0",
  "deprecated-alias": "deprecated name"
}

/**
 * References, grouped by repository: every key that names the municipality, and the first key that reaches
 * it through a collector or a platform, with how many more there are. The data file has them all.
 */
const referenceCell = (refs: ReadonlyArray<Ref>): string => {
  const text = (r: Ref) => {
    const note = STATUS_NOTE[r.status]
    return `${link(r)} \`${r.key}\`${r.basis === "named" ? "" : ` (${r.basis})`}${note === undefined ? "" : ` (${note})`}`
  }
  const repos = [...new Set(refs.map((r) => r.repo))]
  return repos.length === 0 ? "none" : repos.map((repo) => {
    const mine = refs.filter((r) => r.repo === repo)
    const inferred = mine.filter((r) => r.basis !== "named")
    const items = [
      ...mine.filter((r) => r.basis === "named").map(text),
      ...inferred.slice(0, 1).map(text),
      ...(inferred.length > 1 ? [`${inferred.length - 1} more`] : [])
    ]
    return `${repo}: ${items.join(", ")}`
  }).join("; ")
}

const basisCell = (refs: ReadonlyArray<Ref>): string => {
  const active = refs.filter((r) => r.status === "active")
  if (active.some((r) => r.basis === "named")) return "explicit"
  if (active.some((r) => r.basis === "collector")) return "inferred (regional collector)"
  if (active.length > 0) return "inferred (platform)"
  return "none"
}

interface Line {
  readonly code: string
  readonly name: string
  readonly population: number
  readonly kliko: Inventory.Kliko
  readonly research: Inventory.Research
  readonly row: Research["rows"][string]
  readonly refs: ReadonlyArray<Ref>
  readonly sdk: string
  readonly verified: string
}

const linesOf = (data: Data, entries: ReadonlyArray<CoverageReport.Entry>, file: Inventory.File, research: Research): ReadonlyArray<Line> => {
  const all = Inventory.rows(entries, file).filter((r) => r.kliko.status !== "admitted")
  const codes = new Set(all.map((r) => r.research.code))
  const extra = Object.keys(research.rows).filter((c) => !codes.has(c))
  if (extra.length > 0) throw new Error(`${RESEARCH}: rows for municipalities Kliko serves in full: ${extra.join(", ")}. Remove them, then run \`bun run inventory\`.`)
  return all.map(({ kliko, research: inv }) => {
    const code = inv.code
    const row = research.rows[code]
    if (row === undefined) throw new Error(`${RESEARCH}: no row for ${code} ${inv.name}, which Kliko does not fully serve. Add one, then run \`bun run inventory\`.`)
    if (row.name !== inv.name) throw new Error(`${RESEARCH}: ${code} is ${inv.name}, not ${row.name}`)
    const listing = entries.filter(lists(code))
    const platforms = [...new Set([...listing.map((e) => e.platform), ...(inv.klikoPlatform === undefined ? [] : [inv.klikoPlatform])])]
    const refs = refsOf(data, code, platforms.filter((p) => (ADDRESS_RESOLVED as ReadonlyArray<string>).includes(p)))
    const expected = categoryOf(refs, row)
    if (expected !== row.category) {
      throw new Error(`${RESEARCH}: ${code} ${inv.name} is category ${row.category}, but its references and evidence give ${expected}`)
    }
    // A projection counts only what Kliko could read: large means no readable source, unknown means none known yet.
    if ((row.projection === "realistic" || row.projection === "best") && (row.complexity === "large" || row.complexity === "unknown")) {
      throw new Error(`${RESEARCH}: ${code} ${inv.name} has complexity ${row.complexity}, so its projection must be "none", not "${row.projection}"`)
    }
    const sdk = platforms.map((p) => {
      const pkg = PACKAGES[p]
      if (pkg === undefined) throw new Error(`No Kliko package for platform ${p}`)
      return `@kliko/${pkg}`
    })
    const verifiedAt = listing.map((e) => e.verifiedAt).sort().at(-1)
    return {
      code,
      name: inv.name,
      population: inv.population,
      kliko,
      research: inv,
      row,
      refs,
      sdk: sdk.length === 0 ? "none" : sdk.join(", "),
      verified: inv.checked ?? (verifiedAt === undefined ? "" : `${verifiedAt} (registry)`)
    }
  })
}

const coverageCell = (l: Line): string =>
  l.kliko.collectors.length === 0 ? l.kliko.status : `${l.kliko.status}: ${l.kliko.collectors.join("; ")}`

const upstreamCell = (l: Line): string => {
  const collector = l.research.collector ?? l.kliko.collectors[0]?.replace(/ \(.*$/, "")
  const platform = l.research.cluster ?? l.kliko.platform
  return [collector, platform].filter((s) => s !== undefined && s !== "").join(" on ")
}

const projection = (lines: ReadonlyArray<Line>, research: Research, entries: ReadonlyArray<CoverageReport.Entry>, file: Inventory.File): ReadonlyArray<string> => {
  const today = CoverageReport.municipalityCount(entries)
  const total = file.rows.length
  const rows = Inventory.rows(entries, file)
  const served = (code: string) => rows.some((r) => r.research.code === code && ["admitted", "partial", "future-dated"].includes(r.kliko.status))
  // On 1 January 2027 Wijdemeren (1696) joins Hilversum (0402): one municipality fewer, and one fewer served
  // if both are served.
  const merged = served("1696") && served("0402") ? today - 1 : today
  const realistic = lines.filter((l) => l.row.projection === "realistic")
  const best = lines.filter((l) => l.row.projection === "realistic" || l.row.projection === "best")
  const lostRealistic = research.risks.filter((r) => r.realistic === "lost")
  const names = (ls: ReadonlyArray<{ readonly name: string }>) => ls.length === 0 ? "none" : ls.map((l) => l.name).join(", ")
  return [
    "## Projections",
    "",
    "These are projections, not coverage. Only a passing admission changes coverage. Both cases end on 28 February 2027 and count municipalities, not homes.",
    "",
    "| Case | Municipalities served | Out of | Added | Lost |",
    "| --- | ---: | ---: | --- | --- |",
    `| Today (registries) | ${today} | ${total} | | |`,
    `| After the Wijdemeren merger, nothing else changed | ${merged} | ${total - 1} | | Wijdemeren joins Hilversum |`,
    `| Realistic (projection) | ${merged + realistic.length - lostRealistic.length} | ${total - 1} | ${names(realistic)} | ${names(lostRealistic)} |`,
    `| Best (projection) | ${merged + best.length} | ${total - 1} | ${best.length} municipalities: every row not served today, except those listed below | none |`,
    "",
    "- **Realistic** counts a municipality only when Kliko's last recorded sample already met the admission rule and only a dated step remains; none does today. It counts a served municipality as lost when its last sample failed the rule its dated recheck applies.",
    "- **Best** assumes every dated recheck before the end of February passes, every open owner question is answered yes, and nothing served is lost. It leaves out the municipalities with no source Kliko could read, or none known yet: " +
    `${names(lines.filter((l) => l.row.projection === "none"))}.`,
    ...research.risks.map((r) => `- **At risk: ${r.name} (${r.code}).** ${r.reason}`),
    ""
  ]
}

/** The whole page. */
export const render = (data: Data, entries: ReadonlyArray<CoverageReport.Entry>, file: Inventory.File, research: Research): string => {
  const lines = linesOf(data, entries, file, research)
  const repos = data.repos.map((r) => `[${r.name}](${r.url}/tree/${r.commit}) at \`${r.commit.slice(0, 7)}\` (${r.ref})`)
  const counts = CATEGORIES.map(([n, title]) => [n, title, lines.filter((l) => l.row.category === n)] as const)
  const dated = lines
    .filter((l) => /^\d{4}-\d{2}-\d{2}/.test(l.row.recheck))
    .toSorted((a, b) => a.row.recheck.localeCompare(b.row.recheck) || a.code.localeCompare(b.code))
  const page = [
    "# Kliko and the Home Assistant integrations",
    "",
    `Every municipality Kliko does not fully serve, beside what six reference integrations do for it. Research checked on ${research.checked}.`,
    "",
    "Generated by `bun run inventory` (or `bun run home-assistant` alone) from:",
    "",
    `- [\`inventory/home-assistant.json\`](inventory/home-assistant.json): each Dutch provider key in the integrations, with repository, path and line, mapped to CBS codes. \`bun scripts/home-assistant.ts <clones>\` rewrites it from clones at the pinned commits. It reads them as text and never runs them. It keeps keys and names, never an id, key or token.`,
    "- The provider registries, for Kliko's coverage and SDK.",
    "- [`inventory/municipalities.json`](inventory/municipalities.json), for population, collector, platform, blocker, next action and the date last checked.",
    "- [`inventory/home-assistant-research.json`](inventory/home-assistant-research.json), for what no source file holds: category, complexity, recent change, earliest recheck and projection.",
    "",
    `The integrations: ${repos.join(", ")}. GraafG's repository is a dashboard, not a calendar integration. Only its BurgerPortaal organisation table is read, by name.`,
    "",
    "A reference is **explicit** when the integration names the municipality, and **inferred** when it names a regional collector that serves it or a platform that finds the municipality from the address. Inferred support is only as good as the collector's own data.",
    "",
    "## Categories",
    "",
    "Each row gets the first category whose rule fits, in this order: 6, 5, 4, 1, 2, 3. The script checks every row against its references and fails when a category does not follow from them.",
    "",
    "| Category | Meaning | Rule | Municipalities |",
    "| ---: | --- | --- | ---: |",
    ...counts.map(([n, title, ls]) => `| ${n} | ${title} | ${CATEGORIES.find(([c]) => c === n)?.[2] ?? ""} | ${ls.length} |`),
    "",
    "Complexity is the work left once the data allows an admission: **none**, a registry change after a passing run; **small**, a rule, label or oracle change; **medium**, new SDK or oracle code, or an owner decision that changes the code; **large**, no source Kliko could read without a new design; **unknown**, the next route is not known yet.",
    "",
    `## Municipalities Kliko does not fully serve (${lines.length})`,
    "",
    "Kliko coverage, SDK and the date last checked come from the registries and the inventory. \"Last checked\" is the inventory's date, or the registry's verification date where the inventory has none.",
    "",
    "### Coverage and references",
    "",
    "| CBS | Municipality | Inhabitants | Kliko coverage | Category | Explicit or inferred | References | Upstream provider | Kliko SDK |",
    "| --- | --- | ---: | --- | ---: | --- | --- | --- | --- |",
    ...lines.map((l) =>
      `| ${l.code} | ${cell(l.name)} | ${thousands(l.population)} | ${cell(coverageCell(l))} | ${l.row.category} | ${basisCell(l.refs)} | ${cell(referenceCell(l.refs))} | ${
        cell(upstreamCell(l))
      } | ${l.sdk} |`),
    "",
    "### State and next step",
    "",
    "| CBS | Municipality | Last checked | Blocker | Recent change | Earliest recheck | Complexity | Next action | Evidence or note |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...lines.map((l) =>
      `| ${l.code} | ${cell(l.name)} | ${l.verified} | ${cell(l.row.blocker ?? l.research.blocker ?? l.kliko.note)} | ${cell(l.row.change)} | ${cell(l.row.recheck)} | ${l.row.complexity} | ${
        cell(l.row.next ?? l.research.nextAction)
      } | ${cell([l.row.evidence, l.row.alternative, l.row.note].filter((t) => t !== undefined).join(" "))} |`),
    "",
    "## Ranked actions",
    "",
    ...research.actions.map((a, i) => `${i + 1}. ${a}`),
    "",
    "## Alternative sources found",
    "",
    ...research.alternatives.map((a) => `- ${a}`),
    "",
    "## Candidates waiting, by date",
    "",
    "| Earliest recheck | CBS | Municipality | Category | Next action |",
    "| --- | --- | --- | ---: | --- |",
    ...dated.map((l) => `| ${cell(l.row.recheck)} | ${l.code} | ${cell(l.name)} | ${l.row.category} | ${cell(l.row.next ?? l.research.nextAction)} |`),
    "",
    `Without a date: ${lines.filter((l) => !dated.includes(l)).map((l) => `${l.name} (${cell(l.row.recheck)})`).join("; ")}.`,
    "",
    "## Exclusions that stay justified",
    "",
    ...research.exclusions.map((e) => `- ${e}`),
    "",
    ...projection(lines, research, entries, file),
    "## Keys that reach no municipality",
    "",
    "The data file lists these by reason, as \"repository: key\":",
    "",
    ...Object.entries(data.skipped).map(([reason, keys]) => `- ${reason}: ${keys.length}`),
    `- not matched by the alias table or a municipality's name: ${data.unmapped.length}${data.unmapped.length === 0 ? "" : ` (${data.unmapped.join(", ")})`}`,
    ""
  ].join("\n")
  assertNoSecrets(withoutCommits(page))
  return page
}
