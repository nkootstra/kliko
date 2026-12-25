/**
 * Dutch municipalities (gemeenten), by their CBS code. Collectors declare the
 * municipalities they serve, and the `Calendar` routes an address to the
 * collector that serves its municipality, so an address only ever goes to one
 * provider.
 */
import * as Schema from "effect/Schema"
import { KnownPickupTypeKey } from "./PickupType.ts"
import { PlainDate } from "./PlainDate.ts"

/** The four-digit CBS municipality code, e.g. `0153` for Enschede. */
export const MunicipalityCode = Schema.String.check(
  Schema.isPattern(/^\d{4}$/, { expected: "a four-digit CBS municipality code" })
).pipe(Schema.brand("MunicipalityCode"))
export type MunicipalityCode = typeof MunicipalityCode.Type

export const Municipality = Schema.Struct({
  code: MunicipalityCode,
  name: Schema.NonEmptyString
})
export interface Municipality extends Schema.Schema.Type<typeof Municipality> {}

/** A municipality from trusted, hand-written data (a registry). */
export const make = (code: string, name: string): Municipality =>
  Municipality.make({ code: MunicipalityCode.make(code), name })

/** A collector outside Kliko, as residents know it, and where they find its calendar. */
export const PreviousCollector = Schema.Struct({
  collector: Schema.String,
  website: Schema.String,
  /** Set when the collector stays and only its calendar moves: the calendar residents use until then. */
  calendar: Schema.optionalKey(Schema.String)
})
export interface PreviousCollector extends Schema.Schema.Type<typeof PreviousCollector> {}

/**
 * A collector's first day in a municipality: Kliko shows its days from then,
 * none before. `previous` collects until then, when the registry names it.
 */
export const PendingStart = Schema.Struct({
  firstDay: PlainDate,
  previous: Schema.optionalKey(PreviousCollector)
})
export interface PendingStart extends Schema.Schema.Type<typeof PendingStart> {}

/**
 * A municipality a collector works in but Kliko does not answer for, and why.
 * The reason is shown to people, so it says what to do instead.
 */
export const Exclusion = Schema.Struct({
  municipality: Municipality,
  reason: Schema.NonEmptyString,
  /** The collector was to start there on a known day (a switched-off collector's start): kept so answers keep the date. */
  starts: Schema.optionalKey(PendingStart)
})
export interface Exclusion extends Schema.Schema.Type<typeof Exclusion> {}

/**
 * A served municipality whose calendar lists only some addresses, the owner's
 * decision: Rotterdam publishes days only for homes with their own bins, and
 * homes on neighbourhood containers (emptied by sensor, no fixed days) are not
 * on it. A real address the calendar does not list is answered as `NotListed`
 * with `reason`, never as "not found" or "no pickups". All three texts are
 * shown to people.
 */
export const Unlisted = Schema.Struct({
  municipality: Municipality,
  /** Who the calendar lists, for the coverage list, e.g. `homes with their own bins only`. */
  listed: Schema.NonEmptyString,
  /** For a real address the calendar does not list: the collector's own reasons, and where to look instead. */
  reason: Schema.NonEmptyString,
  /**
   * For a real unit (a letter or an addition) where Kliko never asks the collector for one, because its answer
   * cannot tell units apart: why Kliko does not answer, in place of `reason`. Never says the calendar leaves the
   * unit out. Absent: a unit gets `reason` like any other address.
   */
  unitReason: Schema.optionalKey(Schema.NonEmptyString),
  /**
   * With every answer for a listed address there: what the calendar leaves
   * out (a stream that goes to a neighbourhood container, say), so a type it
   * does not list is never read as "not collected".
   */
  note: Schema.NonEmptyString
})
export interface Unlisted extends Schema.Schema.Type<typeof Unlisted> {}

/**
 * A served municipality where the collector's calendar does not carry some collections at all (paper collected by
 * local clubs, say), the owner's decision. Kliko never reads such a type's absence as "not collected": `note` is
 * shown with every answer for a home there whose calendar holds no day of these types. A home whose calendar does
 * hold one gets no note. It changes no address answer and no day.
 */
export const Uncarried = Schema.Struct({
  municipality: Municipality,
  types: Schema.NonEmptyArray(KnownPickupTypeKey),
  /** Shown to people: what the calendar does not carry, who collects it, and where to look instead. */
  note: Schema.NonEmptyString
})
export interface Uncarried extends Schema.Schema.Type<typeof Uncarried> {}

/**
 * A served municipality where the collector's calendar may list nothing ahead for a home but its Christmas-tree day
 * (Leiden's portal in December, its next year's bin days not yet published for some homes), the owner's decision.
 * An answer for a home there whose calendar lists no regular bin day from today on (whatever else it lists) carries
 * one undated schedule `no_bin_day_confirmed`: Kliko never reads it as "nothing goes out", and never claims bins it does not know. It
 * changes no address answer and no day.
 */
export const TreeDayOnly = Schema.Struct({ municipality: Municipality })
export interface TreeDayOnly extends Schema.Schema.Type<typeof TreeDayOnly> {}
