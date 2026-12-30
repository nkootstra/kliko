/**
 * The live oracle's own reading of what each Opzet stream is, test-only and sharing nothing with the SDK (no icon
 * table, no deployment `icons` or `titles`, no parser): a stream's title and icon, as the deployment publishes them in
 * `/afvalstromen`, read by their words, and the few streams whose words do not say it, decided per deployment from
 * the deployment's own text as recorded in VERIFICATION.md. `typesVerdict` then holds Kliko to the bins on each day.
 *
 * The title is what residents read, so it decides; an icon that names another bin is reported (`contradiction`).
 * A title that is not a regular round by its words (on request, brought, none, ended, bulky, chemical) is never read
 * from its icon instead: it is "check with your collector", allowing no bin, unless its deployment's own decision
 * (`OWN`) says what it is.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"

/** The bins Kliko names, by the key it gives them (`PickupType.key` in `@kliko/core`). */
export type Bin = "GREY" | "GREEN" | "PAPER" | "PACKAGES" | "GREY_PACKAGES" | "TREE" | "BRANCHES" | "TEXTILE" | "MOBILE_DROP_OFF"

/** A bin; no collection (`skip`); or "check with your collector" (`check`), allowing only the bins in `mayShow`. */
export type Verdict = { readonly bin: Bin } | "skip" | { readonly check: ReadonlyArray<Bin> }

/** A stream as `/afvalstromen` lists it. */
export interface Stream {
  readonly id: number
  readonly title?: string | null | undefined
  readonly icon?: string | null | undefined
}

/** Lower case, entities decoded, runs of whitespace as one space. */
export const normalise = (text: string): string =>
  text.replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().toLowerCase()

const bin = (b: Bin): Verdict => ({ bin: b })
const check = (...mayShow: ReadonlyArray<Bin>): Verdict => ({ check: mayShow })

/** How a deployment rule picks a stream: its whole title, the start of it, or a part of it; and its icon, if given. */
interface Own {
  readonly deployment: string
  readonly title: { readonly equals: string } | { readonly startsWith: string } | { readonly includes: string }
  readonly icon?: string
  readonly verdict: Verdict
}

/**
 * Streams whose words do not say what they are, each bound to its deployment and decided from that deployment's own
 * text (VERIFICATION.md, "Every deployment, reverified 12 December 2026", and the notes after it). The first match
 * wins, so a narrower rule comes first.
 */
const OWN: ReadonlyArray<Own> = [
  // Under the underground-container icon: its text covers both the container and a resident's own bin put out.
  { deployment: "alphenaandenrijn", title: { equals: "restafval" }, icon: "container-ondergronds-rest", verdict: check() },
  // The same icon, dated only for homes with a minicontainer put out on the day.
  { deployment: "sliedrecht", title: { equals: "restafval" }, icon: "container-ondergronds-rest", verdict: bin("GREY") },
  // Sliedrecht's titles are slogans; each names one bin.
  { deployment: "sliedrecht", title: { equals: "gft daar kun je wat mee!" }, verdict: bin("GREEN") },
  { deployment: "sliedrecht", title: { equals: "langer plezier van karton en papier!" }, verdict: bin("PAPER") },
  // A container that stands from Friday morning to Saturday afternoon: residents bring paper to it.
  { deployment: "cranendonck", title: { includes: "(container)" }, verdict: bin("MOBILE_DROP_OFF") },
  // "Container" alone may be the home's bin or a communal one, and no recorded text says which here. Dated per
  // address like a bin, so Kliko may rightly show it as residual waste, but this oracle does not claim it: a
  // drop-off or another bin there is red, and the stream's own text should settle it.
  { deployment: "cranendonck", title: { equals: "container restafval" }, verdict: check("GREY") },
  // Paper collected at the door in the resident's area, by a club, from the stated time.
  { deployment: "cranendonck", title: { startsWith: "papier door " }, verdict: bin("PAPER") },
  // Paper put out at the street by club, or brought to a club's container on the listed days.
  { deployment: "offalkalinder", title: { startsWith: "oud papier huis aan huis" }, verdict: bin("PAPER") },
  { deployment: "offalkalinder", title: { startsWith: "oud papier brengcontainer" }, verdict: bin("MOBILE_DROP_OFF") },
  { deployment: "offalkalinder", title: { equals: "grijze container / sortibak" }, verdict: bin("GREY") },
  { deployment: "offalkalinder", title: { equals: "groene container / biobak" }, verdict: bin("GREEN") },
  // Chemical waste to the milieupark or the chemokar; Christmas trees brought to collection points.
  { deployment: "peelenmaas", title: { equals: "kca" }, verdict: bin("MOBILE_DROP_OFF") },
  { deployment: "peelenmaas", title: { equals: "kerstbomen zelf wegbrengen" }, verdict: bin("MOBILE_DROP_OFF") },
  // Clubs may collect it; the text does not say at the door.
  { deployment: "peelenmaas", title: { equals: "oud ijzer" }, verdict: check() },
  { deployment: "waalre", title: { equals: "klein chemisch afval (kca)" }, verdict: bin("MOBILE_DROP_OFF") },
  // A vehicle residents bring small bulky waste to; the old citybin put out once to be taken away (Kliko: its name).
  { deployment: "prezero", title: { equals: "de milieubak" }, verdict: bin("MOBILE_DROP_OFF") },
  { deployment: "prezero", title: { equals: "inleveren citybin" }, verdict: check() },
  // The packaging round, named per municipality.
  { deployment: "prezero", title: { startsWith: "plastic, blik & drinkpakken" }, verdict: bin("PACKAGES") },
  // One bin at the door with two compartments (Kliko: its name).
  { deployment: "spaarnelanden", title: { includes: "(duobak)" }, verdict: check() },
  // Residual waste with PMD in it, one bin; outside the towns, a two-compartment bin (Kliko: its name).
  { deployment: "zrd", title: { equals: "pmd+" }, verdict: bin("GREY_PACKAGES") },
  { deployment: "zrd", title: { startsWith: "buitengebied " }, verdict: check() },
  { deployment: "gad", title: { equals: "rest+pmd: samen in een kliko" }, verdict: bin("GREY_PACKAGES") },
  { deployment: "gad", title: { equals: "gfe+t (etensresten + klein tuinafval)" }, verdict: bin("GREEN") },
  // DAR's plastic packaging round, with metal and drink cartons.
  { deployment: "dar", title: { equals: "plastic+" }, verdict: bin("PACKAGES") }
]

/** Titles that mean the same wherever they are published. */
const ANYWHERE: Readonly<Record<string, Verdict>> = {
  "repair café": "skip",
  "repair cafe": "skip",
  "mobiele milieustraat": bin("MOBILE_DROP_OFF"),
  "mobiele milieu straat": bin("MOBILE_DROP_OFF"),
  "recyclewagen": bin("MOBILE_DROP_OFF"),
  "grip-wagen": bin("MOBILE_DROP_OFF"),
  "grondstoffen inleverpunt (grip)": bin("MOBILE_DROP_OFF"),
  "grof tuinafval": bin("BRANCHES")
}

/** Words that make a label something else than a regular round: on request, brought, none, ended, bulky, chemical. */
const NOT_A_ROUND =
  /\b(afroep|aanvraag|aanmeld\w*|brengen|breng\w*|wegbrengen|inlever\w*|geen|vervalt|vervallen|gesloten|milieustraat|milieupark|depot|grof\w*|chemisch\w*|kca|kga|repair\w*)\b/

/**
 * Words that say nothing of the bin: how or when it is collected, and what it is in. Not "container" alone: a
 * "Papier container" may be a communal one residents bring paper to, so such a title is not read (`streamsNotTyped`);
 * a wheeled bin ("rolcontainer", "minicontainer", "kliko") is the home's own.
 */
const NEUTRAL = ["en", "&", "inzameling", "rolcontainer", "minicontainer", "kliko", "zak", "zakken", "afval", "avond", "overdag", "dag"]

const WORDS: ReadonlyArray<readonly [Bin, ReadonlyArray<string>, ReadonlyArray<string>]> = [
  // [bin, words that name it, words that may go with it]
  ["GREY", ["restafval", "rest"], []],
  ["GREEN", ["gft", "gfte", "gfe", "groente", "fruit", "tuinafval", "etensresten", "gft-afval", "bio-afval", "appel", "blad", "bladeren"], ["e", "t"]],
  ["PAPER", ["papier", "karton", "papier-en-karton"], ["oud", "doos", "papieren"]],
  ["PACKAGES", ["plastic", "pmd", "blik", "metaal", "metalen", "drinkpakken", "drinkpak", "drankkartons", "drankenkartons", "drankpakken", "drankpak", "drankkarton", "verpakkingen", "pet", "petfles", "melkpak", "drank", "pak"], ["verpakking"]],
  ["TREE", ["kerstbomen", "kerstboom", "kerstbomeninzameling"], ["zonder", "kruis"]],
  ["TEXTILE", ["textiel"], []],
  ["BRANCHES", ["snoeiafval", "takken", "snoeihout", "tak"], []]
]

/** A label read by its words: one bin when every word names it or goes with it, else nothing. */
const byWords = (tokens: ReadonlyArray<string>): Bin | undefined => {
  const found = Arr.filter(WORDS, ([, names, extra]) =>
    Arr.some(tokens, (t) => Arr.contains(names, t)) &&
    Arr.every(tokens, (t) => Arr.contains(names, t) || Arr.contains(extra, t) || Arr.contains(NEUTRAL, t)))
  return found.length === 1 ? found[0]?.[0] : undefined
}

const tokensOf = (text: string): ReadonlyArray<string> =>
  Arr.map(Arr.filter(text.replace(/[(),.:;!/+]/g, " ").split(" "), (t) => t !== ""), (t) => t.replace(/-$/, ""))

/**
 * A title by its words; `notARound` when a word says it is not a regular round, `communal` when it names a lone
 * container that may be a communal one (in both cases the icon is not asked instead).
 */
export const readTitle = (title: string): Verdict | "notARound" | "communal" | undefined => {
  const t = normalise(title)
  const anywhere = ANYWHERE[t]
  if (anywhere !== undefined) return anywhere
  if (NOT_A_ROUND.test(t)) return /\brepair/.test(t) ? "skip" : "notARound"
  if (Arr.contains(tokensOf(t), "container")) return "communal"
  // A sign after the whole label ("Plastic+", "PMD+") says it is more than its words.
  if (/\+$/.test(t)) return undefined
  return Option.getOrUndefined(Option.map(Option.fromUndefinedOr(byWords(tokensOf(t))), bin))
}

/** Brand, colour and shape words in an icon's name: they say nothing of the bin. */
const ICON_NOISE = [
  "gad", "gpem", "saver", "suez", "geertruidenberg", "kliko", "zak", "zakken", "container", "afvalcontainer", "mini", "line",
  "logo", "hero", "tekst", "grijs", "groen", "blauw", "geel", "oranje", "avond", "dag", "en"
]

/** An icon's name by its words, the same way; a truck or a repair shop by name. */
export const readIcon = (icon: string): Verdict | undefined => {
  const i = normalise(icon)
  if (/repair/.test(i)) return "skip"
  const tokens = Arr.filter(i.split(/[-_ ]+/), (t) => t !== "" && !Arr.contains(ICON_NOISE, t))
  if (Arr.contains(tokens, "recyclewagen") || (Arr.contains(tokens, "mobiele") && Arr.contains(tokens, "milieustraat"))) return bin("MOBILE_DROP_OFF")
  if (Arr.some(tokens, (t) => NOT_A_ROUND.test(t))) return undefined
  return Option.getOrUndefined(Option.map(Option.fromUndefinedOr(byWords(tokens)), bin))
}

const ownRule = (deployment: string, title: string, icon: string): Verdict | undefined =>
  Option.getOrUndefined(Option.map(
    Arr.findFirst(OWN, (r) =>
      r.deployment === deployment &&
      (r.icon === undefined || r.icon === icon) &&
      ("equals" in r.title ? title === r.title.equals : "startsWith" in r.title ? title.startsWith(r.title.startsWith) : title.includes(r.title.includes))),
    (r) => r.verdict
  ))

/** What a stream is, or `undefined` when its words do not say; and whether its icon names another bin than its title. */
export const verdictOf = (deployment: string, stream: Stream): { readonly verdict: Verdict | undefined; readonly contradiction: boolean } => {
  const title = normalise(stream.title ?? "")
  const icon = normalise(stream.icon ?? "")
  const own = ownRule(deployment, title, icon)
  if (own !== undefined) return { verdict: own, contradiction: false }
  const byTitle = readTitle(title)
  const byIcon = readIcon(icon)
  if (byTitle === "notARound") return { verdict: check(), contradiction: false }
  if (byTitle === "communal") return { verdict: undefined, contradiction: false }
  if (byTitle === undefined) return { verdict: byIcon, contradiction: false }
  const contradiction = typeof byTitle === "object" && "bin" in byTitle && typeof byIcon === "object" && "bin" in byIcon && byTitle.bin !== byIcon.bin
  return { verdict: byTitle, contradiction }
}

/** One published day: the day and the stream it is for (`undefined` when the stream list lacks it). */
export interface Published {
  readonly date: string
  readonly stream: Stream | undefined
}

const verdictAt = (deployment: string, p: Published): Verdict | undefined =>
  p.stream === undefined ? undefined : verdictOf(deployment, p.stream).verdict

/** The published days that are a collection (every day but those of a stream that is none), sorted, each once. */
export const collectionDays = (deployment: string, published: ReadonlyArray<Published>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.sort(Arr.map(Arr.filter(published, (p) => verdictAt(deployment, p) !== "skip"), (p) => p.date), (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0))

const nameOf = (p: Published): string => p.stream === undefined ? "a stream not in the list" : (p.stream.title ?? "").trim() || normalise(p.stream.icon ?? "")

/** The dated streams this oracle cannot read, by their title (the collector's words, never an address). */
export const notTyped = (deployment: string, published: ReadonlyArray<Published>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.map(Arr.filter(published, (p) => verdictAt(deployment, p) === undefined), (p) => `${deployment}:${nameOf(p)}`))

/** The dated streams whose icon names another bin than their title (the title decides). */
export const contradictions = (deployment: string, published: ReadonlyArray<Published>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.flatMap(published, (p) =>
    p.stream !== undefined && verdictOf(deployment, p.stream).contradiction ? [`${deployment}:${nameOf(p)} | ${normalise(p.stream.icon ?? "")}`] : []))

/**
 * Whether Kliko shows each day under the bins the deployment publishes: `same`, or `differs:N missing, M extra`.
 *
 * `shown` is Kliko's `date|key` for every pickup it gives a bin (its "check with your collector" and collector-named
 * kinds left out). Every `date|bin` this oracle reads must be among them. A Kliko bin on a day where it reads none is
 * extra, unless a stream on that day it leaves untyped accounts for it, one bin each: a `check` stream only for a bin
 * it allows (bound to the deployment), a stream it cannot read for any bin (counted in `notTyped`).
 */
export const typesVerdict = (deployment: string, published: ReadonlyArray<Published>, shown: ReadonlyArray<string>): string => {
  const typed = Arr.dedupe(Arr.flatMap(published, (p) => {
    const v = verdictAt(deployment, p)
    return typeof v === "object" && "bin" in v ? [`${p.date}|${v.bin}`] : []
  }))
  const slotsOn = (date: string): ReadonlyArray<ReadonlyArray<string> | undefined> => {
    const untyped = Arr.dedupeWith(
      Arr.filter(published, (p) => {
        const v = verdictAt(deployment, p)
        return p.date === date && (v === undefined || (typeof v === "object" && "check" in v))
      }),
      (a: Published, b: Published) => a.stream?.id === b.stream?.id
    )
    const slots = Arr.map(untyped, (p): ReadonlyArray<string> | undefined => {
      const v = verdictAt(deployment, p)
      return typeof v === "object" && "check" in v ? v.check : undefined
    })
    return [...Arr.filter(slots, (s) => s !== undefined), ...Arr.filter(slots, (s) => s === undefined)]
  }
  const kept = Arr.dedupe(shown)
  const missing = Arr.difference(typed, kept).length
  const byDay = Arr.groupBy(Arr.difference(kept, typed), (s) => s.slice(0, 10))
  const extra = Arr.reduce(Object.entries(byDay), 0, (n, [date, bins]) => {
    const start: ReadonlyArray<string> = Arr.map(bins, (b) => b.slice(11))
    const left = Arr.reduce(slotsOn(date), start, (rest, slot) => {
      const i = rest.findIndex((b) => slot === undefined || Arr.contains(slot, b))
      return i < 0 ? rest : [...rest.slice(0, i), ...rest.slice(i + 1)]
    })
    return n + left.length
  })
  return missing === 0 && extra === 0 ? "same" : `differs:${missing} missing, ${extra} extra`
}
