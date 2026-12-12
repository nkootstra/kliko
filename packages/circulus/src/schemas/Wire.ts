/**
 * What Circulus's public calendar answers, as the SDK reads it. Only the
 * fields Kliko needs are declared; the rest (Circulus's own address ids
 * `arisId` and `objectCode`, nearby underground containers, holidays) is
 * ignored and never kept.
 *
 * Observed December 2026 on `mijn.circulus.nl`, the site behind Circulus's
 * own calendar page (see the README, "What the live site does").
 */
import { PlainDate } from "@kliko/core"
import * as Schema from "effect/Schema"

/** Circulus's answer when it does not know the postcode and number. Only this wording means "unknown". */
export const UNKNOWN_ADDRESS_MESSAGE = "Het opgegeven adres is niet bij ons bekend."

/** One unit of a number with several, as `/register/zipcode.json` lists them. */
export const Unit = Schema.Struct({
  /** `Teststraat 1 A 2, 0000ZZ TESTDORP`: street, number, letter and addition, postcode, town. */
  address: Schema.String,
  /** A path on the same host that puts this unit in the session. */
  authenticationUrl: Schema.String
})
export interface Unit extends Schema.Schema.Type<typeof Unit> {}

/** The number has several units: the session holds none until one is chosen. */
export const Several = Schema.Struct({
  /** Not on the wire: filled in on decoding, so the answer is a tagged union. */
  _tag: Schema.tagDefaultOmit("Several"),
  success: Schema.Literal(true),
  customData: Schema.Struct({ addresses: Schema.NonEmptyArray(Unit) })
})
export interface Several extends Schema.Schema.Type<typeof Several> {}

/** The number has one unit, now in the session. Its letter or addition is never given here. */
export const One = Schema.Struct({
  _tag: Schema.tagDefaultOmit("One"),
  success: Schema.Literal(true),
  customData: Schema.Struct({
    /** The municipality's name, as Circulus writes it. */
    municipality: Schema.String,
    /** The street, which the calendar page must name too. */
    street: Schema.String
  })
})
export interface One extends Schema.Schema.Type<typeof One> {}

/** Not found, or anything else Circulus refused. Only {@link UNKNOWN_ADDRESS_MESSAGE} means not found. */
export const Refused = Schema.Struct({
  _tag: Schema.tagDefaultOmit("Refused"),
  success: Schema.Literal(false),
  flashMessage: Schema.String
})
export interface Refused extends Schema.Schema.Type<typeof Refused> {}

/** `POST /register/zipcode.json`: several units first, as their answer also succeeds. */
export const RegisterResponse = Schema.Union([Several, One, Refused]).pipe(Schema.toTaggedUnion("_tag"))
export type RegisterResponse = typeof RegisterResponse.Type

/** One stream of the calendar: Circulus's code (`REST`, `GFT`) and its days. No name is given. */
export const Stream = Schema.Struct({
  code: Schema.String.check(Schema.isPattern(/^[A-Z0-9_-]{1,20}$/, { expected: "a code like GFT" })),
  dates: Schema.Array(PlainDate.PlainDate)
})
export interface Stream extends Schema.Schema.Type<typeof Stream> {}

/**
 * `GET /afvalkalender.json?from=&till=`: the session's address's days in the
 * range. A home with only underground containers has no `garbage` at all.
 * Without an address in the session, Circulus answers `success: false`,
 * which is an error here, never an empty calendar.
 */
export const CalendarResponse = Schema.Struct({
  success: Schema.Literal(true),
  customData: Schema.Struct({
    response: Schema.Struct({
      garbage: Schema.optionalKey(Schema.Array(Stream))
    })
  })
})
export interface CalendarResponse extends Schema.Schema.Type<typeof CalendarResponse> {}
