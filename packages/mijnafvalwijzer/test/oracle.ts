/**
 * The live test's oracles, their pure parts, test-only and sharing nothing with the SDK (no parser, no type map, no
 * `ruleFor`); the requests are made in `live.test.ts`:
 *
 * - for `NotListed`: which spellings of a unit's letter and addition the site is asked under, and the verdict over
 *   its answers;
 * - for the calendar: every dated entry the page shows (`pageEntries`), and which bin each one is, read from its code
 *   and label with this file's own table (`verdictOf`), so that Kliko is held to the page's days *and* bins
 *   (`typesVerdict`), not to its days alone.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

/**
 * Every way the site's path can spell a unit's letter and addition: the SDK's
 * (`A`, `2`, `A-2`) and the others a resident might type (`A2`, `A 2`,
 * lower case). Written here, sharing nothing with the SDK.
 */
export const suffixForms = (houseLetter: string, addition: string): ReadonlyArray<string> => {
  const letter = houseLetter.trim()
  const extra = addition.trim()
  const both = letter !== "" && extra !== ""
  const forms = both
    ? [`${letter}-${extra}`, `${letter}${extra}`, `${letter} ${extra}`]
    : [`${letter}${extra}`]
  return Arr.dedupe(Arr.flatMap(forms, (form) => [form.toUpperCase(), form.toLowerCase()]))
}

/** The site's answer for one spelling, in fixed words: `page` (200), `unknown` (its redirect to `/error`) or `status N`. */
export type PathAnswer = "page" | "unknown" | `status ${number}`

/**
 * The verdict over the answers, the site's own spelling (the SDK's) first:
 * `page` when any spelling has a calendar page; `unknown` only when the own
 * spelling redirects to "unknown address" and every other one does too or
 * answers 404 (a path the site does not route); else the first other answer,
 * which fails the live test.
 */
export const siteVerdict = (answers: ReadonlyArray<PathAnswer>): string => {
  const [own, ...others] = answers
  return Arr.contains(answers, "page")
    ? "page"
    : own !== "unknown"
    ? own ?? "no spelling"
    : Option.getOrElse(Arr.findFirst(others, (a) => a !== "unknown" && a !== "status 404"), () => "unknown")
}

/** One dated entry on the page: its day, the page's code and the page's label (entities decoded, as written). */
export interface PageEntry {
  readonly date: string
  readonly code: string
  readonly label: string
}

const MONTH_NUMBER: Readonly<Record<string, string>> = {
  januari: "01", februari: "02", maart: "03", april: "04", mei: "05", juni: "06",
  juli: "07", augustus: "08", september: "09", oktober: "10", november: "11", december: "12"
}

/** The page's HTML entities in a label, decoded. */
export const unescape = (text: string): string =>
  text.replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").replace(/&quot;/g, "\"").replace(/&nbsp;/g, " ")

/** A label or code as this table compares it: entities decoded, runs of whitespace as one space, lower case. */
export const normalise = (text: string): string => unescape(text).replace(/\s+/g, " ").trim().toLowerCase()

/**
 * Every dated entry the page shows between `from` and `to`, read with plain regular expressions from each section
 * whose id is a name and a year: the year lists (`id="jaar-2027"`) and the month grid (`id="januari-2027"`) alike,
 * so an entry is read once per section it appears in and kept once. Nothing of the SDK's parser.
 */
export const pageEntries = (html: string, from: string, to: string): ReadonlyArray<PageEntry> => {
  const sections = html.split(/<div id="[a-z]+-(?=\d{4}")/).slice(1)
  const entries = Arr.flatMap(sections, (section) => {
    const year = section.slice(0, 4)
    const items = [...section.matchAll(/href="#waste-([^"]*)"[^>]*?title="([^"]*)"[\s\S]*?class="span-line-break">\s*[a-z]+\s+(\d{1,2})\s+([a-z]+)\s*</g)]
    return Arr.flatMap(items, ([, code = "", label = "", day = "", month = ""]): ReadonlyArray<PageEntry> => {
      const number = MONTH_NUMBER[month]
      return number === undefined ? [] : [{ date: `${year}-${number}-${day.padStart(2, "0")}`, code, label: unescape(label) }]
    })
  })
  const kept = Arr.filter(entries, (e) => e.date >= from && e.date <= to)
  return Arr.dedupeWith(kept, (a, b) => a.date === b.date && a.code === b.code && normalise(a.label) === normalise(b.label))
}

/** The bins Kliko names, by the key it gives them (`PickupType.key` in `@kliko/core`). */
export type Bin = "GREY" | "GREEN" | "PAPER" | "PACKAGES" | "TREE" | "BRANCHES" | "TEXTILE" | "MOBILE_DROP_OFF"

/**
 * What an entry is, read from its code and label: a bin; no collection at the address (`skip`); or one that Kliko
 * leaves as "check with your collector" on purpose (`check`, the pairs in {@link KNOWN_UNMAPPED} and a few that one
 * municipality's guide gives another meaning than the next one's).
 */
export type Verdict = { readonly bin: Bin } | "skip" | "check"

/**
 * Dated types seen live and left unmapped on purpose, each after reading the page's own waste guide
 * (checked 2026-12-12). Kliko shows them as "check with your collector", never as a bin. Anything new
 * fails the check until it is mapped from that text or added here with the reason.
 */
export const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  "kca|Klein chemisch afval", // Leudal, Maasgouw, Roerdalen: the guide lists what, not how; Oldambt: a depot
  "metaal|Metaal", // Horst aan de Maas: a bring point in some villages, a door-to-door round in others
  "metaal|Oud IJzer", // Maasgouw: the guide lists what, not how
  "blik|Oud ijzer", // Roerdalen: the guide lists what, not how
  "keukenafval|GFT buitengebied (afroep)", // Meierijstad: emptied only on request
  // Meierijstad, new in December 2026 (checked 2026-12-15): the page's waste guide has no entry for
  // "Spullen stroom" or "Tuinafval", and its "Luier- en incontinentiemateriaal" entry describes
  // bring-in containers only, so none says how the dated round works.
  "dhm|Spullen stroom",
  "luiers|Luier- en incontinentiemateriaal",
  "tuinafval|Tuinafval",
  "keukenafval|VET-goed", // Meppel: the guide lists what, not how
  "takken|Tuinafval", // Roerdalen: the guide lists what, not how
  "grofvuil|Grofvuil", // Zoeterwoude: brought, or collected after booking
  "takken|Takkenroute", // Midden-Groningen: on request, for a fee (Uitvoeringsbesluit, article 13)
  "tuinafval|Grof Tuinafval", // Zoeterwoude: collected only after registering
  "reinigencontainers|Bladafval", // Zoeterwoude: collected only after registering
  "papiercont|Papiercontainer", // Leudal: no guide entry
  "restgft|GFE", // no guide entry
  "gkbp|Oud ijzer", // Beesel: at the door once a year in some villages, after registering elsewhere, brought in October
  // Waalwijk, new in December 2026 (checked 2026-12-21 in the page's own waste guide, its "Medisch afval" entry): an extra
  // container granted only on written request with a doctor's statement, for households with much medical waste (home
  // dialysis, stoma care); incontinence material goes to a nappy container. No type matches, and most homes have no such
  // container, so it is never shown as a bin.
  "md|Medisch afval"
]

/** Any code, or any label. */
const ANY = "*"

/**
 * The entries this oracle reads exactly, `[code, label, verdict]`, both normalised; `*` stands for any code or any
 * label. Taken from the labels in the package's fixtures, README and VERIFICATION.md and judged by their words, never
 * from the SDK's table: where the two disagree, the live test shows which. A label not here is read by its words
 * ({@link byMeaning}), or not typed at all.
 */
const EXACT: ReadonlyArray<readonly [code: string, label: string, verdict: Verdict]> = [
  // No collection at the address (README, "Waste types"): a chemical-waste depot, a closed recycling centre, and days
  // to bring garden waste to a site or fetch compost there.
  ["kcalocatie", ANY, "skip"],
  ["milieustraat_gesloten", ANY, "skip"],
  ["tuinafval", "tuinafval / brengen", "skip"],
  ["tuinafval", "compostdag", "skip"],
  // Under `takken`: branches, or a truck that parks nearby (a drop-off point, a chemical-waste wagon).
  ["takken", "takken", { bin: "BRANCHES" }],
  ["takken", "snoeihout en takken", { bin: "BRANCHES" }],
  ["takken", "mobiel scheidingsstation", { bin: "MOBILE_DROP_OFF" }],
  ["takken", "kca wagen", { bin: "MOBILE_DROP_OFF" }],
  // Chemical waste handed in on the dated days at a market square or in the village (VERIFICATION.md), nothing at
  // the door.
  ["kga", "kca beesel", { bin: "MOBILE_DROP_OFF" }],
  ["kca", "kca offenbeek", { bin: "MOBILE_DROP_OFF" }],
  ["kca", "kca / dorp", { bin: "MOBILE_DROP_OFF" }],
  // The "environment farmer": a truck that parks in the street to take in sorted waste (Westerkwartier), brought.
  ["milieubus", "milieuboer", { bin: "MOBILE_DROP_OFF" }],
  // A kitchen-waste bin of its own, and returnable goods put out on the day: kinds Kliko names by the collector's
  // word, not a bin it has a word for.
  ["keukenafval", "keukenafval", "check"],
  ["dhm", "retourstoffen", "check"],
  // Left as "check with your collector" on purpose: the guide does not say how the dated round works.
  ...Arr.map(KNOWN_UNMAPPED, (pair): readonly [string, string, Verdict] => {
    const [code = "", label = ""] = pair.split("|")
    return [normalise(code), normalise(label), "check"]
  })
]

/** Words that make a label something else than the bin it names: on request, brought, none, ended, bulky, chemical. */
const NOT_A_ROUND = /\b(afroep|aanvraag|aanmeld\w*|brengen|breng\w*|geen|vervalt|vervallen|gesloten|milieustraat|depot|grof\w*|chemisch\w*|kca|kga)\b/

/** Every word of `words` is one of `allowed` (with its hyphenated form), and every word of `needed` is there. */
const onlyOf = (words: string, allowed: ReadonlyArray<string>, needed: ReadonlyArray<string> = []): boolean => {
  const tokens = words.split(" ").map((t) => t.replace(/-$/, ""))
  return Arr.every(tokens, (t) => Arr.contains(allowed, t)) && Arr.every(needed, (n) => Arr.contains(tokens, n))
}

const GFT_WORDS = ["groente", "fruit", "tuinafval", "en", "&", "etensresten"]
const PMD_WORDS = [
  "plastic", "pmd", "zak", "metaal", "metalen", "blik", "en", "&", "drankkarton", "drankkartons", "drankenkartons",
  "drankpakken", "drinkpakken", "verpakking", "verpakkingen", "verpakkingsmateriaal", "verpakkingsafval"
]

/**
 * A label read by its words, whatever its code, only when it has no other word: residual waste; vegetable, fruit and
 * garden waste with or without food waste ("etensresten", the E of GFT-E); paper with or without cardboard; plastic
 * packaging, alone or with metal packaging and drink cartons (PMD); Christmas trees; textiles. A label with any other
 * word ("Restafval en luiers", "Plastic op afroep", "Geen inzameling groente, fruit en tuinafval") is not read.
 */
const byMeaning = (label: string): Verdict | undefined => {
  const words = label.replace(/[(),+/]/g, " ").replace(/\s+/g, " ").trim()
  if (NOT_A_ROUND.test(words)) return undefined
  if (words === "restafval") return { bin: "GREY" }
  if (/^gft(-e| en etensresten|-afval)?$/.test(words) || onlyOf(words, GFT_WORDS, ["groente", "fruit", "tuinafval"])) {
    return { bin: "GREEN" }
  }
  if (/^(oud )?papier( (en|&) karton)?$/.test(words)) return { bin: "PAPER" }
  if (/^pmd( zak)?$/.test(words) || (/^plastic\b/.test(words) && onlyOf(words, PMD_WORDS))) return { bin: "PACKAGES" }
  if (/^kerstbo(om|men)$/.test(words)) return { bin: "TREE" }
  if (words === "textiel") return { bin: "TEXTILE" }
  return undefined
}

/** The verdict for an entry, or `undefined` when this oracle cannot read it (then it is not typed). */
export const verdictOf = (code: string, label: string): Verdict | undefined => {
  const c = normalise(code)
  const l = normalise(label)
  const find = (wantCode: string, wantLabel: string) =>
    Option.map(Arr.findFirst(EXACT, ([tc, tl]) => tc === wantCode && tl === wantLabel), ([, , v]) => v)
  return Option.getOrElse(
    Option.orElse(Option.orElse(find(c, l), () => find(c, ANY)), () => find(ANY, l)),
    () => byMeaning(l)
  )
}

/** The days the page shows a collection on (every entry but those that are no collection at the address). */
export const pageDays = (entries: ReadonlyArray<PageEntry>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.sort(Arr.map(Arr.filter(entries, (e) => verdictOf(e.code, e.label) !== "skip"), (e) => e.date), Order.String))

/** The page's entries this table does not know, as `code|label` (the collector's words, never an address). */
export const notInTable = (entries: ReadonlyArray<PageEntry>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.map(Arr.filter(entries, (e) => verdictOf(e.code, e.label) === undefined), (e) => `${e.code}|${e.label.trim()}`))

/**
 * The bins Kliko may rightly show for a label this oracle leaves as "check with your collector": a municipality's own
 * rule may make it a drop-off (Zoeterwoude's chemical waste, handed in on set Wednesdays, VERIFICATION.md). Every
 * other "check" label is shown by Kliko under the collector's word, never as a bin.
 */
const MAY_SHOW: Readonly<Record<string, ReadonlyArray<Bin>>> = {
  "kca|klein chemisch afval": ["MOBILE_DROP_OFF"]
}

/**
 * Whether Kliko shows each day under the bins the page names: `same`, or `differs:N missing, M extra`.
 *
 * `shown` is Kliko's `date|key` for every pickup it gives a bin (its "check with your collector" and collector-named
 * kinds left out). Every `date|bin` the page names must be among them. A Kliko day under a bin the page does not
 * name there is extra, unless an entry on that day that this oracle leaves untyped accounts for it, one bin each: a
 * "check" entry only for a bin in {@link MAY_SHOW}, an entry not in the table for any bin (reported as `notInTable`).
 */
export const typesVerdict = (entries: ReadonlyArray<PageEntry>, shown: ReadonlyArray<string>): string => {
  const typed = Arr.dedupe(Arr.flatMap(entries, (e) => {
    const v = verdictOf(e.code, e.label)
    return typeof v === "object" ? [`${e.date}|${v.bin}`] : []
  }))
  // The untyped entries on a day, each as the bins it may account for (`undefined`: any), the narrowest first.
  const slotsOn = (date: string): ReadonlyArray<ReadonlyArray<string> | undefined> => {
    const untyped = Arr.dedupeWith(
      Arr.filter(entries, (e) => e.date === date && typeof verdictOf(e.code, e.label) !== "object" && verdictOf(e.code, e.label) !== "skip"),
      (a: PageEntry, b: PageEntry) => a.code === b.code && normalise(a.label) === normalise(b.label)
    )
    const slots = Arr.map(untyped, (e) => verdictOf(e.code, e.label) === "check" ? MAY_SHOW[`${normalise(e.code)}|${normalise(e.label)}`] ?? [] : undefined)
    return [...Arr.filter(slots, (s) => s !== undefined), ...Arr.filter(slots, (s) => s === undefined)]
  }
  const kept = Arr.dedupe(shown)
  const missing = Arr.difference(typed, kept).length
  const unexplained = Arr.difference(kept, typed)
  const byDay = Arr.groupBy(unexplained, (s) => s.slice(0, 10))
  const extra = Arr.reduce(Object.entries(byDay), 0, (n, [date, bins]) => {
    const start: ReadonlyArray<string> = Arr.map(bins, (b) => b.slice(11))
    const left = Arr.reduce(slotsOn(date), start, (rest, slot) => {
      const i = rest.findIndex((bin) => slot === undefined || Arr.contains(slot, bin))
      return i < 0 ? rest : [...rest.slice(0, i), ...rest.slice(i + 1)]
    })
    return n + left.length
  })
  return missing === 0 && extra === 0 ? "same" : `differs:${missing} missing, ${extra} extra`
}
