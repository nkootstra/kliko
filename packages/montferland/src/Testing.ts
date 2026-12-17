/**
 * An in-memory Montferland app API, for tests.
 *
 * It answers like the live one (December 2026): `GET
 * /api/v1/Garbage/{postcode}/{number}/{suffix}` with the `authToken` header
 * set to {@link FAKE_API_KEY}; a known address gets `errorCode` 0, the address
 * echoed back and its collections; an unknown one the "address not found"
 * code; a request without the key a 400 with `{}`. Addresses are on the fake
 * postcode `0000ZZ` (real postcodes start at 1000), in Teststraat, Testdorp.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { API_HOST, GARBAGE_PATH, KEY_HEADER } from "./Config.ts"
import { ADDRESS_NOT_FOUND, OK } from "./schemas/Wire.ts"

/** The key the fake accepts. Not a real key. */
export const FAKE_API_KEY = "fake-montferland-key-not-a-real-token"

/** One collection: a fraction number and a `YYYY-MM-DD` day. */
export interface FakeEntry {
  readonly fraction: number
  readonly date: string
}

/** One address the fake knows: how it echoes the address back, and its collections. */
export interface FakeHome {
  readonly street: string
  readonly city: string
  /** The suffix as the API echoes it (`null` for none). */
  readonly suffix: string | null
  readonly entries: ReadonlyArray<FakeEntry>
}

export interface FakeMontferland {
  /** What the API knows, by `postcode/number/suffix` as asked (`0000ZZ/1/`, `0000ZZ/2/A`). */
  readonly homes: Readonly<Record<string, FakeHome>>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (fraction: number, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ fraction, date }))

/** A Montferland-style home: rest every 4 weeks, GFT and PMD every 2, paper every 4. */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...of(1, every("2026-12-22", 28, "2027-12-31")),
  ...of(2, every("2026-12-23", 14, "2027-12-31")),
  ...of(10, every("2026-12-21", 14, "2027-12-31")),
  ...of(3, every("2026-12-18", 28, "2027-12-31"))
]

/** The default: `0000ZZ 1` and `0000ZZ 2A` are known; nothing else is. */
export const defaultMontferland: FakeMontferland = {
  homes: {
    "0000ZZ/1/": { street: "Teststraat", city: "Testdorp", suffix: null, entries: defaultEntries },
    "0000ZZ/2/A": { street: "Teststraat", city: "Testdorp", suffix: "A", entries: defaultEntries }
  }
}

/** The JSON for a known home, as the live endpoint writes it. */
export const render = (postCode: string, houseNumber: string, home: FakeHome): unknown => ({
  errorCode: OK,
  errorMessage: null,
  address: { id: 1, street: home.street, houseNumber, houseNumberSuffix: home.suffix, postalCode: postCode, city: home.city },
  collections: Arr.map(home.entries, (e) => ({ collectionDate: `${e.date}T00:00:00`, fraction: e.fraction }))
})

/** The JSON for an address the API does not know. */
export const notFound: unknown = { errorCode: ADDRESS_NOT_FOUND, errorMessage: "AddressNotFound", address: null, collections: null }

const json = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } })
  )

/** The path's three parts, decoded, when it is the calendar endpoint. */
const partsOf = (pathname: string): Option.Option<readonly [string, string, string]> => {
  const match = /^\/api\/v1\/Garbage\/([^/]+)\/([^/]+)\/([^/]*)$/.exec(pathname)
  if (match === null || !pathname.startsWith(GARBAGE_PATH)) return Option.none()
  const [, postCode, houseNumber, suffix] = match
  return postCode === undefined || houseNumber === undefined || suffix === undefined
    ? Option.none()
    : Option.some([decodeURIComponent(postCode), decodeURIComponent(houseNumber), decodeURIComponent(suffix)])
}

/** Answers like the live endpoint; anything else is a 404. */
export const respond = (fake: FakeMontferland) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    url.origin !== API_HOST || request.method !== "GET"
      ? json(request, 404, {})
      : request.headers[KEY_HEADER.toLowerCase()] !== FAKE_API_KEY
      ? json(request, 400, {})
      : Option.match(partsOf(url.pathname), {
        onNone: () => json(request, 404, {}),
        onSome: ([postCode, houseNumber, suffix]) =>
          Option.match(Record.get(fake.homes, `${postCode}/${houseNumber}/${suffix}`), {
            onNone: () => json(request, 200, notFound),
            onSome: (home) => json(request, 200, render(postCode, houseNumber, home))
          })
      })
  )

/** An `HttpClient` serving the given homes (the default when none are given). */
export const fakeHttpClient = (fake: FakeMontferland = defaultMontferland): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))
