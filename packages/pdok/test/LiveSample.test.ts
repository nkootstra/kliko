/**
 * The live tests' address sampler over an in-memory HttpClient that answers
 * like PDOK's Locatieserver. No network; only the fake postcode 0000ZZ and
 * "Teststraat, Testdorp".
 */
import { assert, describe, it } from "@effect/vitest"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as References from "effect/References"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { LiveSample } from "../testing/index.ts"

// The unseeded draws of the shared sampler: a fixed seed, so no test prints a random one.
process.env["KLIKO_LIVE_SEED"] ??= "1"

type Doc = Record<string, unknown>

/** A PDOK that holds `total` addresses, each row answered by `row`; records every URL asked. */
const pdok = (total: number, row: (start: number) => Doc | undefined, status = 200) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<URL>>([])
    const client = HttpClient.make((request, url) =>
      Effect.gen(function*() {
        yield* Ref.update(seen, (all) => [...all, url])
        const rows = Number(url.searchParams.get("rows"))
        const start = Number(url.searchParams.get("start"))
        const doc = rows === 0 ? undefined : row(start)
        const body = JSON.stringify({ response: { numFound: total, start, docs: doc === undefined ? [] : [doc] } })
        return HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json" } }))
      })
    )
    return { client, seen: Ref.get(seen) }
  })

const plain: Doc = { postcode: "0000ZZ", huisnummer: 1, straatnaam: "Teststraat", woonplaatsnaam: "Testdorp" }

describe("LiveSample.randomAddress", () => {
  it.effect("counts first, then reads one row at a random offset within the area", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(25, () => plain)
      const sampled = yield* LiveSample.randomAddress({ code: "9999", filter: `wijknaam:"Wijk 01 Test"` }).pipe(
        Effect.provideService(HttpClient.HttpClient, client)
      )
      assert.deepStrictEqual(sampled, Option.some({
        input: { postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" },
        hasSuffix: false
      }))
      const urls = yield* seen
      assert.strictEqual(urls.length, 2, "two requests per draw, no more")
      const [count, row] = urls
      assert.deepStrictEqual(count?.searchParams.getAll("fq"), ["type:adres", "gemeentecode:9999", "postcode:[* TO *]", `wijknaam:"Wijk 01 Test"`])
      assert.deepStrictEqual(row?.searchParams.getAll("fq"), count?.searchParams.getAll("fq"), "the row is drawn among the rows counted")
      assert.strictEqual(count?.searchParams.get("rows"), "0")
      assert.strictEqual(row?.searchParams.get("rows"), "1")
      assert.strictEqual(row?.searchParams.get("fl"), "postcode,huisnummer,huisletter,huisnummertoevoeging")
      const start = Number(row?.searchParams.get("start"))
      assert.isTrue(start >= 0 && start < 25, "the offset is a row that exists")
    }))

  it.effect("a municipality alone filters on its code; a town adds its name", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(3, () => plain)
      yield* LiveSample.randomAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client))
      yield* LiveSample.randomAddress(LiveSample.inTown("9999", "Testdorp")).pipe(Effect.provideService(HttpClient.HttpClient, client))
      const [alone, , town] = yield* seen
      assert.deepStrictEqual(alone?.searchParams.getAll("fq"), ["type:adres", "gemeentecode:9999", "postcode:[* TO *]"])
      assert.deepStrictEqual(town?.searchParams.getAll("fq"), ["type:adres", "gemeentecode:9999", "postcode:[* TO *]", `woonplaatsnaam:"Testdorp"`])
    }))

  it.effect("keeps a house letter and an addition, and marks the address as having one", () =>
    Effect.gen(function*() {
      const answers = [
        { ...plain, huisletter: "A" },
        { ...plain, huisnummertoevoeging: "2" },
        { ...plain, huisletter: "B", huisnummertoevoeging: "bis" }
      ]
      const sampled = yield* Effect.forEach(answers, (doc) =>
        Effect.flatMap(pdok(1, () => doc), ({ client }) =>
          LiveSample.randomAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client))))
      assert.deepStrictEqual(Arr.map(Arr.getSomes(sampled), (s) => [s.input.houseLetter, s.input.addition, s.hasSuffix]), [
        ["A", "", true],
        ["", "2", true],
        ["B", "bis", true]
      ])
    }))

  it.effect("an area without addresses is none, after one request", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(0, () => plain)
      const sampled = yield* LiveSample.randomAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.isTrue(Option.isNone(sampled))
      assert.strictEqual((yield* seen).length, 1)
    }))

  it.effect("a row without a postcode or number is none", () =>
    Effect.gen(function*() {
      const rows: ReadonlyArray<Doc> = [{ huisnummer: 1 }, { postcode: "0000ZZ" }]
      const sampled = yield* Effect.forEach(rows, (doc) =>
        Effect.flatMap(pdok(1, () => doc), ({ client }) =>
          LiveSample.randomAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client))))
      assert.isTrue(Arr.every(sampled, Option.isNone))
    }))

  it.effect("up to PDOK's 10,000-row limit the offset is a row that exists", () =>
    Effect.gen(function*() {
      const starts = yield* Effect.forEach(Arr.range(1, 40), (seed) =>
        Effect.gen(function*() {
          const total = seed % 2 === 0 ? 1 : LiveSample.MAX_START
          const { client, seen } = yield* pdok(total, () => plain)
          yield* LiveSample.randomAddress({ code: "9999" }, yield* LiveSample.makeDraws(seed)).pipe(
            Effect.provideService(HttpClient.HttpClient, client)
          )
          const [, row] = yield* seen
          return { total, start: Number(row?.searchParams.get("start")) }
        }))
      assert.isTrue(Arr.every(starts, ({ total, start }) => start >= 0 && start < total))
    }))
})

describe("LiveSample.randomAddress in an area past PDOK's 10,000-row limit", () => {
  const TOTAL = 40_000
  /** An id like PDOK's: 32 hex digits at random, so some cells are empty, here fixed by the row's number. */
  const idOf = (n: number) => `adr-${Math.floor(LiveSample.unitInterval(1, "id", n) * 2 ** 32).toString(16).padStart(8, "0").repeat(4)}`
  const ids = Arr.makeBy(TOTAL, idOf)

  /** A PDOK of those addresses (house number = row) that honours the id filter, `rows`, and its own row limit; request `down` fails. */
  const largeOf = (ids: ReadonlyArray<string>, down = 0) => Effect.gen(function*() {
    const homes = ids.map((id, n) => ({ id, n }))
    // By the first three hex digits, the cells of an area this size: scanning every row per request is too slow for CI.
    const cells = Arr.groupBy(homes, ({ id }) => id.slice(0, 7))
    const seen = yield* Ref.make<ReadonlyArray<URL>>([])
    const client = HttpClient.make((request, url) =>
      Effect.gen(function*() {
        const asked = yield* Ref.updateAndGet(seen, (all) => [...all, url])
        if (asked.length === down) return HttpClientResponse.fromWeb(request, new Response("", { status: 503 }))
        const cell = url.searchParams.getAll("fq").find((fq) => fq.startsWith("id:"))?.slice(3, -1)
        const [rows, start] = [Number(url.searchParams.get("rows")), Number(url.searchParams.get("start"))]
        if (start >= LiveSample.MAX_START) return HttpClientResponse.fromWeb(request, new Response("", { status: 400 }))
        const matches = cell === undefined ? homes : (cells[cell.slice(0, 7)] ?? []).filter(({ id }) => id.startsWith(cell))
        const docs = matches.slice(start, start + Math.min(rows, 100)).map(({ n }) => ({ ...plain, huisnummer: n }))
        const body = JSON.stringify({ response: { numFound: matches.length, start, docs } })
        return HttpClientResponse.fromWeb(request, new Response(body, { status: 200, headers: { "content-type": "application/json" } }))
      })
    )
    return { client, seen: Ref.get(seen) }
  })
  const large = largeOf(ids)

  it.effect("draws from the whole area, not its first 10,000 rows, counting it once and then one request a cell", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* large
      const draws = yield* LiveSample.makeDraws(11)
      const sampled = yield* LiveSample.randomAddresses({ code: "9999" }, 200, draws).pipe(Effect.provideService(HttpClient.HttpClient, client))
      const rows = sampled.map((one) => Number(one.input.houseNumber))
      // A quarter of the area each: with 200 draws every quarter gets about 50.
      const quarters = Arr.makeBy(4, (q) => rows.filter((n) => Math.floor(n / 10_000) === q).length)
      assert.isTrue(quarters.every((n) => n > 25 && n < 75), `even over the area: ${quarters.join(", ")}`)
      assert.isTrue(new Set(rows).size > 190, "and hardly ever the same address")
      const drawn = yield* draws.drawn(LiveSample.areaKey({ code: "9999" }))
      // Each draw takes one index of the area's key per cell it tries, and asks for that cell; the count comes once.
      assert.strictEqual((yield* seen).length, 1 + drawn, "one count for the sample, then one request per cell tried")
    }))

  it.effect("the same seed draws the same addresses", () =>
    Effect.gen(function*() {
      const { client } = yield* large
      const run = (seed: number) =>
        Effect.flatMap(LiveSample.makeDraws(seed), (draws) => LiveSample.randomAddresses({ code: "9999" }, 5, draws)).pipe(
          Effect.provideService(HttpClient.HttpClient, client)
        )
      assert.deepStrictEqual(yield* run(5), yield* run(5))
      assert.notDeepEqual(yield* run(5), yield* run(6))
    }))

  it.effect("tries another cell when one is empty, so a single draw hardly ever comes back empty", () =>
    Effect.gen(function*() {
      // Just past 12,800 addresses the cells are smallest: about one in 25 is empty.
      const { client, seen } = yield* largeOf(Arr.makeBy(12_801, idOf))
      const draws = yield* LiveSample.makeDraws(11)
      const drawn = yield* Effect.forEach(Arr.range(1, 100), () => LiveSample.randomAddress({ code: "9999" }, draws)).pipe(
        Effect.provideService(HttpClient.HttpClient, client)
      )
      assert.isTrue(Arr.every(drawn, Option.isSome))
      assert.isAbove((yield* seen).length, 200, "some draw did meet an empty cell")
    }))

  it.effect("a failed request shifts no later draw", () =>
    Effect.gen(function*() {
      const three = (down: number) =>
        Effect.gen(function*() {
          const { client } = yield* largeOf(ids, down)
          const draws = yield* LiveSample.makeDraws(5)
          return yield* Effect.forEach([1, 2, 3], () => Effect.option(LiveSample.randomAddress({ code: "9999" }, draws))).pipe(
            Effect.provideService(HttpClient.HttpClient, client)
          )
        })
      // Request 2 is the first draw's cell.
      const [first, ...rest] = yield* three(2)
      assert.isTrue(first !== undefined && Option.isNone(first))
      assert.deepStrictEqual(rest, (yield* three(0)).slice(1))
    }))

  it("keeps a cell under PDOK's 100 rows and seldom empty, from just past the limit to the whole country", () => {
    for (const total of [10_001, 12_800, 12_801, 65_524, 204_800, 204_801, 600_000, 9_000_000]) {
      const mean = total / 16 ** LiveSample.idDigits(total)
      assert.isTrue(mean > 3 && mean <= 50, `${total}: ${mean}`)
    }
  })
})

describe("LiveSample.available", () => {
  it.effect("counts the area's addresses with a postcode, in one request, under the same filters as a draw", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(7, () => plain)
      const n = yield* LiveSample.available({ code: "9999", filter: "huisnummertoevoeging:[* TO *]" }).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.strictEqual(n, 7)
      const urls = yield* seen
      assert.strictEqual(urls.length, 1)
      assert.strictEqual(urls[0]?.searchParams.get("rows"), "0")
      assert.deepStrictEqual(urls[0]?.searchParams.getAll("fq"), ["type:adres", "gemeentecode:9999", "postcode:[* TO *]", "huisnummertoevoeging:[* TO *]"])
    }))
})

describe("LiveSample.tooFew", () => {
  it("an area is too small only below the sample: exactly as many addresses is enough", () => {
    assert.isTrue(LiveSample.tooFew(6, 10))
    assert.isTrue(LiveSample.tooFew(0, 1))
    assert.isFalse(LiveSample.tooFew(10, 10))
    assert.isFalse(LiveSample.tooFew(11, 10))
    assert.isFalse(LiveSample.tooFew(0, 0))
  })
})

describe("LiveSample.randomAddresses", () => {
  it.effect("draws the number of samples asked, one after another, counting the area once", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(100, () => plain)
      const sampled = yield* LiveSample.randomAddresses({ code: "9999" }, 6).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.strictEqual(sampled.length, 6)
      const urls = yield* seen
      assert.strictEqual(urls.length, 7, "one count, then one row per home")
      assert.deepStrictEqual(urls.map((url) => url.searchParams.get("rows")), ["0", "1", "1", "1", "1", "1", "1"])
    }))

  it.effect("draws the same homes as a draw that counts the area each time", () =>
    Effect.gen(function*() {
      const numbered = (start: number): Doc => ({ ...plain, huisnummer: start + 1 })
      const once = yield* pdok(1_000, numbered)
      const sample = yield* LiveSample.randomAddresses({ code: "9999" }, 6, yield* LiveSample.makeDraws(3)).pipe(
        Effect.provideService(HttpClient.HttpClient, once.client)
      )
      // The same seed, one draw at a time: each `randomAddress` counts the area for itself.
      const each = yield* pdok(1_000, numbered)
      const draws = yield* LiveSample.makeDraws(3)
      const singles = yield* Effect.forEach(Arr.range(1, 6), () => LiveSample.randomAddress({ code: "9999" }, draws)).pipe(
        Effect.provideService(HttpClient.HttpClient, each.client)
      )
      assert.deepStrictEqual(sample, Arr.getSomes(singles))
      assert.strictEqual((yield* each.seen).length, 12)
    }))

  /** The `n`th row asked for (from 1) is empty while `empty(n)`, else a home. */
  const emptyWhile = (empty: (n: number) => boolean) => {
    const asked = { rows: 0 }
    return () => {
      asked.rows += 1
      return empty(asked.rows) ? { huisnummer: 1 } : plain
    }
  }

  /** Lets the fake's responses (real promises) settle while the TestClock stands still. */
  const settle = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 10)))

  const shortOf = <A>(exit: Exit.Exit<A, LiveSample.SampleShort | LiveSample.SampleFailed>) =>
    Exit.isFailure(exit)
      ? Option.map(Cause.findErrorOption(exit.cause), (e) =>
        e._tag === "SampleShort" ? { wanted: e.wanted, got: e.got, failed: e.failed, empty: e.empty } : e._tag)
      : Option.none()

  it.effect("draws again after a draw that comes back empty, until it has every address asked for", () =>
    Effect.gen(function*() {
      // Every third draw is empty: 20 homes take 29 draws.
      const { client, seen } = yield* pdok(100, emptyWhile((n) => n % 3 === 0))
      const sampled = yield* LiveSample.randomAddresses({ code: "9999" }, 20).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.strictEqual(sampled.length, 20)
      assert.isTrue(Arr.every(sampled, (s) => s.input.postCode === "0000ZZ"))
      assert.strictEqual((yield* seen).length, 1 + 29, "one count, then one row per draw")
    }))

  it.effect("meets the count with its last allowed draw: samples x DRAWS_PER_SAMPLE draws in all", () =>
    Effect.gen(function*() {
      // 3 asked: 3 empty draws, then 3 homes, in 6 draws, the most it makes.
      const { client, seen } = yield* pdok(100, emptyWhile((n) => n <= 3))
      const sampled = yield* LiveSample.randomAddresses({ code: "9999" }, 3).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.strictEqual(sampled.length, 3)
      assert.strictEqual((yield* seen).length, 1 + 3 * LiveSample.DRAWS_PER_SAMPLE, "one count, then six rows")
    }))

  it.effect("fails with SampleShort, counts alone, when the draws run out one address short", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(100, emptyWhile((n) => n <= 4))
      const exit = yield* LiveSample.randomAddresses({ code: "9999" }, 3).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.exit)
      assert.deepStrictEqual(shortOf(exit), Option.some({ wanted: 3, got: 2, failed: 0, empty: 4 }))
      assert.strictEqual((yield* seen).length, 1 + 6, "one count, and never more than six draws")
    }))

  it.effect("counts failed draws apart, waiting FAILED_DRAW_PAUSE before each draw after one, and fails when PDOK fails every one", () =>
    Effect.gen(function*() {
      const failing = yield* pdok(100, () => plain, 500)
      const asked = Effect.map(failing.seen, (all) => all.length)
      const fiber = yield* LiveSample.randomAddresses({ code: "9999" }, 3).pipe(
        Effect.provideService(HttpClient.HttpClient, failing.client),
        Effect.exit,
        Effect.forkChild
      )
      yield* settle
      assert.strictEqual(yield* asked, 1, "the first draw at once")
      yield* TestClock.adjust(Duration.millis(999))
      yield* settle
      assert.strictEqual(yield* asked, 1, "no second draw before the pause ends")
      yield* TestClock.adjust(Duration.millis(1))
      yield* settle
      assert.strictEqual(yield* asked, 2, "the second draw once it ends")
      // Six draws, five pauses between them, and none after the last.
      yield* Effect.forEach(Arr.range(1, 4), () => Effect.andThen(TestClock.adjust(LiveSample.FAILED_DRAW_PAUSE), settle))
      const exit = yield* Fiber.join(fiber)
      assert.deepStrictEqual(shortOf(exit), Option.some({ wanted: 3, got: 0, failed: 6, empty: 0 }))
      assert.strictEqual(yield* asked, 6, "six draws, each stopped at its first request")
    }))


  it.effect("keeps a count that answered when the draw's row fails: the redraw after the pause asks for its row alone", () =>
    Effect.gen(function*() {
      const urls: Array<URL> = []
      // The count answers, the first row fails with a 500, everything after answers.
      const client = HttpClient.make((request, url) =>
        Effect.sync(() => {
          urls.push(url)
          const status = urls.length === 2 ? 500 : 200
          const docs = url.searchParams.get("rows") === "0" ? [] : [plain]
          const body = JSON.stringify({ response: { numFound: 100, start: 0, docs } })
          return HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json" } }))
        })
      )
      const fiber = yield* LiveSample.randomAddresses({ code: "9999" }, 2).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.forkChild)
      yield* settle
      yield* TestClock.adjust(LiveSample.FAILED_DRAW_PAUSE)
      yield* settle
      const sampled = yield* Fiber.join(fiber)
      assert.strictEqual(sampled.length, 2)
      assert.deepStrictEqual(urls.map((url) => url.searchParams.get("rows")), ["0", "1", "1", "1"], "one count, the failed row, then a row per home")
    }))

  // Run straight under the TestClock: a pause after an empty draw would hang it.
  it.effect("fails on an area with no addresses at all, drawing again at once after each empty draw, and counts it once", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(0, () => plain)
      const exit = yield* LiveSample.randomAddresses({ code: "9999" }, 2).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.exit)
      assert.deepStrictEqual(shortOf(exit), Option.some({ wanted: 2, got: 0, failed: 0, empty: 4 }))
      assert.strictEqual((yield* seen).length, 1, "the count says none: no draw after it asks again")
    }))

  it.effect("asks nothing for no samples", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(100, () => plain)
      assert.deepStrictEqual(yield* LiveSample.randomAddresses({ code: "9999" }, 0).pipe(Effect.provideService(HttpClient.HttpClient, client)), [])
      assert.strictEqual((yield* seen).length, 0)
    }))

  /**
   * What a draw comes to: a home, a row without a postcode, or a 500 (at its count while the area has none, else at its
   * row). A refusal (403, 429) is left out on purpose: it ends the sample at once and sets the file's refusal, and the
   * refusal tests below cover it.
   */
  const Outcome = Schema.Literals(["ok", "empty", "fail"])
  type Outcome = typeof Outcome.Type

  /** `randomAddresses` as its contract says, over the draws' outcomes: the counts it ends with and the pauses it waits. */
  const expected = (samples: number, outcomeOf: (draw: number) => Outcome) => {
    const so = { got: 0, failed: 0, empty: 0, pauses: 0, requests: 0 }
    let lastFailed = false
    // The area is counted until a count answers, and never again in the sample.
    let counted = false
    while (so.got < samples && so.got + so.failed + so.empty < samples * LiveSample.DRAWS_PER_SAMPLE) {
      if (lastFailed) so.pauses += 1
      const outcome = outcomeOf(so.got + so.failed + so.empty)
      so.requests += counted || outcome === "fail" ? 1 : 2
      if (outcome !== "fail") counted = true
      if (outcome === "ok") so.got += 1
      if (outcome === "empty") so.empty += 1
      if (outcome === "fail") so.failed += 1
      lastFailed = outcome === "fail"
    }
    return so
  }

  it.effect.prop(
    "returns every address asked for or fails with SampleShort, within samples x DRAWS_PER_SAMPLE draws, pausing after each failed draw that is drawn again",
    {
      samples: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
      script: Schema.Array(Outcome).check(Schema.isMaxLength(20)),
      // The outcome of every draw past the script: a PDOK down or empty for good, or answering again.
      rest: Outcome
    },
    ({ samples, script, rest }) =>
      Effect.gen(function*() {
        const outcomeOf = (draw: number): Outcome => script[draw] ?? rest
        const asked = { draws: 0, requests: 0 }
        const client = HttpClient.make((request, url) =>
          Effect.sync(() => {
            asked.requests += 1
            // A count (no rows) that fails ends its draw; one that answers leads to the draw's row, which ends it.
            const counting = url.searchParams.get("rows") === "0"
            const outcome = outcomeOf(asked.draws)
            if (!counting || outcome === "fail") asked.draws += 1
            const status = outcome === "fail" ? 500 : 200
            const docs = counting ? [] : [outcome === "empty" ? { huisnummer: 1 } : plain]
            const body = JSON.stringify({ response: { numFound: 100, start: 0, docs } })
            return HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json" } }))
          })
        )
        const fiber = yield* LiveSample.randomAddresses({ code: "9999" }, samples, yield* LiveSample.makeDraws(7)).pipe(
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.exit,
          Effect.forkChild
        )
        // Moves the clock to each pause as the sample reaches it (the fake's answers are read through real promises),
        // until the sample ends: the time it took, and every pause it waited.
        const waited: Array<number> = []
        let turns = 0
        while (fiber.pollUnsafe() === undefined && turns < 100_000) {
          turns += 1
          const { timestamp, sleeps } = yield* TestClock.testClockWith((clock) => Effect.sync(() => clock.stateUnsafe()))
          const next = sleeps[0]
          if (next === undefined) yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))
          else {
            waited.push(next[0] - timestamp)
            yield* TestClock.adjust(Duration.millis(next[0] - timestamp))
          }
        }
        const exit = yield* Fiber.join(fiber)
        const want = expected(samples, outcomeOf)
        assert.deepStrictEqual(waited, Array.from({ length: want.pauses }, () => Duration.toMillis(LiveSample.FAILED_DRAW_PAUSE)), "one pause per failed draw drawn again, none after the last")
        assert.isAtMost(asked.draws, samples * LiveSample.DRAWS_PER_SAMPLE)
        assert.deepStrictEqual(asked, { draws: want.got + want.failed + want.empty, requests: want.requests })
        if (want.got === samples) {
          assert.isTrue(Exit.isSuccess(exit))
          assert.strictEqual(Exit.isSuccess(exit) ? exit.value.length : -1, samples, "never fewer homes than asked")
        } else {
          assert.deepStrictEqual(shortOf(exit), Option.some({ wanted: samples, got: want.got, failed: want.failed, empty: want.empty }))
          assert.isBelow(want.got, samples)
        }
      }),
    // Each run turns the scheduler until the sample ends (real promises): 40 runs keep it near a second on CI.
    { arbitrary: { runs: 40 } }
  )
})

describe("LiveSample.someAddress", () => {
  it.effect("draws again, at most three more times, and fails with a tag alone", () =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(5, () => ({ huisnummer: 1 }))
      const exit = yield* LiveSample.someAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.exit)
      assert.isTrue(Exit.isFailure(exit))
      assert.strictEqual((yield* seen).length, 8, "four draws of two requests")
      assert.deepStrictEqual(
        Exit.isFailure(exit) ? Option.map(Cause.findErrorOption(exit.cause), (e) => [e._tag, e.reason]) : Option.none(),
        Option.some(["SampleFailed", "NoAddress"])
      )
    }))
})

describe("LiveSample: PDOK refusing us (403, 429) ends the sample at once", () => {
  /** A PDOK whose `n`th request (from 1) answers `statusOf(n)`, one address in a 100-address area otherwise. */
  const answering = (statusOf: (n: number) => number) =>
    Effect.gen(function*() {
      const seen = yield* Ref.make(0)
      const client = HttpClient.make((request) =>
        Effect.gen(function*() {
          const n = yield* Ref.updateAndGet(seen, (k) => k + 1)
          const status = statusOf(n)
          const body = status === 200 ? JSON.stringify({ response: { numFound: 100, docs: [plain] } }) : ""
          return HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json" } }))
        })
      )
      return { client, asked: Ref.get(seen) }
    })
  const settle = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 10)))
  const errorOf = <A, E>(exit: Exit.Exit<A, E>) => Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none()
  /** The refusal is shared by every test in this file: each starts and ends without one. */
  const fresh = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.andThen(LiveSample.resetRefusal, effect).pipe(Effect.ensuring(LiveSample.resetRefusal))
  /** `KLIKO_LIVE_REPORT` pointed at a new file for `use`, and put back (and the file removed) however `use` ends. */
  const withReport = <A, E, R>(use: (file: string) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const dir = mkdtempSync(join(tmpdir(), "kliko-live-"))
        const before = process.env["KLIKO_LIVE_REPORT"]
        process.env["KLIKO_LIVE_REPORT"] = join(dir, "report.jsonl")
        return { dir, before }
      }),
      ({ dir }) => use(join(dir, "report.jsonl")),
      ({ dir, before }) =>
        Effect.sync(() => {
          if (before === undefined) delete process.env["KLIKO_LIVE_REPORT"]
          else process.env["KLIKO_LIVE_REPORT"] = before
          rmSync(dir, { recursive: true, force: true })
        })
    )
  /** `randomAddresses` of 5 in a test area, run past every pause a redraw would wait; its exit and PDOK's request count. */
  const sampleOf = (statusOf: (n: number) => number) =>
    Effect.gen(function*() {
      const { client, asked } = yield* answering(statusOf)
      const fiber = yield* LiveSample.randomAddresses({ code: "9999", filter: `woonplaatsnaam:"Testdorp"` }, 5, yield* LiveSample.makeDraws(3)).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.exit,
        Effect.forkChild
      )
      yield* settle
      // Time enough for every pause a redraw would wait: a sample that drew around the refusal asks again here.
      yield* Effect.forEach(Arr.range(1, 10), () => Effect.andThen(TestClock.adjust(LiveSample.FAILED_DRAW_PAUSE), settle))
      return { exit: yield* Fiber.join(fiber), asked: yield* asked }
    })
  const shortOf = <A, E>(exit: Exit.Exit<A, E>) =>
    Option.map(errorOf(exit), (e) => LiveSample.isRefused(e) && typeof e === "object" && e !== null && "wanted" in e && "got" in e && "failed" in e && "empty" in e
      ? [e.wanted, e.got, e.failed, e.empty, LiveSample.refusedStatus(e)]
      : e)

  for (const status of [403, 429]) {
    it.effect(`randomAddresses: a ${status} at a row is never drawn again; SampleShort and the draws line carry the status, never the URL`, () =>
      fresh(withReport((file) =>
        Effect.gen(function*() {
          // The count and two homes (three requests), then PDOK refuses the next row.
          const { exit, asked } = yield* sampleOf((n) => n <= 3 ? 200 : status)
          assert.strictEqual(asked, 4, "nothing asked after the refusal")
          assert.deepStrictEqual(shortOf(exit), Option.some([5, 2, 1, 0, status]))
          const line = readFileSync(file, "utf8")
          assert.deepStrictEqual(JSON.parse(line), { draws: "9999", filter: `woonplaatsnaam:"Testdorp"`, holds: 100, drawn: 3, refused: status })
          assert.notInclude(line, "http")
        }))))

    it.effect(`randomAddresses: a ${status} at the count ends the sample the same way`, () =>
      fresh(withReport((file) =>
        Effect.gen(function*() {
          const { exit, asked } = yield* sampleOf(() => status)
          assert.strictEqual(asked, 1, "nothing asked after the refusal")
          assert.deepStrictEqual(shortOf(exit), Option.some([5, 0, 1, 0, status]))
          // No count answered (-1, as `reportDraws` says), and no draw took an index.
          assert.deepStrictEqual(JSON.parse(readFileSync(file, "utf8")), { draws: "9999", filter: `woonplaatsnaam:"Testdorp"`, holds: -1, drawn: 0, refused: status })
        }))))

    it.effect(`someAddress: a ${status} is not retried, and fails with its status`, () =>
      fresh(Effect.gen(function*() {
        const { client, asked } = yield* answering(() => status)
        const exit = yield* LiveSample.someAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.exit)
        assert.strictEqual(yield* asked, 1, "one request, no retry")
        assert.deepStrictEqual(Option.map(errorOf(exit), (e) => [e._tag, e.reason, e.status ?? -1]), Option.some(["SampleFailed", "HttpClientError", status]))
      })))

    it.effect(`after a ${status}, every later draw in the test file fails at once with that status and asks nothing`, () =>
      fresh(Effect.gen(function*() {
        const refusing = yield* answering(() => status)
        yield* Effect.exit(LiveSample.someAddress({ code: "9998" }).pipe(Effect.provideService(HttpClient.HttpClient, refusing.client)))
        // Another area, another client that would answer: still nothing is asked.
        const { client, asked } = yield* answering(() => 200)
        const later = yield* Effect.all([
          Effect.exit(LiveSample.someAddress({ code: "9999" })),
          Effect.exit(LiveSample.randomAddress({ code: "9999" }, yield* LiveSample.makeDraws(4))),
          Effect.exit(LiveSample.available({ code: "9999" }))
        ]).pipe(Effect.provideService(HttpClient.HttpClient, client))
        assert.strictEqual(yield* asked, 0, "no request after the refusal")
        const failureOf = (exit: Exit.Exit<unknown, LiveSample.SampleFailed>) => Option.map(errorOf(exit), (e) => [e._tag, e.reason, e.status ?? -1])
        assert.deepStrictEqual(later.map(failureOf), [
          Option.some(["SampleFailed", "RefusedBefore", status]),
          Option.some(["SampleFailed", "RefusedBefore", status]),
          Option.some(["SampleFailed", "RefusedBefore", status])
        ])
        const sample = yield* Effect.exit(LiveSample.randomAddresses({ code: "9999" }, 3, yield* LiveSample.makeDraws(4))).pipe(
          Effect.provideService(HttpClient.HttpClient, client)
        )
        assert.strictEqual(yield* asked, 0)
        assert.deepStrictEqual(shortOf(sample), Option.some([3, 0, 1, 0, status]))
        // Reset (tests only): drawing works again.
        yield* LiveSample.resetRefusal
        yield* LiveSample.someAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client))
        assert.strictEqual(yield* asked, 2)
      })))
  }

  it.effect("any other status is still drawn again, its failure carries the status, and stops nothing else", () =>
    fresh(Effect.gen(function*() {
      const { client, asked } = yield* answering((n) => n <= 4 ? 503 : 200)
      const exit = yield* LiveSample.someAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.exit)
      assert.strictEqual(yield* asked, 4, "four draws, each stopped at its count")
      assert.deepStrictEqual(Option.map(errorOf(exit), (e) => [e._tag, e.status ?? -1]), Option.some(["SampleFailed", 503]))
      yield* LiveSample.someAddress({ code: "9999" }).pipe(Effect.provideService(HttpClient.HttpClient, client))
      assert.strictEqual(yield* asked, 6, "a 503 is no refusal: the next draw asks")
      assert.isFalse(LiveSample.isRefused(new LiveSample.SampleFailed({ reason: "HttpClientError", status: 503 })))
      assert.isFalse(LiveSample.isRefused(new LiveSample.SampleFailed({ reason: "NoAddress" })))
    })))

  it("a refusal's tag and message carry the status in fixed words; anything else its tag alone", () => {
    const short = new LiveSample.SampleShort({ wanted: 5, got: 2, failed: 1, empty: 0, refused: 429 })
    const failed = new LiveSample.SampleFailed({ reason: "HttpClientError", status: 403 })
    assert.deepStrictEqual([LiveSample.failureTag(short), LiveSample.failureTag(failed)], ["SampleShort HTTP 429", "SampleFailed HTTP 403"])
    assert.deepStrictEqual([short.message, failed.message], ["refused by PDOK: HTTP 429", "refused by PDOK: HTTP 403"])
    const blip = new LiveSample.SampleFailed({ reason: "HttpClientError", status: 503 })
    assert.deepStrictEqual([LiveSample.failureTag(blip), blip.message, LiveSample.failureTag(new LiveSample.SampleShort({ wanted: 5, got: 2, failed: 3, empty: 0 }))], ["SampleFailed", "", "SampleShort"])
    assert.strictEqual(LiveSample.failureTag("text"), "error")
  })
})

describe("LiveSample: privacy", () => {
  it.effect("never logs an address, and a response it cannot read fails without quoting it", () =>
    Effect.gen(function*() {
      const logged: Array<string> = []
      const recorder = Logger.make((options) => {
        logged.push(JSON.stringify(options.message), Cause.pretty(options.cause))
      })
      // A row whose number is text: PDOK's answer cannot be read.
      const broken = yield* pdok(5, () => ({ ...plain, huisnummer: "1 Teststraat 0000ZZ" }))
      const good = yield* pdok(5, () => ({ ...plain, huisletter: "A" }))
      const run = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>, client: HttpClient.HttpClient) =>
        effect.pipe(
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provideService(References.MinimumLogLevel, "All"),
          Effect.provide(Logger.layer([recorder])),
          Effect.exit
        )
      yield* run(LiveSample.randomAddresses({ code: "9999" }, 3), good.client)
      const failed = yield* run(LiveSample.someAddress({ code: "9999" }), broken.client)
      assert.isTrue(Exit.isFailure(failed))
      const shown = Exit.isFailure(failed) ? Cause.pretty(failed.cause) : ""
      assert.deepStrictEqual(
        Exit.isFailure(failed) ? Option.map(Cause.findErrorOption(failed.cause), (e) => [e._tag, e.reason]) : Option.none(),
        Option.some(["SampleFailed", "SchemaError"]),
        "the failure is the upstream error's tag, nothing more"
      )
      for (const text of [shown, ...logged]) {
        assert.notInclude(text, "0000ZZ")
        assert.notInclude(text, "Teststraat")
      }
    }))
})

describe("LiveSample.samplesWanted and report", () => {
  it.effect("reads KLIKO_LIVE_SAMPLES, 4 when unset", () =>
    Effect.gen(function*() {
      const unset = yield* LiveSample.samplesWanted.pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})))
      const set = yield* LiveSample.samplesWanted.pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ KLIKO_LIVE_SAMPLES: "9" }))
      )
      assert.deepStrictEqual([unset, set], [4, 9])
    }))

  it("appends one JSON line per call to KLIKO_LIVE_REPORT, keys in the order given, and nothing when unset", () => {
    const dir = mkdtempSync(join(tmpdir(), "kliko-live-"))
    const file = join(dir, "report.jsonl")
    const before = process.env["KLIKO_LIVE_REPORT"]
    try {
      delete process.env["KLIKO_LIVE_REPORT"]
      LiveSample.report({ entry: "test", code: "9999", tried: 1 })
      process.env["KLIKO_LIVE_REPORT"] = file
      LiveSample.report({ entry: "test", code: "9999", tried: 2, failed: [] })
      LiveSample.report({ tenant: "test", code: "9999", tried: 3 })
      assert.strictEqual(
        readFileSync(file, "utf8"),
        `{"entry":"test","code":"9999","tried":2,"failed":[]}\n{"tenant":"test","code":"9999","tried":3}\n`
      )
    } finally {
      if (before === undefined) delete process.env["KLIKO_LIVE_REPORT"]
      else process.env["KLIKO_LIVE_REPORT"] = before
      rmSync(dir, { recursive: true })
    }
  })
})

describe("nextYearVerdict: the 1 in 30 tolerance, rechecked before failing", () => {
  /** `thisYearOnly` of `homes` homes with a calendar, as many asked for. */
  const of = (thisYearOnly: number, homes: number) => ({ asked: homes, nextYear: homes - thisYearOnly, thisYearOnly })

  it("passes a nightly sample with no home lacking next year", () => {
    assert.strictEqual(LiveSample.nextYearVerdict(of(0, 6), "first"), "pass")
  })

  it("rechecks a nightly sample with one such home, and passes one in 30 there", () => {
    assert.strictEqual(LiveSample.nextYearVerdict(of(1, 6), "first"), "recheck")
    assert.strictEqual(LiveSample.nextYearVerdict(of(1, 30), "recheck"), "pass")
    assert.strictEqual(LiveSample.nextYearVerdict(of(1, 38), "recheck"), "pass")
  })

  it("fails when the recheck breaks the limit too", () => {
    assert.strictEqual(LiveSample.nextYearVerdict(of(2, 30), "recheck"), "fail")
    assert.strictEqual(LiveSample.nextYearVerdict(of(6, 6), "first"), "recheck")
    assert.strictEqual(LiveSample.nextYearVerdict(of(2, 40), "recheck"), "fail")
  })

  it("fails a recheck with fewer than 30 homes to judge, never passes it on too little", () => {
    assert.strictEqual(LiveSample.nextYearVerdict(of(1, 29), "recheck"), "tooFew")
    assert.strictEqual(LiveSample.nextYearVerdict(of(0, 29), "recheck"), "tooFew")
    assert.strictEqual(LiveSample.nextYearVerdict({ asked: 40, nextYear: 0, thisYearOnly: 0 }, "recheck"), "tooFew")
  })

  it("gives a proof run of 30 or more no second chance", () => {
    assert.strictEqual(LiveSample.nextYearVerdict(of(1, 30), "first"), "pass")
    assert.strictEqual(LiveSample.nextYearVerdict(of(2, 30), "first"), "fail")
    // Asked counts the addresses asked for: an empty draw or a home without kerbside pickups doesn't earn a recheck.
    assert.strictEqual(LiveSample.nextYearVerdict({ asked: 30, nextYear: 20, thisYearOnly: 1 }, "first"), "fail")
  })
})

describe("recheckSample: rounds of 30 until 30 homes with a calendar", () => {
  /** A sample of `n` addresses of which `homes` have a calendar, one lacking next year; records each round's size. */
  const drawing = (homesPerRound: number) =>
    Effect.gen(function*() {
      const asked = yield* Ref.make<ReadonlyArray<number>>([])
      const draw = (n: number) =>
        Ref.update(asked, (all) => [...all, n]).pipe(Effect.as({ tried: n, nextYear: homesPerRound, thisYearOnly: 0, failed: [`failed:round${n}`] }))
      return { draw, asked: Ref.get(asked) }
    })

  it.effect("stops after one round when it holds 30 homes", () =>
    Effect.gen(function*() {
      const { draw, asked } = yield* drawing(30)
      const tally = yield* LiveSample.recheckSample(draw)
      assert.deepStrictEqual(yield* asked, [30])
      assert.strictEqual(tally.nextYear, 30)
    }))

  it.effect("draws again where half the addresses have no calendar, adding counts and joining lists without repeats", () =>
    Effect.gen(function*() {
      const { draw, asked } = yield* drawing(15)
      const tally = yield* LiveSample.recheckSample(draw)
      assert.deepStrictEqual(yield* asked, [30, 30])
      assert.deepStrictEqual(tally, { tried: 60, nextYear: 30, thisYearOnly: 0, failed: ["failed:round30"] })
      assert.strictEqual(LiveSample.nextYearVerdict({ asked: 60, ...tally }, "recheck"), "pass")
    }))

  it.effect("adds counts by type across rounds, type by type, in stoppedTypes alone", () =>
    Effect.gen(function*() {
      const rounds: Array<Readonly<Record<string, number>>> = [{ PACKAGES: 2 }, { PACKAGES: 1, PAPER: 1 }]
      const draw = (n: number) =>
        Effect.sync(() => ({ tried: n, nextYear: 15, thisYearOnly: 0, stoppedTypes: rounds.shift() ?? {} }))
      const tally = yield* LiveSample.recheckSample(draw)
      assert.deepStrictEqual(tally.stoppedTypes, { PACKAGES: 3, PAPER: 1 })
      // Any other field holds a count or a list, never counts by type.
      const other = (n: number) => Effect.succeed({ tried: n, nextYear: 15, thisYearOnly: 0, stopped: { PACKAGES: 1 } })
      // @ts-expect-error: counts by type outside stoppedTypes
      assert.isDefined(LiveSample.recheckSample(other))
    }))

  it.effect("stops at 90 addresses, and too few homes then fails", () =>
    Effect.gen(function*() {
      const { draw, asked } = yield* drawing(5)
      const tally = yield* LiveSample.recheckSample(draw)
      assert.deepStrictEqual(yield* asked, [30, 30, 30])
      assert.strictEqual(LiveSample.RECHECK_DRAWS, 90)
      assert.strictEqual(LiveSample.nextYearVerdict({ asked: 90, ...tally }, "recheck"), "tooFew")
    }))
})

describe("verdictMessage", () => {
  it("names too few homes as tooFew, apart from a broken limit", () => {
    assert.match(LiveSample.verdictMessage("tooFew"), /^tooFew: the recheck found fewer than 30 homes with a calendar in 90 addresses/)
    assert.match(LiveSample.verdictMessage("fail"), /^fail: .*at most 1 in 30/)
    assert.notInclude(LiveSample.verdictMessage("fail"), "tooFew")
  })
})

describe("LiveSample: seeded draws", () => {
  /** The offsets (`start`) a series of draws in these areas asked PDOK for, in the order the draws ran. */
  const offsets = (seed: number, areas: ReadonlyArray<LiveSample.Area>, concurrency: 1 | "unbounded" = 1) =>
    Effect.gen(function*() {
      const { client, seen } = yield* pdok(LiveSample.MAX_START, () => plain)
      const draws = yield* LiveSample.makeDraws(seed)
      yield* Effect.forEach(
        areas,
        (area) => Effect.forEach(Arr.range(1, 5), () => LiveSample.randomAddress(area, draws)),
        { concurrency }
      ).pipe(Effect.provideService(HttpClient.HttpClient, client))
      const urls = yield* seen
      return Arr.filter(urls, (url) => url.searchParams.get("rows") === "1").map((url) => ({
        area: url.searchParams.getAll("fq")[1] ?? "",
        start: Number(url.searchParams.get("start"))
      }))
    })
  const of = (rows: ReadonlyArray<{ readonly area: string; readonly start: number }>, code: string) =>
    rows.filter((row) => row.area === `gemeentecode:${code}`).map((row) => row.start)

  const A: LiveSample.Area = { code: "9991" }
  const B: LiveSample.Area = { code: "9992" }

  it.effect("the same seed and area give the same offsets", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* offsets(42, [A]), yield* offsets(42, [A]))
    }))

  it.effect("another seed gives other offsets", () =>
    Effect.gen(function*() {
      const [one, two] = [yield* offsets(1, [A]), yield* offsets(2, [A])]
      assert.notDeepEqual(one, two)
    }))

  it.effect("an area's draws do not change when another is added, reordered or run at the same time", () =>
    Effect.gen(function*() {
      const alone = of(yield* offsets(7, [A]), "9991")
      assert.strictEqual(alone.length, 5)
      assert.deepStrictEqual(of(yield* offsets(7, [B, A]), "9991"), alone, "another area first")
      assert.deepStrictEqual(of(yield* offsets(7, [A, B]), "9991"), alone, "another area after")
      assert.deepStrictEqual(of(yield* offsets(7, [A, B], "unbounded"), "9991"), alone, "areas run concurrently")
      assert.deepStrictEqual(of(yield* offsets(7, [B]), "9992"), of(yield* offsets(7, [A, B]), "9992"), "and the other way round")
    }))

  it.effect("draws within an area differ, and continue one sequence across calls (retries consume it too)", () =>
    Effect.gen(function*() {
      const all = of(yield* offsets(9, [A]), "9991")
      assert.isTrue(new Set(all).size > 1)
      const { client } = yield* pdok(LiveSample.MAX_START, () => plain)
      const draws = yield* LiveSample.makeDraws(9)
      yield* Effect.forEach(Arr.range(1, 2), () => LiveSample.randomAddress(A, draws)).pipe(Effect.provideService(HttpClient.HttpClient, client))
      const next = yield* draws.nextInt(LiveSample.areaKey(A), 0, LiveSample.MAX_START)
      assert.strictEqual(next, all[2], "a third draw continues after two")
    }))

  it.effect("a draw stays inside its range", () =>
    Effect.gen(function*() {
      const draws = yield* LiveSample.makeDraws(3)
      const values = yield* Effect.forEach(Arr.range(1, 200), () => draws.nextInt("k", 5, 9))
      assert.isTrue(Arr.every(values, (v) => v >= 5 && v < 9))
      assert.deepStrictEqual(new Set(values), new Set([5, 6, 7, 8]))
    }))
})

describe("LiveSample.namespaced: two tests on one area, scheduled side by side", () => {
  /**
   * Two consumers of one area, each taking three draws, one draw at a time with `pause` between them: the order they
   * reach the shared draws in follows the pauses (TestClock), as two tests in concurrently scheduled blocks would.
   */
  const run = (seed: number, keyed: (source: LiveSample.Draws, who: string) => LiveSample.Draws, pauses: readonly [number, number]) =>
    Effect.gen(function*() {
      const shared = yield* LiveSample.makeDraws(seed)
      const consumer = (who: string, pause: number) =>
        Effect.forEach(Arr.range(1, 3), () =>
          Effect.andThen(Effect.sleep(Duration.millis(pause)), keyed(shared, who).nextInt(LiveSample.areaKey({ code: "9999" }), 0, 1_000_000)))
      const fibers = yield* Effect.all([Effect.forkChild(consumer("one", pauses[0])), Effect.forkChild(consumer("two", pauses[1]))])
      yield* TestClock.adjust(Duration.seconds(10))
      return yield* Effect.all(fibers.map(Fiber.join))
    })

  it.effect("each namespaced consumer draws the same sequence whichever reaches the draws first", () =>
    Effect.gen(function*() {
      const own = (source: LiveSample.Draws, who: string) => LiveSample.namespaced(source, who)
      const oneFirst = yield* run(11, own, [1, 5])
      const twoFirst = yield* run(11, own, [5, 1])
      const interleaved = yield* run(11, own, [2, 3])
      assert.deepStrictEqual(twoFirst, oneFirst)
      assert.deepStrictEqual(interleaved, oneFirst)
      assert.notDeepEqual(oneFirst[0], oneFirst[1], "the two consumers draw different homes")
    }))

  it.effect("on one plain key the order decides who draws what (why Middelburg's two tests get their own keys)", () =>
    Effect.gen(function*() {
      const plain = (source: LiveSample.Draws) => source
      assert.notDeepEqual(yield* run(11, plain, [5, 1]), yield* run(11, plain, [1, 5]))
    }))

  it.effect("a namespace leaves the plain key's sequence alone", () =>
    Effect.gen(function*() {
      const draws = yield* LiveSample.makeDraws(5)
      const key = LiveSample.areaKey({ code: "9999" })
      yield* LiveSample.namespaced(draws, "other").nextInt(key, 0, 1_000_000)
      assert.strictEqual(yield* draws.drawn(key), 0)
      assert.strictEqual(yield* LiveSample.namespaced(draws, "other").drawn(key), 1)
      const fresh = yield* LiveSample.makeDraws(5)
      assert.strictEqual(yield* draws.nextInt(key, 0, 1_000_000), yield* fresh.nextInt(key, 0, 1_000_000))
    }))
})

describe("LiveSample.randomAddresses: the draws line", () => {
  const linesOf = (effect: Effect.Effect<unknown, unknown, HttpClient.HttpClient>, client: HttpClient.HttpClient) =>
    Effect.gen(function*() {
      const dir = mkdtempSync(join(tmpdir(), "kliko-live-"))
      const file = join(dir, "report.jsonl")
      const before = process.env["KLIKO_LIVE_REPORT"]
      process.env["KLIKO_LIVE_REPORT"] = file
      yield* Effect.exit(effect.pipe(Effect.provideService(HttpClient.HttpClient, client))).pipe(
        Effect.ensuring(Effect.sync(() => {
          if (before === undefined) delete process.env["KLIKO_LIVE_REPORT"]
          else process.env["KLIKO_LIVE_REPORT"] = before
        }))
      )
      const text = readFileSync(file, "utf8")
      rmSync(dir, { recursive: true })
      return text.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)
    })

  it.effect("reports PDOK's count and the key's draws so far, cumulative over calls, and no address", () =>
    Effect.gen(function*() {
      const { client } = yield* pdok(25, () => plain)
      const draws = yield* LiveSample.makeDraws(1)
      const area: LiveSample.Area = { code: "9999", filter: `woonplaatsnaam:"Testdorp"` }
      const lines = yield* linesOf(
        Effect.andThen(LiveSample.randomAddresses(area, 3, draws), LiveSample.randomAddresses(area, 2, LiveSample.namespaced(draws, "dep"))),
        client
      )
      assert.deepStrictEqual(lines, [
        { draws: "9999", filter: `woonplaatsnaam:"Testdorp"`, holds: 25, drawn: 3 },
        { draws: "9999", filter: `woonplaatsnaam:"Testdorp"`, namespace: "dep", holds: 25, drawn: 2 }
      ])
      assert.notInclude(JSON.stringify(lines), "0000ZZ")
    }))

  it.effect("counts empty draws too, and reports a short sample before it fails", () =>
    Effect.gen(function*() {
      const { client } = yield* pdok(25, () => undefined)
      const draws = yield* LiveSample.makeDraws(1)
      const lines = yield* linesOf(LiveSample.randomAddresses({ code: "9999" }, 2, draws), client)
      assert.deepStrictEqual(lines, [{ draws: "9999", holds: 25, drawn: 4 }])
    }))
})

describe("LiveSample.parseSeed and runSeed", () => {
  it("takes a positive integer up to 4294967295 and nothing else", () => {
    assert.deepStrictEqual(LiveSample.parseSeed("1"), Option.some(1))
    assert.deepStrictEqual(LiveSample.parseSeed("4294967295"), Option.some(4_294_967_295))
    for (const bad of ["", "0", "-5", "4294967296", "1.5", "abc", "12 ", "0x10", "99999999999"]) {
      assert.isTrue(Option.isNone(LiveSample.parseSeed(bad)), `refuses ${JSON.stringify(bad)}`)
    }
  })

  it.effect("KLIKO_LIVE_SEED is read; a bad one fails without echoing it", () =>
    Effect.gen(function*() {
      const provide = (value: string) => ConfigProvider.fromUnknown({ KLIKO_LIVE_SEED: value })
      assert.strictEqual(yield* LiveSample.runSeed.pipe(Effect.provideService(ConfigProvider.ConfigProvider, provide("77"))), 77)
      const exit = yield* Effect.exit(LiveSample.runSeed.pipe(Effect.provideService(ConfigProvider.ConfigProvider, provide("secret-ish"))))
      assert.isTrue(Exit.isFailure(exit))
      assert.notInclude(Cause.pretty((exit as Exit.Failure<number, unknown>).cause), "secret-ish")
    }))

  it.effect("unset: a seed is drawn at random, within range", () =>
    Effect.gen(function*() {
      const seed = yield* LiveSample.runSeed.pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})))
      assert.isTrue(Number.isInteger(seed) && seed >= 1 && seed <= LiveSample.MAX_SEED)
    }))
})

describe("LiveSample.firstLimit: the first sample's limit grows with the sample", () => {
  it("keeps the nightly's 180 s for six homes and fewer", () => {
    assert.strictEqual(LiveSample.firstLimit(6), 180_000)
    assert.strictEqual(LiveSample.firstLimit(4), 180_000)
    assert.strictEqual(LiveSample.firstLimit(1), 180_000)
  })

  it("gives an admission sample 30 s a home: 100 homes get 50 minutes, not 3", () => {
    assert.strictEqual(LiveSample.firstLimit(30), 900_000)
    assert.strictEqual(LiveSample.firstLimit(100), 3_000_000)
  })

  it("keeps a longer nightly limit for six homes, and that nightly time a home beyond: Circulus's 300 s, Afvalhulp's 900 s", () => {
    assert.strictEqual(LiveSample.firstLimit(6, 300_000), 300_000)
    assert.strictEqual(LiveSample.firstLimit(4, 300_000), 300_000)
    assert.strictEqual(LiveSample.firstLimit(30, 300_000), 1_500_000)
    assert.strictEqual(LiveSample.firstLimit(100, 300_000), 5_000_000)
    assert.strictEqual(LiveSample.firstLimit(6, 900_000), 900_000)
    assert.strictEqual(LiveSample.firstLimit(30, 900_000), 4_500_000)
    assert.strictEqual(LiveSample.firstLimit(100, 900_000), 15_000_000)
  })
})

describe("LiveSample.judgeEach: two homes at a time, where a live test judged two at a time before", () => {
  it.effect("judges two at once, hands over each as it is judged, and keeps the homes' order", () =>
    Effect.gen(function*() {
      const seen: Array<ReadonlyArray<number>> = []
      // Home 0 takes 20 s, homes 1 to 3 take 10 s: two at a time, all four are judged by 30 s, not 50 s.
      const fiber = yield* Effect.forkChild(
        LiveSample.judgeEach([0, 1, 2, 3], (home) => Effect.as(Effect.sleep(home === 0 ? 20_000 : 10_000), home), (o) => [...o], (sofar) => seen.push(sofar), 2)
      )
      yield* TestClock.adjust(10_000)
      assert.deepStrictEqual(seen.at(-1), [1], "at 10 s the second home is judged while the first is still in hand")
      yield* TestClock.adjust(20_000)
      assert.deepStrictEqual(yield* Fiber.join(fiber), [0, 1, 2, 3])
      assert.deepStrictEqual(seen, [[], [1], [0, 1], [0, 1, 2], [0, 1, 2, 3]])
    }))

  it.effect("hands over the homes judged, never the whole draw, so a cut-off tally adds up", () =>
    Effect.gen(function*() {
      const seen: Array<{ readonly tried: number; readonly withSuffix: number; readonly homes: ReadonlyArray<string> }> = []
      // The first home takes longest, so the homes judged are not the first ones drawn.
      const drawn = [{ id: "a", hasSuffix: true, takes: 20_000 }, { id: "b", hasSuffix: false, takes: 10_000 }, { id: "c", hasSuffix: true, takes: 20_000 }]
      const fiber = yield* Effect.forkChild(
        LiveSample.judgeEach(
          drawn,
          (home) => Effect.as(Effect.sleep(home.takes), "nextYear"),
          (outcomes, judged) => ({ tried: outcomes.length, withSuffix: judged.filter((x) => x.hasSuffix).length, homes: judged.map((x) => x.id) }),
          (sofar) => seen.push(sofar),
          2
        )
      )
      yield* TestClock.adjust(10_000)
      assert.deepStrictEqual(seen, [{ tried: 0, withSuffix: 0, homes: [] }, { tried: 1, withSuffix: 0, homes: ["b"] }])
      yield* TestClock.adjust(20_000)
      assert.deepStrictEqual(yield* Fiber.join(fiber), { tried: 3, withSuffix: 2, homes: ["a", "b", "c"] })
    }))

  it.effect("one at a time by default, as Opzet's and Ximmio's samples judge", () =>
    Effect.gen(function*() {
      const seen: Array<ReadonlyArray<number>> = []
      const fiber = yield* Effect.forkChild(
        LiveSample.judgeEach([0, 1], (home) => Effect.as(Effect.sleep(10_000), home), (o) => [...o], (sofar) => seen.push(sofar))
      )
      yield* TestClock.adjust(10_000)
      assert.deepStrictEqual(seen, [[], [0]])
      yield* TestClock.adjust(10_000)
      assert.deepStrictEqual(yield* Fiber.join(fiber), [0, 1])
    }))
})

describe("LiveSample.firstSample: a first sample cut off writes how far it got, marked incomplete, and fails", () => {
  type Outcome = "nextYear" | "thisYearOnly"
  /** Every tenth home has this year only; the rest next year. */
  const outcomeOf = (home: number): Outcome => home % 10 === 9 ? "thisYearOnly" : "nextYear"
  const tallyOf = (outcomes: ReadonlyArray<Outcome>) => ({
    tried: outcomes.length,
    nextYear: outcomes.filter((o) => o === "nextYear").length,
    thisYearOnly: outcomes.filter((o) => o === "thisYearOnly").length
  })
  /** A sample of `asked` homes, each judged in `perHome` milliseconds, as a live test's `sample` judges them. */
  const sampleOf = (asked: number, perHome: number) => (progress: (sofar: ReturnType<typeof tallyOf>) => void) =>
    LiveSample.judgeEach(Arr.range(0, asked - 1), (home) => Effect.as(Effect.sleep(perHome), outcomeOf(home)), tallyOf, progress)
  const run = (asked: number, perHome: number, lines: Array<Record<string, unknown>>) =>
    LiveSample.firstSample(asked, LiveSample.firstLimit(asked), sampleOf(asked, perHome), (line) => lines.push(line))

  it.effect("a 100-home admission sample at 25 s a home finishes and writes no incomplete line", () =>
    Effect.gen(function*() {
      const lines: Array<Record<string, unknown>> = []
      // 2,500 s in all: far past the old fixed 180 s, within 100 × 30 s.
      const fiber = yield* Effect.forkChild(run(100, 25_000, lines))
      yield* TestClock.adjust(LiveSample.firstLimit(100))
      const tally = yield* Fiber.join(fiber)
      assert.deepStrictEqual(tally, { tried: 100, nextYear: 90, thisYearOnly: 10 })
      assert.deepStrictEqual(lines, [])
    }))

  it.effect("cut off at its limit, it writes the homes judged so far, never the one in hand, and still fails", () =>
    Effect.gen(function*() {
      const lines: Array<Record<string, unknown>> = []
      // 45 s a home: 66 homes judged by 3,000 s, the 67th half done.
      const fiber = yield* Effect.forkChild(run(100, 45_000, lines))
      yield* TestClock.adjust(LiveSample.firstLimit(100))
      const error = yield* Effect.flip(Fiber.join(fiber))
      assert.isTrue(Cause.isTimeoutError(error), "the test fails at the limit")
      assert.deepStrictEqual(lines, [{
        tried: 0,
        failed: ["stopped: timeout"],
        incomplete: "timeout",
        asked: 100,
        sofar: { tried: 66, nextYear: 60, thisYearOnly: 6 }
      }])
    }))

  it.effect("the nightly's six homes are cut off at 180 s, as before", () =>
    Effect.gen(function*() {
      const lines: Array<Record<string, unknown>> = []
      const fiber = yield* Effect.forkChild(run(6, 40_000, lines))
      yield* TestClock.adjust(179_999)
      assert.deepStrictEqual(lines, [], "still running just before 180 s")
      yield* TestClock.adjust(1)
      yield* Effect.flip(Fiber.join(fiber))
      assert.deepStrictEqual(lines.map((line) => [line["incomplete"], line["sofar"]]), [["timeout", { tried: 4, nextYear: 4, thisYearOnly: 0 }]])
    }))

  it.effect("PDOK refusing the draws: its status in fixed words, and no counts, since no home was drawn", () =>
    Effect.gen(function*() {
      const lines: Array<Record<string, unknown>> = []
      const refused = new LiveSample.SampleShort({ wanted: 6, got: 2, failed: 1, empty: 0, refused: 429 })
      yield* Effect.flip(LiveSample.firstSample(6, LiveSample.firstLimit(6), () => Effect.fail(refused), (line) => lines.push(line)))
      assert.deepStrictEqual(lines, [{ tried: 0, failed: ["stopped: SampleShort HTTP 429"], incomplete: "SampleShort HTTP 429", asked: 6 }])
    }))

  it.effect("interrupted (the test's own timeout), it writes how far it got", () =>
    Effect.gen(function*() {
      const lines: Array<Record<string, unknown>> = []
      const fiber = yield* Effect.forkChild(run(100, 10_000, lines))
      yield* TestClock.adjust(25_000)
      yield* Fiber.interrupt(fiber)
      assert.deepStrictEqual(lines, [{ tried: 0, failed: ["stopped: interrupted"], incomplete: "interrupted", asked: 100, sofar: { tried: 2, nextYear: 2, thisYearOnly: 0 } }])
    }))
})
