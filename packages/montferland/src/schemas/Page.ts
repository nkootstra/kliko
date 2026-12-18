/**
 * The afvalwijzer's HTML pages, read strictly: only what the SDK needs, and
 * `None` whenever a page is not the shape the SDK knows, so a changed site is
 * an upstream error, never "not found" or "no pickups".
 *
 * The site is ASP.NET WebForms. Every form carries its state in hidden fields
 * (`__VIEWSTATE`, `__VIEWSTATEGENERATOR`, `__EVENTVALIDATION`), which are
 * posted back as they came, never kept past the session. The year tabs on the
 * calendar page are postbacks named by their label (`2027`); their control
 * ids (`ctl00$content$bt2024`) do not match the year and are only read, never
 * assumed. The page names the address in the session in its "Uw adres"
 * block: `<p>Teststraat 12 A 3 </br>0000 ZZ Testdorp</p>`.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"

/** What the sign-in form answers an address it does not know, in a 200 with the form again. */
export const REFUSAL = "Postcode of huisnummer incorrect !"

/** The three fields of the form state; a page without all three is not a form the SDK knows. */
export const STATE_FIELDS = ["__VIEWSTATE", "__VIEWSTATEGENERATOR", "__EVENTVALIDATION"] as const

/** The form's field names for an address. */
export const FIELDS = {
  postCode: "ctl00$content$adr_postcode",
  houseNumber: "ctl00$content$adr_huisnr",
  suffix: "ctl00$content$adr_toevoeging",
  submit: "ctl00$content$BtnLogin"
} as const

export const SUBMIT_LABEL = "Verder"

const unescape = (text: string): string =>
  text
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")

/** The page's hidden fields, unescaped, when the three of the form state are there. */
export const formState = (page: string): Option.Option<Readonly<Record<string, string>>> => {
  const fields = Object.fromEntries(
    Arr.map(Arr.fromIterable(page.matchAll(/<input type="hidden" name="([^"]+)" id="[^"]*" value="([^"]*)"/g)), ([, name = "", value = ""]) => [
      name,
      unescape(value)
    ])
  )
  return Arr.every(STATE_FIELDS, (name) => typeof fields[name] === "string" && fields[name] !== "")
    ? Option.some(fields)
    : Option.none()
}

/** Whether a page is the sign-in form refusing the address, in the site's own words. */
export const isRefusal = (page: string): boolean => formState(page).pipe(Option.isSome) && page.includes(REFUSAL)

/** A year tab on the calendar page: its label and the postback that selects it. */
export interface YearTab {
  readonly year: number
  readonly target: string
}

/** The calendar page's year tabs, by label. `None` when the page has none, or one label twice. */
export const yearTabs = (page: string): Option.Option<ReadonlyArray<YearTab>> => {
  const tabs = Arr.map(
    Arr.fromIterable(page.matchAll(/__doPostBack\(&#39;(ctl00\$content\$bt\d+)&#39;,&#39;&#39;\)">(\d{4})</g)),
    ([, target = "", year = ""]): YearTab => ({ year: Number(year), target })
  )
  return Arr.isReadonlyArrayNonEmpty(tabs) && Arr.dedupe(Arr.map(tabs, (t) => t.year)).length === tabs.length
    ? Option.some(tabs)
    : Option.none()
}

/** The address a page names, as two lines: the street with number and suffix, then the postcode and town. */
export interface Named {
  readonly line: string
  readonly place: string
}

/** The "Uw adres" block of a page in a signed-in session. */
export const namedAddress = (page: string): Option.Option<Named> =>
  Option.flatMap(Option.fromNullishOr(/Uw adres:[\s\S]{0,400}?<p>([^<]*)<\/br>([^<]*)<\/p>/.exec(page)), ([, line, place]) =>
    line === undefined || place === undefined
      ? Option.none()
      : Option.some({ line: unescape(line).replace(/\s+/g, " ").trim(), place: unescape(place).replace(/\s+/g, " ").trim() }))

/** A unit as the SDK asks for it. */
export interface Unit {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The street and town of a named address, when it names exactly the unit:
 * the same number, its letter and addition together (spaces between them
 * dropped, case ignored), nothing dropped or added, and the same postcode.
 * The page writes `12 A 3` and the printable calendar `12A 3`; both are the
 * unit `12`, letter `A`, addition `3`. The number may also appear in the
 * street's name or the addition (`Laan 1945 12`, `Teststraat 5 5`,
 * `Teststraat 12 A 12`), so every place the number stands on its own is
 * tried, and the first split whose suffix is the unit's counts.
 */
export const matches = (named: Named, unit: Unit): Option.Option<{ readonly street: string; readonly town: string }> => {
  const place = /^(\d{4}) ?([A-Z]{2})(?: (.+))?$/.exec(named.place)
  if (place === null) return Option.none()
  const [, digits, letters, town] = place
  if (digits === undefined || letters === undefined || `${digits}${letters}` !== unit.postCode) return Option.none()
  const wanted = `${unit.houseLetter}${unit.addition}`.toUpperCase()
  const splits = Arr.fromIterable(named.line.matchAll(new RegExp(`(?<=\\S) ${escapeRegExp(unit.houseNumber)}(?![0-9])`, "g")))
  return Arr.findFirst(splits, (m) => {
    const at = m.index ?? -1
    return at > 0 && named.line.slice(at + 1 + unit.houseNumber.length).replace(/\s+/g, "").toUpperCase() === wanted
  }).pipe(Option.map((m) => ({ street: named.line.slice(0, m.index ?? 0).trim(), town: (town ?? "").trim() })))
}
