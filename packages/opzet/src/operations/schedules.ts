/**
 * `GET /rest/adressen/{bagid}/afvalstromen` and
 * `GET /rest/adressen/{bagid}/kalender/{year}`, joined into pickup schedules
 * for a date range.
 *
 * Opzet publishes a calendar per year; Kliko asks for date ranges. The
 * bridge lives here:
 *
 * 1. Every calendar year the range touches is fetched (December to January
 *    takes two), alongside the address's waste streams, all at once.
 * 2. A year's calendar spills a few days into its neighbours (2027's starts
 *    in the last week of 2026), so the years overlap: entries are merged and
 *    de-duplicated by stream and day.
 * 3. Each entry is joined with its stream and mapped to a `PickupType`. An
 *    entry whose stream is missing is kept as `Unknown`, never guessed.
 * 4. Only days inside the range remain, grouped by type and sorted.
 * 5. A stream the registry lists as not dated yet (`undated`), with no day
 *    from 1 January of the current year in any year fetched, is returned as
 *    unresolved (`not_published`): the collection exists, its days are not
 *    published. Last year's days (fetched in January and February, for the
 *    Calendar's look-back) do not date it.
 *
 * A year upstream has not published is `[]`: it adds nothing, and nothing is
 * extrapolated. So the last date returned is the last date published, which
 * is what `Calendar.knownUntil` reports.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { type Collector, InvalidParameters, type PickupSchedule, PickupType, PlainDate, unresolvedSchedule } from "@kliko/core"
import { UpstreamDecodeError, type UpstreamError } from "../errors.ts"
import * as OpzetPickupType from "../schemas/PickupType.ts"
import * as Wire from "../schemas/Wire.ts"
import type { Caller } from "./request.ts"

export interface ScheduleTarget {
  readonly id: string
  readonly host: string
  /** This deployment's own icon mappings, over the shared ones. */
  readonly icons: OpzetPickupType.IconMapping
  /** Its rules by stream title, after the icons. */
  readonly titles: ReadonlyArray<OpzetPickupType.TitleRule>
  /** Icons of collections it lists but has not dated yet (see `Deployment.undated`). */
  readonly undated: ReadonlyArray<string>
}

export type SchedulesError = InvalidParameters | UpstreamError

const isPlainDate = Schema.is(PlainDate.PlainDate)

/** The calendar years from `from` through `to`. */
export const yearsOf = (from: PlainDate.PlainDate, to: PlainDate.PlainDate): Arr.NonEmptyReadonlyArray<number> =>
  Arr.range(PlainDate.toParts(from).year, PlainDate.toParts(to).year)

interface Entry {
  readonly streamId: number
  readonly date: PlainDate.PlainDate
}

/**
 * Joins entries with their streams, keeps the range, merges duplicates and
 * groups by type. Pure, so the year-merging rules are tested without HTTP.
 */
export const toSchedules = (
  streams: ReadonlyArray<Wire.Stream>,
  entries: ReadonlyArray<Entry>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate },
  icons: OpzetPickupType.IconMapping,
  titles: ReadonlyArray<OpzetPickupType.TitleRule> = [],
  undated: ReadonlyArray<string> = [],
  /**
   * The first day whose entries count as dating an `undated` stream: 1 January of the current year.
   * The schedule window reaches back into last year from January to early March (the Calendar's
   * look-back), and a stream dated last year but not this year is still not dated.
   */
  since?: PlainDate.PlainDate
): ReadonlyArray<PickupSchedule> => {
  // None: a stream the registry says is not a collection (a repair café); its days are left out.
  const typeOf = (streamId: number): Option.Option<PickupType.PickupType> =>
    Option.match(Arr.findFirst(streams, (stream) => stream.id === streamId), {
      onSome: (stream) => OpzetPickupType.fromStream(stream, icons, titles),
      onNone: () => Option.some(OpzetPickupType.missingStream(streamId))
    })
  const inRange = Arr.filter(entries, (entry) => entry.date >= range.from && entry.date <= range.to)
  const pickups = Arr.getSomes(
    Arr.map(inRange, (entry) => Option.map(typeOf(entry.streamId), (type) => ({ type, date: entry.date })))
  )
  const byType = Arr.groupBy(pickups, (pickup) => PickupType.key(pickup.type))
  const dated = Arr.map(Record.values(byType), (group): PickupSchedule => ({
    type: Arr.headNonEmpty(group).type,
    dates: Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
  }))
  // Listed, not dated yet: no day from `since` in any year fetched (not only the range) for any stream of its type.
  const current = since === undefined ? entries : Arr.filter(entries, (entry) => entry.date >= since)
  const datedTypes = Arr.map(Arr.getSomes(Arr.map(current, (entry) => typeOf(entry.streamId))), PickupType.key)
  const notYet = Arr.filter(streams, (stream) => Arr.contains(undated, (stream.icon ?? "").trim().toLowerCase()))
  const unresolved = Arr.getSomes(Arr.map(notYet, (stream) => OpzetPickupType.fromStream(stream, icons, titles)))
  const pending = Arr.dedupeWith(
    Arr.filter(unresolved, (type) => !Arr.contains(datedTypes, PickupType.key(type))),
    (a: PickupType.PickupType, b: PickupType.PickupType) => PickupType.key(a) === PickupType.key(b)
  )
  return Arr.sort(
    [...dated, ...Arr.map(pending, (type) => unresolvedSchedule(type, "not_published"))],
    OpzetPickupType.ScheduleOrder
  )
}

/** Calendar entries with a date upstream wrote as a real day; others are dropped (and logged by the caller). */
const readEntries = (list: ReadonlyArray<Wire.CalendarEntry>): ReadonlyArray<Entry> =>
  Arr.flatMap(list, (entry): ReadonlyArray<Entry> => {
    const date = entry.ophaaldatum.slice(0, 10)
    return isPlainDate(date) ? [{ streamId: entry.afvalstroom_id, date }] : []
  })

/**
 * The pickups for an address between two dates (inclusive), grouped by type.
 * An unknown BAG id yields an empty list, as upstream answers `[]` for it.
 */
export const schedules = (caller: Caller, target: ScheduleTarget) =>
  Effect.fn("Opzet.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const address = `/rest/adressen/${encodeURIComponent(query.addressId)}`
    const years = yearsOf(query.from, query.to)
    const calendar = (year: number) =>
      caller({ operation: "calendar", host: target.host, path: `${address}/kalender/${year}`, response: Wire.CalendarList })
    const [streams, calendars] = yield* Effect.all([
      caller({ operation: "streams", host: target.host, path: `${address}/afvalstromen`, response: Wire.StreamList }),
      Effect.forEach(years, calendar, { concurrency: "unbounded" })
    ], { concurrency: "unbounded" })
    const today = yield* PlainDate.today()
    const current = PlainDate.toParts(today).year
    const initial = Arr.flatten(calendars)
    // Spaarnelanden sometimes returns a partial or empty year. Only calendars supply pickups.
    const eligible = target.id === "spaarnelanden"
      ? Arr.filter(years, (year) => year === current || year === current + 1)
      : []
    const empty = Arr.filter(years, (year, i) => Arr.contains(eligible, year) && calendars[i]?.length === 0)
    const next = eligible.length === 0 ? [] : Arr.flatMap(streams, (stream) => {
      const date = stream.ophaaldatum?.slice(0, 10)
      return isPlainDate(date) && date >= today && date >= query.from && date <= query.to
        ? [{ streamId: stream.id, date }]
        : []
    })
    const overlaps = (rows: ReadonlyArray<Wire.CalendarEntry>, year: number) =>
      Arr.some(rows, (e) => e.ophaaldatum >= today && e.ophaaldatum.startsWith(`${year}-`))
    const missing = (rows: ReadonlyArray<Wire.CalendarEntry>, e: Entry) =>
      !Arr.some(rows, (row) => row.afvalstroom_id === e.streamId && row.ophaaldatum.slice(0, 10) === e.date)
    const recheck = Arr.filter(eligible, (year) =>
      (Arr.contains(empty, year) && overlaps(initial, year)) ||
      Arr.some(next, (e) => PlainDate.toParts(e.date).year === year && missing(initial, e)))
    // The first recheck may reveal an overlap into an empty neighbouring year.
    const recovered = recheck.length === 0 ? [] : Arr.flatten(yield* Effect.forEach(recheck, calendar))
    const neighbour = Arr.findFirst(empty, (year) => !Arr.contains(recheck, year) && overlaps(recovered, year))
    const raw = Option.isSome(neighbour)
      ? [...initial, ...recovered, ...yield* calendar(neighbour.value)]
      : recovered.length === 0 ? initial : [...initial, ...recovered]
    if (Arr.some(next, (e) => Arr.contains(recheck, PlainDate.toParts(e.date).year) && missing(raw, e))) {
      return yield* new UpstreamDecodeError({ operation: "calendar", issue: "a stream's next day is missing after rechecking the calendar" })
    }
    const entries = readEntries(raw)
    if (entries.length < raw.length) {
      // Visible, never fatal: one malformed day must not cost the rest of the calendar.
      yield* Effect.logWarning("opzet calendar entries with an unreadable date were skipped").pipe(
        Effect.annotateLogs({ host: target.host, skipped: raw.length - entries.length })
      )
    }
    const since = PlainDate.firstOfYear(current)
    return toSchedules(streams, entries, query, target.icons, target.titles, target.undated, since)
  })
