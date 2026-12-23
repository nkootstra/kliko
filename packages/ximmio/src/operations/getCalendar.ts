/**
 * `POST /GetCalendar`.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import { type Address, InvalidParameters, PickupSchedule, PlainDate } from "@kliko/core"
import { isUnknownCompany, type UpstreamError } from "../errors.ts"
import * as PickupType from "../schemas/PickupType.ts"
import * as Wire from "../schemas/Wire.ts"
import type { RefusesUnknown, Tenant } from "../Tenant.ts"
import type { Caller } from "./request.ts"

const PickupDataDecoded = Schema.Struct({
  pickupDates: Schema.Array(PlainDate.PlainDateFromUpstream),
  _pickupType: Schema.Number,
  _pickupTypeText: Schema.String
})

/** Decodes one upstream entry: dates become {@link PlainDate}s, sorted and de-duplicated. */
export const PickupScheduleFromWire = PickupDataDecoded.pipe(
  Schema.decodeTo(PickupSchedule, {
    decode: SchemaGetter.transform((data: typeof PickupDataDecoded.Type) => ({
      type: PickupType.fromUpstream(data._pickupType, data._pickupTypeText),
      dates: Arr.dedupe(Arr.sort(data.pickupDates, PlainDate.Order))
    })),
    encode: SchemaGetter.forbidden(() => "Schedules are not encoded back to the wire format")
  })
)


const Response = Wire.envelope(PickupScheduleFromWire)

/** An address id no address has. */
const NO_ADDRESS = "0"

/**
 * Whether Ximmio recognises the tenant right now, asked with a calendar for an address id that does not exist: a
 * tenant it recognises answers an empty list, one it does not is refused. ACV (`addressAndCalendar`) is refused
 * either way, but with an empty list when recognised and with none for a code that does not exist.
 */
export const recognises = (caller: Caller, tenant: Pick<Tenant, "host" | "companyCode">, refuses: RefusesUnknown) =>
  Effect.fn("Ximmio.recognises")(function*(): Effect.fn.Return<boolean, UpstreamError> {
    const today = yield* PlainDate.today()
    return yield* caller({
      operation: "recognises",
      path: "GetCalendar",
      host: tenant.host,
      request: Wire.GetCalendarRequest,
      response: Response,
      refusalIsAnswer: true,
      body: { uniqueAddressID: NO_ADDRESS, companyCode: tenant.companyCode, startDate: today, endDate: today }
    }).pipe(
      Effect.as(true),
      Effect.catchTag("UpstreamRejected", (refused) =>
        Effect.succeed(refuses === "addressAndCalendar" && isUnknownCompany(refused) && refused.listed))
    )
  })

export interface CalendarQuery {
  readonly addressId: Address.AddressId
  /** First day, inclusive. */
  readonly from: PlainDate.PlainDate
  /** Last day, inclusive (upstream includes the end date). */
  readonly to: PlainDate.PlainDate
}

export type GetCalendarError = InvalidParameters | UpstreamError

/**
 * The pickups for an address between two dates, grouped by type as upstream
 * groups them. An unknown address id yields an empty list, not an error: that
 * is what upstream does and there is no way to tell the two apart.
 */
export const getCalendar = (caller: Caller, tenant: Pick<Tenant, "host" | "companyCode">) =>
  Effect.fn("Ximmio.getCalendar")(function*(
    query: CalendarQuery
  ): Effect.fn.Return<ReadonlyArray<PickupSchedule>, GetCalendarError> {
    yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
    if (query.from > query.to) {
      return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
    }
    return yield* caller({
      operation: "getCalendar",
      path: "GetCalendar",
      host: tenant.host,
      request: Wire.GetCalendarRequest,
      response: Response,
      body: {
        uniqueAddressID: query.addressId,
        companyCode: tenant.companyCode,
        startDate: query.from,
        endDate: query.to
      }
    })
  })
