/**
 * The wire: fixed hosts, the API key only in a header to Google's sign-in
 * hosts, the bare ID token to BurgerPortaal, no redirects followed, no
 * tracing of address URLs; one anonymous account per isolate, renewed with its
 * refresh token; and every answer that is not BurgerPortaal's (a block page,
 * another status, JSON in another shape, a day that disagrees with itself) an
 * upstream failure, typed, retried only when asking again can help, never
 * carrying the address or a token.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type AddressNotFound, type CollectorUnavailable, type NotListed, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as TestClock from "effect/testing/TestClock"
import { Burgerportaal, Retry, toCollector } from "../src/index.ts"
import { type Kind, type Reply, scripted, testEntry } from "./helpers.ts"

const DEC_15 = Date.UTC(2026, 11, 15, 9)

/**
 * Runs `effect` while TestClock moves on 100 ms: a lookup waiting for another's sign-in looks again on its own timer
 * (`POLL` in `src/operations/token.ts`), so it moves only with the clock.
 */
const settled = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.forkChild(effect), (fiber) => Effect.andThen(TestClock.adjust("100 millis"), Fiber.join(fiber)))

const find = (input: Address.AddressInput = { postCode: "0000ZZ", houseNumber: "1" }) =>
  Effect.gen(function*() {
    const collector = toCollector(testEntry(), yield* Burgerportaal)
    return yield* collector.findAddresses(yield* Effect.orDie(Address.toQuery(input)))
  })

const days = (addressId = "0000ZZ:1::") =>
  Effect.gen(function*() {
    const collector = toCollector(testEntry(), yield* Burgerportaal)
    return yield* collector.schedules({
      addressId: Address.AddressId.make(addressId),
      from: PlainDate.PlainDate.make("2026-12-01"),
      to: PlainDate.PlainDate.make("2027-12-31")
    })
  })

const describeOutcome = <A, R>(effect: Effect.Effect<A, AddressNotFound | CollectorUnavailable | NotListed, R>) =>
  effect.pipe(
    Effect.map(() => "ok"),
    Effect.catchTags({
      AddressNotFound: (e) => Effect.succeed(e._tag),
      NotListed: (e) => Effect.succeed(e._tag),
      CollectorUnavailable: (e) => Effect.succeed(`unavailable(${e.transient ? "transient" : "lasting"}): ${e.detail} ${JSON.stringify(e)}`)
    })
  )

/** The lookup's outcome as text. The clock is set first unless a forking test has set it already. */
const outcome = (
  replies: Partial<Record<Kind, ReadonlyArray<Reply>>>,
  policy: Retry.Policy = Retry.noRetries,
  run: Effect.Effect<unknown, AddressNotFound | CollectorUnavailable | NotListed, Burgerportaal> = find(),
  setClock = true
) =>
  Effect.gen(function*() {
    if (setClock) yield* TestClock.setTime(DEC_15)
    const { layer, seen } = yield* scripted(replies, { policy })
    const result = yield* describeOutcome(run).pipe(Effect.provide(layer))
    return { result, seen: yield* seen }
  })

const pickup = { year: 2027, month: 1, day: 4, collectionDate: "2027-01-04T00:00:00.000Z", fraction: "GFT" }

describe("requests", () => {
  it.effect("sign up once, then ask the fixed host with the bare token, the SDK's user agent, no redirects and no tracing", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome({})
      assert.strictEqual(result, "ok")
      assert.deepStrictEqual(seen, [
        {
          kind: "signUp",
          method: "POST",
          url: "https://identitytoolkit.googleapis.com/v1/accounts:signUp",
          redirect: "manual",
          tracerDisabled: true,
          userAgent: "kliko-burgerportaal/0.1.0 (+https://github.com/nkootstra/kliko)",
          authorization: "",
          apiKey: "test-key-not-real",
          keyRedacted: true
        },
        {
          kind: "address",
          method: "GET",
          url: "https://europe-west3-burgerportaal-production.cloudfunctions.net/exposed/organisations/452048812597339479/address?zipcode=0000ZZ&housenumber=1",
          redirect: "manual",
          tracerDisabled: true,
          userAgent: "kliko-burgerportaal/0.1.0 (+https://github.com/nkootstra/kliko)",
          authorization: "fake-id-1",
          apiKey: "",
          keyRedacted: true
        }
      ])
    }))

  it.effect("the API key never appears in a URL and is never sent to BurgerPortaal", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome({}, Retry.noRetries, Effect.andThen(find(), days()))
      for (const s of seen) {
        assert.notInclude(s.url, "test-key-not-real")
        if (s.kind === "address" || s.kind === "calendar") assert.strictEqual(s.apiKey, "")
      }
    }))
})

describe("tokens", () => {
  it.effect("one anonymous account serves every lookup while its token is fresh", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted()
      yield* Effect.gen(function*() {
        yield* find()
        yield* days()
        yield* Effect.all([find({ postCode: "0000ZZ", houseNumber: 2, houseLetter: "A" }), days(), days("0000ZZ:6::12")], { concurrency: "unbounded" })
      }).pipe(Effect.provide(layer))
      const kinds = (yield* seen).map((s) => s.kind)
      assert.strictEqual(kinds.filter((k) => k === "signUp").length, 1)
      assert.strictEqual(kinds.filter((k) => k === "refresh").length, 0)
    }))

  it.effect("a token close to expiry is renewed with the refresh token, not a new account", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted()
      yield* Effect.gen(function*() {
        yield* find()
        yield* TestClock.adjust("54 minutes")
        yield* find()
        yield* TestClock.adjust("2 minutes")
        yield* find()
      }).pipe(Effect.provide(layer))
      const list = yield* seen
      assert.deepStrictEqual(list.map((s) => s.kind), ["signUp", "address", "address", "refresh", "address"])
      assert.strictEqual(list[4]?.authorization, "fake-id-2")
      assert.notInclude(list[3]?.url ?? "", "refresh_token")
      assert.isTrue(list[3]?.keyRedacted)
    }))

  it.effect("a refused refresh token makes a new account; any other refresh failure is an outage", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const refused = yield* scripted({ refresh: [{ json: { error: { message: "INVALID_REFRESH_TOKEN" } }, status: 400 }] })
      yield* Effect.gen(function*() {
        yield* find()
        yield* TestClock.adjust("58 minutes")
        yield* find()
      }).pipe(Effect.provide(refused.layer))
      assert.deepStrictEqual((yield* refused.seen).map((s) => s.kind), ["signUp", "address", "refresh", "signUp", "address"])

      const down = yield* scripted({ refresh: [{ json: {}, status: 503 }] })
      const result = yield* Effect.gen(function*() {
        yield* find()
        yield* TestClock.adjust("58 minutes")
        return yield* describeOutcome(find())
      }).pipe(Effect.provide(down.layer))
      assert.isTrue(result.startsWith("unavailable(transient): refresh: HTTP 503"), result)
    }))

  it.effect("a token BurgerPortaal refuses is renewed once; a second refusal is an outage", () =>
    Effect.gen(function*() {
      const once = yield* outcome({ address: [{ text: "Unauthorized", status: 401 }] })
      assert.strictEqual(once.result, "ok")
      assert.deepStrictEqual(once.seen.map((s) => s.kind), ["signUp", "address", "refresh", "address"])
      const twice = yield* outcome({ address: [{ text: "Unauthorized", status: 401 }, { text: "Unauthorized", status: 401 }] })
      assert.isTrue(twice.result.startsWith("unavailable(lasting): address: HTTP 401"), twice.result)
      assert.strictEqual(twice.seen.length, 4)
    }))

  it.effect("after a failed sign-in, lookups fail at once for a minute instead of asking Google again", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted({ signUp: [{ json: { error: { message: "API key not valid" } }, status: 400 }] })
      const results = yield* Effect.gen(function*() {
        const first = yield* describeOutcome(find())
        const second = yield* describeOutcome(find())
        yield* TestClock.adjust("61 seconds")
        const later = yield* describeOutcome(find())
        return [first, second, later]
      }).pipe(Effect.provide(layer))
      assert.isTrue(results[0]?.startsWith("unavailable(lasting): signUp: HTTP 400"), results[0])
      assert.isTrue(results[1]?.startsWith("unavailable(lasting): signUp: HTTP 400"), results[1])
      assert.strictEqual(results[2], "ok")
      assert.deepStrictEqual((yield* seen).map((s) => s.kind), ["signUp", "signUp", "address"])
    }))

  it.effect("a rate-limited sign-in is not asked again, even under the default retry policy", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome({ signUp: [{ json: {}, status: 429, headers: { "retry-after": "1" } }] }, Retry.defaultPolicy)
      assert.isTrue(result.startsWith("unavailable(transient): signUp: HTTP 429"), result)
      assert.deepStrictEqual(seen.map((s) => s.kind), ["signUp"])
    }))

  it.effect("four concurrent cold lookups make exactly one sign-up", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted()
      yield* settled(Effect.all([find(), find(), days(), days("0000ZZ:6::12")], { concurrency: "unbounded" })).pipe(Effect.provide(layer))
      assert.strictEqual((yield* seen).filter((s) => s.kind === "signUp").length, 1)
    }))

  it.effect("a sign-up Google never answers is not asked again, and starts the cooldown", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted({ signUp: [{ hang: true }, { hang: true }, { hang: true }] }, { policy: Retry.defaultPolicy })
      const results = yield* Effect.gen(function*() {
        const fibers = yield* Effect.forEach([1, 2, 3], () => Effect.forkChild(describeOutcome(find())))
        yield* TestClock.adjust("40 seconds")
        const first = yield* Effect.forEach(fibers, Fiber.join)
        const later = yield* describeOutcome(find())
        return [...first, later]
      }).pipe(Effect.provide(layer))
      for (const r of results) assert.isTrue(/^unavailable\(transient\): sign(Up|In): timeout/.test(r), r)
      assert.strictEqual((yield* seen).filter((s) => s.kind === "signUp").length, 1)
    }))

  it.effect("a sign-in that keeps timing out gives up within its budget, under the lookup's wait", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const hang = { hang: true } as const
      const { layer } = yield* scripted({ refresh: [hang, hang, hang, hang, hang, hang, hang, hang] }, { policy: Retry.defaultPolicy })
      const settled = yield* Effect.gen(function*() {
        yield* find()
        yield* TestClock.adjust("58 minutes")
        const fiber = yield* Effect.forkChild(describeOutcome(find()))
        yield* TestClock.adjust("21 seconds")
        const exit = fiber.pollUnsafe()
        yield* Fiber.interrupt(fiber)
        return exit === undefined ? "still waiting" : exit._tag === "Success" ? exit.value : "failed"
      }).pipe(Effect.provide(layer))
      assert.isTrue(settled.startsWith("unavailable(transient): signIn: timeout"), settled)
    }))

  it.effect("a lookup interrupted during its sign-up starts the cooldown too", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted({ signUp: [{ hang: true }] })
      const later = yield* Effect.gen(function*() {
        const fiber = yield* Effect.forkChild(find())
        yield* TestClock.adjust("1 second")
        yield* settled(Fiber.interrupt(fiber))
        return yield* describeOutcome(find())
      }).pipe(Effect.provide(layer))
      assert.isTrue(later.startsWith("unavailable(transient): signIn: timeout"), later)
      assert.strictEqual((yield* seen).filter((s) => s.kind === "signUp").length, 1)
    }))

  it.effect("an interrupted sign-in's cooldown never shuts out a token another lookup has signed in for since", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      // The first sign-up never answers; a lookup waiting behind it signs up once it is interrupted.
      const { layer, seen } = yield* scripted({ signUp: [{ hang: true }] })
      const results = yield* Effect.gen(function*() {
        const first = yield* Effect.forkChild(find())
        yield* TestClock.adjust("1 second")
        const waiting = yield* Effect.forkChild(describeOutcome(find()))
        yield* TestClock.adjust("1 second")
        yield* settled(Fiber.interrupt(first))
        yield* TestClock.adjust("1 second")
        const waited = yield* Fiber.join(waiting)
        const after = yield* describeOutcome(find())
        return [waited, after]
      }).pipe(Effect.provide(layer))
      assert.deepStrictEqual(results, ["ok", "ok"], "the waiting lookup's account serves the next lookup")
      assert.deepStrictEqual((yield* seen).map((s) => s.kind), ["signUp", "signUp", "address", "address"])
    }))

  it.effect("an interrupted sign-in's cooldown never shortens a longer one another lookup's sign-in started", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      // The first sign-up never answers; the lookup waiting behind it is told to come back in ten minutes.
      const limited = { json: {}, status: 429, headers: { "retry-after": "600" } }
      const { layer, seen } = yield* scripted({ signUp: [{ hang: true }, limited] })
      const later = yield* Effect.gen(function*() {
        const first = yield* Effect.forkChild(find())
        yield* TestClock.adjust("1 second")
        const waiting = yield* Effect.forkChild(describeOutcome(find()))
        yield* TestClock.adjust("1 second")
        yield* settled(Fiber.interrupt(first))
        yield* TestClock.adjust("1 second")
        yield* Fiber.join(waiting)
        yield* TestClock.adjust("61 seconds")
        return yield* describeOutcome(find())
      }).pipe(Effect.provide(layer))
      assert.isTrue(later.startsWith("unavailable(transient): signUp: HTTP 429"), later)
      assert.strictEqual((yield* seen).filter((s) => s.kind === "signUp").length, 2, "Google is not asked before its ten minutes")
    }))

  it.effect("a token refused even after renewal starts the cooldown: no refresh per lookup", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const unauthorized = { text: "Unauthorized", status: 401 }
      const { layer, seen } = yield* scripted({ address: [unauthorized, unauthorized, unauthorized, unauthorized] })
      const results = yield* Effect.gen(function*() {
        const first = yield* describeOutcome(find())
        const second = yield* describeOutcome(find())
        const third = yield* describeOutcome(find())
        return [first, second, third]
      }).pipe(Effect.provide(layer))
      for (const r of results) assert.isTrue(r.startsWith("unavailable(lasting): address: HTTP 401"), r)
      assert.deepStrictEqual((yield* seen).map((s) => s.kind), ["signUp", "address", "refresh", "address"])
    }))

  it.effect("after a 429, the cooldown lasts as long as Google's Retry-After when that is longer", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const { layer, seen } = yield* scripted({ signUp: [{ json: {}, status: 429, headers: { "retry-after": "120" } }] })
      const results = yield* Effect.gen(function*() {
        const first = yield* describeOutcome(find())
        yield* TestClock.adjust("90 seconds")
        const during = yield* describeOutcome(find())
        yield* TestClock.adjust("31 seconds")
        const after = yield* describeOutcome(find())
        return [first, during, after]
      }).pipe(Effect.provide(layer))
      assert.isTrue(results[1]?.startsWith("unavailable(transient): signUp: HTTP 429"), results[1])
      assert.strictEqual(results[2], "ok")
      assert.deepStrictEqual((yield* seen).map((s) => s.kind), ["signUp", "signUp", "address"])
    }))

  it.effect("a refused API key is a lasting outage, never 'not found'", () =>
    Effect.gen(function*() {
      const { result, seen } = yield* outcome({ signUp: [{ json: { error: { message: "API key not valid" } }, status: 400 }] })
      assert.isTrue(result.startsWith("unavailable(lasting): signUp: HTTP 400"), result)
      assert.strictEqual(seen.length, 1)
    }))
})

describe("request count", () => {
  // The lookup and the calendar are separate calls from the Calendar (often in separate questions, with the cache
  // between them), and BurgerPortaal's own id is never kept: a cold question signs in once, looks the unit up to find
  // it, looks it up again for its calendar, and asks for the calendar. Pinned, so a change that adds a request is seen.
  it.effect("a cold lookup and calendar make one sign-in and three requests", () =>
    Effect.gen(function*() {
      const { seen } = yield* outcome({}, Retry.noRetries, Effect.andThen(find(), days()))
      assert.deepStrictEqual(seen.map((s) => s.kind), ["signUp", "address", "address", "calendar"])
    }))
})

describe("answers", () => {
  it.effect("[] is not found", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* outcome({ address: [{ json: [] }] })).result, "AddressNotFound")
    }))

  it.effect("a 204 calendar lists no days", () =>
    Effect.gen(function*() {
      const { result } = yield* outcome({ calendar: [{ empty: 204 }] }, Retry.noRetries, days())
      assert.include(result, "no days are listed for this address")
    }))

  it.effect.each([
    ["a block page served as 200", { text: "<html><title>Access denied</title></html>" }],
    ["an empty 200", { text: "" }],
    ["JSON in another shape", { json: { rows: [] } }],
    ["a row without an id", { json: [{ addition: "", zipcode: "0000ZZ", street: "", city: "", housenumber: 1, municipalityId: "0344" }] }],
    ["a 404", { text: "Not Found", status: 404 }],
    ["a 403", { text: "Forbidden", status: 403 }],
    ["a redirect, which is never followed", { text: "", status: 302, headers: { location: "https://elsewhere.example/" } }],
    ["a 500", { json: {}, status: 500 }]
  ] as const)("an address answer that is %s is never 'not found'", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome({ address: [reply] })
      assert.isTrue(result.startsWith("unavailable("), result)
    }))

  it.effect.each([
    ["an Amsterdam midnight written as 23:00 UTC the day before", { ...pickup, collectionDate: "2027-01-03T23:00:00.000Z" }],
    ["the same, with the day fields taken from the UTC date", { ...pickup, day: 3, collectionDate: "2027-01-03T23:00:00.000Z" }],
    ["a day whose collectionDate names another day", { ...pickup, day: 5 }],
    ["a collectionDate without a time", { ...pickup, collectionDate: "2027-01-04" }],
    ["a day that does not exist", { ...pickup, month: 2, day: 30, collectionDate: "2027-02-30T00:00:00.000Z" }],
    ["a pickup without a stream", { ...pickup, fraction: "" }]
  ] as const)("a calendar with %s is unreadable, never a day off", ([, raw]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome({ calendar: [{ json: [pickup, raw] }] }, Retry.noRetries, days())
      assert.isTrue(result.startsWith("unavailable(lasting): calendar: unreadable response"), result)
    }))

  it.effect("the day is the one BurgerPortaal names, read as a plain Amsterdam day", () =>
    Effect.gen(function*() {
      const { layer } = yield* scripted({ calendar: [{ json: [pickup, { ...pickup, year: 2026, month: 12, day: 31, collectionDate: "2026-12-31T00:00:00.000Z" }] }] })
      const got = yield* days().pipe(Effect.provide(layer))
      assert.deepStrictEqual(got.map((s) => [...s.dates]), [["2026-12-31", "2027-01-04"]])
    }))
})

describe("failures", () => {
  it.effect("are retried when asking again can help: 429, 5xx and network errors", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const fiber = yield* outcome(
        { address: [{ json: {}, status: 429, headers: { "retry-after": "1" } }, { json: {}, status: 503 }, { transportError: true }] },
        Retry.defaultPolicy,
        find(),
        false
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result, seen } = yield* Fiber.join(fiber)
      assert.strictEqual(result, "ok")
      assert.strictEqual(seen.filter((s) => s.kind === "address").length, 4)
    }))

  it.effect("time out as a transient failure", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DEC_15)
      const fiber = yield* outcome({ address: [{ hang: true }] }, Retry.noRetries, find(), false).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 minute")
      const { result } = yield* Fiber.join(fiber)
      assert.isTrue(result.startsWith("unavailable(transient): address: timeout"), result)
    }))

  it.effect.each([
    ["a network failure", { address: [{ transportError: true }] }],
    ["an HTTP error", { address: [{ text: "0000ZZ 1 fake-id-1 is not allowed", status: 403 }] }],
    ["a block page", { address: [{ text: "0000ZZ 1 fake-id-1 was blocked" }] }],
    ["a refused sign-up", { signUp: [{ json: { error: { message: "test-key-not-real blocked" } }, status: 403 }] }]
  ] as const)("%s keeps neither the address, the token, the key nor the body", ([, replies]) =>
    Effect.gen(function*() {
      const { result } = yield* outcome(replies)
      for (const secret of ["0000ZZ", "fake-id", "fake-refresh", "test-key-not-real", "blocked", "4520488125"]) {
        assert.notInclude(result, secret)
      }
    }))
})
