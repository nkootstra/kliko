/**
 * What Afvalhulp's calendar page holds, as the SDK reads it.
 *
 * `GET /pickup-schedule` is a Livewire page: the component
 * `user.pickup-schedule` carries its whole state in a `wire:snapshot`
 * attribute, JSON in which every PHP array is written as `[value, {"s":
 * "arr"}]`. Its `data` holds every day Afvalhulp has published for the
 * address in the session, by year, month and day, each day with the products
 * collected (`{"product": "GFT", "icon": …}`):
 *
 *     [{"2027": [{"5": [{"2027-05-08": [[[{"product": "GFT", …}, {"s": "arr"}]], {"s": "arr"}]}, {"s": "arr"}]}, {"s": "arr"}]}, {"s": "arr"}]
 *
 * An address without kerbside collections has `[[], {"s": "arr"}]`, and the
 * page shows "(geen ophaaldagen)" for every month. Only the fields Kliko
 * needs are declared; the rest (icons, the selected month, Livewire's
 * checksum) is ignored and never kept.
 *
 * Observed December 2026 (see the README, "What the live site does").
 */
import * as Schema from "effect/Schema"

/** The component whose snapshot is the calendar. */
export const COMPONENT = "user.pickup-schedule"

/** Afvalhulp's answer when it does not know the postcode and number (with that addition). Only this wording means "unknown". */
export const UNKNOWN_ADDRESS_MESSAGE =
  "We kunnen dit adres niet vinden. Controleer de postcode en het huisnummer, en vul een toevoeging zoals A in bij het veld Toevoeging."

/** Afvalhulp's answer for a postcode outside its participating municipalities. */
export const NOT_SERVED_MESSAGE =
  "Afvalhulp is nog niet beschikbaar voor deze postcode. Controleer de postcode, of bekijk de lijst met deelnemende gemeenten."

/** Livewire's mark on a dehydrated PHP array. */
const ArrayMark = Schema.Struct({ s: Schema.Literal("arr") })

/** A PHP array as Livewire writes it: the value, then its mark. */
const Php = <S extends Schema.Top>(value: S) => Schema.Tuple([value, ArrayMark])

/** One product collected on a day. */
export const Item = Php(Schema.Struct({ product: Schema.NonEmptyString }))

/** A day: the products collected on it. */
export const Day = Php(Schema.Array(Item))

/*
 * The keys (year, month number, day) are plain strings here, checked one by
 * one when the days are read (`entriesOf` in `operations/schedules.ts`): a
 * `Record` with a refined key skips a key that does not match instead of
 * failing, which would drop a day without a word.
 */
export const Month = Php(Schema.Record(Schema.String, Day))
export const Year = Php(Schema.Record(Schema.String, Month))

/** Every published day by year and month. */
export const Filed = Php(Schema.Record(Schema.String, Year))

/** An empty list: no kerbside collections at all. */
export const NoDays = Php(Schema.Tuple([]))

export const Days = Schema.Union([Filed, NoDays])
export type Days = typeof Days.Type

/** The calendar component's snapshot. */
export const Snapshot = Schema.Struct({
  data: Schema.Struct({ data: Days }),
  memo: Schema.Struct({ name: Schema.Literal(COMPONENT) })
})
export interface Snapshot extends Schema.Schema.Type<typeof Snapshot> {}

/** Only the component's name, to find the calendar's snapshot among the page's others. */
export const Named = Schema.Struct({ memo: Schema.Struct({ name: Schema.String }) })
