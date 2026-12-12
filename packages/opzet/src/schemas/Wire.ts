/**
 * The upstream wire format. Internal: callers see the domain types in
 * `@kliko/core`.
 *
 * Observed facts (live API, December 2026, every verified deployment):
 * - Every reply is a bare JSON array: no envelope, no status flag. An unknown
 *   address is `[]` with HTTP 200, as is a year without a calendar.
 * - `GET /adressen/{postcode}:{number}` returns every unit at that number:
 *   letters and additions are not filtered upstream.
 * - `bagid` is a string (the BAG id, 16 digits with leading zeros); it is
 *   kept as an opaque string and never turned into a number.
 * - `gemeenteId` is the CBS municipality code as a number (`405` for Hoorn).
 * - Stream ids differ per deployment; a stream is identified by its `icon`.
 *
 * Only the fields the SDK uses are decoded; the rest (coordinates, SVG icon
 * data, page content) are ignored, which is Schema's default for unknown keys.
 */
import * as Schema from "effect/Schema"

/** A string that may also come as `null` or be left out: read as "". */
const OptionalText = Schema.optionalKey(Schema.NullOr(Schema.String))

export const AddressData = Schema.Struct({
  bagid: Schema.String,
  postcode: Schema.String,
  huisnummer: Schema.Union([Schema.Number, Schema.String]),
  huisletter: OptionalText,
  toevoeging: OptionalText,
  straat: OptionalText,
  woonplaats: OptionalText,
  gemeenteId: Schema.optionalKey(Schema.NullOr(Schema.Number))
})
export interface AddressData extends Schema.Schema.Type<typeof AddressData> {}

export const AddressList = Schema.Array(AddressData)

/** One waste stream (afvalstroom) at an address. */
export const Stream = Schema.Struct({
  id: Schema.Number,
  title: Schema.String,
  icon: OptionalText,
  /** The next pickup of this stream, when upstream knows one. */
  ophaaldatum: Schema.optionalKey(Schema.NullOr(Schema.String))
})
export interface Stream extends Schema.Schema.Type<typeof Stream> {}

export const StreamList = Schema.Array(Stream)

/** One pickup: a stream on a day. */
export const CalendarEntry = Schema.Struct({
  afvalstroom_id: Schema.Number,
  ophaaldatum: Schema.String
})
export interface CalendarEntry extends Schema.Schema.Type<typeof CalendarEntry> {}

export const CalendarList = Schema.Array(CalendarEntry)
