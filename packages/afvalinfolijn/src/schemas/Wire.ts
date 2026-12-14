/**
 * The JSON that GSD's Afvalinfolijn API returns, as the SDK reads it. Only the
 * fields Kliko needs are declared; the rest (the request echo, the stream's
 * texts, colours and icons, the route and zone of a day) is ignored.
 *
 * Observed December 2026 on `POST https://api.afvalinfolijn.nl/`, the API
 * behind GSD's Afvalinfolijn app (Bergen (L)) and Afvalinzicht app
 * (Oosterhout). Every request is one JSON body, `{"Request":{"cmd":N,"info":{…}}}`,
 * and every answer is HTTP 200 with `response.ResponseCode` `"00"` when it
 * worked. See the README, "What the live API does".
 */
import { PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

/**
 * The commands the SDK sends, numbered as the apps number them:
 * - `1`: the addresses at a postcode and house number (with letter or addition when given). No password: the apps' "log in" is choosing an address.
 * - `3`: the municipality's waste streams, an id and a name each.
 * - `4`: the address's pickup days, a stream id and a day each.
 */
export const Command = Schema.Literals([1, 3, 4])
export type Command = typeof Command.Type

/** Command 1's `info`: the postcode, and the number with letter and addition each after a space (`"12 A 2"`). */
export const AddressInfo = Schema.Struct({
  adr_postcode: Schema.String,
  adr_huisnr: Schema.String
})

/** Command 3's and 4's `info`: GSD's municipality and address ids. */
export const IdsInfo = Schema.Struct({
  adm_id: Schema.Int,
  adr_id: Schema.Int
})

/** Every request: `{"Request":{"cmd":N,"info":{…}}}`. */
export const RequestBody = Schema.Struct({
  Request: Schema.Struct({
    cmd: Command,
    info: Schema.Union([AddressInfo, IdsInfo])
  })
})
export interface RequestBody extends Schema.Schema.Type<typeof RequestBody> {}

/** `response`: `"00"` means the command worked; any other code fails to decode, an upstream failure. */
export const Status = Schema.Struct({
  ResponseCode: Schema.Literal("00")
})

/** A text field that may also come as `null`; read as the empty string. */
const Text = Schema.Union([Schema.String, Schema.Null])

/**
 * One row of command 1: an address the API knows, with GSD's ids for it.
 * `adm_id` is the municipality on GSD's platform (Bergen (L) 42, Oosterhout
 * 57), `adr_id` the address. Neither is ever logged. The postcode comes as
 * `1234AB` or `1234 AB`, the number as text.
 */
export const AddressRow = Schema.Struct({
  adm_id: Schema.Int,
  adr_id: Schema.Int,
  adr_postcode: Schema.String,
  adr_huisnummer: Schema.Union([Schema.String, Schema.Int]),
  adr_huisletter: Text,
  adr_toevoeging: Text,
  adr_straat: Text,
  adr_plaats: Text
})
export interface AddressRow extends Schema.Schema.Type<typeof AddressRow> {}

/** Command 1's answer: the matching rows, none when the API does not know the address. */
export const AddressesAnswer = Schema.Struct({
  response: Status,
  adressen: Schema.Array(AddressRow)
})
export interface AddressesAnswer extends Schema.Schema.Type<typeof AddressesAnswer> {}

/** One waste stream: GSD's id and the name residents see (`Restafval`, `GFT+E afval`). */
export const StreamRow = Schema.Struct({
  fra_id: Schema.Int,
  fra_name: Schema.String
})
export interface StreamRow extends Schema.Schema.Type<typeof StreamRow> {}

/** Command 3's answer. A municipality on the platform always has streams; none means the ids are not GSD's. */
export const StreamsAnswer = Schema.Struct({
  response: Status,
  afvalstromen: Schema.Array(StreamRow)
})
export interface StreamsAnswer extends Schema.Schema.Type<typeof StreamsAnswer> {}

/** One pickup: a stream id and the day, `2027-01-04T00:00:00`. */
export const DayRow = Schema.Struct({
  fra_id: Schema.Int,
  rtd_datum: PlainDate.PlainDateFromUpstream
})
export interface DayRow extends Schema.Schema.Type<typeof DayRow> {}

/** Command 4's answer: the days from today, about a year ahead (a rolling window, not a published year). */
export const DaysAnswer = Schema.Struct({
  response: Status,
  inzameldagen: Schema.Array(DayRow)
})
export interface DaysAnswer extends Schema.Schema.Type<typeof DaysAnswer> {}

/** One day the SDK reports: the date and the stream's name (and GSD's id for it, never shown). */
export const Entry = Schema.Struct({
  date: PlainDate.PlainDate,
  stream: Schema.String,
  streamId: Schema.Int
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}
