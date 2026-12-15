/**
 * Laws of the year-to-range bridge that must hold for every input: whatever
 * the calendar years return, the schedules hold exactly the published pickups
 * inside the range, each once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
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
    "lists a stream the registry calls undated as not published exactly when no year fetched dates it",
    { raw: Schema.Array(entry), a: offset, b: offset },
    ({ raw, a, b }) =>
      Effect.sync(() => {
        const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
        const entries = Arr.map(raw, (e) => ({ streamId: e.streamId, date: day(e.offset) }))
        const schedules = toSchedules(streams, entries, range, {}, [], ["papier-en-karton"])
        const paper = Arr.filter(schedules, (s) => PickupType.key(s.type) === "PAPER")
        const datedAnywhere = Arr.some(entries, (e) => e.streamId === 3)
        // Never "not published" once a day is published (even outside the range), never a day invented for it.
        assert.deepStrictEqual(
          Arr.map(Arr.filter(paper, (s) => s.unresolved !== undefined), (s) => [s.unresolved, s.dates.length]),
          datedAnywhere ? [] : [["not_published", 0]]
        )
        // Every other type exactly as without the rule.
        assert.deepStrictEqual(
          Arr.filter(schedules, (s) => s.unresolved === undefined),
          toSchedules(streams, entries, range, {})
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
