/**
 * What Amsterdam's Afvalwijzer table returns, as the SDK reads it.
 *
 * The table holds one row per address per waste type ("per fractie per
 * adres"): six rows for every address, so several rows for one address are
 * never several addresses. A row says how that type is collected there: the
 * route type, the weekdays, a frequency in words, and when it may be put out.
 * It holds rules, not dates; `schemas/Rule.ts` reads them.
 *
 * The SDK asks only for the fields it reads (`_fields`); every field is
 * nullable upstream, and an empty string means the same as null.
 */
import * as Schema from "effect/Schema"

const Text = Schema.NullOr(Schema.String)

/** The fields that identify an address. `bagNummeraanduidingId` is opaque (leading zeros matter) and never logged. */
export const AddressFields = {
  bagNummeraanduidingId: Schema.String,
  straatnaam: Text,
  huisnummer: Schema.Int,
  huisletter: Text,
  huisnummertoevoeging: Text,
  postcode: Text,
  woonplaatsnaam: Text,
  gebruiksdoelWoonfunctie: Schema.NullOr(Schema.Boolean)
} as const

/** One row as an address lookup reads it. */
export const UnitRow = Schema.Struct(AddressFields)
export interface UnitRow extends Schema.Schema.Type<typeof UnitRow> {}

/** One row as a calendar read uses it: the address and how this type is collected there. */
export const RuleRow = Schema.Struct({
  ...AddressFields,
  afvalwijzerFractieCode: Text,
  afvalwijzerFractieNaam: Text,
  afvalwijzerBasisroutetypeCode: Text,
  afvalwijzerRoutenaam: Text,
  afvalwijzerPerXWeken: Text,
  afvalwijzerAfvalkalenderFrequentie: Text,
  afvalwijzerOphaaldagen2: Text,
  afvalwijzerBuitenzettenVanafTot: Text,
  /** How to set it out, in Amsterdam's words ("In witte afvalzak"), as its own app shows it. */
  afvalwijzerInstructie2: Text,
  afvalwijzerWaar: Text,
  afvalwijzerAfvalkalenderMelding: Text,
  afvalwijzerAfvalkalenderVan: Text,
  afvalwijzerAfvalkalenderTot: Text
})
export interface RuleRow extends Schema.Schema.Type<typeof RuleRow> {}

/** The `_fields` projection for a schema's keys. */
export const fieldsOf = (fields: Readonly<Record<string, unknown>>): string => Object.keys(fields).join(",")

export const UNIT_FIELDS = fieldsOf(UnitRow.fields)
export const RULE_FIELDS = fieldsOf(RuleRow.fields)

/** One page of the HAL list: the rows and, when there are more, a `next` link (never followed as given). */
export const Page = <S extends Schema.Top>(row: S) =>
  Schema.Struct({
    _embedded: Schema.Struct({ afvalwijzer: Schema.Array(row) }),
    _links: Schema.Struct({ next: Schema.optionalKey(Schema.Struct({ href: Schema.String })) })
  })

/** The body of a refused key: `{"message": "invalid API key"}`. */
export const InvalidKeyBody = Schema.Struct({ message: Schema.Literal("invalid API key") })

/** Blank or null text as `null`, other text trimmed with runs of whitespace as one space. */
export const clean = (value: string | null): string | null => {
  const text = value === null ? "" : value.replace(/\s+/g, " ").trim()
  return text === "" ? null : text
}
