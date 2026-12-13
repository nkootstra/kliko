/**
 * The address lookup: the Afvalwijzer rows at a postcode and house number.
 *
 * Amsterdam keeps the house letter (`huisletter`) and the addition
 * (`huisnummertoevoeging`) apart, as the BAG does. The SDK reads every unit
 * at the number (six rows each, one per waste type, grouped by letter and
 * addition; the odd address is listed twice under two BAG ids, and counts
 * once) and picks the one the person typed:
 *
 * - With a letter or an addition, the unit with exactly that letter and
 *   addition. People often type a ground-floor `H` as a letter where the BAG
 *   has it as the addition (and the other way round): when no unit matches
 *   exactly, a lone letter also matches a unit whose addition is that letter,
 *   and a lone one-letter addition a unit whose letter it is. Never dropped:
 *   a unit without it is not found.
 * - With neither, every unit, so the `Calendar` asks which one is meant.
 *
 * Units Amsterdam marks as not residential (`gebruiksdoelWoonfunctie` false,
 * from the BAG and WOZ) are left out: the household calendar is for homes.
 * The answer must name the postcode and number asked for.
 */
import { Address, type AddressNotFound, Collector, InvalidParameters } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import { clean, UNIT_FIELDS, UnitRow } from "../schemas/Wire.ts"
import type { Rows } from "./request.ts"

/** A unit as Amsterdam stores it: its letter and addition exactly, `""` for none. */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly letter: string
  readonly addition: string
}

/** An address id: `0000ZZ:1:A:2`, Amsterdam's own letter and addition. The SDK builds them and accepts only those. */
const ID = /^(\d{4}[A-Z]{2}):([1-9]\d{0,4}):([A-Za-z]?):([A-Za-z0-9]{0,8})$/

export const idOf = (key: Key): Address.AddressId =>
  Address.AddressId.make(`${key.postCode}:${key.houseNumber}:${key.letter}:${key.addition}`)

/** The unit an id names, refusing anything the SDK did not build. */
export const keyFromId = (id: string): Effect.Effect<Key, InvalidParameters> => {
  const match = ID.exec(id)
  return match === null
    ? Effect.fail(new InvalidParameters({ message: "not an Amsterdam address id" }))
    : Effect.succeed({ postCode: match[1] ?? "", houseNumber: match[2] ?? "", letter: match[3] ?? "", addition: match[4] ?? "" })
}

/** The filters that select exactly one unit: a missing letter or addition must be missing, not anything. */
export const filtersOf = (key: Key): ReadonlyArray<readonly [string, string]> => [
  ["postcode", key.postCode],
  ["huisnummer", key.houseNumber],
  key.letter === "" ? ["huisletter[isnull]", "true"] : ["huisletter", key.letter],
  key.addition === "" ? ["huisnummertoevoeging[isnull]", "true"] : ["huisnummertoevoeging", key.addition]
]

const upper = (value: string | null): string => (clean(value) ?? "").toUpperCase()

/** The unit's key, as Amsterdam stores its letter and addition. */
export const keyOf = (row: UnitRow): Key => ({
  postCode: (clean(row.postcode) ?? "").toUpperCase(),
  houseNumber: String(row.huisnummer),
  letter: clean(row.huisletter) ?? "",
  addition: clean(row.huisnummertoevoeging) ?? ""
})

/** Whether a row is a unit at the postcode and number asked for. */
const isAt = (query: Address.AddressQuery) => (row: UnitRow): boolean =>
  upper(row.postcode).replace(/\s+/g, "") === query.postCode && String(row.huisnummer) === query.houseNumber

/** The units a query names (see the module comment), best match first. */
export const unitsFor = (query: Address.AddressQuery, units: ReadonlyArray<UnitRow>): ReadonlyArray<UnitRow> => {
  const letter = query.houseLetter ?? ""
  const addition = query.addition ?? ""
  if (letter === "" && addition === "") return units
  const exact = Arr.filter(units, (u) => upper(u.huisletter) === letter && upper(u.huisnummertoevoeging) === addition)
  if (Arr.isReadonlyArrayNonEmpty(exact)) return exact
  if (letter !== "" && addition === "") {
    return Arr.filter(units, (u) => upper(u.huisletter) === "" && upper(u.huisnummertoevoeging) === letter)
  }
  if (letter === "" && /^[A-Z]$/.test(addition)) {
    return Arr.filter(units, (u) => upper(u.huisletter) === addition && upper(u.huisnummertoevoeging) === "")
  }
  return []
}

export type FindAddressesError = AddressNotFound | UpstreamError

/** Every unit the query can mean, as Kliko addresses. Not known is {@link AddressNotFound}. */
export const findAddresses = (rows: Rows) =>
  Effect.fn("Amsterdam.findAddresses")(function*(
    query: Address.AddressQuery
  ): Effect.fn.Return<Arr.NonEmptyReadonlyArray<Address.Address>, FindAddressesError> {
    const all = yield* rows("address", [["postcode", query.postCode], ["huisnummer", query.houseNumber]], UNIT_FIELDS, UnitRow)
    if (!Arr.every(all, isAt(query))) {
      return yield* new UpstreamDecodeError({ operation: "address", issue: "the answer names another address" })
    }
    // One unit per address: Amsterdam lists the odd one twice, under two BAG ids, sometimes once as a
    // home and once not; it is a home if any listing is (the calendar then reads the home listings).
    const byAddress = (rows: ReadonlyArray<UnitRow>) => Arr.dedupeWith(rows, (a, b) => idOf(keyOf(a)) === idOf(keyOf(b)))
    const units = byAddress(all)
    // A letter or addition an id can't hold (none seen) could never be asked for again: leave it out.
    const homes = byAddress(Arr.filter(all, (u) => u.gebruiksdoelWoonfunctie !== false && ID.test(idOf(keyOf(u)))))
    if (homes.length < units.length) {
      yield* Effect.logDebug("amsterdam units left out (not residential)").pipe(
        Effect.annotateLogs({ count: units.length - homes.length })
      )
    }
    const named = unitsFor(query, homes)
    const typed = Boolean(query.houseLetter ?? query.addition)
    const addresses = Arr.map(named, (unit): Address.Address => ({
      id: idOf(keyOf(unit)),
      street: clean(unit.straatnaam) ?? "",
      houseNumber: query.houseNumber,
      // Echo what was typed when the person named a unit; else the unit's own letter and addition.
      houseLetter: typed ? (query.houseLetter ?? null) : (clean(unit.huisletter)?.toUpperCase() ?? null),
      addition: typed ? (query.addition ?? null) : (clean(unit.huisnummertoevoeging)?.toUpperCase() ?? null),
      postCode: query.postCode,
      city: clean(unit.woonplaatsnaam) ?? ""
    }))
    return yield* Arr.match(addresses, {
      onEmpty: () => Effect.fail(Collector.notFoundFor(query)),
      onNonEmpty: (list) => Effect.succeed(list)
    })
  })
