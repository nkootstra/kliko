/**
 * The wire: the fixed host, a fresh cookie jar per lookup, the form's token,
 * no redirects followed (the form's redirect only compared with the two the
 * SDK knows), no tracing, a size cap, and every answer the SDK does not know
 * failing closed without carrying the address.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as TestClock from "effect/testing/TestClock"
import { MijnAfvalhulp, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { diagnosable } from "./allowance.ts"

type Reply =
  | { readonly fake: true }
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
  readonly body: string
}

const bodyOf = (request: HttpClientRequest.HttpClientRequest): string =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : ""

/** Replies `script(n)` to the n-th request (from 1) and records each request. */
const scripted = (script: (n: number, url: URL) => Reply, policy: Retry.Policy = Retry.noRetries, homes = Testing.defaultHomes) =>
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
          cookie: request.headers["cookie"] ?? "",
          body: bodyOf(request)
        }])
        const reply = script(all.length, url)
        if ("transportError" in reply) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "connection reset" })
          })
        }
        if ("hang" in reply) return yield* Effect.never
        if ("fake" in reply) return yield* Testing.respond(homes)(request, url)
        return HttpClientResponse.fromWeb(request, new Response(reply.text, {
          status: reply.status ?? 200,
          headers: { "content-type": "text/html; charset=utf-8", ...reply.headers }
        }))
      })
    )
    const layer = MijnAfvalhulp.layerWith({}).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
      Layer.provide(Testing.fakeRegister(homes)),
      Layer.provide(Retry.layer(policy))
    )
    return { layer, seen: Ref.get(seen) }
  })

const fake = (): Reply => ({ fake: true })
const terneuzen = Registry.entries[0]

const run = (
  script: (n: number, url: URL) => Reply,
  policy: Retry.Policy = Retry.noRetries,
  input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: 2 }
) =>
  Effect.gen(function*() {
    const { layer, seen } = yield* scripted(script, policy)
    const result = yield* Effect.gen(function*() {
      const c = toCollector(terneuzen, yield* MijnAfvalhulp)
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

const home2 = Testing.defaultHomes[0]!

/** The fake for the form and its answer, then `page` for the calendar page. */
const withPage = (page: Reply) => (n: number) => n <= 2 ? fake() : page

describe("requests", () => {
  it.effect("go only to the fixed host, with the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run(fake)
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(Arr.map(seen, (s) => `${s.method} ${s.url}`), [
        "GET https://mijn.afvalhulp.nl/postcode",
        "POST https://mijn.afvalhulp.nl/postcode",
        "GET https://mijn.afvalhulp.nl/pickup-schedule"
      ])
      for (const s of seen) {
        assert.strictEqual(s.redirect, "manual")
        assert.isTrue(s.tracerDisabled)
        assert.strictEqual(s.userAgent, "kliko-mijnafvalhulp/0.1.0 (+https://github.com/nkootstra/kliko)")
      }
    }))

  it.effect("submit the form's token, the address, and the letter and addition together, in the session's cookie", () =>
    Effect.gen(function*() {
      const { seen } = yield* run(fake, Retry.noRetries, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "a", addition: "2" })
      assert.strictEqual(seen[0]?.cookie, "")
      assert.match(seen[1]?.cookie ?? "", /(?:^|; )afvalhulp_session=/)
      assert.match(seen[1]?.cookie ?? "", /(?:^|; )XSRF-TOKEN=/)
      assert.deepStrictEqual(Object.fromEntries(new URLSearchParams(seen[1]?.body ?? "")), {
        _token: Testing.TOKEN,
        postcode: "0000ZZ",
        housenumber: "1",
        addition: "A2"
      })
    }))

  it.effect("start every lookup with an empty cookie jar", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted(fake)
      yield* Effect.gen(function*() {
        const c = toCollector(terneuzen, yield* MijnAfvalhulp)
        yield* c.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 2 })))
        yield* c.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 4 })))
      }).pipe(Effect.provide(layer))
      const forms = Arr.filter(yield* seen, (s) => s.method === "GET" && s.url.endsWith("/postcode"))
      assert.deepStrictEqual(Arr.map(forms, (s) => s.cookie), ["", ""])
    }))

  it.effect("never follow the form's redirect anywhere: an unknown Location is unavailable", () =>
    Effect.gen(function*() {
      for (const location of ["https://elsewhere.example/", "//elsewhere.example", "https://mijn.afvalhulp.nl/dashboard", "/"]) {
        const { result, seen } = yield* run((n) => n === 1 ? fake() : { text: "", status: 302, headers: { location } })
        assert.match(result, /^unavailable\(lasting\): submit: unreadable response/)
        assert.strictEqual(seen.length, 2)
      }
    }))
})

describe("answers", () => {
  it.effect("only Afvalhulp's own refusal texts are answers; another is unavailable", () =>
    Effect.gen(function*() {
      const refused: Reply = { text: "", status: 302, headers: { location: "https://mijn.afvalhulp.nl/postcode" } }
      const form = (message: string): Reply => ({
        text: `<input type="hidden" name="_token" value="${Testing.TOKEN}"><p class="text-danger">${message}</p>`
      })
      const other = yield* run((n) => n === 1 ? fake() : n === 2 ? refused : form("Er is iets misgegaan."))
      assert.match(other.result, /^unavailable\(lasting\): refusal: unreadable response/)
      const none = yield* run((n) => n === 1 ? fake() : n === 2 ? refused : form(""))
      assert.match(none.result, /^unavailable\(lasting\): refusal: unreadable response/)
    }))

  it.effect("a form without a token, an expired token (419) or an answer without a redirect is unavailable", () =>
    Effect.gen(function*() {
      assert.match((yield* run(() => ({ text: "<form></form>" }))).result, /^unavailable\(lasting\): form: unreadable response/)
      assert.match((yield* run((n) => n === 1 ? fake() : { text: "Page Expired", status: 419 })).result, /^unavailable\(lasting\): submit: HTTP 419/)
      assert.match((yield* run((n) => n === 1 ? fake() : { text: "<html>" })).result, /^unavailable\(lasting\): submit: unreadable response/)
    }))

  it.effect("a page naming another address, or none, is unavailable, never another home's calendar", () =>
    Effect.gen(function*() {
      for (
        const body of [
          Testing.schedulePage({ ...home2, street: "Anderestraat", houseNumber: 7 }),
          Testing.schedulePage({ ...home2, postCode: "0000ZY" }),
          Testing.schedulePage(home2).replace("<title>", "<title>x"),
          "<html>Log in</html>"
        ]
      ) {
        const { result } = yield* run(withPage({ text: body }))
        assert.match(result, /^unavailable\(lasting\): page: unreadable response/)
      }
    }))

  it.effect("a session that did not hold (the calendar page redirects to the form) is unavailable", () =>
    Effect.gen(function*() {
      const { result } = yield* run(withPage({ text: "", status: 302, headers: { location: "https://mijn.afvalhulp.nl/postcode" } }))
      assert.match(result, /^unavailable\(lasting\): page: unreadable response/)
    }))

  it.effect("errors never carry the address, a cookie, the token or the calendar file's URL", () =>
    Effect.gen(function*() {
      const outcomes = yield* Effect.forEach([
        withPage({ text: Testing.schedulePage({ ...home2, street: "Anderestraat", houseNumber: 7 }) }),
        withPage({ text: `Teststraat 2 0000ZZ ${Testing.TOKEN}`, status: 500 }),
        (n: number) => n === 1 ? fake() : { text: "", status: 302, headers: { location: "https://elsewhere.example/0000ZZ" } }
      ], (script) => run(script))
      for (const { result } of outcomes) {
        assert.notMatch(result, /0000ZZ|Teststraat|Anderestraat|afvalhulp_session|faketoken|ical/)
      }
    }))
  it.effect("the SDK's own errors never carry the address either", () =>
    Effect.gen(function*() {
      for (
        const script of [
          withPage({ text: Testing.schedulePage({ ...home2, street: "Anderestraat", houseNumber: 7 }) }),
          // Schema's paths would quote this key.
          withPage({ text: Testing.schedulePage(home2, [{ "0000ZZ Teststraat": [{}, {}] }, { s: "arr" }]) })
        ]
      ) {
        const { layer } = yield* scripted(script)
        const error = yield* Effect.gen(function*() {
          const api = yield* MijnAfvalhulp
          const found = yield* api.findAddresses(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: 2 })))
          return yield* api.schedules({
            addressId: found.address.id,
            from: PlainDate.PlainDate.make("2027-01-01"),
            to: PlainDate.PlainDate.make("2027-01-31")
          })
        }).pipe(Effect.flip, Effect.provide(layer))
        assert.notMatch(`${JSON.stringify(error)} ${error.message}`, /0000ZZ|Teststraat|Anderestraat|afvalhulp_session|faketoken|ical/)
      }
    }))
})

describe("the calendar", () => {
  const schedulesWith = (page: string) =>
    Effect.gen(function*() {
      const { layer } = yield* scripted(withPage({ text: page }))
      return yield* Effect.gen(function*() {
        const c = toCollector(terneuzen, yield* MijnAfvalhulp)
        return yield* c.schedules({
          addressId: Address.AddressId.make("0000ZZ:2:"),
          from: PlainDate.PlainDate.make("2026-01-01"),
          to: PlainDate.PlainDate.make("2027-12-31")
        })
      }).pipe(Effect.flip, Effect.provide(layer))
    })

  it.effect("a page after an accepted address that is not a calendar page is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      // As live runs 2 and 4 saw once each: Afvalhulp accepts the address, then answers the calendar
      // page with a page that has neither the address heading nor the calendar title.
      for (const page of ["<html><head><title>Afvalhulp</title></head><body>Welkom</body></html>", ""]) {
        const error = yield* schedulesWith(page)
        assert.strictEqual(error._tag, "CollectorUnavailable")
        assert.strictEqual(error._tag === "CollectorUnavailable" ? error.detail : "", "page: unreadable response")
        // The live check's allowance diagnoses exactly this answer.
        assert.isTrue(diagnosable(error))
      }
    }))

  it.effect("a snapshot it cannot read strictly, two of them, or none is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      const php = (v: unknown) => [v, { s: "arr" }]
      for (
        const page of [
          // A product without a name.
          Testing.schedulePage(home2, php({ "2027": php({ "1": php({ "2027-01-04": php([php({ product: "" })]) }) }) })),
          // Livewire's mark missing.
          Testing.schedulePage(home2, [{ "2027": {} }]),
          // A day that is not a date.
          Testing.schedulePage(home2, php({ "2027": php({ "1": php({ "2027-01-32": php([php({ product: "GFT" })]) }) }) })),
          // A month that is not a month number, a year that is not a year.
          Testing.schedulePage(home2, php({ "2027": php({ "13": php({ "2027-01-04": php([php({ product: "GFT" })]) }) }) })),
          Testing.schedulePage(home2, php({ "x": php({ "1": php({ "2027-01-04": php([php({ product: "GFT" })]) }) }) })),
          // A day filed under another month.
          Testing.schedulePage(home2, php({ "2027": php({ "2": php({ "2027-01-04": php([php({ product: "GFT" })]) }) }) })),
          // The calendar's snapshot twice, or not at all.
          Testing.schedulePage(home2).replace("</body>", `${/<div wire:snapshot="[^"]*" wire:effects/.exec(Testing.schedulePage(home2))?.[0] ?? ""}></div></body>`),
          Testing.schedulePage(home2).replace(/user\.pickup-schedule/g, "user.dashboard")
        ]
      ) {
        const error = yield* schedulesWith(page)
        assert.strictEqual(error._tag, "CollectorUnavailable")
        assert.strictEqual(error.detail, "calendar: unreadable response")
      }
    }))

  it.effect("a page larger than the cap is unavailable", () =>
    Effect.gen(function*() {
      const error = yield* schedulesWith(Testing.schedulePage(home2) + " ".repeat(1024 * 1024 + 1))
      assert.strictEqual(error._tag, "CollectorUnavailable")
      assert.strictEqual(error.detail, "page: unreadable response")
    }))
})

describe("failures", () => {
  it.effect("retries a transient failure and then answers", () =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(run((n) => n === 1 ? { text: "", status: 503 } : fake(), Retry.defaultPolicy))
      yield* TestClock.adjust("10 seconds")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "found")
      assert.strictEqual(seen.length, 4)
    }))

  it.effect("an outage is transiently unavailable", () =>
    Effect.gen(function*() {
      const network = yield* run(() => ({ transportError: true }))
      assert.match(network.result, /^unavailable\(transient\): form: network/)
      const fiber = yield* Effect.forkChild(run(() => ({ hang: true })))
      yield* TestClock.adjust("11 seconds")
      assert.match((yield* Fiber.join(fiber)).result, /^unavailable\(transient\): form: timeout/)
    }))

  it.effect("an unexpected status or a body that is not HTML is unavailable", () =>
    Effect.gen(function*() {
      assert.match((yield* run(() => ({ text: "", status: 404 }))).result, /^unavailable\(lasting\): form: HTTP 404/)
      assert.match(
        (yield* run(() => ({ text: "{}", headers: { "content-type": "application/json" } }))).result,
        /^unavailable\(lasting\): form: unreadable response/
      )
    }))
})

/**
 * A question is a lookup, then the calendar. The lookup has read the calendar page already, so the
 * calendar reads what it kept (`operations/answers.ts`) for 30 seconds: three requests, not six. The
 * lookup itself always asks, so a second look (the live check's diagnosis) never meets a kept answer.
 */
describe("a lookup, then the calendar", () => {
  const year = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-12-31") }
  const pages = (seen: ReadonlyArray<Seen>) => Arr.filter(seen, (s) => s.url.endsWith("/pickup-schedule")).length

  /** Runs `steps` against the SDK over `script`, and returns what they gave and every request seen. */
  const asking = <A, E>(
    steps: (api: MijnAfvalhulp["Service"]) => Effect.Effect<A, E>,
    script: (n: number, url: URL) => Reply = fake
  ) =>
    Effect.gen(function*() {
      const { layer, seen } = yield* scripted(script)
      const result = yield* Effect.flatMap(Effect.service(MijnAfvalhulp), steps).pipe(Effect.result, Effect.provide(layer))
      return { result, seen: yield* seen }
    })

  const find = (api: MijnAfvalhulp["Service"], input: Address.AddressInput) =>
    Effect.flatMap(Effect.orDie(Address.toQuery(input)), api.findAddresses)

  it.effect("the calendar reads the page the lookup just read: one session, three requests", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* asking((api) =>
        Effect.flatMap(find(api, { postCode: "0000ZZ", houseNumber: 2 }), (found) => api.schedules({ addressId: found.address.id, ...year }))
      )
      assert.isTrue(result._tag === "Success" && result.success.entries.length > 0)
      assert.strictEqual(result._tag === "Success" ? result.success.tenant : "", Testing.TENANT)
      assert.deepStrictEqual(Arr.map(seen, (s) => `${s.method} ${new URL(s.url).pathname}`), [
        "GET /postcode",
        "POST /postcode",
        "GET /pickup-schedule"
      ])
    }))

  it.effect("the same days as a calendar read in its own session", () =>
    Effect.gen(function*() {
      const id = Address.AddressId.make("0000ZZ:2:")
      const kept = yield* asking((api) => Effect.flatMap(find(api, { postCode: "0000ZZ", houseNumber: 2 }), () => api.schedules({ addressId: id, ...year })))
      const fresh = yield* asking((api) => api.schedules({ addressId: id, ...year }))
      assert.strictEqual(pages(fresh.seen), 1)
      assert.deepStrictEqual(kept.result, fresh.result)
    }))

  it.effect("a lookup always asks Afvalhulp, even right after another for the same address", () =>
    Effect.gen(function*() {
      const { seen } = yield* asking((api) =>
        Effect.andThen(find(api, { postCode: "0000ZZ", houseNumber: 2 }), find(api, { postCode: "0000ZZ", houseNumber: 2 }))
      )
      assert.strictEqual(seen.length, 6)
      assert.strictEqual(pages(seen), 2)
    }))

  it.effect("after 30 seconds the calendar asks again", () =>
    Effect.gen(function*() {
      const { seen } = yield* asking((api) =>
        Effect.flatMap(find(api, { postCode: "0000ZZ", houseNumber: 2 }), (found) =>
          Effect.andThen(TestClock.adjust("31 seconds"), api.schedules({ addressId: found.address.id, ...year })))
      )
      assert.strictEqual(pages(seen), 2)
    }))

  it.effect("a calendar read in its own session is kept too: a second within 30 seconds reads it, a later one asks again", () =>
    Effect.gen(function*() {
      const id = Address.AddressId.make("0000ZZ:2:")
      const soon = yield* asking((api) => Effect.andThen(api.schedules({ addressId: id, ...year }), api.schedules({ addressId: id, ...year })))
      assert.strictEqual(pages(soon.seen), 1)
      assert.isTrue(soon.result._tag === "Success" && soon.result.success.entries.length > 0)
      const later = yield* asking((api) =>
        Effect.andThen(api.schedules({ addressId: id, ...year }), Effect.andThen(TestClock.adjust("31 seconds"), api.schedules({ addressId: id, ...year })))
      )
      assert.strictEqual(pages(later.seen), 2)
    }))

  it.effect("one unit's calendar never answers for another unit or the bare number", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* asking((api) =>
        Effect.flatMap(find(api, { postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" }), () =>
          Effect.all([
            api.schedules({ addressId: Address.AddressId.make("0000ZZ:1:A"), ...year }),
            api.schedules({ addressId: Address.AddressId.make("0000ZZ:1:B"), ...year })
          ]))
      )
      // A from the lookup; B in its own session, with its own (empty) days.
      assert.strictEqual(pages(seen), 2)
      assert.isTrue(result._tag === "Success" && result.success[0].entries.length > 0)
      assert.deepStrictEqual(result._tag === "Success" ? result.success[1].entries : undefined, [])
    }))

  it.effect("a later lookup of the address drops what an earlier one kept, even when it fails or its page does not read", () =>
    Effect.gen(function*() {
      const broken = Testing.schedulePage(home2).replace(/user\.pickup-schedule/g, "user.dashboard")
      const lookupTwiceThenCalendar = (api: MijnAfvalhulp["Service"]) =>
        Effect.andThen(
          find(api, { postCode: "0000ZZ", houseNumber: 2 }),
          Effect.andThen(Effect.exit(find(api, { postCode: "0000ZZ", houseNumber: 2 })), api.schedules({ addressId: Address.AddressId.make("0000ZZ:2:"), ...year }))
        )
      // The second lookup's page does not read: the calendar reads a page of its own, and fails on it as the second lookup's did.
      const unreadable = yield* asking(lookupTwiceThenCalendar, (n) => n === 6 || n === 9 ? { text: broken } : fake())
      assert.strictEqual(pages(unreadable.seen), 3)
      assert.deepStrictEqual(
        unreadable.result._tag === "Failure" && unreadable.result.failure._tag === "UpstreamDecodeError" ? unreadable.result.failure.operation : undefined,
        "calendar"
      )
      // The second lookup fails before it reads a page: the calendar still reads a page of its own.
      const failed = yield* asking(lookupTwiceThenCalendar, (n) => n === 4 ? { transportError: true } : fake())
      assert.strictEqual(pages(failed.seen), 2)
      assert.isTrue(failed.result._tag === "Success" && failed.result.success.entries.length > 0)
    }))

  it.effect("a refusal, or a page whose snapshot does not read, is not kept: the calendar asks again and says so", () =>
    Effect.gen(function*() {
      const refused = yield* asking((api) =>
        Effect.flatMap(Effect.exit(find(api, { postCode: "0000ZZ", houseNumber: 9 })), (lookup) =>
          Effect.map(Effect.exit(api.schedules({ addressId: Address.AddressId.make("0000ZZ:9:"), ...year })), (calendar) => ({ lookup, calendar })))
      )
      // Two refused sessions (form, submit, refusal each): nothing kept, nothing read from a kept answer.
      assert.strictEqual(refused.seen.length, 6)
      assert.strictEqual(pages(refused.seen), 0)
      assert.isTrue(refused.result._tag === "Success" && Exit.isFailure(refused.result.success.lookup))
      assert.isTrue(refused.result._tag === "Success" && Exit.isFailure(refused.result.success.calendar))
      const broken = Testing.schedulePage(home2).replace(/user\.pickup-schedule/g, "user.dashboard")
      const unreadable = yield* asking(
        (api) => Effect.flatMap(find(api, { postCode: "0000ZZ", houseNumber: 2 }), (found) => api.schedules({ addressId: found.address.id, ...year })),
        (n) => n === 3 || n === 6 ? { text: broken } : fake()
      )
      // The lookup still finds the address, as before; the calendar reads a new page in a new session, and fails on it.
      assert.strictEqual(pages(unreadable.seen), 2)
      assert.deepStrictEqual(
        unreadable.result._tag === "Failure" && unreadable.result.failure._tag === "UpstreamDecodeError" ? unreadable.result.failure.operation : undefined,
        "calendar"
      )
    }))
})
