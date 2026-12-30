/**
 * A tenant's `leftOut` rules (see `Tenant.ts`): the types a year of its calendar leaves out for a home in one
 * municipality, returned as collections without further days (`no_further_days`) beside the days it does list.
 *
 * Ximmio answers only the days asked for, so a type is judged over the whole year: a question that touches the
 * year is asked from Ximmio over that year too, and only its own days are returned. The rule needs no other year,
 * so it holds after Ximmio drops the old one, and it stops by itself for a home once the type has a day there.
 */
import { type Collector, type PickupSchedule, PickupType, PlainDate, unresolvedSchedule } from "@kliko/core"
import * as Arr from "effect/Array"
import type { LeftOut, Tenant } from "../Tenant.ts"

type Range = Pick<Collector.ScheduleQuery, "from" | "to">

/**
 * The keys whose days count as a listed type's: a combined bin holds it (`GREY_PACKAGES`, Almere's residual and
 * packaging bin). PMD bags and Area's PLASTIC already read as `PACKAGES`.
 */
const HELD_BY: Readonly<Record<LeftOut["types"][number], ReadonlyArray<string>>> = {
  GREY: ["GREY", "GREY_PACKAGES"],
  GREEN: ["GREEN"],
  PACKAGES: ["PACKAGES", "GREY_PACKAGES"]
}

/** A household's own bin: a day of one says the year is published for the home (not a tree round or a drop-off). */
const BINS: ReadonlyArray<string> = ["GREY", "GREEN", "PAPER", "PACKAGES", "GREY_PACKAGES"]

/** The tenant's rules for the municipality the address was found under, whose year the range touches. */
export const rulesFor = (tenant: Pick<Tenant, "leftOut">, query: Collector.ScheduleQuery): ReadonlyArray<LeftOut> =>
  Arr.filter(tenant.leftOut ?? [], (rule) =>
    rule.municipality.code === query.municipality?.code &&
    query.from <= PlainDate.lastOfYear(rule.year) && query.to >= PlainDate.firstOfYear(rule.year))

/** The range to ask Ximmio for: the query's, widened to the whole of each rule's year. */
export const widened = (query: Range, rules: ReadonlyArray<LeftOut>): Range =>
  Arr.reduce(rules, { from: query.from, to: query.to }, (range, rule) => ({
    from: PlainDate.firstOfYear(rule.year) < range.from ? PlainDate.firstOfYear(rule.year) : range.from,
    to: PlainDate.lastOfYear(rule.year) > range.to ? PlainDate.lastOfYear(rule.year) : range.to
  }))

/** The schedules within the query's own days: a type that had days only outside them is dropped. */
export const within = (schedules: ReadonlyArray<PickupSchedule>, query: Range): ReadonlyArray<PickupSchedule> =>
  Arr.flatMap(schedules, (schedule) => {
    const dates = Arr.filter(schedule.dates, (date) => query.from <= date && date <= query.to)
    return schedule.dates.length > 0 && dates.length === 0 ? [] : [{ ...schedule, dates }]
  })

/**
 * The listed types this home's calendar leaves out of a rule's year: the year has a day of a household bin, and
 * none of the type or of a bin that holds it. A year without any such day is not published at all for the home,
 * which `knownUntil` already says.
 */
export const leftOutOf = (schedules: ReadonlyArray<PickupSchedule>, rules: ReadonlyArray<LeftOut>): ReadonlyArray<PickupSchedule> =>
  Arr.flatMap(rules, (rule) => {
    const dated = Arr.filter(schedules, (s) => Arr.some(s.dates, (d) => PlainDate.toParts(d).year === rule.year))
    const keys = Arr.map(dated, (s) => PickupType.key(s.type))
    if (!Arr.some(keys, (key) => Arr.contains(BINS, key))) return []
    return Arr.map(
      Arr.filter(rule.types, (type) => !Arr.some(HELD_BY[type], (key) => Arr.contains(keys, key))),
      (type) => unresolvedSchedule(PickupType.fromKey(type), "no_further_days")
    )
  })
