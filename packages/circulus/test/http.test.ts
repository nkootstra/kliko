/**
 * The wire: the fixed host, a fresh cookie jar per lookup, no redirects
 * followed, no tracing, and every answer the SDK does not know failing closed
 * without carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import { Circulus, Page, Registry, Retry, Testing, toCollector } from "../src/index.ts"

type Reply =
  | { readonly fake: true }
  | { readonly json: unknown; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly text: string; readonly status?: number; readonly headers?: Readonly<Record<string, string>> }
  | { readonly transportError: true }
  | { readonly hang: true }

interface Seen {
  readonly method: string
  readonly url: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly userAgent: string
  readonly cookie: string
}

/** Replies `script(n)` to the n-th request (from 1) and records each request. */
const scripted = (script: (n: number, url: URL) => Reply, policy: Retry.Policy = Retry.noRetries) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest, url, _signal, fiber) =>
      Effect.gen(function*() {
        const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)
        const all = yield* Ref.updateAndGet(seen, (list) => [...list, {
          method: request.method,
          url: url.toString(),
          redirect: init?.redirect ?? "follow",
          tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request),
          userAgent: request.headers["user-agent"] ?? "",
          cookie: request.headers["cookie"] ?? ""
        }])
        const reply = script(all.length, url)
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("fake" in reply) return yield* Testing.respond(Testing.defaultHomes)(request, url)
        if ("json" in reply) {
          return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(reply.json), {
            status: reply.status ?? 200,
            headers: { "content-type": "application/json; charset=utf-8", ...reply.headers }
          }))
        }
        return HttpClientResponse.fromWeb(request, new Response(reply.text, {
          status: reply.status ?? 200,
          headers: { "content-type": "text/html; charset=utf-8", ...reply.headers }
        }))
      })
    )
    const layer = Circulus.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen) }
  })

const fake = (): Reply => ({ fake: true })

const run = (
  script: (n: number, url: URL) => Reply,
  policy: Retry.Policy = Retry.noRetries,
  input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: 2 }
) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(script, policy)
    const result = yield* Effect.gen(function*() {
      const c = toCollector(Registry.registry, yield* Circulus)
      return yield* c.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
    }).pipe(
      Effect.map(() => "found"),
      Effect.catchTags({
        AddressNotFound: (e) => Effect.succeed(e._tag),
        CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
      }),
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const page = (heading: string, municipalityId = 2) =>
  `<h3>Kalender: <span>${heading}</span></h3><div id="waste-calendar" data-municipality-id="${municipalityId}"></div>`
const one = { success: true, flashMessage: "", customData: { municipality: "Apeldoorn", street: "Teststraat", arisId: "secret-aris" } }

describe("requests", () => {
  it.effect("go only to the fixed host, with the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run(fake)
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(Arr.map(seen, (s) => `${s.method} ${s.url}`), [
        "POST https://mijn.circulus.nl/register/zipcode.json",
        "GET https://mijn.circulus.nl/afvalkalender/"
      ])
      for (const s of seen) {
        assert.strictEqual(s.redirect, "manual")
        assert.isTrue(s.tracerDisabled)
        assert.strictEqual(s.userAgent, "kliko-circulus/0.1.0 (+https://github.com/nkootstra/kliko)")
      }
      // The session cookie from registering is sent back within the lookup.
      assert.strictEqual(seen[0]?.cookie, "")
      assert.match(seen[1]?.cookie ?? "", /^CB_SESSION=/)
    }))

  it.effect("choose a unit by its own link, never following its redirect to another host", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run(fake, Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "B" })
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(Arr.map(seen, (s) => new URL(s.url).host), ["mijn.circulus.nl", "mijn.circulus.nl", "mijn.circulus.nl"])
    }))

  it.effect("start every lookup with an empty cookie jar", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted(fake)
      yield* Effect.gen(function*() {
        const c = toCollector(Registry.registry, yield* Circulus)
        yield* c.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 2 })))
        yield* c.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 3 })))
      }).pipe(Effect.provide(layer))
      const registers = Arr.filter(yield* seen, (s) => s.method === "POST")
      assert.deepStrictEqual(Arr.map(registers, (s) => s.cookie), ["", ""])
    }))

  it.effect("refuse a unit link to another host", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run((n) =>
        n === 1
          ? {
            json: {
              success: true,
              customData: {
                addresses: [
                  { address: "Teststraat 1 A, 0000ZZ TESTDORP", authenticationUrl: "https://elsewhere.example/steal" },
                  { address: "Teststraat 1 B, 0000ZZ TESTDORP", authenticationUrl: "//elsewhere.example/steal" }
                ]
              }
            }
          }
          : fake(), Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" })
      assert.match(result, /^unavailable\(lasting\): select: unreadable response/)
      assert.strictEqual(seen.length, 1)
    }))
})

describe("answers", () => {
  it.effect("only Circulus's own 'niet bij ons bekend' is not found; another refusal is unavailable", () =>
    Effect.gen(function*() {
      const unknown = yield* run(() => ({ json: { success: false, flashMessage: "Het opgegeven adres is niet bij ons bekend." } }))
      assert.strictEqual(unknown.result, "AddressNotFound")
      const other = yield* run(() => ({ json: { success: false, flashMessage: "Er heeft zich een onverwachte fout voorgedaan" } }))
      assert.match(other.result, /^unavailable\(lasting\): register: unreadable response/)
    }))

  it.effect("a page naming another address, or none, is unavailable, never another home's calendar", () =>
    Effect.gen(function*() {
      for (
        const body of [
          page("Anderestraat 7, 0000ZZ Testdorp"),
          page("Teststraat 2, 0000ZY Testdorp"),
          // Number 1 with addition 2 reads as number 2 on "Teststraat 1": the street gives it away.
          page("Teststraat 1 2, 0000ZZ Testdorp"),
          "<html>Log in</html>"
        ]
      ) {
        const { result } = yield* run((n) => n === 1 ? { json: one } : { text: body })
        assert.match(result, /^unavailable\(lasting\): page: unreadable response/)
      }
    }))

  it.effect("a session that did not hold (the page redirects to log in) is unavailable", () =>
    Effect.gen(function*() {
      const { result } = yield* run((n) => n === 1 ? { json: one } : { text: "", status: 302, headers: { location: "/login" } })
      assert.match(result, /^unavailable\(lasting\): page: unreadable response/)
    }))

  it.effect("a page naming a unit other than the one chosen is unavailable", () =>
    Effect.gen(function*() {
      const units = {
        success: true,
        customData: {
          addresses: [
            { address: "Teststraat 1 A, 0000ZZ TESTDORP", authenticationUrl: "/authenticate/zipcode/a" },
            { address: "Teststraat 1 B, 0000ZZ TESTDORP", authenticationUrl: "/authenticate/zipcode/b" }
          ]
        }
      }
      const { result } = yield* run(
        (n) => n === 1 ? { json: units } : n === 2 ? { text: "", status: 302 } : { text: page("Teststraat 1 B, 0000ZZ Testdorp") },
        Retry.noRetries,
        { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" }
      )
      assert.match(result, /^unavailable\(lasting\): page: unreadable response/)
    }))

  it.effect("a unit list it cannot read fails closed", () =>
    Effect.gen(function*() {
      const units = { success: true, customData: { addresses: [{ address: "Ergens anders", authenticationUrl: "/x" }] } }
      const { result } = yield* run(() => ({ json: units }), Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1 })
      assert.match(result, /^unavailable\(lasting\): register: unreadable response/)
    }))

  it.effect("a unit written with more than a letter and addition is never chosen, and never hides the others", () =>
    Effect.gen(function*() {
      // The shape seen live in Voorst: a word, a token with a slash, and digits with a letter after the number.
      const odd = { address: "Teststraat 1 blok p/q 7c, 0000ZZ TESTDORP", authenticationUrl: "/authenticate/zipcode/odd" }
      const units = (extra: typeof odd) => ({
        success: true,
        customData: {
          addresses: [
            { address: "Teststraat 1 A, 0000ZZ TESTDORP", authenticationUrl: "/authenticate/zipcode/a" },
            { address: "Teststraat 1 B, 0000ZZ TESTDORP", authenticationUrl: "/authenticate/zipcode/b" },
            extra
          ]
        }
      })
      const script = (extra: typeof odd) => (n: number): Reply =>
        n === 1 ? { json: units(extra) } : n === 2 ? { text: "", status: 302 } : { text: page("Teststraat 1 A, 0000ZZ Testdorp") }
      // 1 A is found past the odd unit, through its own link.
      const found = yield* run(script(odd), Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" })
      assert.strictEqual(found.result, "found")
      assert.strictEqual(found.seen[1]?.url, "https://mijn.circulus.nl/authenticate/zipcode/a")
      // No readable unit matches: the odd one may be it, so unavailable, never "not found".
      const none = yield* run(script(odd), Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "C" })
      assert.match(none.result, /^unavailable\(lasting\): register: unreadable response/)
      // An odd unit for another number or postcode is still a list the SDK does not know.
      for (const address of ["Teststraat 2 blok p/q 7c, 0000ZZ TESTDORP", "Teststraat 1 blok p/q 7c, 0000ZY TESTDORP"]) {
        const other = yield* run(script({ ...odd, address }), Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" })
        assert.match(other.result, /^unavailable\(lasting\): register: unreadable response/)
      }
    }))

  it.effect.prop(
    "a unit written with extra words never hides the unit asked for, and never turns a miss into 'not found'",
    {
      query: Address.AddressQuery,
      tail: Schema.String.check(Schema.isPattern(/^[a-z]+ [a-z]\/[a-z] \d[a-z]$/)),
      oddFirst: Schema.Boolean,
      // Free text, or tokens after the number as units are written (some readable, some with a slash): the first
      // alone would almost never give a readable unit.
      anything: Schema.Union([Schema.String, Schema.String.check(Schema.isPattern(/^(?: [A-Za-z0-9/]{1,4}){0,3}$/))])
    },
    ({ anything, oddFirst, query, tail }) =>
      Effect.gen(function*() {
        const home: Testing.FakeHome = {
          postCode: query.postCode,
          houseNumber: Number(query.houseNumber),
          ...(query.houseLetter === undefined ? {} : { houseLetter: query.houseLetter }),
          ...(query.addition === undefined ? {} : { addition: query.addition }),
          street: "Teststraat",
          town: "TESTDORP",
          municipalityId: 2,
          municipality: "Apeldoorn"
        }
        const input: Address.AddressInput = {
          postCode: query.postCode,
          houseNumber: query.houseNumber,
          ...(query.houseLetter === undefined ? {} : { houseLetter: query.houseLetter }),
          ...(query.addition === undefined ? {} : { addition: query.addition })
        }
        // The shape seen live in Voorst, for this number and postcode: no letter or addition can be written so.
        const odd = { address: `Teststraat ${query.houseNumber} ${tail}, ${query.postCode} TESTDORP`, authenticationUrl: "/authenticate/zipcode/odd" }
        const key = { postCode: query.postCode, houseNumber: query.houseNumber }
        // Whatever follows the number, a unit the SDK can read is one written for this number.
        const text = `Teststraat ${query.houseNumber}${anything}, ${query.postCode} TESTDORP`
        if (Option.isSome(Page.readWritten(text, key))) assert.isTrue(Page.isForNumber(text, key), text)
        const listed = (unit: { readonly address: string; readonly authenticationUrl: string }) => ({
          success: true,
          customData: { addresses: oddFirst ? [odd, unit] : [unit, odd] }
        })
        const script = (unit: { readonly address: string; readonly authenticationUrl: string }) => (n: number): Reply =>
          n === 1 ? { json: listed(unit) } : n === 2 ? { text: "", status: 302 } : { text: page(Testing.written(home, "Testdorp")) }
        // The unit asked for is chosen past the odd one, through its own link.
        const asked = yield* run(script({ address: Testing.written(home), authenticationUrl: "/authenticate/zipcode/asked" }), Retry.noRetries, input)
        assert.strictEqual(asked.result, "found", odd.address)
        assert.strictEqual(asked.seen[1]?.url, "https://mijn.circulus.nl/authenticate/zipcode/asked")
        // Only another unit beside the odd one: the odd one may be the unit asked for, so never "not found".
        const other = { ...home, addition: `${query.addition ?? ""}9` }
        const miss = yield* run(script({ address: Testing.written(other), authenticationUrl: "/authenticate/zipcode/other" }), Retry.noRetries, input)
        assert.match(miss.result, /^unavailable\(lasting\): register: unreadable response/, odd.address)
      }),
    // Two sessions over the fake site a run; every run has the odd unit, so 25 runs are plenty (2.1 s at 50 on CI).
    { arbitrary: { runs: 25 } }
  )

  it.effect("the calendar without a session is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      // The calendar and the year's file are asked at once: the file is fine, so the calendar is what fails.
      const file = { text: "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270111\nEND:VEVENT\nEND:VCALENDAR\n", headers: { "content-type": "text/calendar" } }
      const { layer } = yield* scripted((n, url) =>
        n === 1 ? { json: one } : n === 2 ? { text: page("Teststraat 2, 0000ZZ Testdorp") } : url.pathname === "/afvalkalender.ics" ? file : {
          json: { success: false, flashMessage: "Er heeft zich een onverwachte fout voorgedaan" }
        }
      )
      const error = yield* Effect.gen(function*() {
        const c = toCollector(Registry.registry, yield* Circulus)
        return yield* Effect.flip(c.schedules({
          addressId: Address.AddressId.make("0000ZZ:2:"),
          from: PlainDate.PlainDate.make("2027-01-01"),
          to: PlainDate.PlainDate.make("2027-01-31")
        }))
      }).pipe(Effect.provide(layer))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual(error.detail, "calendar: unreadable response")
    }))

  it.effect("a later year's calendar file that is not a calendar, or a lost session there, is unavailable", () =>
    Effect.gen(function*() {
      const calendarOk = { success: true, customData: { response: { garbage: [{ code: "GFT", dates: ["2027-01-11"] }] } } }
      for (const file of [{ text: "<html>Log in</html>" }, { text: "", status: 302, headers: { location: "/login" } }]) {
        const { layer, seen } = yield* scripted((n, url) =>
          n === 1 ? { json: one } : n === 2 ? { text: page("Teststraat 2, 0000ZZ Testdorp") } : url.pathname === "/afvalkalender.json" ? { json: calendarOk } : file
        )
        const error = yield* Effect.gen(function*() {
          const c = toCollector(Registry.registry, yield* Circulus)
          return yield* Effect.flip(c.schedules({
            addressId: Address.AddressId.make("0000ZZ:2:"),
            from: PlainDate.PlainDate.make("2027-01-01"),
            to: PlainDate.PlainDate.make("2027-01-31")
          }))
        }).pipe(Effect.provide(layer))
        assert.strictEqual(error._tag, "CollectorUnavailable")
        assert.strictEqual(error.detail, "published: unreadable response")
        assert.isTrue(Arr.some(yield* seen, (r) => r.url === "https://mijn.circulus.nl/afvalkalender.ics?year=2027"))
      }
    }))

  it.effect("asks the calendar and each later year's file at once, in the lookup's own session", () =>
    Effect.gen(function*() {
      // Nothing after the confirmed page answers: every request that is sent at once shows up here.
      const { layer, seen } = yield* scripted((n) =>
        n === 1 ? { json: one, headers: { "set-cookie": "CB_SESSION=test; Path=/" } } : n === 2 ? { text: page("Teststraat 2, 0000ZZ Testdorp") } : { hang: true }
      )
      const fiber = yield* Effect.forkChild(Effect.gen(function*() {
        const c = toCollector(Registry.registry, yield* Circulus)
        return yield* Effect.flip(c.schedules({
          addressId: Address.AddressId.make("0000ZZ:2:"),
          from: PlainDate.PlainDate.make("2027-01-01"),
          to: PlainDate.PlainDate.make("2028-01-31")
        }))
      }).pipe(Effect.provide(layer)))
      yield* TestClock.adjust("1 second")
      const sent = yield* seen
      assert.deepStrictEqual(Arr.map(Arr.drop(sent, 2), (r) => r.url.replace(/from=.*$/, "")).sort(), [
        "https://mijn.circulus.nl/afvalkalender.ics?year=2027",
        "https://mijn.circulus.nl/afvalkalender.ics?year=2028",
        "https://mijn.circulus.nl/afvalkalender.json?"
      ])
      // One session: every request carries the same cookie header as registering set up.
      assert.deepStrictEqual(Arr.dedupe(Arr.map(Arr.drop(sent, 1), (r) => r.cookie)), ["CB_SESSION=test"])
      yield* TestClock.adjust("11 seconds")
      assert.match((yield* Fiber.join(fiber)).detail, /: timeout$/)
    }))

  it.effect("errors never carry the address, a cookie or Circulus's own ids", () =>
    Effect.gen(function*() {
      const outcomes = yield* Effect.forEach([
        () => ({ json: { ...one, customData: { arisId: "secret-aris" } } }),
        (n: number) => n === 1 ? { json: one } : { text: page("Anderestraat 7, 0000ZZ Testdorp") },
        () => ({ text: "Teststraat 2 0000ZZ secret-aris", status: 500 })
      ], (script) => run(script))
      for (const { result } of outcomes) {
        assert.notMatch(result, /0000ZZ|Teststraat|secret-aris|CB_SESSION|Anderestraat/)
      }
    }))
})

describe("failures", () => {
  it.effect("retries a transient failure and then answers", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(run((n) => n === 1 ? { text: "", status: 503 } : fake(), Retry.defaultPolicy))
      yield* TestClock.adjust("10 seconds")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "found")
      assert.strictEqual(seen.length, 3)
    }))

  it.effect("an outage is transiently unavailable", () =>
    Effect.gen(function*() {
      const network = yield* run(() => ({ transportError: true }))
      assert.match(network.result, /^unavailable\(transient\): register: network/)
      const fiber = yield* Effect.forkChild(run(() => ({ hang: true })))
      yield* TestClock.adjust("11 seconds")
      assert.match((yield* Fiber.join(fiber)).result, /^unavailable\(transient\): register: timeout/)
    }))

  it.effect("an unexpected status or a body that is not JSON is unavailable", () =>
    Effect.gen(function*() {
      assert.match((yield* run(() => ({ text: "", status: 404 }))).result, /^unavailable\(lasting\): register: HTTP 404/)
      assert.match((yield* run(() => ({ text: "<html>" }))).result, /^unavailable\(lasting\): register: unreadable response/)
    }))
})
