/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, its addition never loses the letter or addition, a range is
 * read in pieces Reinis accepts that cover it exactly, an answer Reinis could
 * give reads back to exactly its pickups, and schedules hold exactly the
 * mapped events, each day once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { ReinisPickupType, toSchedules, Wire } from "../src/index.ts"
import { piecesOf } from "../src/operations/calendar.ts"
import { idOf, keyFromId, keyOf } from "../src/operations/findAddresses.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
const STREAMS = ["rest", "gft", "opk", "pmd", "kerstbomen", "textiel"] as const

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back, keeping its letter and addition", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = keyOf(query)
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
      assert.strictEqual(key.suffix, `${query.houseLetter ?? ""}${query.addition ?? ""}`)
    }))
})

const raw = Schema.Struct({ stream: Schema.Literals(STREAMS), offset })

describe("ranges", () => {
  it.effect.prop("are read in pieces of at most 366 days that cover them exactly, in order", { a: offset, b: offset }, ({ a, b }) =>
    Effect.sync(() => {
      const range = { from: day(Math.min(a, b)), to: day(Math.max(a, b)) }
      const pieces = piecesOf(range)
      assert.strictEqual(pieces[0]?.from, range.from)
      assert.strictEqual(pieces[pieces.length - 1]?.to, range.to)
      pieces.forEach((piece, i) => {
        assert.isAtMost(PlainDate.daysBetween(piece.from, piece.to) + 1, 366)
        assert.isTrue(piece.from <= piece.to)
        const next = pieces[i + 1]
        if (next !== undefined) assert.strictEqual(PlainDate.addDays(piece.to, 1), next.from)
      })
    }))
})

describe("calendar answers", () => {
  it.effect.prop("read back exactly the pickups, under their days", { list: Schema.Array(raw) }, ({ list }) =>
    Effect.gen(function*() {
      const dates = Arr.dedupe(Arr.sort(Arr.map(list, (e) => day(e.offset)), PlainDate.Order))
      const days = Arr.map(dates, (date) => ({
        date,
        pickups: Arr.map(Arr.filter(list, (e) => day(e.offset) === date), (e) => ({ date, streamId: e.stream, postcode: "0000ZZ", addressIds: ["x"] }))
      }))
      const answer = yield* Schema.decodeUnknownEffect(Wire.CalendarAnswer)({ ok: true, data: { days } })
      const chunk = yield* Wire.chunkOf(answer, { from: day(0), to: day(1200) })
      const want = Arr.flatMap(days, (d) => Arr.map(d.pickups, (p) => ({ date: d.date, stream: p.streamId })))
      assert.deepStrictEqual(chunk.events, want)
      assert.isFalse(chunk.noKerbsideRounds)
    }))
})

describe("toSchedules", () => {
  it.effect.prop("keeps exactly the events, each day once, dates ascending per type", { list: Schema.Array(raw) }, ({ list }) =>
    Effect.sync(() => {
      const events = Arr.map(list, (e) => ({ date: day(e.offset), stream: e.stream }))
      const schedules = toSchedules(events)
      const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
      const want = Arr.dedupe(Arr.map(events, (e) => `${e.date} ${PickupType.key(ReinisPickupType.fromStream(e.stream))}`))
      assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
      for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
    }))
})
