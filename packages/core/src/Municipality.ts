/**
 * Dutch municipalities (gemeenten), by their CBS code. Collectors declare the
 * municipalities they serve, and the `Calendar` routes an address to the
 * collector that serves its municipality, so an address only ever goes to one
 * provider.
 */
import * as Schema from "effect/Schema"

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

/**
 * A municipality a collector works in but Kliko does not answer for, and why.
 * The reason is shown to people, so it says what to do instead.
 */
export const Exclusion = Schema.Struct({
  municipality: Municipality,
  reason: Schema.NonEmptyString
})
export interface Exclusion extends Schema.Schema.Type<typeof Exclusion> {}
