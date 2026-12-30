/**
 * How the SDK talks to Omrin: one fixed host, no redirect followed, no client
 * span, Kliko's own user agent, one cookie jar per lookup, and every answer it
 * cannot trust an error, never "not found" or "no pickups".
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type Collector, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { TestClock } from "effect/testing"
import { Omrin, OmrinConfig, OPERATION_DEADLINE, Registry, Retry, Testing, toCollector } from "../src/index.ts"
import { isLookup, isResult, type Override, site } from "./helpers.ts"

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))
const id = (value: string) => Address.AddressId.make(value)
const january = { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-01-31") }
const testEntry: Registry.Registry = { ...Registry.registry, served: [CoreTesting.testMunicipality], excluded: [] }
const collector = Effect.map(Effect.service(Omrin), (api) => toCollector(testEntry, api))

/** The fake's result page for what was sent, with `edit` applied. */
const page = (sent: { readonly zipCode: string; readonly houseNumber: string; readonly addition: string }, edit: (html: string) => string = (h) => h) =>
  edit(Testing.resultPage(Testing.defaultHomes, Option.some(sent)))

/** What the collector answers for home 1's January, as a tag. */
const outcome = (override: Parameters<typeof site>[0]) =>
  Effect.gen(function*() {
    const { layer } = yield* site(override)
    return yield* Effect.provide(
      Effect.flatMap(collector, (c) =>
        c.schedules({ addressId: id("0000ZZ:1::"), ...january }).pipe(
          Effect.map(() => "answered"),
          Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable:${e.transient}`))
        )),
      layer
    )
  })

const when = (pick: (url: URL, method: string) => boolean, reply: Override) => (request: { readonly method: string }, url: URL) =>
  pick(url, request.method) ? Option.some(reply) : Option.none()

describe("requests", () => {
  it.effect("go to omrin.nl alone, with Kliko's user agent, no redirect followed and no client span", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.provide(
        Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:2:A:1"), ...january })),
        layer
      )
      const requests = yield* seen
      assert.deepStrictEqual(Arr.map(requests, (r) => `${r.method} ${new URL(r.url).pathname}${new URL(r.url).search}`), [
        "GET /api/postcodeapi/0000ZZ/2/A1",
        "GET /zelf-regelen/afvalkalender",
        "POST /zelf-regelen/afvalkalender",
        "GET /zelf-regelen/afvalkalender?step=1"
      ])
      assert.isTrue(Arr.every(requests, (r) => new URL(r.url).origin === "https://www.omrin.nl"))
      assert.isTrue(Arr.every(requests, (r) => r.redirect === "manual" && r.tracerDisabled))
      assert.isTrue(Arr.every(requests, (r) => r.userAgent === OmrinConfig.DEFAULT_USER_AGENT))
    }))

  it.effect("finding an address asks the lookup, then reads its calendar page in the same session", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.provide(Effect.flatMap(collector, (c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses)), layer)
      assert.deepStrictEqual(Arr.map(yield* seen, (r) => r.method), ["GET", "GET", "POST", "GET"])
    }))

  it.effect("an address the lookup does not know is not found after the lookup alone", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      const missed = yield* Effect.provide(
        Effect.flatMap(collector, (c) => Effect.flip(Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 7 }), c.findAddresses))),
        layer
      )
      assert.strictEqual(missed._tag, "AddressNotFound")
      assert.strictEqual((yield* seen).length, 1)
    }))

  it.effect("each lookup has its own cookie jar: the next starts with no cookie at all", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.provide(
        Effect.flatMap(collector, (c) =>
          Effect.all([
            c.schedules({ addressId: id("0000ZZ:1::"), ...january }),
            c.schedules({ addressId: id("0000ZZ:3::2"), ...january })
          ])),
        layer
      )
      const requests = yield* seen
      // The second session's lookup and form page carry no cookie from the first.
      assert.deepStrictEqual(Arr.map(requests, (r) => r.cookie === ""), [true, true, false, false, true, true, false, false])
      assert.isTrue(Arr.every(Arr.filter(requests, (r) => r.method === "POST"), (r) => r.cookie.includes("Antiforgery")))
    }))
})

describe("Omrin's unknown-address page for an address the lookup knows", () => {
  const home1 = { zipCode: "0000ZZ", houseNumber: "1", addition: "" }
  const unknownPage: Override = { status: 200, body: Testing.resultPage([], Option.some(home1)) }
  /** What finding home 1 (or `houseNumber`) answers, as a tag, and the requests it sent. */
  const find = (override: Parameters<typeof site>[0], houseNumber = 1) =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site(override)
      const answer = yield* Effect.provide(
        Effect.flatMap(collector, (c) =>
          Effect.flatMap(query({ postCode: "0000ZZ", houseNumber }), c.findAddresses).pipe(
            Effect.map(() => "found"),
            Effect.catchTag("AddressNotFound", () => Effect.succeed("not found")),
            Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable:${e.transient}`))
          )),
        layer
      )
      return { answer, requests: yield* seen }
    })

  it.effect("is not found only when a second session of its own shows the same page", () =>
    Effect.gen(function*() {
      const { answer, requests } = yield* find(() => Option.none(), 9)
      assert.strictEqual(answer, "not found")
      assert.deepStrictEqual(Arr.map(requests, (r) => r.method), ["GET", "GET", "POST", "GET", "GET", "GET", "POST", "GET"])
      // The second session starts with no cookie from the first.
      assert.deepStrictEqual(Arr.map(requests, (r) => r.cookie === ""), [true, true, false, false, true, true, false, false])
    }))

  it.effect("shown once for a home whose calendar the next session shows, is that home, never not found", () =>
    Effect.gen(function*() {
      const { answer, requests } = yield* find((_, url, n) => n === 4 && isResult(url) ? Option.some(unknownPage) : Option.none())
      assert.strictEqual(answer, "found")
      assert.strictEqual(requests.length, 8)
    }))

  it.effect("followed by anything else in the second session is unreadable, never not found", () =>
    Effect.gen(function*() {
      const first = (url: URL, n: number) => n === 4 && isResult(url)
      // The lookup no longer knows it.
      const forgot = yield* find((_, url, n) =>
        first(url, n) ? Option.some(unknownPage) : n === 5 && isLookup(url) ? Option.some({ status: 204 }) : Option.none())
      assert.strictEqual(forgot.answer, "unavailable:false")
      // The second result page fails.
      const down = yield* find((_, url, n) =>
        first(url, n) ? Option.some(unknownPage) : n === 8 && isResult(url) ? Option.some({ status: 503 }) : Option.none())
      assert.strictEqual(down.answer, "unavailable:true")
    }))
})

describe("a whole operation has a deadline", () => {
  // Each request answers within its own (long) timeout, but the chain does not: only the deadline ends it.
  const slow = (_request: { readonly method: string }, url: URL) =>
    isResult(url) ? Option.some<Override>({ hang: true }) : Option.none<Override>()
  const run = <A, E extends { readonly _tag: string }>(use: (c: Collector.WasteCollector) => Effect.Effect<A, E>) =>
    Effect.gen(function*() {
      const { layer } = yield* site(slow, Testing.defaultHomes, Retry.noRetries, { requestTimeout: Duration.seconds(60) })
      const fiber = yield* Effect.forkChild(Effect.provide(Effect.flatMap(collector, (c) => Effect.result(use(c))), layer))
      yield* TestClock.adjust(Duration.subtract(OPERATION_DEADLINE, Duration.seconds(1)))
      const early = fiber.pollUnsafe()
      yield* TestClock.adjust(Duration.seconds(2))
      return { early, done: yield* Fiber.join(fiber) }
    })

  // The owner's decision of 18 December 2026 (VERIFICATION.md): a whole find or calendar read ends as an outage after 25 s.
  it("is 25 seconds", () => {
    assert.isTrue(Duration.equals(OPERATION_DEADLINE, Duration.seconds(25)), Duration.format(OPERATION_DEADLINE))
  })

  it.effect("finding an address ends as a transient outage at the deadline, never later and never not found", () =>
    Effect.gen(function*() {
      const { early, done } = yield* run((c) => Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses))
      assert.isUndefined(early)
      assert.isTrue(Result.isFailure(done) && "transient" in done.failure && done.failure.transient === true, String(Result.isFailure(done) && done.failure._tag))
    }))

  it.effect("reading a calendar ends as a transient outage at the deadline, never later and never no pickups", () =>
    Effect.gen(function*() {
      const { early, done } = yield* run((c) => c.schedules({ addressId: id("0000ZZ:1::"), ...january }))
      assert.isUndefined(early)
      assert.isTrue(Result.isFailure(done) && "transient" in done.failure && done.failure.transient === true, String(Result.isFailure(done) && done.failure._tag))
    }))
})

describe("a calendar read right after its address was found", () => {
  const findThenRead = (wait: Duration.Duration, houseNumber = 1, override?: Parameters<typeof site>[0]) =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site(override)
      const schedules = yield* Effect.gen(function*() {
        const c = yield* collector
        const [address] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber }))
        yield* TestClock.adjust(wait)
        return yield* c.schedules({ addressId: address.id, ...january })
      }).pipe(Effect.provide(layer))
      return { schedules, requests: yield* seen }
    })

  it.effect("is the page the find read: four requests in one session, and the same days as a session of its own reads", () =>
    Effect.gen(function*() {
      const kept = yield* findThenRead(Duration.zero)
      assert.deepStrictEqual(Arr.map(kept.requests, (r) => r.method), ["GET", "GET", "POST", "GET"])
      const { layer } = yield* site()
      const own = yield* Effect.provide(Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...january })), layer)
      assert.isAbove(own.length, 0)
      assert.deepStrictEqual(kept.schedules, own)
    }))

  it.effect("is read again in a session of its own once 30 seconds have passed: no cookie is carried over", () =>
    Effect.gen(function*() {
      const { requests } = yield* findThenRead(Duration.seconds(31))
      assert.deepStrictEqual(Arr.map(requests, (r) => r.method), ["GET", "GET", "POST", "GET", "GET", "GET", "POST", "GET"])
      assert.deepStrictEqual(Arr.map(requests, (r) => r.cookie === ""), [true, true, false, false, true, true, false, false])
    }))

  it.effect("is read again after New Year's midnight, however recent", () =>
    Effect.gen(function*() {
      // 23:59:50 in Amsterdam on 31 December.
      yield* TestClock.setTime(Date.UTC(2026, 11, 31, 22, 59, 50))
      const { requests } = yield* findThenRead(Duration.seconds(15))
      assert.lengthOf(requests, 8)
    }))

  it.effect("is never another unit's page", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.gen(function*() {
        const c = yield* collector
        yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 1 }))
        yield* c.schedules({ addressId: id("0000ZZ:2:A:1"), ...january })
      }).pipe(Effect.provide(layer))
      const lookups = Arr.filter(yield* seen, (r) => r.url.includes("/api/postcodeapi/"))
      assert.deepStrictEqual(Arr.map(lookups, (r) => new URL(r.url).pathname), ["/api/postcodeapi/0000ZZ/1", "/api/postcodeapi/0000ZZ/2/A1"])
    }))

  it.effect("is the unit's own page when that unit was found: four requests, no second session", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.gen(function*() {
        const c = yield* collector
        const [address] = yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A", addition: "1" }))
        assert.strictEqual(address.id, "0000ZZ:2:A:1")
        yield* c.schedules({ addressId: address.id, ...january })
      }).pipe(Effect.provide(layer))
      assert.lengthOf(yield* seen, 4)
    }))

  it.effect("is never the page of another unit at the same number", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.gen(function*() {
        const c = yield* collector
        yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))
        yield* c.schedules({ addressId: id("0000ZZ:2:A:1"), ...january })
        yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 3, addition: "2" }))
        yield* c.schedules({ addressId: id("0000ZZ:3::"), ...january }).pipe(Effect.ignore)
      }).pipe(Effect.provide(layer))
      const lookups = Arr.filter(yield* seen, (r) => r.url.includes("/api/postcodeapi/"))
      assert.deepStrictEqual(Arr.map(lookups, (r) => new URL(r.url).pathname), [
        "/api/postcodeapi/0000ZZ/2/A",
        "/api/postcodeapi/0000ZZ/2/A1",
        "/api/postcodeapi/0000ZZ/3/2",
        "/api/postcodeapi/0000ZZ/3"
      ])
    }))

  it.effect("is the kept page when asked again within the 30 seconds, at 25 s: no second request", () =>
    Effect.gen(function*() {
      const { requests } = yield* findThenRead(Duration.seconds(25))
      assert.lengthOf(requests, 4)
    }))

  it.effect("keeps at most 32 pages: the 33rd found drops the first, which is read afresh", () =>
    Effect.gen(function*() {
      const homes = Arr.makeBy(33, (i): Testing.FakeHome => ({
        postCode: "0000ZZ",
        houseNumber: 101 + i,
        street: "Teststraat",
        city: "TESTDORP",
        years: Testing.defaultYears
      }))
      const { layer, seen } = yield* site(undefined, homes)
      const counts = yield* Effect.gen(function*() {
        const c = yield* collector
        for (const home of homes) yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: home.houseNumber }))
        const before = (yield* seen).length
        yield* c.schedules({ addressId: id("0000ZZ:133::"), ...january })
        const keptLast = (yield* seen).length - before
        yield* c.schedules({ addressId: id("0000ZZ:101::"), ...january })
        return { before, keptLast, droppedFirst: (yield* seen).length - before - keptLast }
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(counts, { before: 33 * 4, keptLast: 0, droppedFirst: 4 })
    }))

  it.effect("after a lettered unit was found, the bare number's calendar is read afresh, never the unit's page", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site()
      yield* Effect.gen(function*() {
        const c = yield* collector
        yield* c.findAddresses(yield* query({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }))
        yield* Effect.ignore(c.schedules({ addressId: id("0000ZZ:2::"), ...january }))
      }).pipe(Effect.provide(layer))
      const lookups = Arr.filter(yield* seen, (r) => r.url.includes("/api/postcodeapi/"))
      assert.deepStrictEqual(Arr.map(lookups, (r) => new URL(r.url).pathname), ["/api/postcodeapi/0000ZZ/2/A", "/api/postcodeapi/0000ZZ/2"])
    }))

  it.effect("a failed read is never kept: the next question asks Omrin again", () =>
    Effect.gen(function*() {
      const { layer, seen } = yield* site((_, url, n) => n === 4 && isResult(url) ? Option.some({ status: 503 }) : Option.none())
      yield* Effect.gen(function*() {
        const c = yield* collector
        yield* Effect.flip(c.schedules({ addressId: id("0000ZZ:1::"), ...january }))
        assert.isAbove((yield* c.schedules({ addressId: id("0000ZZ:1::"), ...january })).length, 0)
      }).pipe(Effect.provide(layer))
      assert.lengthOf(yield* seen, 8)
    }))
})

describe("an answer Kliko cannot trust is an error, never not found or no pickups", () => {
  it.effect("the lookup failing, or answering with something else than its JSON", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome(when(isLookup, { status: 503 })), "unavailable:true")
      assert.strictEqual(yield* outcome(when(isLookup, { status: 200, body: "<html>maintenance</html>" })), "unavailable:false")
      assert.strictEqual(yield* outcome(when(isLookup, { transportError: true })), "unavailable:true")
    }))

  it.effect("the lookup answering for another number, or with a suffix it never writes", () =>
    Effect.gen(function*() {
      const json = (body: unknown): Override => ({ status: 200, body: JSON.stringify(body), headers: { "content-type": "application/json" } })
      const lookup = { id: 1, street: "Teststraat", houseNr: 1, houseNrAddition: "", zipcode: "0000ZZ", city: "TESTDORP" }
      assert.strictEqual(yield* outcome(when(isLookup, json({ ...lookup, houseNr: 11 }))), "unavailable:false")
      assert.strictEqual(yield* outcome(when(isLookup, json({ ...lookup, zipcode: "0000ZY" }))), "unavailable:false")
      // Asked for no suffix, answered with a unit: that unit is not the address asked for.
      const unit = yield* Effect.gen(function*() {
        const { layer } = yield* site(when(isLookup, json({ ...lookup, houseNrAddition: "A   1" })))
        return yield* Effect.provide(
          Effect.flatMap(collector, (c) => Effect.flip(Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses))),
          layer
        )
      })
      assert.strictEqual(unit._tag, "AddressNotFound")
    }))

  it.effect("the lookup answering a unit with its bare number: never the unit asked for", () =>
    Effect.gen(function*() {
      const json = (body: unknown): Override => ({ status: 200, body: JSON.stringify(body), headers: { "content-type": "application/json" } })
      const bare = { id: 1, street: "Teststraat", houseNr: 1, houseNrAddition: "", zipcode: "0000ZZ", city: "TESTDORP" }
      const { layer } = yield* site(when(isLookup, json(bare)))
      const asked = yield* Effect.provide(
        Effect.flatMap(collector, (c) => Effect.flip(Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1, addition: "A" }), c.findAddresses))),
        layer
      )
      assert.strictEqual(asked._tag, "AddressNotFound")
    }))

  it.effect("a form page without its tokens, and a form Omrin does not accept", () =>
    Effect.gen(function*() {
      assert.strictEqual(
        yield* outcome(when((url, method) => method === "GET" && url.pathname === "/zelf-regelen/afvalkalender" && !isResult(url), {
          status: 200,
          body: "<html>no form</html>"
        })),
        "unavailable:false"
      )
      assert.strictEqual(yield* outcome(when((_, method) => method === "POST", { status: 200, body: "<html>form again</html>" })), "unavailable:false")
      // A redirect elsewhere stops the lookup there: the result page is never asked for.
      const elsewhere = yield* site(when((_, method) => method === "POST", { status: 302, headers: { location: "https://elsewhere.example/" } }))
      const answer = yield* Effect.provide(
        Effect.flatMap(collector, (c) =>
          c.schedules({ addressId: id("0000ZZ:1::"), ...january }).pipe(
            Effect.map(() => "answered"),
            Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable:${e.transient}`))
          )),
        elsewhere.layer
      )
      assert.strictEqual(answer, "unavailable:false")
      assert.deepStrictEqual(Arr.map(yield* elsewhere.seen, (r) => r.method), ["GET", "GET", "POST"])
      assert.strictEqual(yield* outcome(when((_, method) => method === "POST", { status: 500 })), "unavailable:true")
    }))

  it.effect("a result page without a year for a home the lookup knows", () =>
    Effect.gen(function*() {
      const empty = page({ zipCode: "0000ZZ", houseNumber: "1", addition: "" }, (h) => h.replace(/<div class="tabs">[\s\S]*<\/div>\n<\/div>\n<h3>/, "<div class=\"tabs\">\n</div>\n</div>\n<h3>"))
      assert.strictEqual(yield* outcome(when(isResult, { status: 200, body: empty })), "unavailable:false")
    }))

  it.effect("a result page whose links name another address than was sent", () =>
    Effect.gen(function*() {
      const other = page({ zipCode: "0000ZZ", houseNumber: "1", addition: "" }, (h) => h.replace(/houseNumber=1&/g, "houseNumber=11&"))
      assert.strictEqual(yield* outcome(when(isResult, { status: 200, body: other })), "unavailable:false")
      const noLinks = page({ zipCode: "0000ZZ", houseNumber: "1", addition: "" }, (h) => h.replace(/<a id="trash-calender-download"[^\n]*/g, ""))
      assert.strictEqual(yield* outcome(when(isResult, { status: 200, body: noLinks })), "unavailable:false")
    }))

  it.effect("the SDK says whether a result page has no download links or names another address, in fixed words", () =>
    Effect.gen(function*() {
      const issue = (body: string) =>
        Effect.gen(function*() {
          const { layer } = yield* site(when(isResult, { status: 200, body }))
          const failure = yield* Effect.provide(
            Effect.flip(Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), (q) => Effect.flatMap(Effect.service(Omrin), (api) => api.findAddresses(q)))),
            layer
          )
          return "issue" in failure ? failure.issue : failure._tag
        })
      const sent = { zipCode: "0000ZZ", houseNumber: "1", addition: "" }
      assert.strictEqual(yield* issue(page(sent, (h) => h.replace(/<a id="trash-calender-download"[^\n]*/g, ""))), "the page has no download links")
      assert.strictEqual(yield* issue(page(sent, (h) => h.replace(/houseNumber=1&/g, "houseNumber=11&"))), "the page names another address than was sent")
    }))

  describe("a suffix of blanks", () => {
    // Omrin's lookup writes some homes without a letter or addition with blanks as their suffix (Nunspeet, December 2026).
    const blankHome: Testing.FakeHome = {
      postCode: "0000ZZ",
      houseNumber: 1,
      blankSuffix: "    ",
      street: "Teststraat",
      city: "TESTDORP",
      years: { "2027": { "Biobak": ["2027-01-05"] } }
    }
    /** What finding `input` gives over the fake site with `homes` and `override`: the ids found, or the issue in fixed words. */
    const find = (input: Address.AddressInput, homes: Testing.FakeOmrin, override: Parameters<typeof site>[0] = () => Option.none()) =>
      Effect.gen(function*() {
        const { layer } = yield* site(override, homes)
        return yield* Effect.provide(
          Effect.flatMap(query(input), (q) => Effect.flatMap(Effect.service(Omrin), (api) => api.findAddresses(q))).pipe(
            Effect.map((found) => `found ${found.id}`),
            Effect.catchTag("UpstreamDecodeError", (e) => Effect.succeed(e.issue))
          ),
          layer
        )
      })

    it.effect("is the home with none: found, and its calendar read, though the page echoes no addition", () =>
      Effect.gen(function*() {
        assert.strictEqual(yield* find({ postCode: "0000ZZ", houseNumber: 1 }, [blankHome]), "found 0000ZZ:1::")
        const { layer } = yield* site(() => Option.none(), [blankHome])
        const got = yield* Effect.provide(Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...january })), layer)
        assert.deepStrictEqual(Arr.map(got, (s) => [...s.dates]), [["2027-01-05"]])
      }))

    it.effect("matches no addition alone: a page echoing a letter or addition for it names another address", () =>
      Effect.gen(function*() {
        const sent = { zipCode: "0000ZZ", houseNumber: "1", addition: "" }
        const withLetter = Testing.resultPage([blankHome], Option.some(sent)).replace(/&amp;year=/g, "&amp;addition=A&amp;year=")
        assert.strictEqual(
          yield* find({ postCode: "0000ZZ", houseNumber: 1 }, [blankHome], when(isResult, { status: 200, body: withLetter })),
          "the page names another address than was sent"
        )
      }))

    it.effect("never stands for a letter: a unit's page that echoes no addition names another address", () =>
      Effect.gen(function*() {
        const bare = page({ zipCode: "0000ZZ", houseNumber: "2", addition: "A" }, (h) => h.replace(/&amp;addition=[^&]*/g, ""))
        assert.notStrictEqual(bare, page({ zipCode: "0000ZZ", houseNumber: "2", addition: "A" }))
        assert.strictEqual(
          yield* find({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }, Testing.defaultHomes, when(isResult, { status: 200, body: bare })),
          "the page names another address than was sent"
        )
      }))
  })

  it.effect("a result page for another unit at the number than was sent", () =>
    Effect.gen(function*() {
      // The form sent `A   1`; this page has a calendar, but its links echo another addition: never the unit's days.
      const bare = page({ zipCode: "0000ZZ", houseNumber: "2", addition: "A   1" }, (h) => h.replace(/&amp;addition=[^&]*/g, "&amp;addition=A"))
      assert.notStrictEqual(bare, page({ zipCode: "0000ZZ", houseNumber: "2", addition: "A   1" }))
      const { layer } = yield* site(when(isResult, { status: 200, body: bare }))
      const answer = yield* Effect.provide(
        Effect.flatMap(collector, (c) =>
          c.schedules({ addressId: id("0000ZZ:2:A:1"), ...january }).pipe(
            Effect.map(() => "answered"),
            Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable:${e.transient}`))
          )),
        layer
      )
      assert.strictEqual(answer, "unavailable:false")
    }))

  it.effect("a result page with a cell that is not a day", () =>
    Effect.gen(function*() {
      const sent = { zipCode: "0000ZZ", houseNumber: "1", addition: "" }
      const word = page(sent, (h) => h.replace(/<td>\n 12\n<\/td>/, "<td>\n twaalf\n</td>"))
      assert.notStrictEqual(word, page(sent))
      assert.strictEqual(yield* outcome(when(isResult, { status: 200, body: word })), "unavailable:false")
    }))

  it.effect("a home the lookup no longer knows when its calendar is asked for", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome(when(isLookup, { status: 204 })), "unavailable:false")
      const { layer } = yield* site(when(isLookup, { status: 204 }))
      const error = yield* Effect.flip(Effect.flatMap(collector, (c) => c.schedules({ addressId: id("0000ZZ:1::"), ...january })).pipe(Effect.provide(layer)))
      assert.strictEqual(error._tag === "CollectorUnavailable" ? error.reason : error._tag, "addressGone")
    }))

  it.effect("a result page past the size cap is unreadable, never days, even when it is a valid calendar", () =>
    Effect.gen(function*() {
      // Home 1's own page, padded past the 2 MiB cap after its last tag: without the cap it would be read as home 1's days.
      const own = page({ zipCode: "0000ZZ", houseNumber: "1", addition: "" })
      assert.strictEqual(yield* outcome(when(isResult, { status: 200, body: own })), "answered")
      const padded = own + `<!-- ${"x".repeat(3 * 1024 * 1024)} -->`
      assert.strictEqual(yield* outcome(when(isResult, { status: 200, body: padded })), "unavailable:false")
    }))

  it.effect("a lookup answer past the size cap is unreadable, never found or 'not found'", () =>
    Effect.gen(function*() {
      const answer = { id: 1, street: "Teststraat", houseNr: 1, houseNrAddition: null, zipcode: "0000ZZ", city: "TESTDORP" }
      const find = (body: string) =>
        Effect.gen(function*() {
          const { layer } = yield* site(when(isLookup, { status: 200, body, headers: { "content-type": "application/json; charset=utf-8" } }))
          return yield* Effect.provide(
            Effect.flatMap(collector, (c) =>
              Effect.flatMap(query({ postCode: "0000ZZ", houseNumber: 1 }), c.findAddresses).pipe(
                Effect.map(() => "found"),
                Effect.catchTag("CollectorUnavailable", (e) => Effect.succeed(`unavailable:${e.transient}`)),
                Effect.catchTag("AddressNotFound", () => Effect.succeed("not found"))
              )),
            layer
          )
        })
      assert.strictEqual(yield* find(JSON.stringify(answer)), "found")
      // The same answer with a padded field past the 2 MiB cap: valid JSON, and the Schema would accept it.
      assert.strictEqual(yield* find(JSON.stringify({ ...answer, pad: "x".repeat(3 * 1024 * 1024) })), "unavailable:false")
    }))

  it.effect("the result page failing", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* outcome(when(isResult, { status: 502 })), "unavailable:true")
    }))
})
