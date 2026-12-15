/**
 * An in-memory BurgerPortaal for tests: the real SDK runs against it, so tests
 * see what the live hosts do without the network. Google's sign-in hosts make
 * an anonymous account for the right API key (400 otherwise) and renew its
 * token; BurgerPortaal's data API answers only a token they issued (401
 * `Unauthorized` otherwise), lists every unit under a postcode and number with
 * its letter or addition in one field (`[]` for none), and answers a calendar
 * with every pickup, the day written four times over, or 204 for none.
 *
 * The default holds a few addresses at the postcode `0000ZZ`, which no real
 * address has, in Teststraat, Testdorp, under Gemeente Utrecht's organisation.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { API_HOST, SIGN_UP_HOST, TOKEN_HOST } from "./Config.ts"

/** The key the fake accepts. Not a real key. */
export const FAKE_API_KEY = "test-key-not-real"

/** The organisation the default fake holds (Gemeente Utrecht's id). */
export const FAKE_ORGANISATION = "452048812597339479"

export interface FakePickup {
  /** `YYYY-MM-DD`. */
  readonly date: string
  /** BurgerPortaal's code for the stream: `GFT`, `PAPIER`. */
  readonly fraction: string
}

export interface FakeUnit {
  readonly postCode: string
  readonly houseNumber: number
  /** The letter or addition, as BurgerPortaal writes it: `""`, `"A"`, `"12"`. */
  readonly addition: string
  /** The CBS code BurgerPortaal gives the address. */
  readonly municipalityId: string
  readonly pickups: ReadonlyArray<FakePickup>
}

/** Units by organisation id. */
export type FakeBurgerportaal = Readonly<Record<string, ReadonlyArray<FakeUnit>>>

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (fraction: string, dates: ReadonlyArray<string>): ReadonlyArray<FakePickup> =>
  Arr.map(dates, (date) => ({ date, fraction }))

/**
 * A home's calendar as BurgerPortaal published it in December 2026: from the
 * first of the month through the end of 2027, GFT every week, paper every
 * four, and the Christmas tree in January.
 */
export const defaultPickups: ReadonlyArray<FakePickup> = [
  ...of("GFT", every("2026-12-03", 7, "2027-12-31")),
  ...of("PAPIER", every("2026-12-09", 28, "2027-12-31")),
  ...of("KERST", ["2027-01-08"])
]

const unit = (houseNumber: number, addition: string, pickups: ReadonlyArray<FakePickup>): FakeUnit => ({
  postCode: "0000ZZ",
  houseNumber,
  addition,
  municipalityId: "0344",
  pickups
})

/**
 * The default: homes in Teststraat, Testdorp (2A and 2B under one number, 6
 * with a number addition 12), a flat with shared containers (3: no pickups,
 * 204), and one whose only entry is a mobile drop-off (5).
 */
export const defaultBurgerportaal: FakeBurgerportaal = {
  [FAKE_ORGANISATION]: [
    unit(1, "", defaultPickups),
    unit(2, "A", defaultPickups),
    unit(2, "B", defaultPickups),
    unit(3, "", []),
    unit(5, "", of("KCA", ["2027-02-10"])),
    unit(6, "12", defaultPickups)
  ]
}

const json = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } })
  )

const text = (request: HttpClientRequest.HttpClientRequest, status: number, body: string) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } }))

/** A pickup as BurgerPortaal writes it, with the fields Kliko ignores filled in too. */
const rawPickup = (pickup: FakePickup, municipalityId: string, organisation: string) => {
  const { day, month, year } = PlainDate.toParts(PlainDate.PlainDate.make(pickup.date))
  return {
    year,
    month,
    day,
    collectionDate: `${pickup.date}T00:00:00.000Z`,
    fraction: pickup.fraction,
    placementPeriod: "",
    placementDescription: "",
    uuid: "00000000-0000-0000-0000-000000000000",
    municipalityId,
    organisationId: organisation
  }
}

/** BurgerPortaal's id for a unit in the fake: opaque, as the real one is. */
const idOf = (organisation: string, index: number) => `${organisation}${String(index).padStart(4, "0")}`

const ADDRESS = /^\/exposed\/organisations\/(\d+)\/address$/
const CALENDAR = /^\/exposed\/organisations\/(\d+)\/address\/([^/]+)\/calendar$/

const authorised = (request: HttpClientRequest.HttpClientRequest) => (request.headers["authorization"] ?? "").startsWith("fake-id-")

/**
 * Answers like the live hosts. Tokens are `fake-id-…`; the fake accepts any it
 * could have issued, so a test about expiry or refusal scripts its replies.
 */
export const respond = (fake: FakeBurgerportaal) =>
(request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.sync(() => {
    if (url.origin === SIGN_UP_HOST && url.pathname === "/v1/accounts:signUp" && request.method === "POST") {
      return request.headers["x-goog-api-key"] === FAKE_API_KEY
        ? json(request, 200, { kind: "identitytoolkit#SignupNewUserResponse", idToken: "fake-id-1", refreshToken: "fake-refresh-1", expiresIn: "3600", localId: "fake-uid" })
        : json(request, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key." } })
    }
    if (url.origin === TOKEN_HOST && url.pathname === "/v1/token" && request.method === "POST") {
      return request.headers["x-goog-api-key"] === FAKE_API_KEY
        ? json(request, 200, { access_token: "fake-id-2", expires_in: "3600", token_type: "Bearer", refresh_token: "fake-refresh-2", id_token: "fake-id-2", user_id: "fake-uid", project_id: "0" })
        : json(request, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key." } })
    }
    if (url.origin !== API_HOST) return text(request, 404, "Not Found")
    if (!authorised(request)) return text(request, 401, "Unauthorized")
    const address = ADDRESS.exec(url.pathname)
    if (address !== null) {
      const [, organisation] = address
      if (organisation === undefined) return text(request, 404, "Not Found")
      const units = Record.get(fake, organisation).pipe(Option.getOrElse((): ReadonlyArray<FakeUnit> => []))
      const postCode = (url.searchParams.get("zipcode") ?? "").replace(/\s+/g, "").toUpperCase()
      const number = url.searchParams.get("housenumber") ?? ""
      const rows = Arr.flatMap(units, (u, i) =>
        u.postCode === postCode && String(u.houseNumber) === number
          ? [{
            addressId: idOf(organisation, i),
            addition: u.addition,
            zipcode: u.postCode,
            street: "Teststraat",
            city: "Testdorp",
            housenumber: u.houseNumber,
            municipalityId: u.municipalityId,
            latitude: 0,
            longitude: 0
          }]
          : [])
      return json(request, 200, rows)
    }
    const calendar = CALENDAR.exec(url.pathname)
    if (calendar !== null) {
      const [, organisation] = calendar
      if (organisation === undefined) return text(request, 404, "Not Found")
      const units = Record.get(fake, organisation).pipe(Option.getOrElse((): ReadonlyArray<FakeUnit> => []))
      const found = Arr.findFirst(Arr.map(units, (u, i) => ({ u, id: idOf(organisation, i) })), ({ id }) => id === calendar[2])
      return Option.match(found, {
        // Not observed live: the SDK only asks for ids the lookup just gave it.
        onNone: () => text(request, 404, "Not Found"),
        onSome: ({ u }) =>
          Arr.isReadonlyArrayNonEmpty(u.pickups)
            ? json(request, 200, Arr.map(u.pickups, (p) => rawPickup(p, u.municipalityId, organisation)))
            : HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))
      })
    }
    return text(request, 404, "Not Found")
  })

/** An `HttpClient` serving the given organisations (the default when none are given). */
export const fakeHttpClient = (fake: FakeBurgerportaal = defaultBurgerportaal): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))
