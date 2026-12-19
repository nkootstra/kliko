/**
 * The calendar on an address page: the current year's remaining dates and the
 * next year's, as far as the collector has published them.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { type Collector, InvalidParameters, type PickupSchedule, PickupType, PlainDate } from "@kliko/core"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import * as MawPickupType from "../schemas/PickupType.ts"
import type { PageEntry } from "../schemas/Page.ts"
import { pathFromId } from "./findAddresses.ts"
import type { Reader } from "./request.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/**
 * Maps entries to types, keeps the range, drops what is not a collection,
 * merges duplicates and groups by type. Pure, so the rules are tested
 * without HTTP.
 */
export const toSchedules = (
  list: ReadonlyArray<PageEntry>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate },
  own: MawPickupType.Rules
): ReadonlyArray<PickupSchedule> => {
  const inRange = Arr.filter(list, (entry) => entry.date >= range.from && entry.date <= range.to)
  const pickups = Arr.flatMap(inRange, (entry) =>
    Option.match(MawPickupType.fromEntry(entry, own), {
      onNone: () => [],
      onSome: (type) => [{ type, date: entry.date }]
    }))
  const byType = Arr.groupBy(pickups, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => ({
      type: Arr.headNonEmpty(group).type,
      dates: Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
    })),
    MawPickupType.ScheduleOrder
  )
}

/**
 * The pickups for an address between two dates (inclusive), grouped by type.
 * The page holds the current and next calendar year only; dates outside
 * them are simply not published, and `knownUntil` says how far it reaches.
 */
export const schedules = (read: Reader, own: MawPickupType.Rules) =>
  Effect.fn("MijnAfvalwijzer.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const path = yield* pathFromId(query.addressId)
    const page = yield* read(path).pipe(
      // Known when it was looked up, unknown now (the municipality may have left
      // the site): that is not "no pickups", so it is an answer nobody can use.
      Effect.catchTag("PageNotFound", () =>
        Effect.fail(new UpstreamDecodeError({ operation: "schedules", issue: "the site no longer knows this address", reason: "addressGone" })))
    )
    const result = toSchedules(page.entries, query, own)
    const unknown = Arr.filter(result, (s) => PickupType.PickupType.guards.Unknown(s.type))
    if (Arr.isReadonlyArrayNonEmpty(unknown)) {
      yield* Effect.logDebug("mijnafvalwijzer entries with an unmapped type").pipe(
        Effect.annotateLogs({ types: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
      )
    }
    return result
  })
