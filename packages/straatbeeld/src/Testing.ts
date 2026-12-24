/**
 * An in-memory Straatbeeld deployment and address register, for tests.
 *
 * The deployment answers like the live one (December 2026): each postcode it
 * knows has a calendar that any house number and any letter under it gets,
 * unless the fake lists one of its own for that number and letter (`own`, as
 * Straatbeeld did for a unit and its bare number on 24 December 2026). Days
 * are grouped by year and English month name (the live endpoint also writes
 * Dutch ones). A postcode it does not know gets a 422 with Straatbeeld's "no
 * data" message. The register
 * lists the addresses under each postcode, as PDOK does. Addresses are on the
 * fake postcodes `0000ZZ` and `0070ZZ` (real postcodes start at 1000), in
 * Teststraat, Testdorp.
 */
import { AddressRegister, Municipality, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import type * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { CALENDAR_PATH } from "./Config.ts"
import { entries } from "./Registry.ts"
import { MONTHS, NO_DATA } from "./schemas/Wire.ts"

/** One collection: a stream name and a `YYYY-MM-DD` day. */
export interface FakeEntry {
  readonly name: string
  readonly date: string
}

export interface FakeStraatbeeld {
  /** What the deployment lists, by postcode (`0000ZZ`). Any number and letter under it gets the same, unless `own` lists it. */
  readonly schedules: Readonly<Record<string, ReadonlyArray<FakeEntry>>>
  /**
   * Calendars of their own, by postcode, number and `house_letter` as sent (`0000ZZ 2` for the bare number,
   * `0000ZZ 2A` with the letter): what such a request gets instead of its postcode's.
   */
  readonly own?: Readonly<Record<string, ReadonlyArray<FakeEntry>>>
  /** What the register lists, by postcode. */
  readonly register: Readonly<Record<string, ReadonlyArray<AddressRegister.RegisteredAddress>>>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (name: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEntry> => Arr.map(dates, (date) => ({ name, date }))

/** A Drimmelen-style postcode: residual waste and GFT every 2 weeks on alternate Mondays, PMD every 2 weeks, paper every 4. */
export const defaultEntries: ReadonlyArray<FakeEntry> = [
  ...of("rest", every("2026-12-14", 14, "2027-12-31")),
  ...of("gft", every("2026-12-21", 14, "2027-12-31")),
  ...of("pbd", every("2026-12-15", 14, "2027-12-31")),
  ...of("papier", every("2026-12-17", 28, "2027-12-31"))
]

/** The default: `0000ZZ` has this calendar; `0070ZZ` is in the register but Straatbeeld has no calendar for it. */
export const defaultStraatbeeld: FakeStraatbeeld = {
  schedules: { "0000ZZ": defaultEntries },
  register: {
    "0000ZZ": CoreTesting.testAddresses,
    "0070ZZ": [{ houseNumber: "1", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: Municipality.MunicipalityCode.make("1719") }]
  }
}

/** The JSON for a list, as the live endpoint writes it: years, then month names (English here; the live endpoint also writes Dutch ones), then days with their streams. */
export const render = (list: ReadonlyArray<FakeEntry>): unknown => {
  const sorted = Arr.sort(list, Order.mapInput(Order.String, (e: FakeEntry) => e.date))
  const byYear = Arr.groupBy(sorted, (e) => e.date.slice(0, 4))
  return {
    address: { postal_code: "0000ZZ", house_number: "1", house_letter: "" },
    collections: Arr.isReadonlyArrayNonEmpty(list)
      ? Record.map(byYear, (inYear) =>
        Record.map(Arr.groupBy(inYear, (e) => MONTHS[Number(e.date.slice(5, 7)) - 1] ?? ""), (inMonth) =>
          Arr.map(Record.toEntries(Arr.groupBy(inMonth, (e) => e.date)), ([date, onDay]) => ({
            date: { formatted: date, day_text: "Maandag", day: date.slice(8, 10), month: "december" },
            data: Arr.map(onDay, (e) => ({ name: e.name, display_name: e.name, icon: "https://example.invalid/icon.svg" }))
          }))))
      : [],
    first: ""
  }
}

const json = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }))

const Body = Schema.fromJsonString(
  Schema.Struct({ postal_code: Schema.String, house_number: Schema.String, house_letter: Schema.optionalKey(Schema.NullOr(Schema.String)) })
)

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

/** `POST /v1/waste-calendar`, as the live endpoint answers it: a number's or unit's own calendar, else its postcode's; an unknown postcode is a 422. */
const calendar = (fake: FakeStraatbeeld, request: HttpClientRequest.HttpClientRequest) =>
  Option.match(Schema.decodeUnknownOption(Body)(bodyText(request)), {
    onNone: () => json(request, 422, { message: "The postal code field is required." }),
    onSome: (body) => {
      const postCode = body.postal_code.replace(/\s+/g, "").toUpperCase()
      const unit = `${postCode} ${body.house_number}${(body.house_letter ?? "").toUpperCase()}`
      return Option.match(Option.orElse(Record.get(fake.own ?? {}, unit), () => Record.get(fake.schedules, postCode)), {
        onNone: () => json(request, 422, { message: NO_DATA }),
        onSome: (list) => json(request, 200, render(list))
      })
    }
  })

/** The hosts the fake answers on: every registry entry's. */
const hosts: ReadonlyArray<string> = Arr.map(entries, (entry) => entry.host)

/** Answers like the live endpoint; anything else is a JSON 404. */
export const respond = (fake: FakeStraatbeeld) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.succeed(
    Arr.contains(hosts, url.origin) && url.pathname === CALENDAR_PATH && request.method === "POST"
      ? calendar(fake, request)
      : json(request, 404, [])
  )

/** An `HttpClient` serving the given postcodes (the default when none are given). */
export const fakeHttpClient = (fake: FakeStraatbeeld = defaultStraatbeeld): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(fake)(request, url))

/** The in-memory register for the given addresses. */
export const fakeRegister = (fake: FakeStraatbeeld = defaultStraatbeeld): Layer.Layer<AddressRegister.AddressRegister> =>
  CoreTesting.layerRegister(fake.register)
