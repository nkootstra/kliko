/**
 * The calendar. BurgerPortaal's calendar is keyed by its own id for a unit,
 * which Kliko never keeps (the owner's condition): each call looks the unit up
 * again by postcode and number, takes exactly the row the address id names,
 * and asks for its calendar. One answer holds every day BurgerPortaal has
 * published, from the first of the current month through the end of the last
 * published year.
 *
 * The SDK reports exactly the days BurgerPortaal lists inside the range and
 * never extends a pattern. It also says which streams BurgerPortaal lists for
 * the address at all, in or out of the range: an address with none can be a
 * flat that uses shared containers, or one whose calendar is not published
 * yet, and the collector decides what to say (see `Client.ts`).
 */
import { type Collector, InvalidParameters, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import { type BurgerportaalError, UpstreamDecodeError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { exactRow, keyFromId } from "./findAddresses.ts"
import type { Requester } from "./request.ts"

export type CalendarError = InvalidParameters | BurgerportaalError

export interface Listed {
  /** The pickups in the range, each day and stream once, in date order. */
  readonly entries: ReadonlyArray<Entry>
  /** Every stream code BurgerPortaal lists for the address, in or out of the range, each once. None: no pickup at all. */
  readonly codes: ReadonlyArray<string>
  /** The CBS code BurgerPortaal gives the address. */
  readonly municipalityCode: string
}

/**
 * BurgerPortaal's pickups for an address between two dates (inclusive). Days
 * BurgerPortaal has not published are simply absent.
 */
export const calendar = (request: Requester) =>
  Effect.fn("Burgerportaal.calendar")(
    function*(organisation: string, query: Collector.ScheduleQuery): Effect.fn.Return<Listed, CalendarError> {
      yield* Effect.annotateCurrentSpan({ from: query.from, to: query.to })
      if (query.from > query.to) {
        return yield* new InvalidParameters({ message: `The range starts (${query.from}) after it ends (${query.to})` })
      }
      const key = yield* keyFromId(query.addressId)
      const rows = yield* request.units(organisation, key.postCode, key.houseNumber)
      const [row] = exactRow(rows, key)
      // Asked only about an address BurgerPortaal knew: if it no longer does, that is not "no pickups".
      if (row === undefined) {
        return yield* new UpstreamDecodeError({ operation: "calendar", issue: "BurgerPortaal no longer lists this address" })
      }
      const all = yield* request.pickups(organisation, row.addressId)
      const inRange = Arr.filter(all, (entry) => entry.date >= query.from && entry.date <= query.to)
      return {
        entries: Arr.sort(
          Arr.dedupeWith(inRange, (a, b) => a.date === b.date && a.fraction === b.fraction),
          Order.mapInput(PlainDate.Order, (entry: Entry) => entry.date)
        ),
        codes: Arr.dedupe(Arr.map(all, (entry) => entry.fraction)),
        municipalityCode: row.municipalityId
      }
    }
  )
