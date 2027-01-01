/**
 * An entry's `endsBeforeTree` rule (see `Registry.ts`): the regular bins whose last listed day comes before the home's
 * last listed Christmas-tree day, returned as collections without further days (`no_further_days`) beside the days
 * the listing has, as Ximmio's and Omrin's `leftOut` return the types their calendars leave out.
 *
 * BurgerPortaal lists days from today only, so the rule never compares years: it reads the listing as it is. A
 * calendar stored in December and served in January is judged as it was stored (its December bin days still come
 * before the tree day), a fresh one as the portal lists it then (only the tree left: `no_bin_day_confirmed`).
 */
import { type PickupSchedule, PickupType, PlainDate, unresolvedSchedule } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import type { EndsBeforeTree } from "../Registry.ts"

/** A regular bin, as the `Calendar`'s `no_bin_day_confirmed` counts one: a kerbside type other than the tree. */
const isBin = (type: PickupType.PickupType): boolean => PickupType.isKerbside(type) && !PickupType.PickupType.guards.Tree(type)

/** Whether the entry declares the rule for the municipality BurgerPortaal places the address in. */
export const declaredFor = (rules: ReadonlyArray<EndsBeforeTree> | undefined, municipalityCode: string): boolean =>
  Arr.some(rules ?? [], (rule) => rule.municipality.code === municipalityCode)

/** The bins of this home's listing that end before its last tree day, one undated schedule per type. */
export const endedBeforeTree = (schedules: ReadonlyArray<PickupSchedule>): ReadonlyArray<PickupSchedule> => {
  const dated = Arr.filter(schedules, (s) => Arr.isReadonlyArrayNonEmpty(s.dates))
  const lastTree = Arr.last(Arr.sort(Arr.flatMap(dated, (s) => PickupType.PickupType.guards.Tree(s.type) ? s.dates : []), PlainDate.Order))
  return Option.match(lastTree, {
    onNone: () => [],
    onSome: (tree) =>
      Arr.flatMap(dated, (s) => isBin(s.type) && Arr.every(s.dates, (date) => date < tree) ? [unresolvedSchedule(s.type, "no_further_days")] : [])
  })
}
