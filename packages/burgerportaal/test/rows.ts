/**
 * The live test's diagnostic for a unit the portal shows but Kliko calls "not found": what BurgerPortaal's data
 * API lists under that house number, in counts, field names and character shapes only (a letter is `L`, a digit
 * `D`). It never returns a value from a row, the unit asked for, or an address id. Test code only.
 */
import { AddressRegister, PostCode } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { BurgerportaalConfig } from "../src/Config.ts"
import { normalize } from "../src/operations/findAddresses.ts"
import { makeRequester } from "../src/operations/request.ts"
import { makeTokens } from "../src/operations/token.ts"
import * as Retry from "../src/Retry.ts"

/** A value's shape: letters `L`, digits `D`, anything else `?`, after the SDK's own normalising. */
export const shapeOf = (text: string): string =>
  normalize(text).replace(/[A-Z]/g, "L").replace(/[0-9]/g, "D").replace(/[^LD]/g, "?") || "empty"

/** A value's shape with its separators kept: letters `L`, digits `D`, a hyphen `-`, a space `_`, anything else `?`. */
export const rawShapeOf = (text: string): string =>
  text.replace(/[A-Za-z]/g, "L").replace(/[0-9]/g, "D").replace(/-/g, "-").replace(/ /g, "_").replace(/[^LD_-]/g, "?") || "empty"

/** One unit in the address register under the same postcode: its letter and addition as PDOK splits them. */
export interface Registered {
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

export interface Unit {
  readonly postCode: string
  readonly houseNumber: number
  readonly houseLetter: string
  readonly addition: string
}

/**
 * How the rows relate to the unit asked for, in fixed words: the number of rows, the fields a row carries, the
 * shape of each row's `addition` against the wanted one, and which fields (by name) hold the unit exactly or contain
 * it once normalised.
 */
export const describeRows = (
  rows: ReadonlyArray<Record<string, unknown>>,
  unit: Unit,
  register: ReadonlyArray<Registered> = []
): string => {
  const wanted = normalize(`${unit.houseLetter}${unit.addition}`)
  const fields = Array.from(new Set(rows.flatMap((row) => Object.keys(row)))).sort()
  const shapes = rows.map((row) => typeof row["addition"] === "string" ? shapeOf(row["addition"]) : "absent").sort()
  const holding = (test: (value: string) => boolean) =>
    Array.from(new Set(rows.flatMap((row) =>
      Object.entries(row).flatMap(([field, value]) => typeof value === "string" && test(normalize(value)) ? [field] : [])
    ))).sort()
  const exact = holding((value) => value === wanted)
  const contains = holding((value) => value !== wanted && wanted !== "" && value.includes(wanted))
  const sameNumber = rows.filter((row) => String(row["housenumber"]) === String(unit.houseNumber)).length
  const unitRows = rows.filter((row) => typeof row["addition"] === "string" && normalize(row["addition"]) === wanted)
  const samePostcode = unitRows.filter((row) => typeof row["zipcode"] === "string" && normalize(row["zipcode"]) === unit.postCode).length
  const sameNumberToo = unitRows.filter((row) => String(row["housenumber"]) === String(unit.houseNumber)).length
  const postcodes = new Set(rows.flatMap((row) => typeof row["zipcode"] === "string" ? [normalize(row["zipcode"])] : [])).size
  const raws = unitRows.map((row) => String(row["addition"]))
  const coordinates = new Set(unitRows.map((row) => `${String(row["latitude"])}|${String(row["longitude"])}`)).size
  const atNumber = register.filter((r) => r.houseNumber === String(unit.houseNumber))
  const sharing = atNumber.filter((r) => normalize(`${r.houseLetter}${r.addition}`) === wanted)
  const forms = sharing.map((r) => `letter ${r.houseLetter === "" ? "none" : rawShapeOf(r.houseLetter)} addition ${rawShapeOf(r.addition)}`).sort()
  return [
    `raw additions of those rows ${raws.length === 0 ? "absent" : new Set(raws).size === 1 ? "identical" : "differ"} (shapes ${raws.map(rawShapeOf).sort().join(",")}), ${coordinates} distinct coordinates`,
    `the register: ${atNumber.length} units under the number, ${sharing.length} with the unit's letter and addition once joined (${forms.join("; ")})`,
    `${rows.length} rows (${sameNumber} with the number, ${postcodes} postcodes)`,
    `${unitRows.length} rows with the unit's addition (${samePostcode} with its postcode, ${sameNumberToo} with its number, ${new Set(unitRows.map((row) => String(row["addressId"]))).size} distinct address ids, ${new Set(unitRows.map((row) => `${String(row["street"])}|${String(row["city"])}|${String(row["municipalityId"])}`)).size} distinct street, town and municipality)`,
    `fields ${fields.join(",")}`,
    `addition shapes ${shapes.join(",")} against ${shapeOf(wanted)}`,
    `the unit exactly in ${exact.length === 0 ? "no field" : exact.join(",")}`,
    `inside ${contains.length === 0 ? "no field" : contains.join(",")}`
  ].join("; ")
}

/**
 * The data API's rows for one unit's number, as `describeRows` tells them. One anonymous account for the whole
 * diagnostic: build it once with `make`, then ask per unit.
 */
/** The fixed words of the defect a 403 or 429 stops a pass with: the live test reads it as a refusal (`refusal.ts`). */
export const refusedDefect = (status: 403 | 429) => `the data API answered ${status} (refused): the pass stops`

/** The status of a defect that is a pass stopping at a 403 or 429 ({@link refusedDefect}), never of any other. */
export const refusedStatusOf = (defect: unknown): 403 | 429 | undefined =>
  !(defect instanceof Error) ? undefined
  : defect.message === refusedDefect(403) ? 403
  : defect.message === refusedDefect(429) ? 429
  : undefined

export const make = Effect.gen(function*() {
  const inner = yield* HttpClient.HttpClient
  const options = yield* BurgerportaalConfig
  const policy = yield* Retry.Retry
  const last = yield* Ref.make<unknown>(undefined)
  // The address answer's raw body, kept in memory for the description only, then dropped.
  const teeing = HttpClient.make((request) =>
    Effect.gen(function*() {
      const response = yield* inner.execute(request)
      // A 403 or 429 stops the whole pass at once, before any retry: a refusal is never asked again.
      if (response.status === 403 || response.status === 429) return yield* Effect.die(new Error(refusedDefect(response.status)))
      if (!request.url.includes("/address?") && !request.url.endsWith("/address")) return response
      const text = yield* response.text
      // Only a 200 holds rows; anything else goes on to the SDK's own handling.
      yield* Ref.set(last, response.status === 200 && text !== "" ? JSON.parse(text) : [])
      return HttpClientResponse.fromWeb(request, new Response(text, { status: response.status, headers: response.headers }))
    })
  )
  const tokens = yield* makeTokens(teeing, options, policy)
  const request = makeRequester(teeing, options, policy, tokens)
  const register = yield* AddressRegister.AddressRegister
  return (organisation: string, unit: Unit) =>
    Effect.gen(function*() {
      const listed = yield* Effect.result(Effect.flatMap(Schema.decodeUnknownEffect(PostCode)(unit.postCode), register.addresses))
      const units = listed._tag === "Success" ? listed.success : []
      yield* Ref.set(last, undefined)
      const result = yield* Effect.result(request.units(organisation, unit.postCode, String(unit.houseNumber)))
      if (result._tag === "Failure") return `the address lookup failed: ${result.failure._tag}`
      const raw = yield* Ref.get(last)
      const rows = Array.isArray(raw) ? raw.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null) : []
      return `${listed._tag === "Success" ? "" : "the register failed; "}${describeRows(rows, unit, units)}`
    })
})

/** A register unit's kind: what PDOK fills in besides the number. */
const kindOf = (r: Registered): string =>
  r.houseLetter !== "" && r.addition !== "" ? "letter and addition" : r.houseLetter !== "" ? "letter" : r.addition !== "" ? "addition" : "bare"

/** How the data API would write a unit if a space parted a letter from an addition, and nothing else. */
export const spacedForm = (r: Registered): string =>
  r.houseLetter !== "" && r.addition !== "" ? `${r.houseLetter} ${r.addition}` : `${r.houseLetter}${r.addition}`

/**
 * Whether the data API writes every unit under a number the one way `spacedForm` says, counted per kind of unit:
 * per register unit, how many rows carry exactly that form (case aside), and how many match only once normalised.
 * Counts only, keyed by kind and outcome, e.g. `letter and addition: exact 1`.
 */
export const convention = (
  rows: ReadonlyArray<Record<string, unknown>>,
  houseNumber: string,
  register: ReadonlyArray<Registered>
): Record<string, number> => {
  const additions = rows.flatMap((row) =>
    String(row["housenumber"]) === houseNumber && typeof row["addition"] === "string" ? [row["addition"]] : []
  )
  return register.filter((r) => r.houseNumber === houseNumber).reduce<Record<string, number>>((counts, r) => {
    const exact = additions.filter((a) => a.trim().toUpperCase() === spacedForm(r).toUpperCase()).length
    const loose = additions.filter((a) => normalize(a) === normalize(`${r.houseLetter}${r.addition}`)).length
    const outcome = exact === 1 ? "exact 1" : exact > 1 ? "exact several" : loose > 0 ? `normalised only (${loose})` : "absent"
    const key = `${kindOf(r)}: ${outcome}`
    return { ...counts, [key]: (counts[key] ?? 0) + 1 }
  }, {})
}

/** The rows and the register's units under one number, as `convention` counts them. Needs `make`'s requester. */
export const makeConvention = Effect.gen(function*() {
  const inner = yield* HttpClient.HttpClient
  const options = yield* BurgerportaalConfig
  const policy = yield* Retry.Retry
  const register = yield* AddressRegister.AddressRegister
  const last = yield* Ref.make<unknown>(undefined)
  const teeing = HttpClient.make((request) =>
    Effect.gen(function*() {
      const response = yield* inner.execute(request)
      // A 403 or 429 stops the whole pass at once, before any retry: a refusal is never asked again.
      if (response.status === 403 || response.status === 429) return yield* Effect.die(new Error(refusedDefect(response.status)))
      if (!request.url.includes("/address?") && !request.url.endsWith("/address")) return response
      const text = yield* response.text
      // Only a 200 holds rows; anything else goes on to the SDK's own handling.
      yield* Ref.set(last, response.status === 200 && text !== "" ? JSON.parse(text) : [])
      return HttpClientResponse.fromWeb(request, new Response(text, { status: response.status, headers: response.headers }))
    })
  )
  const tokens = yield* makeTokens(teeing, options, policy)
  const request = makeRequester(teeing, options, policy, tokens)
  return (organisation: string, unit: Unit) =>
    Effect.gen(function*() {
      yield* Ref.set(last, undefined)
      const listed = yield* Effect.result(Effect.flatMap(Schema.decodeUnknownEffect(PostCode)(unit.postCode), register.addresses))
      if (listed._tag === "Failure") return { "register failed": 1 }
      const result = yield* Effect.result(request.units(organisation, unit.postCode, String(unit.houseNumber)))
      if (result._tag === "Failure") return { [`lookup failed: ${result.failure._tag}`]: 1 }
      const raw = yield* Ref.get(last)
      const rows = Array.isArray(raw) ? raw.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null) : []
      return convention(rows, String(unit.houseNumber), listed.success)
    })
})
