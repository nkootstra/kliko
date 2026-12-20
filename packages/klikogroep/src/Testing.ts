/**
 * In-memory Kliko Groep portals and address register, for tests.
 *
 * Each portal answers like the live one (December 2026): one calendar per
 * postcode and house number, keyed by day and stream code, the whole current
 * year and the next; an address it does not know, or another client's id,
 * gets a 412 with Kliko Groep's exact answer. The SDK never sends a letter or
 * addition (the live route reads them in an undocumented way), so the fake
 * reads only the number's leading digits, which lets a test catch an SDK that
 * sends one. The register lists the addresses
 * under each postcode, as PDOK does. Addresses are on the fake postcode
 * `0000ZZ` (real postcodes start at 1000), in Teststraat, Testdorp.
 */
import { AddressRegister, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import { CALENDAR_PATH } from "./Config.ts"
import { PORTALS } from "./Registry.ts"

/** One collection: a stream code and a `YYYY-MM-DD` day. */
export interface FakeEntry {
  readonly code: string
  readonly date: string
  /** The day was moved from its usual one. */
  readonly isException?: boolean
}

export interface FakeKlikoGroep {
  /** What each portal lists, by client id (`454`), then by `postcode:number` (`0000ZZ:1`). */
  readonly calendars: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<FakeEntry>>>>>
  /** What the register lists, by postcode. */
  readonly register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (code: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ code, date }))

/** An Oude IJsselstreek-style home: residual waste every 4 weeks, GFT+E every 2, PBD every 3, paper every 4, all of 2026 and 2027. */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...of("rest", every("2026-01-05", 28, "2027-12-31")),
  ...of("gft+e", every("2026-01-12", 14, "2027-12-31")),
  ...of("pbd", every("2026-01-06", 21, "2027-12-31")),
  ...of("papier", every("2026-01-08", 28, "2027-12-31"))
]

/** A Maassluis-style home: PMD and GFT every 2 weeks. */
export const maassluisEntries: ReadonlyArray<FakeEntry> = [
  ...of("GFT", every("2026-01-05", 14, "2027-12-31")),
  ...of("PMD", every("2026-01-12", 14, "2027-12-31"))
]

/**
 * The default: in Oude IJsselstreek's portal (`454`), `0000ZZ` 1, 2 and 4 have
 * {@link defaultEntries} and 3 is unknown; in Maassluis's (`505`), `0000ZZ` 1
 * has {@link maassluisEntries}. The register lists {@link CoreTesting.testAddresses}
 * (1, 2, 2A, 3, 4, 4A-2).
 */
export const defaultKlikoGroep: FakeKlikoGroep = {
  calendars: {
    "454": { "0000ZZ:1": defaultEntries, "0000ZZ:2": defaultEntries, "0000ZZ:4": defaultEntries },
    "505": { "0000ZZ:1": maassluisEntries }
  },
  register: { "0000ZZ": CoreTesting.testAddresses }
}

/** The JSON for a list, as the live route writes it: days, then stream codes with their `isException` flag. */
export const render = (list: ReadonlyArray<FakeEntry>): unknown => {
  const sorted = Arr.sort(list, Order.mapInput(Order.String, (e: FakeEntry) => e.date))
  const byDay = Arr.groupBy(sorted, (e) => e.date)
  return {
    calendar: Arr.isReadonlyArrayNonEmpty(list)
      ? Record.map(byDay, (onDay) => Record.fromEntries(Arr.map(onDay, (e) => [e.code, { isException: e.isException ?? false }])))
      : [],
    translations: []
  }
}

/** Kliko Groep's 412 body for an address it does not know. */
export const NOT_FOUND_BODY: unknown = { attribute: "jsonInput", error: "invalidValue", messageImportant: false, message: null }

const json = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))

/** `/MyKliko/wasteCalendarJSON/{clientId}/{postcode}/{number}`; the number's leading digits only (see above). */
const ROUTE = new RegExp(`^${CALENDAR_PATH}/(\\d+)/([0-9A-Z]{6})/(\\d+)[^/]*$`)

const portalOf = (origin: string): Option.Option<string> =>
  Option.map(Arr.findFirst(Record.values(PORTALS), (p) => p.host === origin), (p) => p.clientId)

/** Answers like the live route, on each portal's own host with its own id; anything else is a JSON 404. */
export const respond = (fake: FakeKlikoGroep) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(Option.match(Option.filter(portalOf(url.origin), () => request.method === "GET"), {
    onNone: () => json(request, 404, []),
    onSome: (clientId) => {
      const match = ROUTE.exec(url.pathname)
      if (match === null) return json(request, 404, [])
      const [, id, postCode, number] = match
      if (id !== clientId) return json(request, 412, NOT_FOUND_BODY)
      return Option.match(Option.flatMap(Record.get(fake.calendars, clientId), (byAddress) => Record.get(byAddress, `${postCode}:${number}`)), {
        onNone: () => json(request, 412, NOT_FOUND_BODY),
        onSome: (list) => json(request, 200, render(list))
      })
    }
  }))

/** An `HttpClient` serving the given addresses (the default when none are given). */
export const fakeHttpClient = (fake: FakeKlikoGroep = defaultKlikoGroep): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))

/** The in-memory register for the given addresses. */
export const fakeRegister = (fake: FakeKlikoGroep = defaultKlikoGroep): Layer.Layer<AddressRegister.AddressRegister> =>
  CoreTesting.layerRegister(fake.register)
