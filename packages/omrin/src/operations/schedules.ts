/**
 * The calendar of an address: the result page of Omrin's form, every year it
 * lists at once (2026 and 2027 in December 2026).
 *
 * Omrin lists a tab for the coming year before every route in it is dated
 * (some homes on Ameland and Schiermonnikoog in December 2026). Such a year
 * adds no day, and must never read as "no pickups": the SDK reports only days
 * Omrin lists and never extends a pattern, and `knownUntil` in the core ends
 * the calendar at the last day listed, so the undated year is a gap. A stream
 * without days has none at the door (a shared container, say), and is left
 * out.
 *
 * Each call opens its own session, looks the address up again, sends the form
 * and confirms the result page names the address sent (see
 * `findAddresses.ts`), so the days are always those of the address asked for.
 */
import { type Collector, InvalidParameters, type PickupSchedule, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Year } from "../schemas/Page.ts"
import * as OmrinPickupType from "../schemas/PickupType.ts"
import { enter, keyFromId } from "./findAddresses.ts"
import type { Sessions } from "./session.ts"

export type SchedulesError = InvalidParameters | UpstreamError

/**
 * Maps streams to types, keeps the range, merges duplicate days and groups by
 * type, in a fixed order. A schedule quotes its put-out rule only when every
 * stream behind its days states one (each sentence once): two streams of one
 * type where one says nothing get none. Pure, so the rules are tested without
 * HTTP.
 */
export const toSchedules = (
  years: ReadonlyArray<Year>,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
): ReadonlyArray<PickupSchedule> => {
  const pickups = Arr.flatMap(years, (year) =>
    Arr.flatMap(year.streams, (stream) => {
      const type = OmrinPickupType.fromStream(stream)
      const putOut = OmrinPickupType.putOutOf(type, stream.note)
      return Arr.map(Arr.filter(stream.days, (date) => date >= range.from && date <= range.to), (date) => ({ type, putOut, date }))
    }))
  const byType = Arr.groupBy(pickups, (pickup) => PickupType.key(pickup.type))
  return Arr.sort(
    Arr.map(Record.values(byType), (group): PickupSchedule => {
      const stated = Option.all(Arr.map(group, (pickup) => pickup.putOut))
      const schedule = {
        type: Arr.headNonEmpty(group).type,
        dates: Arr.dedupe(Arr.sort(Arr.map(group, (pickup) => pickup.date), PlainDate.Order))
      }
      return Option.match(stated, {
        onNone: () => schedule,
        onSome: (rules) => ({
          ...schedule,
          putOut: { from: "SameDay", instruction: Arr.dedupe(Arr.map(rules, (rule) => rule.instruction)).join(" ") }
        })
      })
    }),
    OmrinPickupType.ScheduleOrder
  )
}

/**
 * The pickups for an address between two dates (inclusive), grouped by type.
 * Days Omrin has not published are simply absent.
 */
export const schedules = (sessions: Sessions) =>
  Effect.fn("Omrin.schedules")(function*(
    query: Collector.ScheduleQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, SchedulesError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    const key = yield* keyFromId(query.addressId)
    const entered = yield* Effect.flatMap(sessions, (session) => enter(session, key))
    // Found before, so a home Omrin no longer knows is not "no pickups": the calendar can't be read.
    if (Option.isNone(entered)) {
      return yield* new UpstreamDecodeError({ operation: "result", issue: "Omrin no longer knows this address", reason: "addressGone" })
    }
    const result = toSchedules(entered.value.calendar.years, query)
    const unknown = Arr.filter(result, (s) => PickupType.PickupType.guards.Unknown(s.type))
    if (Arr.isReadonlyArrayNonEmpty(unknown)) {
      yield* Effect.logDebug("omrin streams without a rule").pipe(
        Effect.annotateLogs({ types: Arr.map(unknown, (s) => PickupType.key(s.type)).join(", ") })
      )
    }
    return result
  })
