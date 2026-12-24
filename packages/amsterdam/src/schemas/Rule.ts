/**
 * Amsterdam's collection rules, read into something Kliko can turn into
 * dates, and turned into dates. Pure, so every rule is tested without HTTP.
 *
 * A row of the Afvalwijzer table says how one waste type is collected at one
 * address (see `Wire.ts`). Kliko reads a row as one of three things:
 *
 * - `NoPickup`: nothing is collected at the door on a schedule. Neighbourhood
 *   containers (no route), bulky waste by appointment (`GROFAFSPR`), and two
 *   route types that list every day of the week but are not collections
 *   (`BIJREST`: garden waste goes with the residual waste; `OGRSTAT`: paper
 *   goes in a container). A home with only these is a valid address with no
 *   kerbside pickups.
 * - `Dated`: a kerbside collection on a schedule Kliko can turn into dates.
 * - `Unresolved`: a kerbside collection whose dates Kliko cannot work out
 *   for sure (an every-4-weeks schedule without a start date, a frequency in
 *   words it has not seen, an unknown put-out time). It gets no dates, and
 *   the live check counts it by reason, never with the address.
 *
 * The schedules, as found in every row of the table (December 2026):
 *
 * | Frequency text                    | Interval | Read as                                        |
 * |-----------------------------------|----------|------------------------------------------------|
 * | none                              | 1        | every week on the listed days                  |
 * | `even weken`, `op de even weken.` | 1        | every other week, in even ISO weeks            |
 * | `oneven weken`, `oneven week`     | 1        | every other week, in odd ISO weeks             |
 * | `1e`/`2e`/`3e van de maand`       | 1        | the first/second/third such weekday of a month |
 * | `om de 4 weken`                   | 1        | every 28 days from the start date in the route |
 * |                                   |          | name (`..._vanaf_27januari_2023_...`)          |
 * | `2-1 / 30-1 / ...` (day-month)    | 4        | exactly those days, in the one year (this or   |
 * |                                   |          | next) where every date falls on the weekday,   |
 * |                                   |          | unless last year fits too                      |
 * | `Data 2027 : 1-1 / 29-1 / ...`    | 4        | exactly those days, in the year the text       |
 * |                                   |          | states (this one; see below for next year)     |
 * | `oneven week`                     | 4        | Unresolved: which odd weeks is not said        |
 *
 * A date list says nothing about the days before its first date. On 24
 * December 2026 Amsterdam replaced its 2026 lists with 2027 ones (`Data 2027 :
 * …`), so the bin's last days of 2026 are no longer published anywhere Kliko
 * reads, and no date is ever worked out from the list's rhythm. So a list for
 * next year (stated or not) is dated before its year starts only when nothing
 * is left unknown: every listed weekday from today to 31 December is a day the
 * row's own dated notice says there is no collection (or none is left). On 24
 * December 2026 every such row carried "Op 25 en 26 december en 1 januari
 * legen we geen rolcontainers", and Friday 25 December was the only listed
 * weekday left. Otherwise it is unresolved until its year starts (`date list
 * for next year`): never 2027 days with a silently empty end of December. A
 * list whose year has
 * ended, or is further off, is unresolved too (`date list for no current
 * year`): its end would otherwise cut every collection of the unit there.
 *
 * Even and odd weeks are ISO week numbers, the Dutch standard. They are
 * certain within a week-year, and across the turn into a year after a
 * 52-week year (week 52 is even, week 1 odd: the alternation holds). After a
 * 53-week year (2026) week 53 and week 1 are both odd, and nothing Amsterdam
 * publishes says whether its even/odd schedules restart on the week number
 * or keep alternating. So a year after a 53-week year is known only once the
 * registry records which (`parityTurns`), and until then no even/odd dates
 * are given past the end of the 53-week year. The nightly live check fails
 * with "due" from the day after week 53 starts, as a reminder to check.
 */
import { type PutOut, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as Option from "effect/Option"
import * as Rec from "effect/Record"
import * as Result from "effect/Result"
import * as IsoWeek from "../IsoWeek.ts"
import { clean, type RuleRow } from "./Wire.ts"

export type Weekday = PlainDate.IsoWeekday

/** Dutch weekday names, as the table writes them (lower-cased). */
export const WEEKDAYS: Readonly<Record<string, Weekday>> = {
  maandag: 1,
  dinsdag: 2,
  woensdag: 3,
  donderdag: 4,
  vrijdag: 5,
  zaterdag: 6,
  zondag: 7
}

const MONTHS: Readonly<Record<string, number>> = {
  januari: 1,
  februari: 2,
  maart: 3,
  april: 4,
  mei: 5,
  juni: 6,
  juli: 7,
  augustus: 8,
  september: 9,
  oktober: 10,
  november: 11,
  december: 12
}

export type Recurrence = Data.TaggedEnum<{
  Weekly: { readonly days: Arr.NonEmptyReadonlyArray<Weekday> }
  Parity: { readonly days: Arr.NonEmptyReadonlyArray<Weekday>; readonly even: boolean }
  NthOfMonth: { readonly day: Weekday; readonly n: number }
  EveryFourWeeks: { readonly anchor: PlainDate.PlainDate }
  Listed: { readonly dates: Arr.NonEmptyReadonlyArray<PlainDate.PlainDate> }
}>
export const Recurrence = Data.taggedEnum<Recurrence>()

/** Why a row has no pickups at the door. */
export type NoPickupReason = "containers" | "on request" | "not a collection" | "no days listed"

/** Why a row's frequency gives no recurrence: a fixed label, never upstream text. */
export type RecurrenceProblem =
  | "nth weekday with several days"
  | "4-weekly without a start date"
  | "4-weekly start date on another weekday"
  | "frequency"
  | "date list for no current year"
  | "date list for next year"
  | "interval"

/** Why a kerbside row's dates cannot be worked out: a fixed label, never upstream text. */
export type RowReason = RecurrenceProblem | "fraction and route type" | "dated notice" | "notice" | "weekday" | "put-out time"

export type Reading = Data.TaggedEnum<{
  NoPickup: { readonly fraction: string; readonly reason: NoPickupReason }
  Dated: {
    readonly fraction: string
    readonly type: PickupType.PickupType
    readonly recurrence: Recurrence
    readonly putOut: PutOut
    /** Bulky waste is not collected on Christmas Day, Boxing Day and New Year's Day. */
    readonly skipsHolidays: boolean
    /** Days a dated notice on the row says there is no collection (see `DATED_NOTICES`). */
    readonly skips: ReadonlyArray<PlainDate.PlainDate>
  }
  /**
   * `reason` is a fixed label, never upstream text. `type` is the kerbside
   * type when the fraction and route type are known (only the days are not).
   */
  Unresolved: { readonly fraction: string; readonly reason: RowReason; readonly type: PickupType.PickupType | undefined }
}>
export const Reading = Data.taggedEnum<Reading>()

/** The kerbside types, by fraction code and route type code. Anything else with a schedule is unresolved. */
const KERBSIDE: Readonly<Record<string, { readonly type: PickupType.PickupType; readonly skipsHolidays: boolean }>> = {
  "Rest|ROLCONTAIN": { type: PickupType.Grey, skipsHolidays: false },
  "Rest|ZAKKENRT": { type: PickupType.Grey, skipsHolidays: false },
  // Bag routes in the centre: white bags for homes, red for businesses; and bin-or-bag routes.
  "Rest|ZAKWITROOD": { type: PickupType.Grey, skipsHolidays: false },
  "Rest|ZAKKENROOD": { type: PickupType.Grey, skipsHolidays: false },
  "Rest|ZAKKENRT24": { type: PickupType.Grey, skipsHolidays: false },
  "GFT|ROLCONTAIN": { type: PickupType.Green, skipsHolidays: false },
  "Papier|ROLCONTAIN": { type: PickupType.Paper, skipsHolidays: false },
  // Paper and cardboard set out as a bundle (mostly the centre), in a same-day evening slot.
  // Its frequency is blank, read as weekly, as Amsterdam's own app does.
  "Papier|PKPAKKET": { type: PickupType.Paper, skipsHolidays: false },
  "GA|GROFVAST": { type: PickupType.otherKerbside("grof afval"), skipsHolidays: true }
}

/** Route types that are not collections at the door. */
const NO_PICKUP: Readonly<Record<string, NoPickupReason>> = {
  GROFAFSPR: "on request",
  THUISAFSPR: "on request",
  BIJREST: "not a collection",
  OGRSTAT: "not a collection"
}

/** Notices seen in the table that change nothing about the days. Any other notice is unresolved. */
const INFORMATIONAL_NOTICES: ReadonlyArray<string> = ["gebruik 1 rolcontainer voor restafval."]

/**
 * Dated notices seen in the table (`afvalwijzerAfvalkalenderMelding` with
 * `afvalwijzerAfvalkalenderVan`/`Tot` set), by their exact text (lower-cased,
 * spaces folded), with the days they name as month-day and the route types
 * they are read on. Such a row is read as its usual schedule without those
 * days, and only when each named day falls exactly once in the row's own
 * [Van, Tot] window: no year is assumed, and a named day outside the window is
 * never skipped. Any other dated notice, or a known one on another route type,
 * is unresolved.
 *
 * December 2026, each from 2026-12-16 to 2027-01-01 (home rows, 19 December):
 * - the residual-waste bag routes (`ZAKKENRT`, `ZAKKENRT24`, `ZAKWITROOD`;
 *   53,085 home rows on 18 December; `ZAKKENROOD`, the centre's red bags for
 *   businesses, is read the same): "Op 25 en 26 december en 1 januari halen we
 *   geen afvalzakken op.";
 * - grof afval (`GROFVAST`, 80,794): "Op 25 en 26 december en 1 januari halen
 *   we geen grof afval op. Zet uw grof afval op de eerstvolgende ophaaldag weer
 *   buiten." (the next day is its usual one: nothing is added);
 * - rolcontainers (`ROLCONTAIN`: GFT 5,481, Rest 2,591, Papier 7,909): "Op 25
 *   en 26 december en 1 januari legen we geen rolcontainers."
 * GFT rolcontainers in another 3,282 home rows carry a Christmas-tree notice
 * ("… Op 1 januari halen we geen kerstbomen op.", to 2027-01-17) that does not
 * say whether GFT is collected on 1 January: it stays unresolved.
 */
const DATED_NOTICES: Readonly<Record<string, { readonly days: ReadonlyArray<string>; readonly routes: ReadonlyArray<string> }>> = {
  "op 25 en 26 december en 1 januari halen we geen afvalzakken op.": {
    days: ["12-25", "12-26", "01-01"],
    routes: ["ZAKKENRT", "ZAKKENRT24", "ZAKWITROOD", "ZAKKENROOD"]
  },
  "op 25 en 26 december en 1 januari halen we geen grof afval op. zet uw grof afval op de eerstvolgende ophaaldag weer buiten.": {
    days: ["12-25", "12-26", "01-01"],
    routes: ["GROFVAST"]
  },
  "op 25 en 26 december en 1 januari legen we geen rolcontainers.": {
    days: ["12-25", "12-26", "01-01"],
    routes: ["ROLCONTAIN"]
  }
}

/** A notice's window day, written `2026-12-16T00:00:00`; anything else is `None`. */
const windowDay = (text: string | null): Option.Option<PlainDate.PlainDate> => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T00:00:00$/.exec(clean(text) ?? "")
  if (match === null) return Option.none()
  const [, year, month, day] = match
  return year === undefined || month === undefined || day === undefined
    ? Option.none()
    : PlainDate.fromParts({ year: Number(year), month: Number(month), day: Number(day) })
}

/**
 * The days a row's dated notice says there is no collection, or `None` when
 * the notice is not one Kliko reads (see `DATED_NOTICES`).
 */
export const noticeSkips = (row: RuleRow): Option.Option<ReadonlyArray<PlainDate.PlainDate>> => {
  // With or without its closing full stop: Amsterdam serves both.
  const text = (clean(row.afvalwijzerAfvalkalenderMelding) ?? "").toLowerCase().replace(/\.$/, "")
  const notice = Option.getOrUndefined(Rec.get(DATED_NOTICES, `${text}.`))
  if (notice === undefined || !notice.routes.includes(clean(row.afvalwijzerBasisroutetypeCode) ?? "")) return Option.none()
  const named = notice.days
  return Option.flatMap(
    Option.all([windowDay(row.afvalwijzerAfvalkalenderVan), windowDay(row.afvalwijzerAfvalkalenderTot)]),
    ([from, to]) => {
      if (from > to || PlainDate.daysBetween(from, to) > 366) return Option.none()
      const window = Arr.makeBy(PlainDate.daysBetween(from, to) + 1, (i) => PlainDate.addDays(from, i))
      const skips = Arr.filter(window, (date) => named.includes(date.slice(5)))
      return skips.length === named.length ? Option.some(skips) : Option.none()
    }
  )
}

/** The days of the week a row lists, or `None` if any is not a weekday. */
export const readDays = (text: string | null): Option.Option<Arr.NonEmptyReadonlyArray<Weekday>> => {
  const names = Arr.map((text ?? "").split(","), (name) => name.trim().toLowerCase())
  const days = Arr.getSomes(Arr.map(names, (name) => Rec.get(WEEKDAYS, name)))
  return days.length === names.length
    ? Arr.match(Arr.dedupe(days), {
      onEmpty: () => Option.none<Arr.NonEmptyReadonlyArray<Weekday>>(),
      onNonEmpty: (list) => Option.some(list)
    })
    : Option.none()
}

const BEFORE: Readonly<Record<Weekday, Weekday>> = { 1: 7, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6 }
const weekdayBefore = (day: Weekday): Weekday => BEFORE[day]

/**
 * When the row's put-out text allows the waste out: `SameDay` for "Tussen
 * 06.00 en 07.30 uur" (and the typo "Tussenf"), `EveningBefore` when the text
 * starts at a weekday that is the day before a collection day ("Donderdag
 * vanaf 21.00 tot vrijdag 07.00 uur"). Every weekday the text names must be a
 * collection day or the day before one; anything else is `None`.
 */
export const readPutOutFrom = (
  text: string,
  days: Arr.NonEmptyReadonlyArray<Weekday>
): Option.Option<PutOut["from"]> => {
  const lower = text.toLowerCase()
  if (/^tussenf?\s/.test(lower)) return Option.some("SameDay")
  const named = Arr.getSomes(Arr.map(lower.match(/\p{L}+/gu) ?? [], (word) => Rec.get(WEEKDAYS, word)))
  const allowed = [...days, ...Arr.map(days, weekdayBefore)]
  return Arr.match(named, {
    onEmpty: () => Option.none(),
    onNonEmpty: (list) =>
      Arr.contains(Arr.map(days, weekdayBefore), Arr.headNonEmpty(list)) && Arr.every(list, (day) => Arr.contains(allowed, day))
        ? Option.some("EveningBefore")
        : Option.none()
  })
}

/** The frequency text, lower-cased, with runs of whitespace as one space and no trailing full stop. */
export const normalizeFrequency = (text: string | null): string =>
  (clean(text) ?? "").toLowerCase().replace(/\.$/, "")

const EVEN = ["even weken", "even week", "op de even weken", "op de even week"]
const ODD = ["oneven weken", "oneven week", "op de oneven weken", "op de oneven week"]
const DATE_LIST = /^\d{1,2}-\d{1,2}( \/ \d{1,2}-\d{1,2})*$/
/** A day-month list with its year, as `normalizeFrequency` leaves `Data 2027 : 1-1 / 29-1 / … / 31-12 `. */
const STATED_LIST = /^data (\d{4}) : (\d{1,2}-\d{1,2}(?: \/ \d{1,2}-\d{1,2})*)$/

/** The start date in a route name such as `..._vanaf_27januari_2023_...`, if there is one. */
export const anchorOf = (routeName: string | null): Option.Option<PlainDate.PlainDate> => {
  const match = /vanaf_?(\d{1,2})_?([a-z]+)_?(\d{4})/i.exec(routeName ?? "")
  if (match === null) return Option.none()
  const [, day, name, year] = match
  const month = Option.flatMap(Option.fromNullishOr(name), (name) => Rec.get(MONTHS, name.toLowerCase()))
  return Option.flatMap(month, (month) => PlainDate.fromParts({ year: Number(year), month, day: Number(day) }))
}

/**
 * A day-month list (`2-1 / 30-1`) in one year: every date a real day on a
 * listed weekday, in order. `None` if any is not.
 */
const datesIn = (
  text: string,
  days: Arr.NonEmptyReadonlyArray<Weekday>,
  year: number
): Option.Option<Arr.NonEmptyReadonlyArray<PlainDate.PlainDate>> => {
  const parts = Arr.map(text.split("/"), (item) => Arr.map(item.trim().split("-"), Number))
  const dates = Arr.map(parts, ([day, month]) => PlainDate.fromParts({ year, month: month ?? 0, day: day ?? 0 }))
  const all = Arr.getSomes(dates)
  return all.length === dates.length &&
      Arr.every(all, (date) => Arr.contains(days, PlainDate.isoWeekday(date))) &&
      Arr.every(Arr.zip(all, Arr.drop(all, 1)), ([a, b]) => a < b)
    ? Arr.match(all, { onEmpty: () => Option.none(), onNonEmpty: Option.some })
    : Option.none()
}

/**
 * A day-month list in the one year (this one or the next) where every date
 * is a real day on a listed weekday, in order. `None` if no year or both fit,
 * or if the list also fits last year: on two or more weekdays, last year's
 * list can fit this year a weekday later, and then which year is meant is not
 * known. (On one weekday, no two years within three of each other both fit.)
 */
export const listYear = (
  text: string,
  days: Arr.NonEmptyReadonlyArray<Weekday>,
  today: PlainDate.PlainDate
): Option.Option<Arr.NonEmptyReadonlyArray<PlainDate.PlainDate>> => {
  const year = PlainDate.toParts(today).year
  const fits = Arr.getSomes([datesIn(text, days, year), datesIn(text, days, year + 1)])
  return fits.length === 1 && Option.isNone(datesIn(text, days, year - 1)) ? Option.fromNullishOr(fits[0]) : Option.none()
}

/**
 * A list that states its year (`data 2027 : 1-1 / 29-1`): its dates in that
 * year, never another, when that year is this one or the next. `None` for any
 * other text, a date that is not a real day on a listed weekday in that year,
 * dates out of order, or another year.
 */
export const statedList = (
  frequency: string,
  days: Arr.NonEmptyReadonlyArray<Weekday>,
  today: PlainDate.PlainDate
): Option.Option<Arr.NonEmptyReadonlyArray<PlainDate.PlainDate>> => {
  const match = STATED_LIST.exec(frequency)
  if (match === null) return Option.none()
  const [, stated, list] = match
  const year = PlainDate.toParts(today).year
  const listed = Number(stated)
  return list === undefined || (listed !== year && listed !== year + 1) ? Option.none() : datesIn(list, days, listed)
}

/** Whether every listed weekday from `today` to 31 December is one of `skips` (true when none is left). */
const restOfYearSkipped = (
  days: Arr.NonEmptyReadonlyArray<Weekday>,
  today: PlainDate.PlainDate,
  skips: ReadonlyArray<PlainDate.PlainDate>
): boolean => {
  const end = PlainDate.lastOfYear(PlainDate.toParts(today).year)
  const left = Arr.makeBy(PlainDate.daysBetween(today, end) + 1, (i) => PlainDate.addDays(today, i))
  return Arr.every(Arr.filter(left, (date) => Arr.contains(days, PlainDate.isoWeekday(date))), (date) => Arr.contains(skips, date))
}

/** The recurrence a row's frequency describes, or the fixed reason it can't be read. */
export const readRecurrence = (
  row: RuleRow,
  days: Arr.NonEmptyReadonlyArray<Weekday>,
  today: PlainDate.PlainDate,
  /** The days the row's dated notice says there is no collection (see `noticeSkips`). */
  skips: ReadonlyArray<PlainDate.PlainDate> = []
): Result.Result<Recurrence, RecurrenceProblem> => {
  const frequency = normalizeFrequency(row.afvalwijzerAfvalkalenderFrequentie)
  const interval = clean(row.afvalwijzerPerXWeken)
  const nth = /^([1-4])e van de maand$/.exec(frequency)
  if (interval === "1") {
    if (frequency === "") return Result.succeed(Recurrence.Weekly({ days }))
    if (EVEN.includes(frequency)) return Result.succeed(Recurrence.Parity({ days, even: true }))
    if (ODD.includes(frequency)) return Result.succeed(Recurrence.Parity({ days, even: false }))
    if (nth !== null) {
      return days.length === 1
        ? Result.succeed(Recurrence.NthOfMonth({ day: days[0], n: Number(nth[1]) }))
        : Result.fail("nth weekday with several days")
    }
    if (frequency === "om de 4 weken") {
      return Option.match(anchorOf(row.afvalwijzerRoutenaam), {
        onNone: () => Result.fail("4-weekly without a start date"),
        onSome: (anchor) =>
          days.length === 1 && PlainDate.isoWeekday(anchor) === days[0]
            ? Result.succeed(Recurrence.EveryFourWeeks({ anchor }))
            : Result.fail("4-weekly start date on another weekday")
      })
    }
    return Result.fail("frequency")
  }
  if (interval === "4") {
    if (DATE_LIST.test(frequency) || STATED_LIST.test(frequency)) {
      const listed = DATE_LIST.test(frequency) ? listYear(frequency, days, today) : statedList(frequency, days, today)
      return Option.match(listed, {
        onNone: () => Result.fail("date list for no current year"),
        // The days before the list's first are not in it (see the module comment): a list for next year is
        // dated only when every listed weekday left this year is one the row's notice skips.
        onSome: (dates) =>
          PlainDate.toParts(dates[0]).year > PlainDate.toParts(today).year && !restOfYearSkipped(days, today, skips)
            ? Result.fail("date list for next year")
            : Result.succeed(Recurrence.Listed({ dates }))
      })
    }
    // Every 4 weeks with no dates (blank, or only "even/odd week"): which 4th week is not said.
    return Result.fail(
      frequency === "" || ODD.includes(frequency) || EVEN.includes(frequency) ? "4-weekly without a start date" : "frequency"
    )
  }
  return Result.fail("interval")
}

/** Amsterdam's own words: how, when and where. Markup (the odd link) is dropped. */
const instructionOf = (row: RuleRow): string =>
  Arr.join(
    Arr.getSomes(Arr.map([
      row.afvalwijzerInstructie2 === null ? null : row.afvalwijzerInstructie2.replace(/<[^>]*>/g, " "),
      row.afvalwijzerBuitenzettenVanafTot,
      row.afvalwijzerWaar
    ], (part) => Option.fromNullishOr(clean(part)))),
    "; "
  )

/** What a row means for the calendar. `today` decides which year a day-month list is for, and whether a notice is over. */
export const read = (row: RuleRow, today: PlainDate.PlainDate): Reading => {
  const fraction = clean(row.afvalwijzerFractieCode) ?? "(none)"
  const route = clean(row.afvalwijzerBasisroutetypeCode)
  if (route === null) return Reading.NoPickup({ fraction, reason: "containers" })
  const noPickup = Option.getOrUndefined(Rec.get(NO_PICKUP, route))
  if (noPickup !== undefined) return Reading.NoPickup({ fraction, reason: noPickup })
  // The days Amsterdam's own apps show (`Ophaaldagen2`, not `Ophaaldagen`): none listed, nothing to show
  // (underground systems such as OAT, and businesses).
  if (clean(row.afvalwijzerOphaaldagen2) === null) return Reading.NoPickup({ fraction, reason: "no days listed" })
  const kerbside = Option.getOrUndefined(Rec.get(KERBSIDE, `${fraction}|${route}`))
  if (kerbside === undefined) return Reading.Unresolved({ fraction, reason: "fraction and route type", type: undefined })
  // A notice whose window ended before today no longer leaves the schedule out, even while Amsterdam still
  // lists it: the row reads as its normal schedule again (the owner's decision of 19 December 2026). A notice
  // Kliko reads keeps its skipped days, which are past by then but can still be asked about.
  // Only a window Kliko can read is over: its start, when set, is a day on or before its end.
  const over = Option.exists(windowDay(row.afvalwijzerAfvalkalenderTot), (to) =>
    to < today &&
    (clean(row.afvalwijzerAfvalkalenderVan) === null ||
      Option.exists(windowDay(row.afvalwijzerAfvalkalenderVan), (from) => from <= to)))
  const dated = !over &&
    (clean(row.afvalwijzerAfvalkalenderVan) !== null || clean(row.afvalwijzerAfvalkalenderTot) !== null)
  const skips = over
    ? Option.some(Option.getOrElse(noticeSkips(row), (): ReadonlyArray<PlainDate.PlainDate> => []))
    : dated
    ? noticeSkips(row)
    : Option.some<ReadonlyArray<PlainDate.PlainDate>>([])
  if (Option.isNone(skips)) return Reading.Unresolved({ fraction, reason: "dated notice", type: kerbside.type })
  const notice = over ? null : clean(row.afvalwijzerAfvalkalenderMelding)
  if (!dated && notice !== null && !INFORMATIONAL_NOTICES.includes(notice.toLowerCase())) {
    return Reading.Unresolved({ fraction, reason: "notice", type: kerbside.type })
  }
  return Option.match(readDays(row.afvalwijzerOphaaldagen2), {
    onNone: () => Reading.Unresolved({ fraction, reason: "weekday", type: kerbside.type }),
    onSome: (days) => {
      return Result.match(readRecurrence(row, days, today, skips.value), {
        onFailure: (reason) => Reading.Unresolved({ fraction, reason, type: kerbside.type }),
        onSuccess: (recurrence) => {
          const putOutText = clean(row.afvalwijzerBuitenzettenVanafTot)
          const from = putOutText === null ? Option.none() : readPutOutFrom(putOutText, days)
          return Option.match(from, {
            onNone: () => Reading.Unresolved({ fraction, reason: "put-out time", type: kerbside.type }),
            onSome: (f) =>
              Reading.Dated({
                fraction,
                type: kerbside.type,
                recurrence,
                putOut: { from: f, instruction: instructionOf(row) },
                skipsHolidays: kerbside.skipsHolidays,
                skips: skips.value
              })
          })
        }
      })
    }
  })
}

/** Which even/odd reading holds in ISO week-years after a 53-week year (see the module comment). */
export interface ParityTurn {
  /** The ISO week-year that follows a 53-week year. */
  readonly isoYear: number
  /** `iso`: even/odd by week number again; `alternating`: the alternation continues, so the labels swap. */
  readonly parity: "iso" | "alternating"
}

export interface ParitySettings {
  /** The first ISO week-year whose even/odd weeks are proven (the week number's parity). */
  readonly from: number
  readonly turns: ReadonlyArray<ParityTurn>
}

/** 0 when even/odd means the week number's parity in an ISO week-year, 1 when the labels swap; `None` when not known. */
export const parityOffset = (settings: ParitySettings, year: number): Option.Option<number> => {
  if (year < settings.from) return Option.none()
  if (year === settings.from) return Option.some(0)
  return Option.flatMap(parityOffset(settings, year - 1), (previous) => {
    if (IsoWeek.weeksIn(year - 1) === 52) return Option.some(previous)
    return Option.map(
      Arr.findFirst(settings.turns, (turn) => turn.isoYear === year),
      (turn) => (previous + (turn.parity === "alternating" ? 1 : 0)) % 2
    )
  })
}

/** The last ISO week-year from `year` on (at most two ahead) whose even/odd weeks are known. */
const lastKnownParityYear = (settings: ParitySettings, year: number): Option.Option<number> =>
  Option.isNone(parityOffset(settings, year))
    ? Option.none()
    : Option.some(Option.isSome(parityOffset(settings, year + 1))
      ? (Option.isSome(parityOffset(settings, year + 2)) ? year + 2 : year + 1)
      : year)

/**
 * The last day a recurrence is known for, seen from `today`: the end of next
 * year for rules that hold until Amsterdam changes them (the live check reads
 * the table every night), the end of the list's year for a date list, and the
 * end of the last ISO week-year whose even/odd weeks are known. `None` when
 * nothing is known (even/odd weeks in an unconfirmed year).
 */
export const knownUntil = (
  recurrence: Recurrence,
  today: PlainDate.PlainDate,
  parity: ParitySettings
): Option.Option<PlainDate.PlainDate> => {
  const endOfNextYear = PlainDate.fromParts({ year: PlainDate.toParts(today).year + 1, month: 12, day: 31 })
  return Recurrence.$match(recurrence, {
    Weekly: () => endOfNextYear,
    NthOfMonth: () => endOfNextYear,
    EveryFourWeeks: () => endOfNextYear,
    Listed: ({ dates }) => PlainDate.fromParts({ year: PlainDate.toParts(Arr.lastNonEmpty(dates)).year, month: 12, day: 31 }),
    Parity: () => Option.map(lastKnownParityYear(parity, IsoWeek.weekOf(today).year), IsoWeek.lastDayOf)
  })
}

/** Whether a recurrence collects on a day. Even/odd days in a week-year whose parity is not known never do. */
export const collectsOn = (recurrence: Recurrence, parity: ParitySettings) => (date: PlainDate.PlainDate): boolean => {
  const weekday = PlainDate.isoWeekday(date)
  return Recurrence.$match(recurrence, {
    Weekly: ({ days }) => Arr.contains(days, weekday),
    Parity: ({ days, even }) => {
      if (!Arr.contains(days, weekday)) return false
      const { week, year } = IsoWeek.weekOf(date)
      return Option.match(parityOffset(parity, year), {
        onNone: () => false,
        onSome: (offset) => (week + offset) % 2 === (even ? 0 : 1)
      })
    },
    NthOfMonth: ({ day, n }) => weekday === day && Math.ceil(PlainDate.toParts(date).day / 7) === n,
    EveryFourWeeks: ({ anchor }) => {
      const days = PlainDate.daysBetween(anchor, date)
      return days >= 0 && days % 28 === 0
    },
    Listed: ({ dates }) => Arr.contains(dates, date)
  })
}

/** Christmas Day, Boxing Day and New Year's Day, when bulky waste is not collected. */
export const isHoliday = (date: PlainDate.PlainDate): boolean => ["12-25", "12-26", "01-01"].includes(date.slice(5))

/** The days in `[from, to]` (inclusive, at most a few hundred) a dated reading collects on. */
export const datesOf = (
  reading: {
    readonly recurrence: Recurrence
    readonly skipsHolidays: boolean
    readonly skips?: ReadonlyArray<PlainDate.PlainDate>
  },
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate },
  parity: ParitySettings
): ReadonlyArray<PlainDate.PlainDate> => {
  const count = PlainDate.daysBetween(range.from, range.to) + 1
  const days = Arr.makeBy(Math.max(count, 0), (i) => PlainDate.addDays(range.from, i))
  const collects = collectsOn(reading.recurrence, parity)
  const skips = reading.skips ?? []
  return Arr.filter(days, (date) =>
    collects(date) && !(reading.skipsHolidays && isHoliday(date)) && !Arr.contains(skips, date))
}
