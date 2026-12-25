/**
 * The PDOK locator over an in-memory HttpClient that answers like the live
 * Locatieserver (December 2026). Uses the fake postcode 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import { CallEvents, Municipality, PostCode, ResponseCache, SealedStore } from "@kliko/core"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as KVS from "effect/persistence/KeyValueStore"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as TestClock from "effect/testing/TestClock"
import * as Tracer from "effect/Tracer"
import { Pdok } from "../src/index.ts"

const postCode = Schema.decodeUnknownSync(PostCode)("0000ZZ")

/** What the live service returns for a postcode in Enschede, with the fake postcode. */
const found = {
  response: { numFound: 1, start: 0, docs: [{ gemeentecode: "0153", gemeentenaam: "Enschede" }] }
}

interface Seen {
  readonly url: string
  readonly inspected: string
  readonly redirect: string
  /** Whether the request carried a W3C trace context to PDOK. */
  readonly traceparent: boolean
}

/**
 * A client whose HTTP answers come from `answer`, recording what was sent.
 * Each answer takes `delay` (on the TestClock), and `inFlight` is the most
 * requests that were open at once.
 */
const clientAnswering = (
  answer: (attempt: number, url: URL) => { readonly status: number; readonly body: string; readonly headers?: Record<string, string> },
  delay: Duration.Duration = Duration.zero
) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const open = yield* Ref.make({ now: 0, most: 0 })
    const client = HttpClient.make((request, url, _signal, fiber) =>
      Effect.gen(function*() {
        yield* Ref.update(open, ({ now, most }) => ({ now: now + 1, most: Math.max(most, now + 1) }))
        yield* Effect.sleep(delay)
        yield* Ref.update(open, ({ now, most }) => ({ now: now - 1, most }))
        const before = yield* Ref.getAndUpdate(seen, (all) => [...all, {
          url: url.href,
          inspected: JSON.stringify(request.toJSON()),
          redirect: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect ?? "follow",
          traceparent: request.headers["traceparent"] !== undefined
        }])
        const { status, body, headers } = answer(before.length + 1, url)
        return HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json", ...headers } }))
      })
    )
    return { client, seen: Ref.get(seen), inFlight: Effect.map(Ref.get(open), (o) => o.most) }
  })

/** A locator whose HTTP answers come from `answer`, recording what was sent. */
const locatorAnswering = (answer: (attempt: number) => { readonly status: number; readonly body: string }) =>
  Effect.gen(function*() {
    const { client, seen } = yield* clientAnswering(answer)
    const locator = yield* Pdok.make({ retry: Schedule.recurs(2) }).pipe(Effect.provideService(HttpClient.HttpClient, client))
    return { locator, seen }
  })

/** `count` addresses under the fake postcode, paged as PDOK pages them (100 a page). */
const addressPages = (count: number, extra: ReadonlyArray<Record<string, unknown>> = []) => (_: number, url: URL) => {
  const all = [
    ...extra,
    ...Array.from({ length: count - extra.length }, (_, i) => ({ huisnummer: i + 1, straatnaam: "Teststraat", woonplaatsnaam: "Testdorp", gemeentecode: "9999" }))
  ]
  const start = Number(url.searchParams.get("start") ?? "0")
  return { status: 200, body: JSON.stringify({ response: { numFound: count, start, docs: all.slice(start, start + 100) } }) }
}

const registerAnswering = (
  answer: (attempt: number, url: URL) => { readonly status: number; readonly body: string },
  delay?: Duration.Duration
) =>
  Effect.gen(function*() {
    const { client, inFlight, seen } = yield* clientAnswering(answer, delay)
    const register = yield* Pdok.makeRegister({ retry: Schedule.recurs(2) }).pipe(Effect.provideService(HttpClient.HttpClient, client))
    return { register, seen, inFlight }
  })

describe("Pdok", () => {
  it.effect("refreshes Wijdemeren postcodes after the merger and caches Hilversum", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering((attempt) => {
        const doc = attempt === 1
          ? { gemeentecode: "1696", gemeentenaam: "Wijdemeren" }
          : { gemeentecode: "0402", gemeentenaam: "Hilversum" }
        return { status: 200, body: JSON.stringify({ response: { numFound: 1, start: 0, docs: [doc] } }) }
      })
      const cache = yield* ResponseCache.ResponseCache
      const before = cache.wrapLocator({ name: locator.name, municipalities: locator.municipalities })
      const after = cache.wrapLocator(locator)
      assert.deepStrictEqual(yield* before.municipalities(postCode), [Municipality.make("1696", "Wijdemeren")])
      assert.deepStrictEqual(yield* after.municipalities(postCode), [Municipality.make("0402", "Hilversum")])
      yield* after.municipalities(postCode)
      assert.strictEqual((yield* seen).length, 2)
    }).pipe(
      Effect.provide(ResponseCache.layer({
        secret: Redacted.make(SealedStore.CacheSecret.make("a-test-secret-that-is-long-enough-1234"))
      })),
      Effect.provide(KVS.layerMemory)
    ))

  it.effect("looks up the postcode alone and returns its municipality", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering(() => ({ status: 200, body: JSON.stringify(found) }))
      const result = yield* locator.municipalities(postCode)
      assert.deepStrictEqual(result, [Municipality.make("0153", "Enschede")])
      const [request] = yield* seen
      const params = new URL(request?.url ?? "http://x").searchParams
      assert.deepStrictEqual(params.getAll("fq"), ["type:postcode", "postcode:0000ZZ"])
    }))

  it.effect("keeps the postcode out of everything that can be logged or traced", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering(() => ({ status: 200, body: JSON.stringify(found) }))
      yield* locator.municipalities(postCode)
      const [request] = yield* seen
      assert.include(request?.url ?? "", "0000ZZ", "the postcode is sent")
      assert.notInclude(request?.inspected ?? "0000ZZ", "0000ZZ", "but the request's inspectable form redacts it")
      assert.strictEqual(request?.redirect, "manual", "and a redirect cannot carry it to another host")
    }))

  it.effect("opens no client span and sends no trace context, for the locator or the register", () =>
    Effect.gen(function*() {
      const native = yield* Effect.tracer
      const clientSpans: Array<string> = []
      const recording = Tracer.make({
        span(options) {
          if (options.kind === "client") clientSpans.push(options.name)
          return native.span(options)
        }
      })
      const { locator, seen: locatorSeen } = yield* locatorAnswering(() => ({ status: 200, body: JSON.stringify(found) }))
      const { register, seen: registerSeen } = yield* registerAnswering(addressPages(3))
      yield* Effect.withSpan(
        Effect.andThen(locator.municipalities(postCode), register.addresses(postCode)),
        "caller"
      ).pipe(Effect.withTracer(recording))
      const requests = [...(yield* locatorSeen), ...(yield* registerSeen)]
      assert.strictEqual(requests.length, 2)
      assert.deepStrictEqual(requests.map((r) => r.traceparent), [false, false])
      assert.deepStrictEqual(clientSpans, [])
    }))

  it.effect("an unknown postcode has no municipality", () =>
    Effect.gen(function*() {
      const { locator } = yield* locatorAnswering(() => ({
        status: 200,
        body: JSON.stringify({ response: { numFound: 0, start: 0, docs: [] } })
      }))
      assert.deepStrictEqual(yield* locator.municipalities(postCode), [])
    }))

  it.effect("retries an outage, then reports it as transient", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering((n) =>
        n < 3 ? { status: 503, body: "busy" } : { status: 200, body: JSON.stringify(found) }
      )
      assert.deepStrictEqual(yield* locator.municipalities(postCode), [Municipality.make("0153", "Enschede")])
      assert.strictEqual((yield* seen).length, 3)

      const down = yield* locatorAnswering(() => ({ status: 503, body: "busy" }))
      const error = yield* Effect.flip(down.locator.municipalities(postCode))
      assert.deepStrictEqual([error._tag, error.transient, error.detail], ["LocatorUnavailable", true, "HTTP 503"])
    }))
})

describe("Pdok, a host that hangs", () => {
  it.effect("the locator asks twice, not three times, and reports a transient outage", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make(0)
      const client = HttpClient.make(() => Effect.andThen(Ref.update(asked, (n) => n + 1), Effect.never))
      const locator = yield* Pdok.make({ retry: Schedule.recurs(2) }).pipe(Effect.provideService(HttpClient.HttpClient, client))
      const fiber = yield* Effect.forkChild(Effect.flip(locator.municipalities(postCode)))
      // Two 5 s timeouts and no backoff in this policy: done by 10 s, where three attempts took 15 s.
      yield* TestClock.adjust("10100 millis")
      const error = yield* Fiber.join(fiber)
      assert.deepStrictEqual([error._tag, error.transient], ["LocatorUnavailable", true])
      assert.strictEqual(yield* Ref.get(asked), 2)
    }))

  it.effect("a register page that hangs is asked twice, not three times, and the listing reports a transient outage", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make(0)
      const client = HttpClient.make(() => Effect.andThen(Ref.update(asked, (n) => n + 1), Effect.never))
      const register = yield* Pdok.makeRegister({ retry: Schedule.recurs(2) }).pipe(Effect.provideService(HttpClient.HttpClient, client))
      const fiber = yield* Effect.forkChild(Effect.flip(register.addresses(postCode)))
      // Well past the 20 s listing limit: whatever stops it, the budget must have kept it to two requests.
      yield* TestClock.adjust("1 minute")
      const error = yield* Fiber.join(fiber)
      assert.deepStrictEqual([error._tag, error.transient], ["LocatorUnavailable", true])
      assert.strictEqual(yield* Ref.get(asked), 2, "a third attempt would start at 10 s, inside the listing's 20 s")
    }))

  it.effect.prop(
    "under any retry of n times d apart, the locator and a register page are each asked twice at most, then a transient outage",
    {
      times: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
      spacing: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3_000 }))
    },
    ({ times, spacing }) =>
      Effect.gen(function*() {
        const retry = Schedule.spaced(Duration.millis(spacing)).pipe(Schedule.upTo({ times }))
        const asked = yield* Ref.make(0)
        const client = HttpClient.make(() => Effect.andThen(Ref.update(asked, (n) => n + 1), Effect.never))
        const locator = yield* Pdok.make({ retry }).pipe(Effect.provideService(HttpClient.HttpClient, client))
        const register = yield* Pdok.makeRegister({ retry }).pipe(Effect.provideService(HttpClient.HttpClient, client))
        const outcomes = yield* Effect.forEach([Effect.asVoid(locator.municipalities(postCode)), Effect.asVoid(register.addresses(postCode))], (call) =>
          Effect.gen(function*() {
            yield* Ref.set(asked, 0)
            const fiber = yield* Effect.forkChild(Effect.flip(call))
            // Far past three timeouts and two waits (15 s + 6 s), and the listing's 20 s: a third ask would show.
            yield* TestClock.adjust("1 minute")
            const error = yield* Fiber.join(fiber)
            return [error._tag, error.transient, yield* Ref.get(asked)]
          }))
        // The first page hangs, so the listing never reads another: its asks are the first page's.
        const expected = ["LocatorUnavailable", true, Math.min(times + 1, 2)]
        assert.deepStrictEqual(outcomes, [expected, expected])
      }),
    // Two outcomes (no retry, or one), and every spacing fits a 5 s attempt: 30 runs try both many times.
    { arbitrary: { runs: 30 } }
  )
})

describe("Pdok, a host that asks to wait (429 with Retry-After)", () => {
  const busy = (seconds: number) => ({ status: 429, body: "", headers: { "retry-after": String(seconds) } })

  /** A call run past any wait PDOK could ask for: its failure, with the clock moved on. */
  const failingOf = <A, E extends { readonly _tag: string; readonly transient: boolean; readonly reason: string }>(call: Effect.Effect<A, E>) =>
    Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(Effect.flip(call))
      yield* TestClock.adjust("1 minute")
      const error = yield* Fiber.join(fiber)
      return [error._tag, error.transient, error.reason]
    })

  // Four seconds is past the 3 s limit but inside one attempt's 5 s budget, so only the limit can refuse it.
  for (const seconds of [4, 60]) {
    it.effect(`the locator does not ask again when PDOK asks to wait ${seconds} s, and reports a transient rate limit`, () =>
      Effect.gen(function*() {
        const { locator, seen } = yield* locatorAnswering(() => busy(seconds))
        assert.deepStrictEqual(yield* failingOf(locator.municipalities(postCode)), ["LocatorUnavailable", true, "rateLimited"])
        assert.strictEqual((yield* seen).length, 1)
      }))

    it.effect(`a listing does not ask a page again when PDOK asks to wait ${seconds} s, and reports a transient rate limit`, () =>
      Effect.gen(function*() {
        const { register, seen } = yield* registerAnswering((n, url) => n === 2 ? busy(seconds) : addressPages(150)(n, url))
        assert.deepStrictEqual(yield* failingOf(register.addresses(postCode)), ["LocatorUnavailable", true, "rateLimited"])
        assert.strictEqual((yield* seen).length, 2, "the first page, then the second once")
      }))
  }

  it.effect("the locator keeps a wait of three seconds or less before it asks again, never cut short by the backoff", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering((n) => n === 1 ? busy(2) : { status: 200, body: JSON.stringify(found) })
      const fiber = yield* Effect.forkChild(locator.municipalities(postCode))
      yield* TestClock.adjust("1999 millis")
      assert.strictEqual((yield* seen).length, 1, "not asked again before the two seconds PDOK asked for")
      yield* TestClock.adjust("1 millis")
      assert.deepStrictEqual(yield* Fiber.join(fiber), [Municipality.make("0153", "Enschede")])
      assert.strictEqual((yield* seen).length, 2)
    }))

  it.effect("a listing keeps a page's wait of three seconds before it asks that page again", () =>
    Effect.gen(function*() {
      const { register, seen } = yield* registerAnswering((n, url) => n === 2 ? busy(3) : addressPages(150)(n, url))
      const fiber = yield* Effect.forkChild(register.addresses(postCode))
      yield* TestClock.adjust("2999 millis")
      assert.strictEqual((yield* seen).length, 2, "the second page waits the three seconds")
      yield* TestClock.adjust("1 millis")
      assert.strictEqual((yield* Fiber.join(fiber)).length, 150)
      assert.strictEqual((yield* seen).length, 3)
    }))
})

describe("Pdok as the address register", () => {
  it.effect("asks for the addresses under the postcode alone, never a house number, and reads every page", () =>
    Effect.gen(function*() {
      const { register, seen } = yield* registerAnswering(addressPages(230, [
        { huisnummer: 4, huisletter: "a", huisnummertoevoeging: "2", straatnaam: "Teststraat", woonplaatsnaam: "Testdorp", gemeentecode: "9999" }
      ]))
      const listed = yield* register.addresses(postCode)
      assert.strictEqual(listed.length, 230)
      assert.deepStrictEqual(listed[0], { houseNumber: "4", houseLetter: "A", addition: "2", street: "Teststraat", city: "Testdorp", municipality: "9999" })
      assert.deepStrictEqual(listed[1], { houseNumber: "1", houseLetter: "", addition: "", street: "Teststraat", city: "Testdorp", municipality: "9999" })
      const requests = yield* seen
      assert.deepStrictEqual(requests.map((r) => new URL(r.url).searchParams.get("start")), ["0", "100", "200"])
      for (const request of requests) {
        const params = new URL(request.url).searchParams
        assert.deepStrictEqual(params.getAll("fq"), ["type:adres", "postcode:0000ZZ"])
        assert.include(params.get("fl") ?? "", "gemeentecode", "each address carries its own municipality")
        assert.notInclude(request.inspected, "0000ZZ", "the postcode is redacted")
        assert.strictEqual(request.redirect, "manual")
      }
    }))

  it.effect("an unknown postcode lists no addresses", () =>
    Effect.gen(function*() {
      const { register } = yield* registerAnswering(addressPages(0))
      assert.deepStrictEqual(yield* register.addresses(postCode), [])
    }))

  it.effect("reads a postcode with exactly as many addresses as it reads, page by page, postcode only", () =>
    Effect.gen(function*() {
      assert.strictEqual(Pdok.MAX_ADDRESSES, 5_000)
      const { register, seen } = yield* registerAnswering(addressPages(Pdok.MAX_ADDRESSES))
      const listed = yield* register.addresses(postCode)
      assert.strictEqual(listed.length, 5_000)
      const requests = yield* seen
      assert.strictEqual(requests.length, 50)
      assert.deepStrictEqual(
        requests.map((r) => Number(new URL(r.url).searchParams.get("start"))).sort((a, b) => a - b),
        Array.from({ length: 50 }, (_, i) => i * 100)
      )
      for (const request of requests) {
        assert.deepStrictEqual(new URL(request.url).searchParams.getAll("fq"), ["type:adres", "postcode:0000ZZ"])
        assert.strictEqual(new URL(request.url).searchParams.get("sort"), "id asc", "in one stable order")
        assert.isNull(new URL(request.url).searchParams.get("huisnummer"))
        assert.notInclude(request.inspected, "0000ZZ")
      }
    }))

  it.effect("an address added between pages is caught even when every page comes back full", () =>
    Effect.gen(function*() {
      // 200 when the first page is read, 201 by the second: both pages full, 200 addresses in all.
      const { register } = yield* registerAnswering((attempt, url) => {
        const start = Number(url.searchParams.get("start") ?? "0")
        const docs = Array.from({ length: 100 }, (_, i) => ({ huisnummer: start + i + 1, straatnaam: "Teststraat", woonplaatsnaam: "Testdorp", gemeentecode: "9999" }))
        return { status: 200, body: JSON.stringify({ response: { numFound: attempt === 1 ? 200 : 201, start, docs } }) }
      })
      const error = yield* Effect.flip(register.addresses(postCode))
      assert.deepStrictEqual([error._tag, error.transient, error.detail], ["LocatorUnavailable", true, "the register changed while it was read"])
    }))

  /** Pages after the first fail `failures` times each (HTTP 503) before they answer. */
  const flakyPages = (count: number, failures: number) => {
    const asked: Record<string, number> = {}
    const pages = addressPages(count)
    return (attempt: number, url: URL) => {
      const start = url.searchParams.get("start") ?? "0"
      asked[start] = (asked[start] ?? 0) + 1
      return start !== "0" && (asked[start] ?? 0) <= failures ? { status: 503, body: "" } : pages(attempt, url)
    }
  }

  it.effect("a listing spends at most six retries across its pages", () =>
    Effect.gen(function*() {
      // Three pages after the first, each failing once: three retries, within the budget.
      const fine = yield* registerAnswering(flakyPages(400, 1))
      assert.strictEqual((yield* fine.register.addresses(postCode)).length, 400)
      assert.strictEqual((yield* fine.seen).length, 7)
      // Nine pages after the first, each failing twice: each page's own limit (two) would allow it,
      // but 18 retries are past the listing's six: a transient outage, never a short list.
      const spent = yield* registerAnswering(flakyPages(1_000, 2))
      const error = yield* Effect.flip(spent.register.addresses(postCode))
      assert.deepStrictEqual([error._tag, error.transient], ["LocatorUnavailable", true])
      assert.isAtMost((yield* spent.seen).length, 1 + 9 + 6)
    }))

  /** Between `least` and `most`, both included. */
  const upTo = (least: number, most: number) => Schema.Int.check(Schema.isBetween({ minimum: least, maximum: most }))

  /** Docs `start` to `start + 100` of `count` (only the slice, so a 5,000-address listing stays cheap), counted as `numFound`. */
  const pageOf = (count: number, start: number, numFound: number) => ({
    status: 200,
    body: JSON.stringify({
      response: {
        numFound,
        start,
        docs: Array.from({ length: Math.max(0, Math.min(100, count - start)) }, (_, i) => ({ huisnummer: start + i + 1, straatnaam: "Teststraat", woonplaatsnaam: "Testdorp", gemeentecode: "9999" }))
      }
    })
  })

  it.effect.prop(
    "any later page counting otherwise than the first is a transient change, never a list, even when the docs add up",
    // Built so the page is always a later one and the change never zero.
    // Up to ten pages: the rule needs a later page, not a long listing, and every page is read and decoded before the
    // counts are compared, so up to Pdok.MAX_ADDRESSES (24 pages a run on average) took 2.8 to 6.6 s on CI.
    { count: upTo(101, 1_000), pick: upTo(0, 1_000), size: upTo(1, 50), down: Schema.Boolean },
    ({ count, pick, size, down }) =>
      Effect.gen(function*() {
        const pages = Math.ceil(count / 100)
        const moved = (1 + (pick % (pages - 1))) * 100
        const delta = down ? -size : size
        const { register } = yield* registerAnswering((_, url) => {
          const start = Number(url.searchParams.get("start") ?? "0")
          return pageOf(count, start, start === moved ? count + delta : count)
        })
        const result = yield* Effect.result(register.addresses(postCode))
        assert.deepStrictEqual(
          Result.isFailure(result) ? [result.failure._tag, result.failure.transient, result.failure.detail] : `a list of ${Result.isSuccess(result) ? result.success.length : 0}`,
          ["LocatorUnavailable", true, "the register changed while it was read"]
        )
      }),
    { arbitrary: { runs: 30 } }
  )

  it.effect.prop(
    "a listing retries each page at most twice and six times in all: the full list exactly when that suffices",
    {
      pages: upTo(1, 15),
      last: upTo(1, 100),
      // Each one is a 503 on page `token % pages` before it answers: totals around the budget of six by construction.
      tokens: Schema.Array(upTo(0, 14)).check(Schema.isMaxLength(9)),
      // A third of the time one page past its own limit (503 three times), a third of the time seven 503s with none
      // past it (2, 2, 2 and 1 on the first four pages): only the listing's budget of six refuses those, and the
      // tokens alone reach that in about one run in twenty.
      shape: Schema.Literals(["tokens", "over", "budget"]),
      at: upTo(0, 14)
    },
    ({ pages, last, tokens, shape, at }) =>
      Effect.gen(function*() {
        const count = (pages - 1) * 100 + last
        const failures = Array.from({ length: pages }, (_, p) => tokens.filter((t) => t % pages === p).length)
        if (shape === "over") failures[at % pages] = 3
        if (shape === "budget" && pages >= 4) failures.splice(0, pages, ...Array.from({ length: pages }, (_, p) => [2, 2, 2, 1][p] ?? 0))
        const spent = failures.reduce((a, b) => a + b, 0)
        const fine = Math.max(...failures) <= 2 && spent <= 6
        const asked: Record<string, number> = {}
        const { register, seen } = yield* registerAnswering((_, url) => {
          const start = Number(url.searchParams.get("start") ?? "0")
          asked[start] = (asked[start] ?? 0) + 1
          return (asked[start] ?? 0) <= (failures[start / 100] ?? 0) ? { status: 503, body: "" } : pageOf(count, start, count)
        })
        const result = yield* Effect.result(register.addresses(postCode))
        const requests = (yield* seen).length
        assert.isAtMost(requests, pages + 6, JSON.stringify(failures))
        if (fine) {
          assert.isTrue(Result.isSuccess(result), JSON.stringify(failures))
          assert.strictEqual(Result.isSuccess(result) ? result.success.length : -1, count)
          assert.strictEqual(requests, pages + spent)
        } else {
          assert.isTrue(Result.isFailure(result), JSON.stringify(failures))
          assert.deepStrictEqual(Result.isFailure(result) ? [result.failure._tag, result.failure.transient] : [], ["LocatorUnavailable", true])
        }
      }),
    { arbitrary: { runs: 50 } }
  )

  it.effect("reads a postcode just past the old limit of 1,000 in 11 requests", () =>
    Effect.gen(function*() {
      const { register, seen } = yield* registerAnswering(addressPages(1_001))
      assert.strictEqual((yield* register.addresses(postCode)).length, 1_001)
      assert.strictEqual((yield* seen).length, 11)
    }))

  it.effect("refuses a postcode with one address more than it reads, for good, after one request", () =>
    Effect.gen(function*() {
      const { register, seen } = yield* registerAnswering(addressPages(Pdok.MAX_ADDRESSES + 1))
      const error = yield* Effect.flip(register.addresses(postCode))
      assert.deepStrictEqual([error._tag, error.transient, error.reason, error.detail], ["LocatorUnavailable", false, "tooManyAddresses", Pdok.TOO_MANY])
      assert.include(error.detail, "asking again will not help")
      assert.notInclude(error.detail.toLowerCase(), "not found")
      assert.strictEqual((yield* seen).length, 1)
    }))

  it.effect("a listing that takes longer than its deadline is a transient outage, never a short list", () =>
    Effect.gen(function*() {
      // The first page, then 49 three at a time, two seconds each: 36 seconds, past the 20-second deadline.
      const { register } = yield* registerAnswering(addressPages(Pdok.MAX_ADDRESSES), Duration.seconds(2))
      const fiber = yield* Effect.forkChild(Effect.flip(register.addresses(postCode)))
      yield* TestClock.adjust(Duration.seconds(21))
      const error = yield* Fiber.join(fiber)
      assert.deepStrictEqual([error._tag, error.transient], ["LocatorUnavailable", true])
    }))

  it.effect("a long listing within its deadline is read in full", () =>
    Effect.gen(function*() {
      // The first page, then 49 three at a time, one second each: 18 seconds, within the 20-second deadline.
      const { inFlight, register } = yield* registerAnswering(addressPages(Pdok.MAX_ADDRESSES), Duration.seconds(1))
      const fiber = yield* Effect.forkChild(register.addresses(postCode))
      yield* TestClock.adjust(Duration.seconds(19))
      assert.strictEqual((yield* Fiber.join(fiber)).length, 5_000)
      assert.strictEqual(yield* inFlight, 3, "three pages at once, never more")
    }))

  it.effect("a page that comes back short is an error, never a shorter list", () =>
    Effect.gen(function*() {
      const { register } = yield* registerAnswering((_, url) => {
        const start = Number(url.searchParams.get("start") ?? "0")
        const docs = start === 0 ? Array.from({ length: 100 }, (_, i) => ({ huisnummer: i + 1, straatnaam: "T", woonplaatsnaam: "T", gemeentecode: "9999" })) : []
        return { status: 200, body: JSON.stringify({ response: { numFound: 150, start, docs } }) }
      })
      const error = yield* Effect.flip(register.addresses(postCode))
      assert.deepStrictEqual([error._tag, error.transient], ["LocatorUnavailable", true])
    }))

  it.effect("an outage is LocatorUnavailable, never an empty list", () =>
    Effect.gen(function*() {
      const { register } = yield* registerAnswering(() => ({ status: 503, body: "busy" }))
      const error = yield* Effect.flip(register.addresses(postCode))
      assert.deepStrictEqual([error._tag, error.transient], ["LocatorUnavailable", true])
    }))
})

describe("PDOK's requests in a call's count (CallEvents.attempt)", () => {
  it.effect("counts each attempt by how it ended: a 503 then an unreadable answer, then one it reads", () =>
    Effect.gen(function*() {
      const good = { status: 200, body: JSON.stringify(found) }
      const answers = [{ status: 503, body: "" }, { status: 200, body: "{" }]
      const { locator } = yield* locatorAnswering((attempt) => answers[attempt - 1] ?? good)
      /** One call: its attempts, with time moved past every retry. */
      const call = Effect.gen(function*() {
        const seen = yield* Ref.make(CallEvents.noAttempts)
        const fiber = yield* Effect.forkChild(
          CallEvents.collect(Effect.exit(locator.municipalities(postCode)), (_events, _exit, attempts) => Ref.set(seen, attempts))
        )
        yield* TestClock.adjust("10 seconds")
        yield* Fiber.join(fiber)
        return yield* Ref.get(seen)
      })
      // The 503 is retried; the unreadable answer is not, so the call fails. The next call reads the good one.
      assert.deepStrictEqual(yield* call, { ...CallEvents.noAttempts, http5xx: 1, unreadable: 1 })
      assert.deepStrictEqual(yield* call, { ...CallEvents.noAttempts, ok: 1 })
    }))

  it.effect("a redirect (never followed) is counted as http3xx, a 2xx PDOK could not read as unreadable", () =>
    Effect.gen(function*() {
      const { locator } = yield* locatorAnswering((attempt) => attempt === 1 ? { status: 302, body: "" } : { status: 206, body: "" })
      const seen = yield* Ref.make(CallEvents.noAttempts)
      const fiber = yield* Effect.forkChild(
        CallEvents.collect(Effect.exit(locator.municipalities(postCode)), (_events, _exit, attempts) => Ref.set(seen, attempts))
      )
      yield* TestClock.adjust("10 seconds")
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(yield* Ref.get(seen), { ...CallEvents.noAttempts, http3xx: 1 })
      const again = yield* Ref.make(CallEvents.noAttempts)
      const next = yield* Effect.forkChild(
        CallEvents.collect(Effect.exit(locator.municipalities(postCode)), (_events, _exit, attempts) => Ref.set(again, attempts))
      )
      yield* TestClock.adjust("10 seconds")
      yield* Fiber.join(next)
      assert.deepStrictEqual(yield* Ref.get(again), { ...CallEvents.noAttempts, unreadable: 1 })
    }))

  it.effect("counts every page of a listing, three at once, a retried page twice: a 503, then its answer", () =>
    Effect.gen(function*() {
      const asked: Record<string, number> = {}
      const pages = addressPages(400)
      const { register, inFlight } = yield* registerAnswering((attempt, url) => {
        const start = url.searchParams.get("start") ?? "0"
        asked[start] = (asked[start] ?? 0) + 1
        return start === "200" && asked[start] === 1 ? { status: 503, body: "" } : pages(attempt, url)
      }, Duration.millis(10))
      const seen = yield* Ref.make(CallEvents.noAttempts)
      const fiber = yield* Effect.forkChild(
        CallEvents.collect(register.addresses(postCode), (_events, _exit, attempts) => Ref.set(seen, attempts))
      )
      yield* TestClock.adjust("10 seconds")
      assert.strictEqual((yield* Fiber.join(fiber)).length, 400)
      assert.strictEqual(yield* inFlight, 3)
      // Four pages, the third asked twice.
      assert.deepStrictEqual(yield* Ref.get(seen), { ...CallEvents.noAttempts, ok: 4, http5xx: 1 })
    }))

  it.effect("a request cut off before PDOK answers (a deadline above it) is counted, as interrupted", () =>
    Effect.gen(function*() {
      const { register } = yield* registerAnswering(addressPages(1), Duration.seconds(4))
      const seen = yield* Ref.make(CallEvents.noAttempts)
      const fiber = yield* Effect.forkChild(
        CallEvents.collect(Effect.exit(Effect.timeout(register.addresses(postCode), "1 second")), (_events, _exit, attempts) => Ref.set(seen, attempts))
      )
      yield* TestClock.adjust("10 seconds")
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(yield* Ref.get(seen), { ...CallEvents.noAttempts, interrupted: 1 })
    }))
})
