/**
 * The wire: the fixed host, the address form exactly as Reinis's own page
 * sends it, no redirects followed, no tracing of address requests, one cookie
 * jar per session; Reinis's own codes as the only "not found"; the address
 * Reinis chose checked against the one asked for; and every other answer (a
 * changed form, a block page, another status, a calendar in another form)
 * an upstream failure, typed, retried only when asking again can help, and
 * never carrying the address, Reinis's id or a cookie; and a calendar read in
 * pieces Reinis accepts, never past the last published day, never an empty
 * year read as "no pickups".
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Registry, Reinis, ReinisConfig, Retry, Testing, toCollector } from "../src/index.ts"
import { NO_DATA } from "../src/operations/calendar.ts"
import { calendarReply, chosen, day, flight, refused, type Reply, scripted, testEcho, UUID } from "./helpers.ts"

const DEC_14 = Date.UTC(2026, 11, 14, 9)

const collector = Effect.map(Effect.service(Reinis), (api) => toCollector(Registry.registry, api))

const lookup = (input: Address.AddressInput) =>
  Effect.gen(function*() {
    return yield* (yield* collector).findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

const days = (id = "0000ZZ:1:", from = "2026-12-14", to = "2027-12-14") =>
  Effect.gen(function*() {
    return yield* (yield* collector).schedules({
      addressId: Address.AddressId.make(id),
      from: PlainDate.PlainDate.make(from),
      to: PlainDate.PlainDate.make(to)
    })
  })

const YEAR = "from=2026-12-14&to=2027-12-14"
/** The year after the coming one, read when the coming year's answer does not say where the calendar ends. */
const FAR = "from=2027-12-15&to=2028-12-14"
/** Reinis's answer for the far year: where its calendar ends, with no days past it. */
const farReply = (publishedThrough = "2027-12-31", ...days: ReadonlyArray<unknown>) => calendarReply(days, { publishedThrough })

type Outcome = string

const describeError = Effect.catchTags({
  AddressNotFound: (e: { readonly _tag: "AddressNotFound" }) => Effect.succeed<Outcome>(e._tag),
  CollectorUnavailable: (e: { readonly transient: boolean; readonly detail: string }) =>
    Effect.succeed<Outcome>(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
})

/** The outcome as text. The clock is set first unless a forking test has set it already (`setClock: false`). */
const run = <A, E, R>(
  effect: Effect.Effect<A, E, R | Reinis>,
  replies: ReadonlyArray<Reply>,
  policy: Retry.Policy = Retry.noRetries,
  setClock = true
) =>
  Effect.gen(function*() {
    if (setClock) yield* TestClock.setTime(DEC_14)
    const { layer, seen } = yield* scripted(replies, policy)
    const result = yield* effect.pipe(
      Effect.map((a) => (Array.isArray(a) && a.length > 0 && typeof a[0] === "object" && "dates" in a[0] ? `days:${a.length}` : "found")),
      describeError,
      Effect.provide(layer)
    )
    return { result, seen: yield* seen }
  })

const found = (input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" }, replies: ReadonlyArray<Reply> = [chosen()]) =>
  run(lookup(input), replies)

describe("requests", () => {
  it.effect("the address form goes to the fixed host as Reinis's page sends it, with the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* found()
      assert.strictEqual(result, "found")
      assert.deepStrictEqual(seen, [{
        method: "POST",
        url: "https://reinis.nl/postcode",
        redirect: "manual",
        tracerDisabled: true,
        userAgent: "kliko-reinis/0.1.0 (+https://github.com/nkootstra/kliko)",
        nextAction: ReinisConfig.ACTION_ID,
        contentType: "text/plain;charset=UTF-8",
        cookie: "",
        body: "[{\"postcode\":\"0000ZZ\",\"huisnummer\":\"1\"}]"
      }])
    }))

  it.effect("send the letter and addition as one addition, in capitals, only when there is one", () =>
    Effect.gen(function*() {
      const both = yield* found({ postCode: "0000zz", houseNumber: 4, houseLetter: "a", addition: "2" }, [chosen({ ...testEcho, huisnummer: "4", toevoeging: "A2" })])
      assert.strictEqual(both.result, "found")
      assert.strictEqual(both.seen[0]?.body, "[{\"postcode\":\"0000ZZ\",\"huisnummer\":\"4\",\"toev\":\"A2\"}]")
      const addition = yield* found({ postCode: "0000ZZ", houseNumber: 1, addition: "bis" }, [chosen({ ...testEcho, toevoeging: "BIS" })])
      assert.strictEqual(addition.seen[0]?.body, "[{\"postcode\":\"0000ZZ\",\"huisnummer\":\"1\",\"toev\":\"BIS\"}]")
    }))

  it.effect("the calendar reads in the session the form opened: its cookie and Reinis's id, the coming year on the host", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run(days(), [chosen(), calendarReply([day("2026-12-21", "gft")]), farReply()])
      assert.strictEqual(result, "days:1")
      assert.deepStrictEqual(seen.map((s) => [s.method, s.url, s.cookie.includes("scoop_at=session-1"), s.redirect, s.tracerDisabled]), [
        ["POST", "https://reinis.nl/postcode", false, "manual", true],
        ["GET", `https://reinis.nl/api/proxy/pickups/calendar?addressId=${UUID}&${YEAR}`, true, "manual", true],
        ["GET", `https://reinis.nl/api/proxy/pickups/calendar?addressId=${UUID}&${FAR}`, true, "manual", true]
      ])
    }))

  it.effect("reads the coming year even for one day, and a longer range in pieces of at most 366 days", () =>
    Effect.gen(function*() {
      const one = yield* run(days("0000ZZ:1:", "2026-12-21", "2026-12-21"), [chosen(), calendarReply([day("2026-12-21", "gft")]), farReply()])
      assert.strictEqual(one.result, "days:1")
      assert.deepStrictEqual(one.seen.map((s) => new URL(s.url).search), ["", `?addressId=${UUID}&${YEAR}`, `?addressId=${UUID}&${FAR}`])
      const long = yield* run(days("0000ZZ:1:", "2026-11-01", "2028-12-31"), [chosen(), calendarReply([day("2026-12-21", "gft")]), calendarReply([])])
      assert.deepStrictEqual(long.seen.slice(1).map((s) => new URL(s.url).search.replace(`?addressId=${UUID}&`, "")), [
        YEAR,
        "from=2026-11-01&to=2026-12-13",
        "from=2027-12-15&to=2028-12-14",
        "from=2028-12-15&to=2028-12-31",
        // No answer said where the calendar ends: the two years after the far one, one at a time.
        "from=2028-12-15&to=2029-12-15",
        "from=2029-12-16&to=2030-12-16"
      ])
    }))

  it.effect("a cold lookup and calendar make four requests, and each session starts without a cookie", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([{ reinis: Testing.defaultReinis }])
      const count = yield* Effect.gen(function*() {
        const [address] = yield* lookup({ postCode: "0000ZZ", houseNumber: "1" })
        return (yield* days(address.id)).length
      }).pipe(Effect.provide(layer))
      assert.isAbove(count, 0)
      const all = yield* seen
      assert.deepStrictEqual(all.map((s) => `${s.method} ${new URL(s.url).pathname}`), [
        "POST /postcode",
        "POST /postcode",
        "GET /api/proxy/pickups/calendar",
        "GET /api/proxy/pickups/calendar"
      ])
      assert.deepStrictEqual(all.filter((s) => s.method === "POST").map((s) => s.cookie), ["", ""])
    }))

  it.effect("a cold question for the Calendar's year makes four requests, three when Reinis's calendar ends within the coming year", () =>
    Effect.gen(function*() {
      // The Calendar asks from today to today + 366: one day past what Reinis takes at once.
      const coldQuestion = (publishedThrough: string) =>
        Effect.gen(function*() {
          const reinis: Testing.FakeReinis = {
            ...Testing.defaultReinis,
            homes: { "0000ZZ:1:": { gemeente: "Voorne aan Zee", events: Testing.defaultEvents, publishedThrough } }
          }
          const { layer, seen } = yield* scripted([{ reinis }])
          const shown = yield* Effect.gen(function*() {
            const [address] = yield* lookup({ postCode: "0000ZZ", houseNumber: "1" })
            return yield* days(address.id, "2026-12-14", "2027-12-15")
          }).pipe(Effect.provide(layer))
          const all = yield* seen
          return {
            requests: all.map((r) => `${r.method} ${new URL(r.url).pathname}${new URL(r.url).search.replace(/addressId=[^&]*&/, "")}`),
            last: shown.flatMap((sch) => sch.dates).reduce((max, d) => (d > max ? d : max), "")
          }
        })
      yield* TestClock.setTime(DEC_14)
      const later = yield* coldQuestion("2028-06-01")
      assert.deepStrictEqual(later.requests, [
        "POST /postcode",
        "POST /postcode",
        "GET /api/proxy/pickups/calendar?from=2026-12-14&to=2027-12-14",
        // The coming year's answer does not say where the calendar ends: the far year is read in place of the one day.
        "GET /api/proxy/pickups/calendar?from=2027-12-15&to=2028-12-14"
      ])
      const within = yield* coldQuestion("2027-06-30")
      assert.deepStrictEqual(within.requests, later.requests.slice(0, 3))
      // The same days as when the last piece was read: none after the published end.
      assert.isTrue(within.last <= "2027-06-30", within.last)
    }))

  it.effect("two lookups at once, both forms answered before either calendar is read, never share a jar", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      // Every calendar request waits until both address forms have been answered, so the two
      // sessions are open side by side: a shared jar would carry the second form's session (and
      // its address) into the first calendar, which the fake refuses (403), as Reinis does.
      const bothChosen = yield* Deferred.make<void>()
      const posts = yield* Ref.make(0)
      const seen = yield* Ref.make<ReadonlyArray<{ readonly path: string; readonly cookie: string }>>([])
      const respond = Testing.respond(Testing.defaultReinis)
      const client = HttpClient.make((request, url) =>
        Effect.gen(function*() {
          yield* Ref.update(seen, (all) => [...all, { path: url.pathname, cookie: request.headers["cookie"] ?? "" }])
          if (request.method === "POST") {
            const response = yield* respond(request, url)
            if ((yield* Ref.updateAndGet(posts, (n) => n + 1)) === 2) yield* Deferred.succeed(bothChosen, undefined)
            return response
          }
          yield* Deferred.await(bothChosen)
          return yield* respond(request, url)
        }))
      const layer = Reinis.layerWith({}).pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(Retry.layer(Retry.noRetries))
      )
      const [one, two] = yield* Effect.all([days("0000ZZ:1:"), days("0000ZZ:2:A")], { concurrency: 2 }).pipe(Effect.provide(layer))
      assert.isAbove(one?.length ?? 0, 0)
      assert.isAbove(two?.length ?? 0, 0)
      const all = yield* Ref.get(seen)
      // Both forms went out with an empty jar, before any calendar request.
      assert.deepStrictEqual(all.slice(0, 2).map((r) => [r.path, r.cookie]), [["/postcode", ""], ["/postcode", ""]])
      // Each calendar request carried exactly one session, and the two differ.
      const sessions = all.filter((r) => r.path.endsWith("/calendar")).map((r) => r.cookie.match(/scoop_at=[^;]*/g) ?? [])
      assert.strictEqual(sessions.length, 4) // the coming year and the far year, per session
      assert.deepStrictEqual(sessions.map((list) => list.length), [1, 1, 1, 1])
      assert.strictEqual(new Set(sessions.map((list) => list[0])).size, 2)
    }))

  it.effect("two households asked at once never share a session", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const { layer, seen } = yield* scripted([{ reinis: Testing.defaultReinis }])
      const both = yield* Effect.all([days("0000ZZ:1:"), days("0000ZZ:5:")], { concurrency: 2 }).pipe(Effect.provide(layer))
      assert.strictEqual(both.length, 2)
      const all = yield* seen
      assert.deepStrictEqual(all.filter((s) => s.method === "POST").map((s) => s.cookie), ["", ""])
      // Each calendar read carried its own session's cookie.
      const sessions = all.filter((s) => s.url.includes("/pickups/calendar")).map((s) => s.cookie)
      assert.strictEqual(new Set(sessions).size, 2)
    }))
})

describe("answers", () => {
  it.effect.each([
    ["ADDRESS_NOT_FOUND"],
    ["ADDRESS_OUT_OF_REGION"],
    ["ADDRESS_FORBIDDEN"]
  ] as const)("Reinis's %s is not found", ([code]) =>
    Effect.gen(function*() {
      assert.strictEqual((yield* found(undefined, [refused(code)])).result, "AddressNotFound")
    }))

  it.effect("a unit Reinis chose for a bare number, or a bare number for a unit, is not found: never another household", () =>
    Effect.gen(function*() {
      const unitForBare = yield* found(undefined, [chosen({ ...testEcho, toevoeging: "A" })])
      assert.strictEqual(unitForBare.result, "AddressNotFound")
      const bareForUnit = yield* found({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" }, [chosen(testEcho)])
      assert.strictEqual(bareForUnit.result, "AddressNotFound")
      const otherUnit = yield* found({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "A" }, [chosen({ ...testEcho, toevoeging: "B" })])
      assert.strictEqual(otherUnit.result, "AddressNotFound")
      // Written with a separator or in lower case, it is still the unit asked for.
      const spelled = yield* found({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "A", addition: "2" }, [chosen({ ...testEcho, toevoeging: "a-2" })])
      assert.strictEqual(spelled.result, "found")
    }))

  it.effect("an address Reinis puts in a municipality the registry does not serve is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* found(undefined, [chosen({ ...testEcho, gemeente: "Testgemeente" })])).result, "AddressNotFound")
    }))

  it.effect.each([
    ["a stale action id (409, x-nextjs-action-not-found)", { text: "Server Action unavailable.", status: 409, headers: { "content-type": "text/plain", "x-nextjs-action-not-found": "1" } }, "unavailable(lasting): choose: unreadable response"],
    ["a refusal that is not Reinis's 'not found'", refused("ADDRESS_NO_TENANT"), "unavailable(lasting): choose: unreadable response"],
    ["the form refusing the number", refused("INVALID_HUISNUMMER"), "unavailable(lasting): choose: unreadable response"],
    ["Reinis being rate limited", refused("RATE_LIMITED"), "unavailable(transient): choose: HTTP 429"],
    ["Reinis's backend being unreachable", refused("BACKEND_UNREACHABLE"), "unavailable(transient): choose: HTTP 503"],
    ["a block page served as 200", { text: "<html><title>Access denied</title></html>" }, "unavailable(lasting): choose: unreadable response"],
    ["flight rows without the pointer", { text: "1:{\"ok\":true}\n", headers: { "content-type": "text/x-component" } }, "unavailable(lasting): choose: unreadable response"],
    ["a pointer to a row that is not there", { text: flight({ ok: true, data: { addressId: UUID } }, "$@7"), headers: { "content-type": "text/x-component" } }, "unavailable(lasting): choose: unreadable response"],
    ["a result in another form", { text: flight({ ok: true, data: {} }), headers: { "content-type": "text/x-component" } }, "unavailable(lasting): choose: unreadable response"],
    ["a found address without the chosen-address cookie", { text: flight({ ok: true, data: { addressId: UUID } }), headers: { "content-type": "text/x-component" } }, "unavailable(lasting): choose: unreadable response"],
    ["a chosen address in another form", chosen({ postcode: "0000ZZ" }), "unavailable(lasting): choose: unreadable response"],
    ["a chosen address with another number", chosen({ ...testEcho, huisnummer: "2" }), "unavailable(lasting): choose: unreadable response"],
    ["a chosen address with another postcode", chosen({ ...testEcho, postcode: "0000ZY" }), "unavailable(lasting): choose: unreadable response"],
    ["a 409 that is not about the action", { text: "conflict", status: 409 }, "unavailable(lasting): choose: HTTP 409"],
    ["a 403", { text: "Forbidden", status: 403 }, "unavailable(lasting): choose: HTTP 403"],
    ["a redirect, which is never followed", { text: "", status: 303, headers: { location: "https://elsewhere.example/" } }, "unavailable(lasting): choose: HTTP 303"],
    ["a 500", { text: "", status: 500 }, "unavailable(transient): choose: HTTP 500"]
  ] as const)("%s is never 'not found'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* found(undefined, [reply])
      assert.isTrue(result.startsWith(expected), result)
    }))

  it.effect("a calendar body past the size cap is unreadable, never days, even when it is valid JSON", () =>
    Effect.gen(function*() {
      // A well-formed answer with one day, padded past the 2 MiB cap: without the cap it would be read as that day.
      const padded: Reply = { json: { ok: true, data: { days: [day("2026-12-21", "gft")], pad: "x".repeat(3 * 1024 * 1024) } } }
      const { result } = yield* run(days(), [chosen(), padded, farReply()])
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result.slice(0, 120))
      // The same answer without the padding is read.
      const plain = yield* run(days(), [chosen(), calendarReply([day("2026-12-21", "gft")]), farReply()])
      assert.strictEqual(plain.result, "days:1")
    }))

  it.effect("a body past the size cap is unreadable, not 'not found'", () =>
    Effect.gen(function*() {
      const { result } = yield* found(undefined, [{ text: flight({ ok: false, error: "ADDRESS_NOT_FOUND" }) + "x".repeat(3 * 1024 * 1024), headers: { "content-type": "text/x-component" } }])
      assert.isTrue(result.startsWith("unavailable(lasting): choose: unreadable response"), result.slice(0, 120))
    }))
})

describe("calendar", () => {
  const withYear = (...replies: ReadonlyArray<Reply>) => run(days(), [chosen(), ...replies])

  it.effect("an empty year is no pickups only when Reinis says the address has no rounds at the door", () =>
    Effect.gen(function*() {
      const flagged = yield* withYear(calendarReply([], { noKerbsideRounds: true }))
      assert.strictEqual(flagged.result, "found") // an empty list of schedules
      const silent = yield* withYear(calendarReply([]))
      assert.isTrue(silent.result.startsWith("unavailable(transient): calendar: no collection data"), silent.result)
    }))

  it.effect("drops every day after the last one Reinis has published, whichever answer says so", () =>
    Effect.gen(function*() {
      const cut = yield* withYear(calendarReply([day("2026-12-21", "gft"), day("2027-01-05", "rest"), day("2027-01-19", "rest")], { publishedThrough: "2027-01-09" }))
      assert.strictEqual(cut.result, "days:2") // GFT and residual waste: residual waste only on the 5th
      const gone = yield* withYear(calendarReply([day("2027-01-19", "rest")], { publishedThrough: "2027-01-09" }))
      assert.isTrue(gone.result.startsWith("unavailable(transient): calendar: no collection data"), gone.result)
      // Said only by the answer for the later piece: still the end of what is published.
      const { result } = yield* run(days("0000ZZ:1:", "2026-12-14", "2028-02-01"), [
        chosen(),
        calendarReply([day("2027-12-01", "gft")]),
        calendarReply([day("2027-12-20", "rest"), day("2028-01-10", "pmd")], { publishedThrough: "2027-12-31" })
      ])
      assert.strictEqual(result, "days:2") // GFT and residual waste; PMD in 2028 is not published
    }))

  it.effect("without publishedThrough in the coming year, learns the end from the far year, and shows only this year when even that is silent", () =>
    Effect.gen(function*() {
      const coming = calendarReply([day("2026-12-21", "gft"), day("2027-12-01", "rest")])
      // The far year says where the calendar ends: every day through it is shown.
      const said = yield* run(days("0000ZZ:1:", "2026-12-14", "2028-02-01"), [
        chosen(),
        coming,
        farReply("2028-01-31", day("2027-12-20", "pmd"), day("2028-01-10", "opk"))
      ])
      assert.strictEqual(said.result, "days:4")
      // Silent too, and so are the two years after it: Reinis does not say where its calendar ends, so only 2026 is shown.
      const silent = yield* run(days("0000ZZ:1:", "2026-12-14", "2028-02-01"), [
        chosen(),
        coming,
        calendarReply([day("2027-12-20", "pmd"), day("2028-01-10", "opk")]),
        calendarReply([])
      ])
      assert.strictEqual(silent.result, "days:1")
    }))

  describe("when the far year does not say where the calendar ends either (18 December 2026: 3 of 12 Voorne aan Zee homes)", () => {
    /** The calendar requests after the lookup, without Reinis's id. */
    const ranges = (seen: ReadonlyArray<{ readonly url: string }>) =>
      seen.slice(1).map((s) => new URL(s.url).search.replace(`?addressId=${UUID}&`, ""))
    const coming = calendarReply([day("2026-12-21", "gft"), day("2027-03-01", "rest"), day("2027-12-06", "opk")])
    const Y2 = "from=2028-12-15&to=2029-12-15"
    const Y3 = "from=2029-12-16&to=2030-12-16"

    it.effect("silent, then silent, then stated: every day through the end Reinis stated is shown, and nothing more is asked", () =>
      Effect.gen(function*() {
        const { result, seen } = yield* run(days(), [
          chosen(),
          coming,
          calendarReply([day("2027-12-20", "pmd")]),
          farReply("2028-06-07", day("2029-01-08", "gft"))
        ])
        assert.strictEqual(result, "days:3") // GFT, residual waste and paper in 2027, all on or before June 2028
        assert.deepStrictEqual(ranges(seen), [YEAR, FAR, Y2])
      }))

    it.effect("all silent: only this year's days, after the far year and two more were asked", () =>
      Effect.gen(function*() {
        const { result, seen } = yield* run(days(), [
          chosen(),
          coming,
          calendarReply([day("2027-12-20", "pmd")]),
          calendarReply([day("2029-01-08", "gft")]),
          calendarReply([day("2030-01-07", "gft")])
        ])
        assert.strictEqual(result, "days:1") // GFT on 21 December 2026 only
        assert.deepStrictEqual(ranges(seen), [YEAR, FAR, Y2, Y3])
      }))

    it.effect("a stated end in the first range read asks for nothing more", () =>
      Effect.gen(function*() {
        const first = yield* run(days(), [chosen(), calendarReply([day("2026-12-21", "gft"), day("2027-12-06", "opk")], { publishedThrough: "2027-06-30" })])
        assert.strictEqual(first.result, "days:1") // paper in December 2027 is after the stated end
        assert.deepStrictEqual(ranges(first.seen), [YEAR])
        const far = yield* run(days(), [chosen(), coming, farReply("2028-06-07")])
        assert.strictEqual(far.result, "days:3")
        assert.deepStrictEqual(ranges(far.seen), [YEAR, FAR])
      }))
  })

  it.effect("on 15 December 2027, the coming year's repeats through December 2028 are cut where the far year says", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(Date.UTC(2027, 11, 15, 9))
      const { result, seen } = yield* run(days("0000ZZ:1:", "2027-12-15", "2028-12-15"), [
        chosen(),
        calendarReply([day("2027-12-20", "gft"), day("2028-06-26", "rest"), day("2028-12-04", "pmd")]),
        farReply("2028-06-30")
      ], Retry.noRetries, false)
      assert.strictEqual(result, "days:2") // GFT and residual waste; PMD in December 2028 is not published
      assert.deepStrictEqual(seen.slice(1).map((s) => new URL(s.url).search.replace(`?addressId=${UUID}&`, "")), [
        "from=2027-12-15&to=2028-12-14",
        "from=2028-12-15&to=2029-12-15"
      ])
    }))

  it.effect("with different ends in different pieces, the earliest wins", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run(days("0000ZZ:1:", "2026-12-14", "2029-06-01"), [
        chosen(),
        calendarReply([day("2026-12-21", "gft")]),
        // The far year says June 2028 and lists April; the piece after it says March.
        farReply("2028-06-30", day("2028-02-14", "rest"), day("2028-04-03", "opk")),
        farReply("2028-03-01")
      ])
      assert.strictEqual(result, "days:2") // GFT and residual waste; paper in April is after the earliest end
      assert.strictEqual(seen.length, 4)
    }))

  it.effect.each([
    ["at 23:30 on 31 December in Amsterdam, today is still 31 December", Date.UTC(2026, 11, 31, 22, 30), "2026-12-31", "from=2026-12-31&to=2027-12-31", "days:1"],
    ["at 00:30 on 1 January in Amsterdam (23:30 UTC), today is 1 January", Date.UTC(2026, 11, 31, 23, 30), "2027-01-01", "from=2027-01-01&to=2028-01-01", "days:3"],
    ["on 1 January", Date.UTC(2027, 0, 1, 12), "2027-01-01", "from=2027-01-01&to=2028-01-01", "days:3"]
  ] as const)("%s: the coming year and, when Reinis is silent, this year's end", ([, now, today, coming, expected]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(now)
      // Reinis says nowhere where its calendar ends: only days through 31 December of today's year are shown.
      const { result, seen } = yield* run(days("0000ZZ:1:", today, today), [
        chosen(),
        calendarReply(today === "2026-12-31"
          ? [day("2026-12-31", "gft"), day("2027-01-04", "rest")]
          : [day("2027-01-01", "gft"), day("2027-01-04", "rest"), day("2027-12-31", "opk"), day("2028-01-01", "pmd")]),
        calendarReply([])
      ], Retry.noRetries, false)
      assert.strictEqual(new URL(seen[1]?.url ?? "https://x").search.replace(`?addressId=${UUID}&`, ""), coming)
      assert.strictEqual(result, "days:1") // today's day only
      // The whole coming year as Kliko asks it: only this year's days (streams counted, 2028's PMD cut).
      const year = yield* run(days("0000ZZ:1:", today, today === "2026-12-31" ? "2027-12-31" : "2028-01-01"), [
        chosen(),
        calendarReply(today === "2026-12-31"
          ? [day("2026-12-31", "gft"), day("2027-01-04", "rest")]
          : [day("2027-01-01", "gft"), day("2027-01-04", "rest"), day("2027-12-31", "opk"), day("2028-01-01", "pmd")]),
        calendarReply([])
      ], Retry.noRetries, false)
      assert.strictEqual(year.result, expected)
    }))


  it.effect.each([
    ["days for an address Reinis says has no rounds", calendarReply([day("2026-12-21", "gft")], { noKerbsideRounds: true }), "calendar: unreadable response"],
    ["a pickup filed under another day", calendarReply([{ date: "2026-12-21", pickups: [{ date: "2026-12-22", streamId: "gft" }] }]), "calendar: unreadable response"],
    ["a day outside the range asked for", calendarReply([day("2028-12-21", "gft")]), "calendar: unreadable response"],
    ["a day that does not exist", calendarReply([day("2027-02-30", "gft")]), "calendar: unreadable response"],
    ["a stream id in another form", calendarReply([day("2026-12-21", "GFT inzameling")]), "calendar: unreadable response"],
    ["an answer in another form", { json: { ok: true, data: { pickups: [] } } }, "calendar: unreadable response"],
    ["a refusal served as 200", { json: { ok: false, error: { code: "INVALID_INPUT" } } }, "calendar: unreadable response"],
    ["a range Reinis finds too large", { json: { ok: false, error: { code: "RANGE_TOO_LARGE" } }, status: 400 }, "calendar: HTTP 400"],
    ["an address outside the session", { json: { ok: false, error: { code: "ADDRESS_FORBIDDEN" } }, status: 403 }, "calendar: HTTP 403"],
    ["no session", { json: { ok: false, error: { code: "UNAUTHORIZED" } }, status: 401 }, "calendar: HTTP 401"],
    ["a page served as HTML", { text: "<html></html>" }, "calendar: unreadable response"],
    ["a 502", { text: "", status: 502 }, "calendar: HTTP 502"]
  ] as const)("%s is never 'no pickups'", ([, reply, expected]) =>
    Effect.gen(function*() {
      const { result } = yield* withYear(reply)
      assert.include(result, expected)
      assert.isTrue(result.startsWith("unavailable"), result)
    }))
})

describe("where the calendar ends", () => {
  const int = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }))

  it.effect.prop(
    "days shown never pass the end Reinis states, or 31 December of this year when it never states one",
    {
      year: int(2026, 2030),
      inDecember: Schema.Boolean,
      dayOfYear: int(0, 364),
      firstPickup: int(0, 6),
      a: int(0, 731),
      b: int(0, 731),
      p: int(0, 731),
      neverSays: Schema.Boolean
    },
    ({ a, b, dayOfYear, firstPickup, inDecember, neverSays, p, year }) =>
      Effect.gen(function*() {
        const today = PlainDate.addDays(PlainDate.PlainDate.make(inDecember ? `${year}-12-01` : `${year}-01-01`), inDecember ? dayOfYear % 31 : dayOfYear)
        yield* TestClock.setTime((PlainDate.toEpochDay(today) * 24 + 12) * 3_600_000)
        const end = PlainDate.addDays(today, p)
        // Reinis's route repeats the round long past anything published, as the live one does.
        const pickups = Testing.every(PlainDate.addDays(today, firstPickup), 7, PlainDate.addDays(today, 900))
        const home: Testing.FakeHome = { gemeente: "Voorne aan Zee", events: pickups.map((date) => ({ date, stream: "rest" })), ...(neverSays ? {} : { publishedThrough: end }) }
        const from = PlainDate.addDays(today, Math.min(a, b))
        const to = PlainDate.addDays(today, Math.max(a, b))
        const result = yield* Effect.result(
          Effect.flatMap(Effect.service(Reinis), (api) => api.calendar({ addressId: Address.AddressId.make("0000ZZ:1:"), from, to })).pipe(
            Effect.provide(Reinis.layerTest({ homes: { "0000ZZ:1:": home } }))
          )
        )
        // Written out, not taken from the SDK: the stated end, else 31 December of the year today is in.
        const horizon = neverSays ? PlainDate.PlainDate.make(`${PlainDate.toParts(today).year}-12-31`) : end
        const context = `today ${today}, range ${from}..${to}, end ${neverSays ? "never said" : end}`
        if (!pickups.some((date) => date >= today && date <= horizon)) {
          assert.isTrue(Result.isFailure(result) && result.failure._tag === "UpstreamDecodeError" && result.failure.issue === NO_DATA, context)
        } else {
          assert.isTrue(Result.isSuccess(result), context)
          if (Result.isSuccess(result)) {
            assert.deepStrictEqual(result.success.map((e) => String(e.date)), pickups.filter((date) => date >= from && date <= to && date <= horizon), context)
          }
        }
      }),
    // 1.8 s on one CI run, about 1.6 s on a fast one: CI runs differ up to 4x, so its own limit.
    { arbitrary: { runs: 50 }, timeout: 15_000 }
  )
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx, Reinis's own rate limit and network errors", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const fiber = yield* run(
        lookup({ postCode: "0000ZZ", houseNumber: "1" }),
        [{ text: "", status: 429, headers: { "retry-after": "1" } }, refused("RATE_LIMITED"), { transportError: true }, chosen()],
        Retry.defaultPolicy,
        false
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "found")
      assert.strictEqual(seen.length, 4)
      // Every retry is a new form answer in the same, still empty, session.
      assert.isTrue(seen.every((s) => s.cookie === ""))
    }))

  it.effect("are not retried when the answer is final: a stale form, a refusal, a block page", () =>
    Effect.gen(function*() {
      for (const reply of [
        { text: "Server Action unavailable.", status: 409, headers: { "x-nextjs-action-not-found": "1" } },
        refused("ADDRESS_NO_TENANT"),
        { text: "<html>blocked</html>" }
      ] as const) {
        const { seen } = yield* run(lookup({ postCode: "0000ZZ", houseNumber: "1" }), [reply], Retry.defaultPolicy)
        assert.strictEqual(seen.length, 1)
      }
    }))

  it.effect("an empty year is reported as temporary, as Reinis itself says, but not asked again at once", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* run(days(), [chosen(), calendarReply([])], Retry.defaultPolicy)
      assert.isTrue(result.startsWith("unavailable(transient): calendar: no collection data"), result)
      assert.strictEqual(seen.length, 2)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_14)
      const fiber = yield* run(lookup({ postCode: "0000ZZ", houseNumber: "1" }), [{ hang: true }], Retry.noRetries, false).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): choose: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", [{ transportError: true }]],
    ["an HTTP error", [{ text: "0000ZZ 1 is not allowed", status: 403 }]],
    ["a block page", [{ text: "0000ZZ 1 was blocked" }]],
    ["another address chosen", [chosen({ ...testEcho, huisnummer: "2", straat: "Geheimstraat" })]],
    ["an unreadable calendar", [chosen(), calendarReply([{ date: "0000ZZ", pickups: [{ date: "Geheimstraat", streamId: "gft" }] }])]],
    ["a refused calendar", [chosen(), { json: { ok: false, error: { code: "Geheimstraat 0000ZZ" } }, status: 403 }]]
  ] as const)("%s keeps neither the address, Reinis's id nor a cookie", ([, replies]) =>
    Effect.gen(function*() {
      const { result } = yield* run(days(), replies)
      for (const secret of ["0000ZZ", "blocked", "Geheimstraat", UUID, "session-1"]) {
        assert.notInclude(result, secret)
      }
    }))
})
