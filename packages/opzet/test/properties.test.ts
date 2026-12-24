/**
 * Laws of the year-to-range bridge that must hold for every input: whatever
 * the calendar years return, the schedules hold exactly the published pickups
 * inside the range, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { Deployment, Opzet, Testing, toCollector } from "../src/index.ts"
import { toSchedules, yearsOf } from "../src/operations/schedules.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)

const streams = [
  { id: 1, title: "restafval", icon: "restafval" },
  { id: 2, title: "gft", icon: "gft" },
  { id: 3, title: "papier", icon: "papier-en-karton" },
  { id: 4, title: "Grof afval", icon: "grof-restafval" }
] as const
// Stream 5 has entries but no stream: kept as `stream 5`.

const entry = Schema.Struct({
  streamId: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
  offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 }))
})
// Streams 1 to 6: stream 5 has no stream, stream 6 is a second paper stream where a test adds it.
const sixStreams = Schema.Struct({
  streamId: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
  offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 }))
})
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 900 }))

const pairs = (schedules: ReturnType<typeof toSchedules>) =>
  Arr.flatMap(schedules, (s) => Arr.map(s.dates, (date) => `${date} ${PickupType.key(s.type)}`))

describe("toSchedules", () => {
  it.effect.prop(
    "keeps exactly the pickups in the range, each once, dates ascending per type",
    { raw: Schema.Array(entry), a: offset, b: offset },
    ({ raw, a, b }) =>
      Effect.sync(() => {
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const entries = Arr.map(raw, (e) => ({ streamId: e.streamId, date: day(e.offset) }))
        const schedules = toSchedules(streams, entries, range, {})
        const typeName = (id: number) =>
          ({ 1: "GREY", 2: "GREEN", 3: "PAPER", 4: "Grof afval" } as Record<number, string>)[id] ?? `stream ${id}`
        const expected = Arr.dedupe(
          Arr.map(
            Arr.filter(entries, (e) => e.date >= range.from && e.date <= range.to),
            (e) => `${e.date} ${typeName(e.streamId)}`
          )
        )
        assert.sameMembers([...pairs(schedules)], [...expected], "nothing lost, nothing invented")
        Arr.forEach(schedules, (s) => {
          Arr.forEach(Arr.drop(s.dates, 1), (date, i) => assert.isTrue(date > (s.dates[i] ?? ""), "strictly ascending"))
        })
        assert.strictEqual(
          Arr.dedupe(Arr.map(schedules, (s) => PickupType.key(s.type))).length,
          schedules.length,
          "one schedule per type"
        )
      })
  )

  it.effect.prop(
    "is unchanged when overlapping years return the same entries twice",
    { raw: Schema.Array(entry), a: offset, b: offset },
    ({ raw, a, b }) =>
      Effect.sync(() => {
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const entries = Arr.map(raw, (e) => ({ streamId: e.streamId, date: day(e.offset) }))
        assert.deepStrictEqual(
          toSchedules(streams, [...entries, ...Arr.reverse(entries)], range, {}),
          toSchedules(streams, entries, range, {})
        )
      })
  )

  it.effect.prop(
    "lists a stream the registry calls undated as not published exactly when no stream of its type is dated from `since`",
    { raw: Schema.Array(sixStreams), a: offset, b: offset, cut: Schema.UndefinedOr(offset) },
    ({ raw, a, b, cut }) =>
      Effect.sync(() => {
        // Stream 6 is a second paper stream, not itself undated: a day for it dates paper as a type.
        const twoPapers = [...streams, { id: 6, title: "papier vereniging", icon: "papier" }]
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const since = cut === undefined ? undefined : day(cut)
        const entries = Arr.map(raw, (e) => ({ streamId: e.streamId, date: day(e.offset) }))
        const schedules = toSchedules(twoPapers, entries, range, {}, [], ["papier-en-karton"], since)
        const paper = Arr.filter(schedules, (s) => PickupType.key(s.type) === "PAPER")
        const datedAnywhere = Arr.some(entries, (e) => (e.streamId === 3 || e.streamId === 6) && (since === undefined || e.date >= since))
        // Never "not published" once a day is published (even outside the range), never a day invented for it.
        assert.deepStrictEqual(
          Arr.map(Arr.filter(paper, (s) => s.unresolved !== undefined), (s) => [s.unresolved, s.dates.length]),
          datedAnywhere ? [] : [["not_published", 0]]
        )
        // Every other type exactly as without the rule.
        assert.deepStrictEqual(
          Arr.filter(schedules, (s) => s.unresolved === undefined),
          toSchedules(twoPapers, entries, range, {})
        )
      })
  )

  it.effect("does not call a stream undated while another stream of its type is dated, even outside the range", () =>
    Effect.sync(() => {
      const twoPapers = [...streams, { id: 6, title: "papier vereniging", icon: "papier" }]
      const range = { from: day(0), to: day(30) }
      const outside = [{ streamId: 6, date: day(200) }]
      assert.deepStrictEqual(toSchedules(twoPapers, outside, range, {}, [], ["papier-en-karton"]), [])
      assert.deepStrictEqual(
        Arr.map(toSchedules(twoPapers, [], range, {}, [], ["papier-en-karton"]), (s) => [PickupType.key(s.type), s.unresolved]),
        [["PAPER", "not_published"]]
      )
    }))

  it.effect("does not count last year's days as dating an undated stream this year", () =>
    Effect.sync(() => {
      // In January the window reaches back into December: paper was dated then, this year it is not yet.
      const range = { from: day(0), to: day(400) }
      const lastYear = [{ streamId: 3, date: day(10) }, { streamId: 1, date: day(40) }]
      const since = day(30)
      const unresolved = (s: ReturnType<typeof toSchedules>) =>
        Arr.map(Arr.filter(s, (x) => x.unresolved !== undefined), (x) => [PickupType.key(x.type), x.unresolved])
      assert.deepStrictEqual(unresolved(toSchedules(streams, lastYear, range, {}, [], ["papier-en-karton"], since)), [["PAPER", "not_published"]])
      // Last December's paper day is still a published day (the Calendar's look-back reads it).
      assert.isTrue(Arr.some(toSchedules(streams, lastYear, range, {}, [], ["papier-en-karton"], since), (x) =>
        PickupType.key(x.type) === "PAPER" && x.dates.length === 1))
      // Dated this year: no longer "not published".
      assert.deepStrictEqual(unresolved(toSchedules(streams, [...lastYear, { streamId: 3, date: day(50) }], range, {}, [], ["papier-en-karton"], since)), [])
    }))
})

describe("yearsOf", () => {
  it.effect.prop("names every calendar year from the first day to the last, once", [offset, offset], ([a, b]) =>
    Effect.sync(() => {
      const from = day(Math.min(a, b))
      const to = day(Math.max(a, b))
      const years = yearsOf(from, to)
      assert.strictEqual(years[0], PlainDate.toParts(from).year)
      assert.strictEqual(years[years.length - 1], PlainDate.toParts(to).year)
      Arr.forEach(Arr.drop(years, 1), (year, i) => assert.strictEqual(year, (years[i] ?? 0) + 1))
    }))
})

describe("Spaarnelanden rechecks", () => {
  // What Spaarnelanden publishes for stream 1. Each year's calendar repeats a day of its neighbour, as upstream does,
  // and each also has a day only it holds (2026-12-23, 2027-01-11 on), so neither year's recheck is masked by the other.
  const truth: Readonly<Record<string, ReadonlyArray<string>>> = {
    "2026": ["2026-12-23", "2026-12-28", "2027-01-04"],
    "2027": ["2026-12-28", "2027-01-04", "2027-01-11", "2027-02-01"]
  }
  const published = ["2026-12-23", "2026-12-28", "2027-01-04", "2027-01-11", "2027-02-01"]
  // A reply: the whole year, nothing, only the neighbour's repeated days, or the whole year but the stream's next day.
  const Fault = Schema.Literals(["full", "empty", "neighbourOnly", "dropNext"])
  const script = Schema.Tuple([Fault, Fault, Fault])
  // The stream's advertised next day, or "none": an address with no rounds, whose every reply is [].
  const Next = Schema.Literals(["2026-12-23", "2026-12-28", "2027-01-04", "2027-01-11", "none"])

  const replyFor = (year: string, fault: typeof Fault.Type, next: string): ReadonlyArray<string> => {
    const full = truth[year] ?? []
    switch (fault) {
      case "full":
        return full
      case "empty":
        return []
      case "neighbourOnly":
        return Arr.filter(full, (date) => !date.startsWith(`${year}-`))
      case "dropNext":
        return Arr.filter(full, (date) => date !== next)
    }
  }

  it.effect.prop(
    "answers only published days, reads each year at most three times and recovers a year whose fault the recheck can see",
    { next: Next, current: script, coming: script },
    ({ next, current, coming }) =>
      Effect.gen(function*() {
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-22T11:00:00Z")))
        const deployment = Deployment.deployments.find((d) => d.id === "spaarnelanden")
        assert.isDefined(deployment)
        const scripts: Readonly<Record<string, typeof script.Type>> = { "2026": current, "2027": coming }
        const reads = yield* Ref.make<Readonly<Record<string, number>>>({})
        // Keyed by year, so concurrent rechecks of both years get the same replies in any order. Past the script: the whole year.
        const client = HttpClient.make((request, url) =>
          Effect.gen(function*() {
            const year = /\/kalender\/(\d{4})$/.exec(url.pathname)?.[1] ?? "streams"
            const k = yield* Ref.modify(reads, (r) => [r[year] ?? 0, { ...r, [year]: (r[year] ?? 0) + 1 }] as const)
            if (year === "streams") {
              const stream = { id: 1, title: "Papier", icon: "papier" }
              return Testing.jsonResponse(request, 200, [next === "none" ? stream : { ...stream, ophaaldatum: next }])
            }
            const days = next === "none" ? [] : replyFor(year, scripts[year]?.[k] ?? "full", next)
            return Testing.jsonResponse(request, 200, Arr.map(days, (ophaaldatum) => ({ afvalstroom_id: 1, ophaaldatum })))
          })
        )
        const layer = Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)))
        const result = yield* Effect.gen(function*() {
          const sdk = yield* Opzet
          return yield* Effect.result(
            toCollector(deployment, sdk.forDeployment(deployment)).schedules({
              addressId: Address.AddressId.make("0000010000000001"),
              from: PlainDate.PlainDate.make("2026-12-22"),
              to: PlainDate.PlainDate.make("2028-01-26")
            })
          )
        }).pipe(Effect.provide(layer))
        const counts = yield* Ref.get(reads)

        // The budget: the streams and the unpublished third year once, each eligible year at most three times.
        assert.strictEqual(counts["streams"], 1)
        assert.strictEqual(counts["2028"], 1)
        assert.isAtMost(counts["2026"] ?? 0, 3)
        assert.isAtMost(counts["2027"] ?? 0, 3)
        if (next === "none") {
          // No rounds at all: nothing to recheck, nothing to answer.
          assert.deepStrictEqual(counts, { streams: 1, "2026": 1, "2027": 1, "2028": 1 })
          assert.deepStrictEqual(Result.getOrThrow(result), [])
          return
        }
        if (Result.isFailure(result)) {
          // Only a refusal, never an empty or partial answer passed off as the calendar.
          assert.strictEqual(result.failure._tag, "CollectorUnavailable")
          assert.isFalse(Arr.contains(current, "full") && Arr.contains(coming, "full"), "a year that answers in full within three reads is used")
          return
        }
        const answered = Arr.flatMap(result.success, (s) => s.dates)
        // Soundness: nothing invented, and the advertised next day is always among the answers.
        Arr.forEach(answered, (date) => assert.include(published, date))
        assert.isTrue(Arr.some(answered, (date) => date === next), "the advertised next day is answered")
        // Recovery: every fault leaves the year without its own days or without the next day somewhere, so the recheck sees it.
        if (Arr.contains(current, "full") && Arr.contains(coming, "full")) {
          assert.deepStrictEqual(answered, published)
        }
      }),
    // 60 runs, not 200 (4.6 s on CI). Its mutants die as late as run 35, so it keeps 60 runs and gets its own limit:
    // 2.2 s on one CI run, about 1.9 s on a fast one, and CI runs differ up to 4x.
    { arbitrary: { runs: 60 }, timeout: 15_000 }
  )
})
