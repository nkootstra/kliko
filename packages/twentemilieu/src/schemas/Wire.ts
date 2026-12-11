/**
 * The upstream wire format. Internal: callers see the domain types in
 * `Address.ts` and `PickupSchedule.ts`.
 *
 * Observed facts (live API, December 2026) that shape these schemas:
 * - Every reply, success or failure, is HTTP 200 with this envelope. Only a
 *   wrong path (404) or method (405) gets another status.
 * - `status: false` marks a failure; `dataList` is then `null` and
 *   `userMessage.description` is `null` too, so the `messageCode` is all there is.
 * - `messageCode` is 107 on success *and* on "not found", and `total` is 0
 *   even when `dataList` has entries, so neither is used to detect results.
 * - The envelope carries more keys (`ExtraOption`, `pdfResponse`, …); they are
 *   ignored, which is Schema's default for unknown keys.
 */
import * as Schema from "effect/Schema"

export const UserMessage = Schema.Struct({
  type: Schema.NullOr(Schema.String),
  messageCode: Schema.Number,
  description: Schema.NullOr(Schema.String)
})

export const envelope = <S extends Schema.Constraint>(item: S) =>
  Schema.Struct({
    status: Schema.Boolean,
    messageCode: Schema.Number,
    userMessage: Schema.optionalKey(Schema.NullOr(UserMessage)),
    dataList: Schema.NullOr(Schema.Array(item))
  })

/** The address fields the SDK uses. Nullable where the API sends `null`. */
export const AddressData = Schema.Struct({
  ID: Schema.Number,
  UniqueId: Schema.String,
  Street: Schema.String,
  HouseNumber: Schema.String,
  HouseLetter: Schema.NullOr(Schema.String),
  HouseNumberAddition: Schema.NullOr(Schema.String),
  ZipCode: Schema.String,
  City: Schema.String,
  Community: Schema.NullOr(Schema.String),
  AddressType: Schema.NullOr(Schema.String),
  Latitude: Schema.NullOr(Schema.Number),
  Longitude: Schema.NullOr(Schema.Number)
})
export type AddressData = typeof AddressData.Type

export const PickupData = Schema.Struct({
  pickupDates: Schema.Array(Schema.String),
  pickupType: Schema.Number,
  _pickupType: Schema.Number,
  _pickupTypeText: Schema.String,
  description: Schema.NullOr(Schema.String)
})
export type PickupData = typeof PickupData.Type

export const FetchAddressResponse = envelope(AddressData)
export const GetCalendarResponse = envelope(PickupData)

export const FetchAddressRequest = Schema.Struct({
  houseNumber: Schema.String,
  companyCode: Schema.String,
  postCode: Schema.String,
  houseLetter: Schema.String
})

export const GetCalendarRequest = Schema.Struct({
  uniqueAddressID: Schema.String,
  companyCode: Schema.String,
  startDate: Schema.String,
  endDate: Schema.String
})
