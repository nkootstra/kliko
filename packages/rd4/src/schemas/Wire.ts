/**
 * The JSON that Rd4's public calendar API returns, as the SDK reads it. Only
 * the fields Kliko needs are declared; the rest (the month number, the
 * success code) is ignored.
 *
 * Observed December 2026 on `data.rd4.nl/api/v1/waste-calendar`, the API
 * behind Rd4's own calendar page (`mijn.rd4.nl/kalender`) and the Geul en
 * Maas one (`mijnafval.maastricht.nl/kalender`). See the README, "What the
 * live API does".
 */
import { PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

/** One pickup: a day and Rd4's code for the stream (`residual_waste`, `gft`, `best_bag`). */
export const Entry = Schema.Struct({
  date: PlainDate.PlainDate,
  type: Schema.NonEmptyString
})
export interface Entry extends Schema.Schema.Type<typeof Entry> {}

/**
 * `GET /waste-calendar` with status 200: one calendar year for the address.
 * The entries come in one nested list (`items[0]`); the SDK reads every list.
 * `info_text` is a note Rd4 can show above the calendar (empty in every
 * sample so far); it is not kept.
 */
export const CalendarResponse = Schema.Struct({
  success: Schema.Literal(true),
  data: Schema.Struct({
    items: Schema.Array(Schema.Array(Entry))
  })
})
export interface CalendarResponse extends Schema.Schema.Type<typeof CalendarResponse> {}

/**
 * `GET /waste-calendar` with status 422: Rd4 refuses, with a Dutch message
 * and always `code: 0`. Only the message tells the refusals apart (see
 * {@link Refusal}); a validation failure adds `data.errors`.
 */
export const RefusalBody = Schema.Struct({
  success: Schema.Literal(false),
  message: Schema.String
})
export interface RefusalBody extends Schema.Schema.Type<typeof RefusalBody> {}

/** "We kunnen geen adres vinden voor de ingevulde gegevens.": no such address (or letter, or addition). */
export const NO_ADDRESS = "We kunnen geen adres vinden"

/** "Er is geen kalender gevonden voor dit jaartal.": the address exists, the year is not published. */
export const NO_YEAR = "Er is geen kalender gevonden voor dit jaartal"

/**
 * The refusals the SDK knows. Anything else (a validation failure, a new
 * message) is not one of them: the SDK treats it as an upstream error, never
 * as "not found" or "not published".
 */
export type Refusal = "NoAddress" | "NoYear"

export const refusalOf = (body: RefusalBody): Refusal | null => {
  const message = body.message.trim()
  return message.startsWith(NO_ADDRESS) ? "NoAddress" : message.startsWith(NO_YEAR) ? "NoYear" : null
}
