/**
 * The live test's oracle for an organisation whose residents get no calendar per address, only one printed calendar
 * for the whole municipality: each ISO week's stream, the holidays that move a collection, and the weeks with an
 * extra collection, all on the home's fixed weekday ("vaste inzameldag"). The owner's decision of 17 December 2026,
 * for Nijkerk (see VERIFICATION.md, "Gemeente Nijkerk").
 *
 * Its limit: the printed calendar names no address, so the home's weekday comes from Kliko's own days (the data API).
 * The oracle checks that a home has one weekday and that every week's stream falls on it; it cannot check that the
 * weekday is the right one.
 *
 * Everything here is transcribed by hand and shares no code with the SDK. Counts and fixed words only: never a day
 * list that could be tied to an address.
 */
import * as Arr from "effect/Array"

/** A stream as the printed calendar's legend names it. */
export type Stream =
  | "Inzameling restafval"
  | "Inzameling gft-afval"
  | "Inzameling pmd-afval"
  | "Ophaaldag kerstbomen"
  | "Standplaatsen klein chemisch afval"

export interface WeekPattern {
  /** The year the printed calendar covers; only that year's days are compared. */
  readonly year: number
  /** Each ISO week of that year (1 to 52 or 53) and the stream collected in it. */
  readonly weeks: Readonly<Record<number, Stream>>
  /** Weeks with a second collection on the same day, and its stream. */
  readonly extra: ReadonlyArray<{
    readonly weeks: ReadonlyArray<number>
    readonly stream: Stream
    /** The last day it runs, when it ends inside a week. */
    readonly through?: string
  }>
  /**
   * Homes with no days at all that the owner accepts, answered "unavailable" (never "no pickups"), per live-test
   * stratum: at most `atMost` in `of` sampled homes, rounded up. Every other stratum accepts none.
   */
  readonly emptyAccepted: ReadonlyArray<{ readonly stratum: string; readonly atMost: number; readonly of: number }>
  /** Streams on fixed days for every home, whatever its weekday. */
  readonly fixed: ReadonlyArray<{ readonly days: ReadonlyArray<string>; readonly stream: Stream }>
  /** Holidays with no collection, and the day (a Saturday) the collection moves to. */
  readonly holidays: ReadonlyArray<{ readonly holiday: string; readonly replacement: string }>
  /**
   * Holidays in the year's first days that belong to the previous year's last ISO week: the year's calendar shows the
   * move but not the stream, which is read from the previous year's calendar.
   */
  readonly carried: ReadonlyArray<{ readonly holiday: string; readonly stream: Stream }>
  /** Each stream as Kliko names it: the oracle's own table. */
  readonly labels: Readonly<Record<Stream, string>>
}

/**
 * Nijkerk's "Afvalkalender 2027", the PDF its own page links (www.nijkerk.eu/afvalkalender), downloaded and read by
 * hand on 17 December 2026. The legend: grey "Inzameling restafval", light green "Inzameling gft-afval", orange
 * "Inzameling pmd-afval", red "GEEN inzameling en milieustraat gesloten", dark green "Inhaaldag", hatched "Ophaaldag
 * kerstbomen … in week 2 van maandag 11 januari tot en met vrijdag 15 januari 2027 op de vaste inzameldag", a green
 * dot "Het gft-afval (groene afvalcontainer) wordt in de maanden juni, juli en augustus elke week opgehaald". The
 * table "Afwijkende ophaaldagen" (Feestdag, Inhaaldag) on its second page. The orange-edged days, "Standplaatsen klein
 * chemisch afval": the chemical-waste truck's days, the same for every home.
 */
export const NIJKERK_2027: WeekPattern = {
  year: 2027,
  weeks: {
    1: "Inzameling restafval",
    2: "Inzameling pmd-afval",
    3: "Inzameling gft-afval",
    4: "Inzameling restafval",
    5: "Inzameling pmd-afval",
    6: "Inzameling gft-afval",
    7: "Inzameling restafval",
    8: "Inzameling pmd-afval",
    9: "Inzameling gft-afval",
    10: "Inzameling restafval",
    11: "Inzameling pmd-afval",
    12: "Inzameling gft-afval",
    13: "Inzameling restafval",
    14: "Inzameling pmd-afval",
    15: "Inzameling gft-afval",
    16: "Inzameling restafval",
    17: "Inzameling pmd-afval",
    18: "Inzameling gft-afval",
    19: "Inzameling restafval",
    20: "Inzameling pmd-afval",
    21: "Inzameling gft-afval",
    22: "Inzameling restafval",
    23: "Inzameling pmd-afval",
    24: "Inzameling gft-afval",
    25: "Inzameling restafval",
    26: "Inzameling pmd-afval",
    27: "Inzameling gft-afval",
    28: "Inzameling restafval",
    29: "Inzameling pmd-afval",
    30: "Inzameling gft-afval",
    31: "Inzameling restafval",
    32: "Inzameling pmd-afval",
    33: "Inzameling gft-afval",
    34: "Inzameling restafval",
    35: "Inzameling pmd-afval",
    36: "Inzameling gft-afval",
    37: "Inzameling restafval",
    38: "Inzameling pmd-afval",
    39: "Inzameling gft-afval",
    40: "Inzameling restafval",
    41: "Inzameling pmd-afval",
    42: "Inzameling gft-afval",
    43: "Inzameling restafval",
    44: "Inzameling pmd-afval",
    45: "Inzameling gft-afval",
    46: "Inzameling restafval",
    47: "Inzameling pmd-afval",
    48: "Inzameling gft-afval",
    49: "Inzameling restafval",
    50: "Inzameling pmd-afval",
    51: "Inzameling gft-afval",
    52: "Inzameling restafval"
  },
  extra: [
    // The green dot: on every weekday of these weeks, from Monday 31 May to Friday 3 September. The legend says "Het
    // gft-afval (groene afvalcontainer) wordt in de maanden juni, juli en augustus elke week opgehaald". The owner's
    // decision of 18 December 2026 (reading a): the printed dots from week 22, so Monday 31 May is in, cut by the
    // legend at 31 August, so Wednesday 1 to Friday 3 September are out. On these two boundaries the oracle agrees with
    // the data API by the owner's choice, so it is not independent there.
    { weeks: [22, 23, 25, 26, 28, 29, 31, 32, 34, 35], stream: "Inzameling gft-afval", through: "2027-08-31" },
    // The hatching: week 2, Monday 11 to Friday 15 January.
    { weeks: [2], stream: "Ophaaldag kerstbomen" }
  ],
  // Units with an addition with no days at all: the owner's acceptance of 18 December 2026 (VERIFICATION.md, "Gemeente
  // Nijkerk"), at the share the admission run of 17 December saw, 3 of 10.
  emptyAccepted: [{ stratum: "units with an addition", atMost: 3, of: 10 }],
  fixed: [
    // The orange edge: six Mondays.
    { days: ["2027-01-18", "2027-03-15", "2027-05-10", "2027-07-19", "2027-09-20", "2027-11-15"], stream: "Standplaatsen klein chemisch afval" }
  ],
  holidays: [
    { holiday: "2027-01-01", replacement: "2027-01-02" },
    { holiday: "2027-03-29", replacement: "2027-03-27" },
    { holiday: "2027-04-27", replacement: "2027-04-24" },
    { holiday: "2027-05-06", replacement: "2027-05-08" },
    { holiday: "2027-05-17", replacement: "2027-05-15" }
  ],
  // Friday 1 January is in ISO week 53 of 2026, so its stream is not on the 2027 calendar. Nijkerk's "Afvalkalender
  // 2026", the PDF the same page links, downloaded and read by hand on 17 December 2026: its last row (28 December 2026
  // to 1 January 2027, numbered 1 there) is light green, gft-afval, with 1 January red and an arrow to Saturday 2 January.
  carried: [{ holiday: "2027-01-01", stream: "Inzameling gft-afval" }],
  labels: {
    "Inzameling restafval": "GREY",
    "Inzameling gft-afval": "GREEN",
    "Inzameling pmd-afval": "PACKAGES",
    "Ophaaldag kerstbomen": "TREE",
    "Standplaatsen klein chemisch afval": "MOBILE_DROP_OFF"
  }
}

/** How many of `tried` homes in a stratum may have no days at all: the accepted share, rounded up; none elsewhere. */
export const emptyAllowed = (pattern: WeekPattern | undefined, stratum: string, tried: number): number => {
  const accepted = pattern?.emptyAccepted.find((e) => e.stratum === stratum)
  return accepted === undefined ? 0 : Math.ceil((tried * accepted.atMost) / accepted.of)
}

/**
 * The printed calendar a collector is compared with, when its year has passed on `today`: a person's task, the next
 * year's calendar to transcribe (the live test fails as "due", never as a fault).
 */
export const endedPattern = (collector: string, today: string): WeekPattern | undefined => {
  const pattern = WEEK_PATTERNS[collector]
  return pattern !== undefined && today > `${pattern.year}-12-31` ? pattern : undefined
}

/** The oracle per collector: an organisation listed here is compared with its printed calendar, not the portal. */
export const WEEK_PATTERNS: Readonly<Record<string, WeekPattern>> = {
  "gemeente-nijkerk": NIJKERK_2027
}

const DAY = 86_400_000

const toEpochDay = (date: string): number => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY)

const fromEpochDay = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10)

/** ISO weekday: 1 is Monday, 7 is Sunday. */
export const weekday = (date: string): number => ((toEpochDay(date) + 3) % 7 + 7) % 7 + 1

/** The Monday of ISO week 1: the Monday on or before 4 January. */
const firstMonday = (year: number): number => {
  const fourth = toEpochDay(`${year}-01-04`)
  return fourth - (weekday(`${year}-01-04`) - 1)
}

/** The day of `week` (ISO) on `day` (1 Monday to 7 Sunday). */
export const dayOf = (year: number, week: number, day: number): string =>
  fromEpochDay(firstMonday(year) + (week - 1) * 7 + (day - 1))

/** Every `date|stream` the printed calendar gives a home collected on `day` (1 Monday to 5 Friday). */
export const expectedDays = (pattern: WeekPattern, day: number): ReadonlyArray<string> => {
  const moved = (date: string) => pattern.holidays.find((h) => h.holiday === date)?.replacement ?? date
  const regular = Arr.map(Object.entries(pattern.weeks), ([week, stream]) => ({ week: Number(week), stream }))
  const extra = Arr.flatMap(pattern.extra, (e) =>
    Arr.flatMap(e.weeks, (week) =>
      e.through !== undefined && dayOf(pattern.year, week, day) > e.through ? [] : [{ week, stream: e.stream }]))
  const inYear = Arr.map([...regular, ...extra], ({ week, stream }) => `${moved(dayOf(pattern.year, week, day))}|${pattern.labels[stream]}`)
  const fixed = Arr.flatMap(pattern.fixed, (f) => Arr.map(f.days, (d) => `${d}|${pattern.labels[f.stream]}`))
  // A holiday in the previous year's last week: its replacement day, with the previous year's stream.
  const carried = Arr.flatMap(pattern.carried, (c) =>
    weekday(c.holiday) === day ? [`${moved(c.holiday)}|${pattern.labels[c.stream]}`] : [])
  return Arr.dedupe([...inYear, ...fixed, ...carried])
}

/**
 * How a home's days compare with the printed calendar, in fixed words and counts: `same`, or why not. `shown` is
 * Kliko's `date|key` list for the home over `window` (the days Kliko was asked for); only the pattern's year within it
 * is compared, so a home asked about mid-year is not missing the weeks already past. Once the window starts after the
 * pattern's year, every home fails by name: the next year's printed calendar is due.
 */
export const judge = (
  pattern: WeekPattern,
  shown: ReadonlyArray<string>,
  window: { readonly from: string; readonly to: string }
): string => {
  if (window.from > `${pattern.year}-12-31`) return `the printed calendar for ${pattern.year} has ended: transcribe the next one`
  const within = (d: string) => d.startsWith(`${pattern.year}-`) && d.slice(0, 10) >= window.from && d.slice(0, 10) <= window.to
  const inYear = Arr.filter(shown, within)
  const fixedStreams = Arr.map(pattern.fixed, (f) => `|${pattern.labels[f.stream]}`)
  if (inYear.length === 0) {
    // In the year's last days a home may have nothing left: its weekday then comes from its days outside the year,
    // weekdays only (replacement days are Saturdays) and not a fixed-day stream. Nothing to compare only when that
    // gives exactly one weekday and it has no printed day left; anything else is a home with no days.
    const outside = Arr.filter(shown, (d) =>
      !d.startsWith(`${pattern.year}-`) && weekday(d.slice(0, 10)) <= 5 && !Arr.some(fixedStreams, (s) => d.endsWith(s)))
    const days = Arr.dedupe(Arr.map(outside, (d) => weekday(d.slice(0, 10))))
    const [only] = days
    const over = days.length === 1 && only !== undefined && !Arr.some(expectedDays(pattern, only), within)
    return over ? "same" : `no days in ${pattern.year}`
  }
  const replacements = Arr.map(pattern.holidays, (h) => h.replacement)
  // The weekday comes from the weekly streams' days: not a moved day, not a fixed-day stream.
  const weekly = Arr.filter(inYear, (d) => !replacements.includes(d.slice(0, 10)) && !Arr.some(fixedStreams, (s) => d.endsWith(s)))
  const weekdays = Arr.dedupe(Arr.map(weekly, (d) => weekday(d.slice(0, 10))))
  if (weekdays.length !== 1) return `no single weekday (${weekdays.length} weekdays)`
  const [day] = weekdays
  if (day === undefined || day > 5) return "collected on a weekend day"
  const comparable = inYear
  const expected = Arr.filter(expectedDays(pattern, day), within)
  // Every weekly stream the window should hold must be there at least once.
  const streams = Arr.dedupe(Arr.map(Object.values(pattern.weeks), (s) => pattern.labels[s]))
  const due = Arr.filter(streams, (s) => Arr.some(expected, (d) => d.endsWith(`|${s}`)))
  const absent = Arr.filter(due, (s) => !Arr.some(comparable, (d) => d.endsWith(`|${s}`)))
  if (absent.length > 0) return `no days at all for ${absent.join(", ")}`
  const missing = Arr.difference(expected, comparable)
  const extraDays = Arr.difference(comparable, expected)
  return missing.length === 0 && extraDays.length === 0
    ? "same"
    : `differs:${missing.length} missing, ${extraDays.length} extra (${weeksOf("missing", missing)}${weeksOf("extra", extraDays)})`
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

/**
 * The home's collection weekday as `judge` reads it, for the report's counts per weekday: "Mon" to "Sun", "none" with
 * no weekly day in the window, "several" with more than one. A weekday names no address.
 */
export const homeWeekday = (
  pattern: WeekPattern,
  shown: ReadonlyArray<string>,
  window: { readonly from: string; readonly to: string }
): string => {
  const replacements = Arr.map(pattern.holidays, (h) => h.replacement)
  const fixedStreams = Arr.map(pattern.fixed, (f) => `|${pattern.labels[f.stream]}`)
  const weekly = Arr.filter(shown, (d) =>
    d.startsWith(`${pattern.year}-`) && d.slice(0, 10) >= window.from && d.slice(0, 10) <= window.to &&
    !replacements.includes(d.slice(0, 10)) && !Arr.some(fixedStreams, (s) => d.endsWith(s)))
  const days = Arr.dedupe(Arr.map(weekly, (d) => weekday(d.slice(0, 10))))
  const [only] = days
  return days.length === 0 ? "none" : days.length > 1 || only === undefined ? "several" : WEEKDAYS[only - 1] ?? "several"
}

/** Which ISO weeks, weekdays and streams differ, never the days: "missing GREEN wk35 Wed; ". A weekday names no address. */
const weeksOf = (what: string, days: ReadonlyArray<string>): string =>
  Arr.join(Arr.map(days, (d) => {
    const [date = "", stream = ""] = d.split("|")
    return `${what} ${stream} wk${isoWeek(date)} ${WEEKDAYS[weekday(date) - 1] ?? "?"}; `
  }), "")

/** The ISO week of a day. */
export const isoWeek = (date: string): number => {
  const day = toEpochDay(date)
  const thursday = day - (weekday(date) - 1) + 3
  const year = new Date(thursday * DAY).getUTCFullYear()
  return Math.floor((thursday - firstMonday(year)) / 7) + 1
}
