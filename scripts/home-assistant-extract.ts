/**
 * Reads the Home Assistant and Domoticz reference integrations as text and finds every Dutch provider key in
 * them, with its repository, path and line. Pure: `scripts/home-assistant.ts` hands it the files it read.
 *
 * Only keys, labels and names are kept. A dictionary's values (organisation ids, company codes, API keys,
 * URLs) are never read into the result, and test-case blocks are skipped. `assertNoSecrets` refuses a result
 * that holds anything shaped like an id or a key.
 */
import type { CoverageReport, Inventory } from "../packages/core/src/index.ts"

/** The six reference repositories, at the commits the comparison was made on. */
export const REPOS = [
  { name: "xirixiz", url: "https://github.com/xirixiz/homeassistant-afvalwijzer", ref: "main", commit: "22298bd39196b2fdbbb571a48a9df8ea3d4461b3" },
  { name: "mampfes-master", url: "https://github.com/mampfes/hacs_waste_collection_schedule", ref: "master", commit: "84a9b937f62640a26bd675a3436a29110810bd38" },
  { name: "mampfes-3", url: "https://github.com/mampfes/hacs_waste_collection_schedule", ref: "release/3.0.0", commit: "4a8a9323082f117ac8f73e950af1af578daeec95" },
  { name: "garbagecalendar", url: "https://github.com/jvanderzande/GarbageCalendar", ref: "master", commit: "463fa9b491fe4b18e951c1fa90e21817f2a1b05d" },
  { name: "pippyn", url: "https://github.com/pippyn/Home-Assistant-Sensor-Afvalbeheer", ref: "master", commit: "d4d1b6cd733511b4895406cc3108f47805cb32b8" },
  { name: "graafg", url: "https://github.com/GraafG/assen-afvalmonitor", ref: "main", commit: "b071daf0552b000b3b607ff11c12892c87e5a8d5" }
] as const

export type RepoName = (typeof REPOS)[number]["name"]

/** Where a key stands in its repository: in use, or not. */
export type Status =
  | "active"
  | "commented-out"
  | "removed"
  | "outdated"
  | "deprecated-alias"
  | "known-unsupported"

/** How a key reaches a municipality: by its name, through a regional collector, or through a platform. */
export type Basis = "named" | "collector" | "platform"

/** One key in one file. */
export interface Key {
  readonly repo: RepoName
  readonly path: string
  readonly line: number
  readonly key: string
  readonly platform: string
  readonly status: Status
}

/** The files of one repository, by path relative to its root. */
export type Files = ReadonlyMap<string, string>

const linesOf = (files: Files, path: string): ReadonlyArray<string> => (files.get(path) ?? "").split("\n")

const TABLE_PLATFORM: Readonly<Record<string, string>> = {
  AFVALINFOLIJN: "Afvalinfolijn",
  AMSTERDAM: "Amsterdam open data",
  BURGERPORTAAL: "BurgerPortaal",
  CIRCULUS: "Circulus",
  DEAFVALAPP: "DeAfvalApp",
  ICALENDAR: "iCalendar",
  IRADO: "Irado",
  KLIKOGROEP: "Kliko Groep",
  MIJNAFVALHULP: "Afvalhulp",
  MIJNAFVALWIJZER: "MijnAfvalwijzer",
  MONTFERLAND: "Montferland afvalwijzer",
  OMRIN: "Omrin",
  OPZET: "Opzet",
  RD4: "Rd4",
  RECYCLEAPP: "RecycleApp (BE)",
  REINIS: "Reinis",
  ROVA: "ROVA",
  STRAATBEELD: "Straatbeeld",
  XIMMIO: "Ximmio",
  XIMMIO_IDS: "Ximmio"
}

const platformOfTable = (table: string): string => {
  const t = table.replace(/^SENSOR_COLLECTORS_/, "").replace(/_COLLECTOR_(URLS|IDS)$/, "")
  return TABLE_PLATFORM[t] ?? TABLE_PLATFORM[t.split("_")[0] ?? ""] ?? t
}

/** The top-level keys (commented-out ones too) of each `NAME = {` block whose name matches; values are not read. */
const dictKeys = (
  repo: RepoName,
  files: Files,
  path: string,
  table: RegExp,
  platformOf: (table: string) => string,
  status: (commented: boolean) => Status = (commented) => commented ? "commented-out" : "active"
): ReadonlyArray<Key> => {
  const src = linesOf(files, path)
  const out: Array<Key> = []
  for (let i = 0; i < src.length; i++) {
    const head = /^([A-Z_]+)\s*=\s*\{\s*$/.exec(src[i] ?? "")
    if (head === null || !table.test(head[1] ?? "")) continue
    const name = head[1] ?? ""
    let depth = 1
    i++
    for (; i < src.length && depth > 0; i++) {
      const ln = src[i] ?? ""
      const km = /^(\s*)(#\s*)?['"]([^'"]+)['"]\s*:/.exec(ln)
      if (km !== null && depth === 1) {
        out.push({ repo, path, line: i + 1, key: km[3] ?? "", platform: platformOf(name), status: status(km[2] !== undefined) })
      }
      const code = ln.trimStart().startsWith("#") ? ln.replace(/^\s*#/, "") : ln.split("#")[0] ?? ""
      depth += (code.match(/\{/g) ?? []).length - (code.match(/\}/g) ?? []).length
    }
    i--
  }
  return out
}

const xirixiz = (files: Files): ReadonlyArray<Key> => {
  const repo = "xirixiz"
  const out: Array<Key> = [...dictKeys(repo, files, "custom_components/afvalwijzer/const/const.py", /^SENSOR_COLLECTORS_/, platformOfTable)]
  let unsupported = false
  linesOf(files, "README.md").forEach((ln, i) => {
    const row = /^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/.exec(ln)
    const provider = row?.[1] ?? ""
    if (row !== null && provider !== "Provider" && provider !== "Platform" && !provider.startsWith("-") && !provider.startsWith("`")) {
      const remark = row[2] ?? ""
      out.push({ repo, path: "README.md", line: i + 1, key: remark === "" ? provider : `${provider} [${remark}]`, platform: remark === "" ? "own" : remark, status: "active" })
    }
    if (ln.startsWith("## ")) unsupported = ln.toLowerCase().includes("unsupported")
    const item = unsupported ? /^- (\S.*)$/.exec(ln) : null
    if (item !== null) out.push({ repo, path: "README.md", line: i + 1, key: (item[1] ?? "").trim(), platform: "none", status: "known-unsupported" })
  })
  return out
}

const PIPPYN_CLASS: Readonly<Record<string, string>> = {
  Afvalwijzer: "MijnAfvalwijzer",
  AfvalAlert: "AfvalAlert",
  Amsterdam: "Amsterdam open data",
  DeAfvalApp: "DeAfvalApp",
  Demo: "demo",
  Circulus: "Circulus",
  LimburgNet: "Limburg.net (BE)",
  Irado: "Irado",
  MontferlandNet: "Montferland afvalwijzer",
  Omrin: "Omrin",
  RecycleApp: "RecycleApp (BE)",
  Reinis: "Reinis",
  RD4: "Rd4",
  Cleanprofs: "Cleanprofs (bin cleaning)",
  FrisseKliko: "Frisse Kliko (bin cleaning)",
  ROVA: "ROVA",
  Straatbeeld: "Straatbeeld"
}

const pippyn = (files: Files): ReadonlyArray<Key> => {
  const repo = "pippyn"
  const consts = "custom_components/afvalbeheer/const.py"
  const api = "custom_components/afvalbeheer/API.py"
  const out: Array<Key> = [
    ...dictKeys(repo, files, consts, /_COLLECTOR_(URLS|IDS)$/, platformOfTable),
    ...dictKeys(repo, files, consts, /^DEPRECATED_AND_NEW_WASTECOLLECTORS$/, () => "alias (deprecated name)", () => "deprecated-alias")
  ]
  linesOf(files, api).forEach((ln, i) => {
    const m = /^\s*(#\s*)?"([^"]+)":\s*\((\w+?)(Collector|App)\b/.exec(ln)
    if (m !== null) {
      out.push({ repo, path: api, line: i + 1, key: m[2] ?? "", platform: PIPPYN_CLASS[m[3] ?? ""] ?? m[3] ?? "", status: m[1] === undefined ? "active" : "commented-out" })
    }
  })
  // The README's one-line list of supported collectors.
  linesOf(files, "README.md").forEach((ln, i) => {
    if (!/^ACV, /.test(ln)) return
    for (const part of ln.replace(/\.\s*$/, "").split(",")) {
      const key = part.replace(/\s*\(.*?\)/g, "").trim()
      if (key !== "") out.push({ repo, path: "README.md", line: i + 1, key, platform: "see collector_mapping", status: "active" })
    }
  })
  return out
}

const MAMPFES_SRC = "custom_components/waste_collection_schedule/waste_collection_schedule/source"
const MAMPFES_PLATFORM: Readonly<Record<string, string>> = {
  afvalstoffendienst_nl: "MijnAfvalwijzer (afvalstoffendienst)",
  burgerportaal_nl: "BurgerPortaal",
  circulus_nl: "Circulus",
  cleanprofs_nl: "Cleanprofs (bin cleaning)",
  deafvalapp_nl: "DeAfvalApp",
  hvcgroep_nl: "Opzet",
  irado_nl: "Irado",
  mijnafvalwijzer_nl: "MijnAfvalwijzer",
  omrin_nl: "Omrin",
  rd4_nl: "Rd4",
  rova_nl: "ROVA",
  saver_nl: "Saver (own source)",
  straatbeeld_online: "Straatbeeld",
  ximmio_nl: "Ximmio"
}

const mampfes = (repo: "mampfes-master" | "mampfes-3", files: Files): ReadonlyArray<Key> => {
  const out: Array<Key> = []
  let inside = false
  for (const [i, ln] of linesOf(files, "README.md").entries()) {
    if (ln.includes("<summary>Netherlands</summary>")) {
      inside = true
      continue
    }
    if (inside && ln.includes("</details>")) break
    const m = inside ? /^- \[(.+?)\]\(\/doc\/(source|ics)\/([a-z0-9_]+)\.md\)/.exec(ln) : null
    if (m !== null) {
      const platform = MAMPFES_PLATFORM[m[3] ?? ""] ?? (m[2] === "ics" ? "iCalendar (ics)" : m[3] ?? "")
      out.push({ repo, path: "README.md", line: i + 1, key: m[1] ?? "", platform, status: "active" })
    }
  }
  const sources = [...files.keys()].filter((p) => p.startsWith(`${MAMPFES_SRC}/`) && p.endsWith(".py")).sort()
  for (const path of sources) {
    const file = path.slice(MAMPFES_SRC.length + 1, -3)
    const src = linesOf(files, path)
    if (!src.join("\n").includes("COUNTRY = \"nl\"") && !file.endsWith("_nl") && file !== "straatbeeld_online") continue
    const platform = MAMPFES_PLATFORM[file] ?? file
    let block: string | undefined
    src.forEach((ln, i) => {
      const bm = /^\s*([A-Z_]+)\s*(?::[^=]*)?=\s*[([{]\s*$/.exec(ln)
      if (bm !== null) block = bm[1]
      const testCases = block === "TEST_CASES" || block === "ERROR_TEST_CASES"
      if (!testCases && (block === "SERVICES" || block === "_ORGANIZATIONS")) {
        const km = /^ {4}(#\s*)?"([^"]+)":/.exec(ln)
        if (km !== null) out.push({ repo, path, line: i + 1, key: km[2] ?? "", platform, status: km[1] === undefined ? "active" : "commented-out" })
      } else if (block === "MUNICIPALITIES") {
        const km = /^\s+"([^"]+)",\s*$/.exec(ln)
        if (km !== null) out.push({ repo, path, line: i + 1, key: km[1] ?? "", platform, status: "active" })
      }
      const tm = /(?:title=|"title":\s*)"([^"]+)"/.exec(ln)
      if (tm !== null && !testCases) out.push({ repo, path, line: i + 1, key: tm[1] ?? "", platform, status: "active" })
      if (/^\S/.test(ln) && bm === null && !ln.startsWith(")")) block = undefined
      if (ln.includes("no longer available") && ln.includes("Reinis")) out.push({ repo, path, line: i + 1, key: "Reinis", platform, status: "removed" })
    })
  }
  const yaml = [...files.keys()].filter((p) => p.startsWith("doc/ics/yaml/") && p.endsWith("_nl.yaml")).sort()
  for (const path of yaml) {
    linesOf(files, path).forEach((ln, i) => {
      const m = /^title:\s*(.+)$/.exec(ln)
      if (m !== null) out.push({ repo, path, line: i + 1, key: (m[1] ?? "").trim(), platform: "iCalendar (ics)", status: "active" })
    })
  }
  return out
}

const GC_PLATFORM: Readonly<Record<string, string>> = {
  m_burgerportaal: "BurgerPortaal",
  m_csv_file: "local CSV file",
  m_deafvalapp: "DeAfvalApp",
  m_mijnafvalwijzer: "MijnAfvalwijzer (web)",
  m_mijnafvalwijzer_api: "MijnAfvalwijzer",
  m_montferland: "Montferland afvalwijzer",
  m_omrin: "Omrin",
  m_opzet: "Opzet (web)",
  m_opzet_api: "Opzet",
  m_rd4_api: "Rd4",
  "m_recycleapp-be": "RecycleApp (BE)",
  m_rova_api: "ROVA",
  m_ximmio: "Ximmio",
  m_zuidlimburg: "Rd4 (rd4info web)"
}

const garbagecalendar = (files: Files): ReadonlyArray<Key> => {
  const repo = "garbagecalendar"
  const modules = [...files.keys()].filter((p) => /^garbagecalendar\/m_.*\.lua$/.test(p)).sort()
  const out: Array<Key> = modules.map((path) => {
    const module = path.slice("garbagecalendar/".length, -4)
    return { repo, path, line: 1, key: module, platform: GC_PLATFORM[module] ?? module, status: "active" }
  })
  // The organisation names of the BurgerPortaal module's table, never its ids.
  let inTable = false
  linesOf(files, "garbagecalendar/m_burgerportaal.lua").forEach((ln, i) => {
    if (/^BPCodes\s*=\s*\{/.test(ln)) inTable = true
    else if (inTable && /^\s*\}/.test(ln)) inTable = false
    else if (inTable) {
      const m = /^\s*\[['"]([^'"]+)['"]\]\s*=/.exec(ln)
      if (m !== null) out.push({ repo, path: "garbagecalendar/m_burgerportaal.lua", line: i + 1, key: m[1] ?? "", platform: "BurgerPortaal", status: "active" })
    }
  })
  return out
}

/**
 * GraafG documents BurgerPortaal's organisation table in docs/api.md. Only the name cell of each row is kept;
 * the id cell, and the app credentials elsewhere in that file, are never read into the result.
 */
const graafg = (files: Files): ReadonlyArray<Key> => {
  const repo = "graafg"
  const path = "docs/api.md"
  const out: Array<Key> = []
  let inTable = false
  linesOf(files, path).forEach((ln, i) => {
    if (/^## Organisation IDs/.test(ln)) inTable = true
    else if (inTable && /^## /.test(ln)) inTable = false
    else if (inTable) {
      const row = /^\|\s*`[^`]*`\s*\|\s*([^|]+?)\s*\|\s*$/.exec(ln)
      if (row !== null) out.push({ repo, path, line: i + 1, key: row[1] ?? "", platform: "BurgerPortaal", status: "active" })
    }
  })
  return out
}

/** Every key in the six repositories, in a fixed order. */
export const extractKeys = (files: Readonly<Record<RepoName, Files>>): ReadonlyArray<Key> => {
  const keys = [
    ...xirixiz(files.xirixiz),
    ...pippyn(files.pippyn),
    ...mampfes("mampfes-master", files["mampfes-master"]),
    ...mampfes("mampfes-3", files["mampfes-3"]),
    ...garbagecalendar(files.garbagecalendar),
    ...graafg(files.graafg)
  ]
  // A source mampfes removed in release/3.0.0 is outdated on master.
  const removed = new Set(keys.filter((k) => k.repo === "mampfes-3" && k.status === "removed").map((k) => norm(k.key)))
  return keys.map((k) => k.repo === "mampfes-master" && removed.has(norm(k.key)) ? { ...k, status: "outdated" } : k)
}

/** The files `extractKeys` reads in one repository: exact paths, or every file under a directory. */
export const FILES: Readonly<Record<RepoName, { readonly paths: ReadonlyArray<string>; readonly dirs: ReadonlyArray<string> }>> = {
  xirixiz: { paths: ["README.md", "custom_components/afvalwijzer/const/const.py"], dirs: [] },
  pippyn: { paths: ["README.md", "custom_components/afvalbeheer/const.py", "custom_components/afvalbeheer/API.py"], dirs: [] },
  "mampfes-master": { paths: ["README.md"], dirs: [MAMPFES_SRC, "doc/ics/yaml"] },
  "mampfes-3": { paths: ["README.md"], dirs: [MAMPFES_SRC, "doc/ics/yaml"] },
  garbagecalendar: { paths: [], dirs: ["garbagecalendar"] },
  graafg: { paths: ["docs/api.md"], dirs: [] }
}

// ------------------------------------------------------------------ mapping to CBS codes

/** A name without accents, case, the word "gemeente" or punctuation. */
export const norm = (s: string): string =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(gemeenten?|municipality)\b/g, "").replace(/[^a-z0-9]/g, "")

type Alias =
  | { readonly basis: "named"; readonly names: ReadonlyArray<string>; readonly collector?: RegExp }
  | { readonly basis: "collector"; readonly collector: RegExp }
  | { readonly basis: "platform"; readonly platform: string }
  | { readonly basis: "skip"; readonly reason: string }

const named = (...names: ReadonlyArray<string>): Alias => ({ basis: "named", names })
const via = (collector: RegExp): Alias => ({ basis: "collector", collector })
const platform = (name: string): Alias => ({ basis: "platform", platform: name })
const TENANT: Alias = { basis: "skip", reason: "a platform configured per tenant: the key names no municipality" }
const ABROAD: Alias = { basis: "skip", reason: "outside the Netherlands" }
const NOT_COLLECTION: Alias = { basis: "skip", reason: "not household collection (bin cleaning, demo, local file)" }
const NO_MEMBERS: Alias = { basis: "skip", reason: "a collector Kliko's registries and inventory do not name" }

const RD4 = /^Rd4|^Gemeente Maastricht|^Geul en Maas/

/**
 * Keys that are not a municipality's name: regional collectors (matched against Kliko's registries and the
 * inventory's collector column), keys naming several municipalities, platforms, and keys outside the
 * Netherlands or outside household collection.
 */
const ALIAS: Readonly<Record<string, Alias>> = {
  breda: { basis: "named", names: ["Breda"], collector: /^Gemeente Breda/ },
  tilburg: { basis: "named", names: ["Tilburg"], collector: /^BAT / },
  woerden: { basis: "named", names: ["Woerden"], collector: /^Gemeente Woerden/ },
  acv: via(/^ACV\b/),
  acvgroup: via(/^ACV\b/),
  areareiniging: via(/^Area Reiniging/),
  areaafval: via(/^Area Reiniging/),
  area: via(/^Area Reiniging/),
  avalex: via(/^Avalex/),
  avri: via(/^Avri/),
  blink: via(/^Blink/),
  mijnblink: via(/^Blink/),
  meerlanden: via(/^Meerlanden/),
  rad: via(/^RAD /),
  radbv: via(/^RAD /),
  twentemilieu: via(/^Twente Milieu/),
  waardlanden: via(/^Waardlanden/),
  woerdenoudewater: named("Woerden", "Oudewater"),
  bar: via(/^BAR-Afvalbeheer/),
  afvalbeheer: via(/^BAR-Afvalbeheer/),
  barafvalbeheer: via(/^BAR-Afvalbeheer/),
  nvbarafvalbeheer: via(/^BAR-Afvalbeheer/),
  barendrechtalbrandswaardridderkerk: named("Barendrecht", "Albrandswaard", "Ridderkerk"),
  bat: via(/^BAT /),
  battilburg: via(/^BAT /),
  rmn: via(/^RMN/),
  reinigingsdienstmiddennederland: via(/^RMN/),
  afval3xbeter: via(/^Afval3xBeter/),
  afvalstoffendienst: via(/^Afvalstoffendienst/),
  afvalstoffendienstkalender: via(/^Afvalstoffendienst/),
  afvalstoffendienstnl: via(/^Afvalstoffendienst/),
  cyclus: via(/^Cyclus/),
  cyclusnv: via(/^Cyclus/),
  dar: via(/^Dar\b/),
  gad: via(/^GAD/),
  hvc: via(/^HVC/),
  hvcgroep: via(/^HVC/),
  mijnafvalzaken: via(/^Mijn Afval Zaken/),
  mijnafvalzakenbuch: via(/^Mijn Afval Zaken/),
  offalkalinder: via(/^Ôffalkalinder/),
  offalkalindervannoardeastfryslandantumadiel: named("Noardeast-Fryslân", "Dantumadiel"),
  prezero: via(/^PreZero/),
  suez: via(/^PreZero/),
  rwm: via(/^RWM/),
  saver: via(/^Saver/),
  spaarnelanden: via(/^Spaarnelanden/),
  zrd: via(/^ZRD/),
  denhaag: named("'s-Gravenhage (gemeente)"),
  middelburgvlissingen: named("Middelburg (Z.)", "Vlissingen"),
  alpenandenrijn: named("Alphen aan den Rijn"),
  alphenaandenrijn: named("Alphen aan den Rijn"),
  alphenadrijn: named("Alphen aan den Rijn"),
  peelenmaas: named("Peel en Maas"),
  sudwestfryslan: named("Súdwest-Fryslân"),
  groningen: named("Groningen (gemeente)"),
  utrecht: named("Utrecht (gemeente)"),
  edamvolemdam: named("Edam-Volendam"),
  oudeijsselstreek: named("Oude IJsselstreek"),
  afvalinzicht: named("Oosterhout"),
  afvalinzichtafvalinfolijnoosterhout: named("Oosterhout"),
  afvalinfolijnbergenlgenneptexel: named("Bergen (L.)", "Gennep", "Texel"),
  circulus: via(/^Circulus/),
  circulusberkel: via(/^Circulus/),
  irado: via(/^Irado/),
  omrin: via(/^Omrin/),
  momrin: via(/^Omrin/),
  rova: via(/^ROVA/),
  mrovaapi: via(/^ROVA/),
  rd4: via(RD4),
  mrd4api: via(RD4),
  mzuidlimburg: via(RD4),
  reinis: via(/^Reinis/),
  cure: via(/^Cure/),
  mijnafvalhulp: via(/^Gemeente Terneuzen/),
  mmontferland: named("Montferland"),
  afvalinfolijn: platform("Afvalinfolijn"),
  mijnafvalwijzer: platform("MijnAfvalwijzer"),
  afvalwijzer: platform("MijnAfvalwijzer"),
  mmijnafvalwijzer: platform("MijnAfvalwijzer"),
  mmijnafvalwijzerapi: platform("MijnAfvalwijzer"),
  deafvalapp: platform("DeAfvalApp"),
  mdeafvalapp: platform("DeAfvalApp"),
  // Tenant-configured platforms: a generic key names no municipality.
  ximmio: TENANT,
  mximmio: TENANT,
  burgerportaal: TENANT,
  mburgerportaal: TENANT,
  straatbeeld: TENANT,
  straatbeeldonline: TENANT,
  icalendar: TENANT,
  mopzet: TENANT,
  mopzetapi: TENANT,
  // Not in the Netherlands, not household collection, or no membership source in Kliko's data.
  recycleapp: ABROAD,
  limburgnet: ABROAD,
  mrecycleappbe: ABROAD,
  ophaalkalender: ABROAD,
  cleanprofs: NOT_COLLECTION,
  frissekliko: NOT_COLLECTION,
  demo: NOT_COLLECTION,
  mcsvfile: NOT_COLLECTION,
  afvalalert: NO_MEMBERS,
  rwn: NO_MEMBERS
}

/**
 * Platforms whose single host resolves the municipality from the address: a generic key for one of them
 * reaches every municipality on that platform. Others are configured per tenant, so a generic key names none.
 */
export const ADDRESS_RESOLVED = ["MijnAfvalwijzer", "Afvalinfolijn", "DeAfvalApp"] as const

/** The key as the alias table and the name index see it: a README row by its provider, or by provider and remark. */
const lookupKeys = (k: Key): ReadonlyArray<string> => {
  const bare = norm(k.key.replace(/\s*\[.*\]$/, ""))
  return k.key.endsWith("]") ? [norm(k.key), bare] : [bare]
}

interface Mapped {
  readonly key: Key
  readonly basis: Exclude<Basis, "platform">
  readonly codes: ReadonlyArray<string>
}

/** Each key's municipalities: explicit when it names one, inferred when it names a regional collector. */
export const mapKeys = (
  keys: ReadonlyArray<Key>,
  entries: ReadonlyArray<CoverageReport.Entry>,
  file: Inventory.File
): {
  readonly mapped: ReadonlyArray<Mapped>
  readonly platforms: ReadonlyArray<readonly [string, Key]>
  readonly skipped: ReadonlyArray<readonly [string, Key]>
  readonly unmapped: ReadonlyArray<Key>
} => {
  const byName = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const row of file.rows) {
    for (const n of new Set([norm(row.name), norm(row.name.replace(/\s*\(.*?\)/g, ""))])) {
      if (byName.has(n) && byName.get(n) !== row.code) ambiguous.add(n)
      if (!byName.has(n)) byName.set(n, row.code)
    }
  }
  for (const n of ambiguous) byName.delete(n)
  const codeOf = (name: string): string => {
    const code = byName.get(norm(name)) ?? byName.get(norm(name.replace(/\s*\(.*?\)/g, "")))
    if (code === undefined) throw new Error(`The alias table names "${name}", which is no municipality in the inventory`)
    return code
  }

  // Membership edges: the registries' collectors (served, dated, announced, paused; left out only when the
  // inventory's collector column agrees), and the inventory's collector column.
  const edges: Array<{ readonly collector: string; readonly code: string; readonly leftOut: boolean }> = []
  for (const e of entries) {
    for (const m of [...e.served, ...(e.upcoming ?? []).map((u) => u.municipality)]) edges.push({ collector: e.name, code: m.code, leftOut: false })
    for (const x of e.excluded) edges.push({ collector: e.name, code: x.municipality.code, leftOut: true })
  }
  for (const row of file.rows) {
    const last = row.collector?.split("->").at(-1)?.trim()
    if (last !== undefined && last !== "") edges.push({ collector: last, code: row.code, leftOut: false })
  }
  const members = (collector: RegExp): ReadonlyArray<string> => {
    const hits = new Map<string, boolean>()
    for (const edge of edges) {
      if (collector.test(edge.collector)) hits.set(edge.code, (hits.get(edge.code) ?? false) || !edge.leftOut)
    }
    return [...hits].filter(([, counted]) => counted).map(([code]) => code).sort()
  }

  const mapped: Array<Mapped> = []
  const platforms: Array<readonly [string, Key]> = []
  const skipped: Array<readonly [string, Key]> = []
  const unmapped: Array<Key> = []
  for (const key of keys) {
    const candidates = lookupKeys(key)
    const alias = candidates.map((c) => ALIAS[c]).find((a) => a !== undefined)
    if (alias === undefined) {
      const code = candidates.map((c) => byName.get(c)).find((c) => c !== undefined)
      if (code === undefined) unmapped.push(key)
      else mapped.push({ key, basis: "named", codes: [code] })
    } else if (alias.basis === "named") {
      mapped.push({ key, basis: "named", codes: alias.names.map(codeOf) })
      if (alias.collector !== undefined) {
        const explicit = new Set(alias.names.map(codeOf))
        const others = members(alias.collector).filter((c) => !explicit.has(c))
        if (others.length > 0) mapped.push({ key, basis: "collector", codes: others })
      }
    } else if (alias.basis === "collector") {
      const codes = members(alias.collector)
      if (codes.length > 0) mapped.push({ key, basis: "collector", codes })
      else unmapped.push(key)
    } else if (alias.basis === "platform") {
      platforms.push([alias.platform, key])
    } else {
      skipped.push([alias.reason, key])
    }
  }
  return { mapped, platforms, skipped, unmapped }
}

/** Refuses any text shaped like an organisation id, an API key or a token. */
export const assertNoSecrets = (text: string): void => {
  const found = /\d{9,}|AIza[0-9A-Za-z_-]{10,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}|\b[0-9a-f]{32,}\b|\b[1-9]\d{3}\s?[A-Z]{2}\b/.exec(text)
  if (found !== null) throw new Error(`Refusing to write text shaped like an id, key or postcode (at offset ${found.index})`)
}
