/**
 * A calendar date with no time and no time zone, such as `2026-12-04`.
 *
 * Twente Milieu publishes pickup *days*, not instants: the API sends
 * `2026-12-04T00:00:00` with no offset. Treating that as an instant (the old
 * `new Date(...)` code) shifts it by the server's offset and can land on the
 * wrong day around midnight. `PlainDate` keeps it a date, and the brand stops it
 * from being mixed up with a `DateTime`.
 *
 * Date arithmetic is integer arithmetic on "epoch days" (days since
 * 1970-01-01), so it is exact and never touches a time zone. Only {@link today}
 * and {@link atLocalTime} involve a zone, always `Europe/Amsterdam` by default.
 */
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Ord from "effect/Order"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** The zone every Twente Milieu date belongs to. */
export const AMSTERDAM = "Europe/Amsterdam"

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return leap ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

const isValidIsoDate = (input: string): boolean => {
  const match = ISO_DATE.exec(input)
  if (match === null) return false
  const year = globalThis.Number(match[1])
  const month = globalThis.Number(match[2])
  const day = globalThis.Number(match[3])
  return year >= 1 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
}

/** A valid ISO calendar date, `YYYY-MM-DD`, in years 0001 to 9999. */
export const PlainDate = Schema.String.check(
  Schema.makeFilter(isValidIsoDate, { expected: "a calendar date formatted as YYYY-MM-DD" })
).pipe(Schema.brand("PlainDate"))
export type PlainDate = typeof PlainDate.Type

/** A pickup day. Same representation as {@link PlainDate}; named for intent. */
export type PickupDate = PlainDate

/**
 * Decodes the upstream `2026-12-04T00:00:00` (or a bare `2026-12-04`) into a
 * {@link PlainDate} by taking the date part. Any time part is ignored on
 * purpose: the API means "this day", whatever clock time it writes.
 */
export const PlainDateFromUpstream = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}(T[0-9:.]+)?$/, { expected: "an upstream date like 2026-12-04T00:00:00" })
).pipe(
  Schema.decodeTo(PlainDate, {
    decode: SchemaGetter.transform((input: string) => input.slice(0, 10)),
    encode: SchemaGetter.transform((date: string) => `${date}T00:00:00`)
  })
)

const pad = (value: number, width: number): string => String(value).padStart(width, "0")

const makeUnchecked = (year: number, month: number, day: number): PlainDate =>
  PlainDate.make(`${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`, { disableChecks: true })

/** Year, month (1-12) and day of a date. */
export const toParts = (date: PlainDate): { readonly year: number; readonly month: number; readonly day: number } => ({
  year: globalThis.Number(date.slice(0, 4)),
  month: globalThis.Number(date.slice(5, 7)),
  day: globalThis.Number(date.slice(8, 10))
})

/** Builds a date from parts, or `None` when they don't name a real day. */
export const fromParts = (parts: { readonly year: number; readonly month: number; readonly day: number }): Option.Option<PlainDate> =>
  Number.isInteger(parts.year) && Number.isInteger(parts.month) && Number.isInteger(parts.day) &&
    parts.year >= 1970 && parts.year <= 9999 && parts.month >= 1 && parts.month <= 12 &&
    parts.day >= 1 && parts.day <= daysInMonth(parts.year, parts.month)
    ? Option.some(makeUnchecked(parts.year, parts.month, parts.day))
    : Option.none()

/** Days since 1970-01-01 (Howard Hinnant's `days_from_civil`). */
export const toEpochDay = (date: PlainDate): number => {
  const { year, month, day } = toParts(date)
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yearOfEra = y - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

/** Inverse of {@link toEpochDay} (`civil_from_days`). */
export const fromEpochDay = (epochDay: number): PlainDate => {
  const z = epochDay + 719468
  const era = Math.floor(z / 146097)
  const dayOfEra = z - era * 146097
  const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365)
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const mp = Math.floor((5 * dayOfYear + 2) / 153)
  const day = dayOfYear - Math.floor((153 * mp + 2) / 5) + 1
  const month = mp < 10 ? mp + 3 : mp - 9
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0)
  return makeUnchecked(year, month, day)
}

/** `date` plus `days` (negative to go back). */
export const addDays = (date: PlainDate, days: number): PlainDate => fromEpochDay(toEpochDay(date) + days)

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: PlainDate, to: PlainDate): number => toEpochDay(to) - toEpochDay(from)

/** ISO weekday: 1 = Monday … 7 = Sunday. 1970-01-01 was a Thursday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

const ISO_WEEKDAYS: ReadonlyArray<IsoWeekday> = [1, 2, 3, 4, 5, 6, 7]

export const isoWeekday = (date: PlainDate): IsoWeekday =>
  ISO_WEEKDAYS[(((toEpochDay(date) + 3) % 7) + 7) % 7] ?? 7

/** Lexicographic order equals chronological order for `YYYY-MM-DD`. */
export const Order: Ord.Order<PlainDate> = Ord.String

/** The calendar date of an instant, as seen in `zone`. */
export const fromDateTime = (dateTime: DateTime.DateTime, zone: DateTime.TimeZone): PlainDate => {
  const parts = DateTime.toParts(DateTime.setZone(dateTime, zone))
  return makeUnchecked(parts.year, parts.month, parts.day)
}

/**
 * The Amsterdam zone. Every Workers/Node/Bun runtime ships its tz data.
 * Made on first use, not when the module loads: building the `Intl` formatter
 * behind it is a noticeable part of a Worker's cold start, and requests that
 * never read a date (`initialize`, `tools/list`) need not pay for it. Effect
 * keeps every zone it makes, so later calls return the same zone.
 *
 * {@link today} and {@link nowLocalTime} resolve the default zone when their
 * Effect runs, not when it is built, so a layer may build one of them without
 * making the zone.
 */
export const amsterdam = (): DateTime.TimeZone => DateTime.zoneMakeNamedUnsafe(AMSTERDAM)

/** Today in `zone` (default Amsterdam), read from the `Clock`, so tests can move it. */
export const today = (zone?: DateTime.TimeZone): Effect.Effect<PlainDate> =>
  Effect.map(DateTime.now, (now) => fromDateTime(now, zone ?? amsterdam()))

/** The wall-clock time of an instant, as seen in `zone`, as `HH:MM`. */
export const localTimeOf = (dateTime: DateTime.DateTime, zone: DateTime.TimeZone): string => {
  const parts = DateTime.toParts(DateTime.setZone(dateTime, zone))
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`
}

/** The wall-clock time now in `zone` (Amsterdam by default), as `HH:MM`. */
export const nowLocalTime = (zone?: DateTime.TimeZone): Effect.Effect<string> =>
  Effect.map(DateTime.now, (now) => localTimeOf(now, zone ?? amsterdam()))

/**
 * The instant at which the wall clock in `zone` shows `hours:minutes` on `date`.
 * Around a DST change Effect resolves skipped or repeated wall times to a real
 * instant; reminder times (19:00, 21:30, 06:00) never fall in a gap in
 * Europe/Amsterdam, where changes happen at 02:00/03:00.
 */
export const atLocalTime = (
  date: PlainDate,
  time: { readonly hours: number; readonly minutes: number },
  zone: DateTime.TimeZone = amsterdam()
): DateTime.Zoned => {
  const { year, month, day } = toParts(date)
  // `adjustForTimeZone` reads the parts as wall-clock time in `zone`. The parts
  // come from a validated date and a fixed time of day, so this cannot fail.
  return DateTime.makeZonedUnsafe(
    { year, month, day, hour: time.hours, minute: time.minutes },
    { timeZone: zone, adjustForTimeZone: true }
  )
}

/** 1 January of a year, for any year a date holds (`toParts(date).year`). Never throws. */
export const firstOfYear = (year: number): PlainDate => makeUnchecked(year, 1, 1)

/** 31 December of a year, for any year a date holds (`toParts(date).year`). Never throws. */
export const lastOfYear = (year: number): PlainDate => makeUnchecked(year, 12, 31)

/** The first day of the date's month. */
export const firstOfMonth = (date: PlainDate): PlainDate => {
  const { year, month } = toParts(date)
  return Option.getOrElse(fromParts({ year, month, day: 1 }), () => date)
}
