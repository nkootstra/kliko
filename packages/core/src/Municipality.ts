/**
 * Dutch municipalities (gemeenten), by their CBS code. Collectors declare the
 * municipalities they serve, and the `Calendar` routes an address to the
 * collector that serves its municipality, so an address only ever goes to one
 * provider.
 */
import * as Schema from "effect/Schema"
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
