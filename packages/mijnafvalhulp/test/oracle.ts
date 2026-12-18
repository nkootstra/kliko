/**
 * The live test's own readings of Afvalhulp's calendar page, sharing nothing
 * with the SDK: which unit the page's heading names, and the days its
 * Livewire snapshot lists. With them a home whose days differ says where they
 * differ: between the page and the calendar file of one session (Afvalhulp
 * disagreeing with itself), or between Kliko and the page (Kliko, or another
 * unit). Every result is a class or a count, never page text.
 */
import * as Arr from "effect/Array"
import * as Order from "effect/Order"

const ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&quot;": "\"", "&#039;": "'", "&#39;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " }

const decode = (text: string): string => text.replace(/&(?:amp|quot|#0?39|lt|gt|nbsp);/g, (e) => ENTITIES[e] ?? e)

/** The unit asked for: postcode, number, and letter and addition together in capitals (`A2`, or empty). */
export interface Unit {
  readonly postCode: string
  readonly houseNumber: string
  readonly suffix: string
}

/**
 * Which unit the page's heading names, against the one asked for: `same`, `bare` (the number
 * without the letter or addition asked for), `other` (another suffix, number or postcode), or
 * `none` (no heading).
 */
export const headingUnit = (html: string, unit: Unit): "same" | "bare" | "other" | "none" => {
  const heading = /betrekking op het adres\s*<b>([^<]*)<\/b>/.exec(html)
  if (heading === null) return "none"
  const [, raw = ""] = heading
  const text = decode(raw).replace(/\s+/g, " ").trim()
  // `Teststraat 1-A, 0000ZZ, Testdorp`: the number and suffix are the last word before the postcode.
  const parts = text.split(", ")
  if (parts.length < 3 || parts[1] !== unit.postCode) return "other"
  const numbered = /\s(\d+)(?:-([A-Za-z0-9 -]+))?$/.exec(parts[0] ?? "")
  if (numbered === null) return "other"
  const [, number = "", suffix = ""] = numbered
  if (number !== unit.houseNumber) return "other"
  const written = suffix.replace(/[- ]/g, "").toUpperCase()
  return written === unit.suffix ? "same" : written === "" ? "bare" : "other"
}

/**
 * `product|day` for every day the page's calendar snapshot lists, each once, in order: every
 * product name belongs to the day key written last before it. Read only from the snapshot of the
 * `user.pickup-schedule` component; none when the page has no such snapshot, or more than one.
 */
export const pageDays = (html: string): ReadonlyArray<string> | undefined => {
  const snapshots = Arr.map(Arr.fromIterable(html.matchAll(/\bwire:snapshot="([^"]*)"/g)), (m) => decode(m[1] ?? ""))
  const calendars = Arr.filter(snapshots, (s) => s.includes("\"name\":\"user.pickup-schedule\""))
  const [only] = calendars
  if (only === undefined || calendars.length !== 1) return undefined
  const tokens = Arr.fromIterable(only.matchAll(/"(\d{4}-\d{2}-\d{2})":|"product":"((?:[^"\\]|\\.)*)"/g))
  const pairs = Arr.reduce(tokens, { day: "", out: [] as ReadonlyArray<string> }, (state, m) => {
    const [, day, product] = m
    if (day !== undefined) return { ...state, day }
    return product === undefined || state.day === "" ? state : { ...state, out: [...state.out, `${product}|${state.day}`] }
  }).out
  return Arr.dedupe(Arr.sort(pairs, Order.String))
}

/** Of the days missing from one list, how many are in the other one day earlier or later under the same name. */
export const shiftedByADay = (missing: ReadonlyArray<string>, extra: ReadonlyArray<string>): number =>
  Arr.filter(missing, (entry) => {
    const [name = "", day = ""] = entry.split("|")
    const at = Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))
    const near = [at - 86_400_000, at + 86_400_000].map((t) => `${name}|${new Date(t).toISOString().slice(0, 10)}`)
    return near.some((n) => extra.includes(n))
  }).length

/** Whether two lists of `product|day` hold the same entries. */
export const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  Arr.difference(a, b).length === 0 && Arr.difference(b, a).length === 0

/**
 * Where a home's days differ, as classes and counts: whether the page and its file agree (one
 * session), whether Kliko and the page agree (two sessions), and how many missing days are a day
 * off. Never a day or a name.
 */
export const whereItDiffers = (lists: {
  readonly shown: ReadonlyArray<string>
  readonly filed: ReadonlyArray<string>
  readonly paged: ReadonlyArray<string> | undefined
}): string => {
  const { filed, paged, shown } = lists
  const pageVsFile = paged === undefined ? "unread" : same(paged, filed) ? "yes" : "no"
  const klikoVsPage = paged === undefined ? "unread" : same(shown, paged) ? "yes" : "no"
  const missing = Arr.difference(filed, shown)
  const extra = Arr.difference(shown, filed)
  return `page=file ${pageVsFile}; kliko=page ${klikoVsPage}; a day off ${shiftedByADay(missing, extra)} of ${missing.length}`
}
