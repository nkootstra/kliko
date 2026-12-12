/**
 * The JSON that ROVA's public API returns, as the SDK reads it. Only the
 * fields Kliko needs are declared; the rest (ROVA's own address id `koad`,
 * coordinates, notification texts) is ignored and never kept.
 *
 * Observed December 2026 on `www.rova.nl`, the API behind ROVA's own
 * calendar page (see the README, "What the live API does").
 */
import { PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"

/** `GET /api/address`: the address ROVA knows, and the municipality it puts it in. */
export const AddressResponse = Schema.Struct({
  /** ROVA's own number for the municipality, not the CBS code (see `Registry.ts`). */
  municipalityId: Schema.Int,
  municipality: Schema.String,
  /** `1234AB`. */
  postalCodeFull: Schema.String,
  street: Schema.String,
  /** In capitals: `ZWOLLE`. */
  city: Schema.String,
  houseNumber: Schema.Int,
  /** The letter and addition together (`A`, `A2`), or null. */
  addition: Schema.NullOr(Schema.String)
})
export interface AddressResponse extends Schema.Schema.Type<typeof AddressResponse> {}

/** `GET /api/my-rova/grip/location`'s 500 for an address it does not know. Any other 500 is an error. */
export const GripInvalidAddressBody = Schema.Struct({ code: Schema.Literal("ADDRESS_INVALID") })

/**
 * `GET /api/my-rova/grip/location`: the GRIP-wagen stop nearest the address,
 * and the days it is there. ROVA lists only the next few weeks of days
 * (`fullSchedule`) and the next visit (`nextDate`, which can lie past them).
 * The stop's name, place and hours are ignored: Kliko reports the days only.
 * A municipality without a GRIP-wagen answers 204 with no body.
 */
export const GripLocation = Schema.Struct({
  nextDate: Schema.NullOr(Schema.Struct({ date: PlainDate.PlainDate })),
  fullSchedule: Schema.Array(PlainDate.PlainDate)
})
export interface GripLocation extends Schema.Schema.Type<typeof GripLocation> {}

/** `GET /api/address`'s 404 for an address it does not know. Any other 404 is an error. */
export const UnknownAddressBody = Schema.Struct({ error: Schema.Literal("adres_niet_gevonden") })

/**
 * A pickup day, written `2027-01-13T00:00:00Z`. Despite the `Z`, it is the
 * local calendar day (weekly pickups fall on one weekday all year, winter and
 * summer), so the SDK takes the date part. Any other time fails to decode:
 * the SDK would rather say it cannot read the calendar than shift a day.
 */
export const RovaDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T00:00:00Z$/, { expected: "a day like 2027-01-13T00:00:00Z" })
).pipe(
  Schema.decodeTo(PlainDate.PlainDate, {
    decode: SchemaGetter.transform((input: string) => input.slice(0, 10)),
    encode: SchemaGetter.transform((date: string) => `${date}T00:00:00Z`)
  })
)

/** The waste stream of a calendar entry: a short code (`GFT`, `PMDZAK`) and ROVA's own name for it. */
export const WasteType = Schema.Struct({
  code: Schema.String,
  title: Schema.String
})
export interface WasteType extends Schema.Schema.Type<typeof WasteType> {}

export const CalendarEntry = Schema.Struct({
  date: RovaDate,
  wasteType: WasteType
})
export interface CalendarEntry extends Schema.Schema.Type<typeof CalendarEntry> {}

/**
 * `GET /api/waste-calendar/year`: the entries for that year, and for the next
 * one too when the year asked is the current one and the next is published.
 * An address ROVA does not know is an empty list, so an empty list proves
 * nothing on its own.
 */
export const CalendarResponse = Schema.Array(CalendarEntry)
