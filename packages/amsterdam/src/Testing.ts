/**
 * An in-memory Afvalwijzer table for tests: the real SDK runs against it, so
 * tests see what the live API does (six rows per address, the filters, the
 * paging, an empty list for an unknown address, the refused key) without the
 * network.
 *
 * The default holds a few homes at the postcode `0000ZZ`, which no real
 * address has, in "Teststraat, Testdorp", with made-up ids. Every rule shape
 * in it was seen in the live table (see `schemas/Rule.ts`).
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { HOST, TABLE } from "./Config.ts"

/** How one waste type is collected at a home: the waste fields of a row. Unset fields are null. */
export interface FakeRule {
  readonly fraction: string
  readonly route?: string
  readonly routeName?: string
  readonly interval?: string
  readonly frequency?: string
  readonly days?: string
  readonly putOut?: string
  readonly where?: string
  readonly notice?: string
  /** A dated notice's window (`afvalwijzerAfvalkalenderVan`/`Tot`), written as the table does: `2026-12-16T00:00:00`. */
  readonly noticeFrom?: string
  readonly noticeUntil?: string
  /** Amsterdam's "how" (`afvalwijzerInstructie2`). */
  readonly how?: string
}

export interface FakeHome {
  readonly street: string
  readonly city: string
  /** Made up: never a real BAG id. */
  readonly bagId: string
  /** `gebruiksdoelWoonfunctie`; true unless set. */
  readonly residential?: boolean
  readonly rules: ReadonlyArray<FakeRule>
  /** A second listing of the same address under another (made-up) BAG id, as Amsterdam has for the odd one; its own rules if they differ. */
  readonly alsoListedAs?: { readonly bagId: string; readonly rules?: ReadonlyArray<FakeRule>; readonly residential?: boolean }
}

/** Homes by `postcode:number:letter:addition`, Amsterdam's own letter and addition (`0000ZZ:2::H`). */
export type FakeAmsterdam = Readonly<Record<string, FakeHome>>

const containers: ReadonlyArray<FakeRule> = [
  { fraction: "Glas", where: "Kaart met containers in de buurt" },
  { fraction: "Textiel", where: "Kaart met containers in de buurt" }
]

const kerb = "Aan de rand van de stoep of op de vaste plek"

/** Wheelie bins: residual waste weekly, garden waste in odd weeks, paper the 2nd Monday, bulky waste on Mondays. */
export const binRules: ReadonlyArray<FakeRule> = [
  ...containers,
  {
    fraction: "Rest",
    route: "ROLCONTAIN",
    interval: "1",
    frequency: "",
    days: "woensdag",
    putOut: "Dinsdag vanaf 21.00 tot woensdag 07.00 uur",
    where: kerb
  },
  {
    fraction: "GFT",
    route: "ROLCONTAIN",
    interval: "1",
    frequency: "oneven weken",
    days: "donderdag",
    putOut: "Woensdag vanaf 21.00 tot donderdag 07.00 uur",
    where: kerb
  },
  {
    fraction: "Papier",
    route: "ROLCONTAIN",
    interval: "1",
    frequency: "2e van de maand",
    days: "maandag",
    putOut: "Zondag vanaf 21.00 tot maandag 07.00 uur",
    where: kerb
  },
  {
    fraction: "GA",
    route: "GROFVAST",
    interval: "1",
    days: "vrijdag",
    putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur",
    where: kerb
  }
]

/** Bags in the morning on Tuesdays and Fridays; paper and garden waste go in containers; bulky waste on Fridays. */
export const bagRules: ReadonlyArray<FakeRule> = [
  ...containers,
  {
    fraction: "Rest",
    route: "ZAKKENRT",
    interval: "1",
    frequency: "",
    days: "dinsdag, vrijdag",
    how: "In afvalzak",
    putOut: "Tussen 06.00 en 07.30 uur",
    where: kerb
  },
  { fraction: "Papier", route: "OGRSTAT", interval: "1", days: "maandag, dinsdag, woensdag, donderdag, vrijdag, zaterdag, zondag" },
  { fraction: "GFT", route: "BIJREST", interval: "1", days: "maandag, dinsdag, woensdag, donderdag, vrijdag, zaterdag, zondag" },
  {
    fraction: "GA",
    route: "GROFVAST",
    interval: "1",
    days: "vrijdag",
    putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur",
    where: kerb
  }
]

/** Only neighbourhood containers, and bulky waste by appointment. */
export const containerRules: ReadonlyArray<FakeRule> = [
  ...containers,
  { fraction: "Rest", where: "Kaart met containers in de buurt" },
  { fraction: "Papier", where: "Kaart met containers in de buurt" },
  { fraction: "GFT", route: "BIJREST", interval: "1", days: "maandag, dinsdag, woensdag, donderdag, vrijdag, zaterdag, zondag" },
  { fraction: "GA", route: "GROFAFSPR", interval: "1", days: "dinsdag, vrijdag" }
]

/** Paper every 4 weeks from a start date in the route name; residual waste "every 4 weeks, odd week" (no start date). */
export const fourWeeklyRules: ReadonlyArray<FakeRule> = [
  ...containers,
  {
    fraction: "Papier",
    route: "ROLCONTAIN",
    routeName: "Papier240l_Testdorp_vrijdag_om_de_4_weken_vanaf_27januari_2023_omde4weken",
    interval: "1",
    frequency: "om de 4 weken",
    days: "vrijdag",
    putOut: "Donderdag vanaf 21.00 tot vrijdag 07.00 uur",
    where: kerb
  },
  {
    fraction: "Rest",
    route: "ROLCONTAIN",
    interval: "4",
    frequency: "oneven week",
    days: "dinsdag",
    putOut: "Maandag vanaf 21.00 tot dinsdag 07.00",
    where: kerb
  }
]

const home = (bagId: string, rules: ReadonlyArray<FakeRule>, extra: Partial<FakeHome> = {}): FakeHome => ({
  street: "Teststraat",
  city: "Testdorp",
  bagId,
  rules,
  ...extra
})

/**
 * The default: a home with wheelie bins (1), a lettered home with bags (2A)
 * next to a ground-floor home whose `H` is an addition (2-H), a flat with
 * containers (3), a shop (4, not residential) and a home with 4-weekly bins (5).
 */
export const defaultTable: FakeAmsterdam = {
  "0000ZZ:1::": home("0000000000000001", binRules),
  "0000ZZ:2:A:": home("0000000000000002", bagRules),
  "0000ZZ:2::H": home("0000000000000003", containerRules),
  "0000ZZ:3::": home("0000000000000004", containerRules),
  "0000ZZ:4::": home("0000000000000005", bagRules, { residential: false }),
  "0000ZZ:5::": home("0000000000000006", fourWeeklyRules, { city: "Weesp" })
}

/** The rows of a home, as the table returns them (every field, as with `_fields` they all come back). */
export const rowsOf = (key: string, found: FakeHome): ReadonlyArray<Record<string, unknown>> => {
  const [postCode, number, letter, addition] = key.split(":")
  const listing = (bagId: string, rules: ReadonlyArray<FakeRule>, residential: boolean) => Arr.map(rules, (rule) => ({
    bagNummeraanduidingId: bagId,
    straatnaam: found.street,
    huisnummer: Number(number),
    huisletter: letter === "" ? null : letter ?? null,
    huisnummertoevoeging: addition === "" ? null : addition ?? null,
    postcode: postCode,
    woonplaatsnaam: found.city,
    gebruiksdoelWoonfunctie: residential,
    afvalwijzerFractieCode: rule.fraction,
    afvalwijzerFractieNaam: rule.fraction,
    afvalwijzerBasisroutetypeCode: rule.route ?? null,
    afvalwijzerRoutenaam: rule.routeName ?? null,
    afvalwijzerPerXWeken: rule.interval ?? null,
    afvalwijzerAfvalkalenderFrequentie: rule.frequency ?? null,
    afvalwijzerOphaaldagen2: rule.days ?? null,
    afvalwijzerBuitenzettenVanafTot: rule.putOut ?? null,
    afvalwijzerInstructie2: rule.how ?? null,
    afvalwijzerWaar: rule.where ?? null,
    afvalwijzerAfvalkalenderMelding: rule.notice ?? null,
    afvalwijzerAfvalkalenderVan: rule.noticeFrom ?? null,
    afvalwijzerAfvalkalenderTot: rule.noticeUntil ?? null,
    _links: { self: { href: `${HOST}${TABLE}fake` } }
  }))
  const again = found.alsoListedAs
  return [
    ...listing(found.bagId, found.rules, found.residential ?? true),
    ...(again === undefined ? [] : listing(again.bagId, again.rules ?? found.rules, again.residential ?? found.residential ?? true))
  ]
}

/** A JSON response. */
export const jsonResponse = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: unknown,
  contentType = "application/hal+json"
) => HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status, headers: { "content-type": contentType } }))

/** Whether a row passes one of the table's filters (`postcode`, `huisletter[isnull]`, ...). */
const passes = (row: Record<string, unknown>, name: string, value: string): boolean => {
  const column = /^(.+)\[isnull\]$/.exec(name)?.[1]
  if (column !== undefined) return (row[column] === null) === (value === "true")
  return String(row[name]) === value
}

const IGNORED = ["_fields", "_pageSize", "page", "_count"]

/** The table's list endpoint, as the live API answers it: filtered, paged, HAL. */
export const respond = (table: FakeAmsterdam) => (request: HttpClientRequest.HttpClientRequest, url: URL) => {
  if (url.origin !== HOST || url.pathname !== TABLE) return Effect.succeed(jsonResponse(request, 404, { detail: "Not found." }))
  const filters = Arr.filter([...url.searchParams.entries()], ([name]) => !IGNORED.includes(name))
  const all = Arr.flatMap(Object.entries(table), ([key, found]) => rowsOf(key, found))
  const matching = Arr.filter(all, (row) => Arr.every(filters, ([name, value]) => passes(row, name, value)))
  const size = Number(url.searchParams.get("_pageSize") ?? "20")
  const page = Number(url.searchParams.get("page") ?? "1")
  const slice = matching.slice((page - 1) * size, page * size)
  const more = matching.length > page * size
  return Effect.succeed(jsonResponse(request, 200, {
    _embedded: { afvalwijzer: slice },
    _links: { self: { href: url.toString() }, ...(more ? { next: { href: `${url.toString()}&page=${page + 1}` } } : {}) },
    page: { number: page, size }
  }))
}

/** An `HttpClient` serving the given homes (the default when none are given). */
export const fakeHttpClient = (table: FakeAmsterdam = defaultTable): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(table)(request, url))
