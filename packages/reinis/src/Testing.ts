/**
 * An in-memory Reinis for tests: the real SDK runs against it, so tests see
 * what the live site does without the network:
 *
 * - the address form's server action (`POST /postcode` with the
 *   `Next-Action` header) answers in React's flight rows, refuses an unknown
 *   address, addition or region with Reinis's codes, and for a bare number
 *   may choose one of its units (as the live site sometimes does); a stale
 *   action id is a 409 with `x-nextjs-action-not-found`;
 * - a found address opens a session in cookies, and the address Reinis chose
 *   is in the `scoop_address` cookie;
 * - the calendar route needs the session and the session's address id, takes
 *   at most 366 days, and lists each day's pickups by stream id, with
 *   `noKerbsideRounds` for an address without rounds at the door and
 *   `publishedThrough` when the range runs past the last published day (the
 *   days after it are listed too, as Reinis repeats its rounds); an address
 *   Reinis has no collection data for gets no days and no word.
 *
 * It keeps no state: the session cookie holds the address it was given. The
 * default holds a few addresses at the postcode `0000ZZ`, which no real
 * address has, in Teststraat, Testdorp.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as Str from "effect/String"
import { ACTION_ID, HOST } from "./Config.ts"

export interface FakeEvent {
  /** `YYYY-MM-DD`. */
  readonly date: string
  /** Reinis's stream id: `rest`, `gft`, `opk`, `pmd`, `kerstbomen`, … */
  readonly stream: string
}

export interface FakeHome {
  /** The municipality as Reinis names it: `Nissewaard`, `Voorne aan Zee`. */
  readonly gemeente: string
  readonly events: ReadonlyArray<FakeEvent>
  /** Reinis says the address has no rounds at the door. */
  readonly noKerbsideRounds?: boolean
  /** The last day Reinis has published for the address (`YYYY-MM-DD`); `events` may run past it. */
  readonly publishedThrough?: string
}

export interface FakeReinis {
  /** Homes by `postcode:number:addition`, the addition as Reinis's form takes it (`A`, `2`, `A2`). */
  readonly homes: Readonly<Record<string, FakeHome>>
  /** A bare number Reinis answers with one of its units: `postcode:number` to that unit's addition. */
  readonly bareChooses?: Readonly<Record<string, string>>
}

/** Every `step` days from `start` through `until`. */
export const every = (start: string, step: number, until: string): ReadonlyArray<string> =>
  Arr.makeBy(
    Math.floor(PlainDate.daysBetween(PlainDate.PlainDate.make(start), PlainDate.PlainDate.make(until)) / step) + 1,
    (i) => PlainDate.addDays(PlainDate.PlainDate.make(start), i * step)
  )

const of = (stream: string, dates: ReadonlyArray<string>): ReadonlyArray<FakeEvent> => Arr.map(dates, (date) => ({ date, stream }))

/**
 * A home's rounds as Reinis's route lists them: residual waste, GFT and PMD
 * every two weeks, paper every four, from October 2026 on and repeated
 * through 2028, and the Christmas-tree round in January 2027. Published
 * through 31 December 2027 ({@link defaultPublishedThrough}).
 */
export const defaultEvents: ReadonlyArray<FakeEvent> = [
  ...of("rest", every("2026-10-05", 14, "2028-12-31")),
  ...of("gft", every("2026-10-01", 14, "2028-12-31")),
  ...of("pmd", every("2026-10-06", 14, "2028-12-31")),
  ...of("opk", every("2026-10-07", 28, "2028-12-31")),
  ...of("kerstbomen", ["2027-01-09"])
]

/** The last day Reinis has published for the default homes. */
export const defaultPublishedThrough = "2027-12-31"

/**
 * The default: homes in Teststraat, Testdorp, Voorne aan Zee (one with a
 * letter, one with a letter and addition, whose bare number Reinis answers
 * with that unit), a flat Reinis says has no rounds at the door, a home in
 * Nissewaard (which Kliko leaves out), and a home Reinis has no collection
 * data for.
 */
export const defaultReinis: FakeReinis = {
  homes: {
    "0000ZZ:1:": { gemeente: "Voorne aan Zee", events: defaultEvents, publishedThrough: defaultPublishedThrough },
    "0000ZZ:2:A": { gemeente: "Voorne aan Zee", events: defaultEvents, publishedThrough: defaultPublishedThrough },
    "0000ZZ:4:A2": { gemeente: "Voorne aan Zee", events: defaultEvents, publishedThrough: defaultPublishedThrough },
    "0000ZZ:3:": { gemeente: "Voorne aan Zee", events: [], noKerbsideRounds: true },
    "0000ZZ:5:": { gemeente: "Nissewaard", events: defaultEvents, publishedThrough: defaultPublishedThrough },
    "0000ZZ:6:": { gemeente: "Voorne aan Zee", events: [] }
  },
  bareChooses: { "0000ZZ:4": "A2" }
}

/** A home's id at Reinis: a UUID from its place in the list. Only the fake's sessions use it. */
const uuidOf = (index: number) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`

const response = (request: HttpClientRequest.HttpClientRequest, status: number, body: string, headers: Headers) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

const json = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  response(request, status, JSON.stringify(body), new Headers({ "content-type": "application/json; charset=utf-8" }))

const notFoundPage = (request: HttpClientRequest.HttpClientRequest) =>
  response(request, 404, "<!DOCTYPE html><html><body>404</body></html>", new Headers({ "content-type": "text/html; charset=utf-8" }))

const compact = (value: string) => value.replace(/[^A-Za-z0-9]/g, "").toUpperCase()

/** The flight rows of the form's answer: row 0 points at row 1, the result; other rows around them. */
const flight = (result: unknown) =>
  `2:"$Sreact.fragment"\n0:{"a":"$@1","q":"","i":false}\n1:${JSON.stringify(result)}\n3:["$","div",null,{}]\n`

const cookieOf = (request: HttpClientRequest.HttpClientRequest, name: string): string | undefined =>
  new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(request.headers["cookie"] ?? "")?.[1]

/** The form's one argument, as Reinis's own page sends it. */
const Form = Schema.Struct({ postcode: Schema.String, huisnummer: Schema.String, toev: Schema.optionalKey(Schema.String) })
const decodeForm = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Form)))

const requestText = (request: HttpClientRequest.HttpClientRequest): string =>
  Match.value(request.body).pipe(
    Match.tag("Uint8Array", (body) => new TextDecoder().decode(body.body)),
    Match.orElse(() => "")
  )

/** The form's server action, as the live site answers it. */
const choose = (reinis: FakeReinis, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function*() {
    if (request.headers["next-action"] !== ACTION_ID) {
      return response(request, 409, "Server Action unavailable.", new Headers({ "content-type": "text/plain", "x-nextjs-action-not-found": "1" }))
    }
    const form = Option.getOrElse(Option.flatMap(decodeForm(requestText(request)), Arr.head), (): typeof Form.Type => ({ postcode: "", huisnummer: "" }))
    const postCode = compact(form.postcode)
    const number = form.huisnummer
    const asked = compact(form.toev ?? "")
    const homes = Record.toEntries(reinis.homes)
    const reply = (result: unknown, headers: Headers = new Headers()) => {
      headers.set("content-type", "text/x-component")
      return response(request, 200, flight(result), headers)
    }
    if (!Arr.some(homes, ([key]) => key.startsWith(`${postCode}:`))) return reply({ ok: false, error: "ADDRESS_OUT_OF_REGION" })
    const suffix = asked === "" ? reinis.bareChooses?.[`${postCode}:${number}`] ?? "" : asked
    const index = Arr.findFirstIndex(homes, ([key]) => key === `${postCode}:${number}:${suffix}`)
    if (Option.isNone(index)) return reply({ ok: false, error: "ADDRESS_NOT_FOUND" })
    const [key, home] = homes[index.value] ?? ["", { gemeente: "", events: [] }]
    const echo = {
      id: uuidOf(index.value),
      postcode: postCode,
      huisnummer: number,
      ...(suffix === "" ? {} : { toevoeging: suffix }),
      straat: "Teststraat",
      plaats: "Testdorp",
      gemeente: home.gemeente,
      wijk: "Test",
      route: "",
      lat: 0,
      lng: 0,
      inwoners: 1,
      appInstalled: false
    }
    const headers = new Headers()
    headers.append("set-cookie", `scoop_at=${encodeURIComponent(key)}; Path=/; Max-Age=3599; Secure; HttpOnly; SameSite=lax`)
    headers.append("set-cookie", `scoop_address_id=${uuidOf(index.value)}; Path=/; Max-Age=31536000; Secure; SameSite=lax`)
    headers.append("set-cookie", `scoop_address=${encodeURIComponent(JSON.stringify(echo))}; Path=/; Max-Age=31536000; Secure; SameSite=lax`)
    return reply({ ok: true, data: { addressId: uuidOf(index.value) } }, headers)
  })

/** The session's home: the one its `scoop_at` cookie names. */
const sessionHome = (reinis: FakeReinis, request: HttpClientRequest.HttpClientRequest) => {
  const session = decodeURIComponent(cookieOf(request, "scoop_at") ?? "")
  return Arr.findFirst(Arr.map(Record.toEntries(reinis.homes), (entry, index) => ({ entry, index })), ({ entry }) =>
    session !== "" && entry[0] === session)
}

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
const isDay = Schema.is(Day)

/** The calendar route, as the live site answers it. */
const calendarOf = (reinis: FakeReinis, request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Option.match(sessionHome(reinis, request), {
    onNone: () => json(request, 401, { ok: false, error: { code: "UNAUTHORIZED", message: "Authorization header ontbreekt" } }),
    onSome: ({ entry: [key, home], index }) => {
      if (url.searchParams.get("addressId") !== uuidOf(index)) {
        return json(request, 403, { ok: false, error: { code: "ADDRESS_FORBIDDEN", message: "Adres valt buiten je context" } })
      }
      const from = url.searchParams.get("from") ?? ""
      const to = url.searchParams.get("to") ?? ""
      if (!isDay(from) || !isDay(to)) return json(request, 400, { ok: false, error: { code: "INVALID_INPUT", message: "from en to zijn verplicht" } })
      if (to < from) return json(request, 400, { ok: false, error: { code: "INVALID_INPUT", message: "to ligt voor from" } })
      if (PlainDate.daysBetween(PlainDate.PlainDate.make(from), PlainDate.PlainDate.make(to)) >= 366) {
        return json(request, 400, { ok: false, error: { code: "RANGE_TOO_LARGE", message: "Maximaal 366 dagen tegelijk" } })
      }
      if (home.noKerbsideRounds === true) return json(request, 200, { ok: true, data: { days: [], noKerbsideRounds: true } })
      const inRange = Arr.filter(home.events, (event) => event.date >= from && event.date <= to)
      const byDay = Arr.groupBy(inRange, (event) => event.date)
      const days = Arr.map(Arr.sort(Record.keys(byDay), Order.String), (date) => ({
        date,
        pickups: Arr.map(byDay[date] ?? [], (event, i) => ({
          id: `test-${date}-${i}`,
          date,
          streamId: event.stream,
          route: "Test",
          wijk: "Test",
          postcode: Str.split(key, ":")[0],
          plaats: "Testdorp",
          addressIds: [uuidOf(index)],
          window: null
        }))
      }))
      const through = home.publishedThrough
      return json(request, 200, {
        ok: true,
        data: { days, ...(through !== undefined && to > through ? { publishedThrough: through } : {}) }
      })
    }
  })

/** Answers like the live site; anything else on the host is its 404 page, and other hosts are not answered (404). */
export const respond = (reinis: FakeReinis) => (request: HttpClientRequest.HttpClientRequest, url: URL) =>
  Effect.gen(function*() {
    if (url.origin !== HOST) return notFoundPage(request)
    if (request.method === "POST" && url.pathname === "/postcode") return yield* choose(reinis, request)
    if (request.method === "GET" && url.pathname === "/api/proxy/pickups/calendar") return calendarOf(reinis, request, url)
    return notFoundPage(request)
  })

/** An `HttpClient` serving the given homes (the default when none are given). */
export const fakeHttpClient = (reinis: FakeReinis = defaultReinis): HttpClient.HttpClient =>
  HttpClient.make((request, url) => respond(reinis)(request, url))
