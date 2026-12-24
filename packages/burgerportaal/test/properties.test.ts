/**
 * Laws that must hold for every input: every query has an address id the SDK
 * accepts back, with its letter and addition kept apart; only the exact unit
 * is ever matched; and schedules hold exactly the mapped entries, each day
 * once, in date order.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { BurgerportaalPickupType, toSchedules } from "../src/index.ts"
import { exactRow, idOf, keyFromId, keyOf, normalize } from "../src/operations/findAddresses.ts"
import { testEntry } from "./helpers.ts"

const BASE = PlainDate.toEpochDay(PlainDate.PlainDate.make("2026-01-01"))
const day = (offset: number) => PlainDate.fromEpochDay(BASE + offset)
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1200 }))
const byString = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)

const row = (query: Address.AddressQuery, addition: string) => ({
  addressId: "1",
  addition,
  zipcode: query.postCode,
  street: "Teststraat",
  city: "Testdorp",
  housenumber: Number(query.houseNumber),
  municipalityId: "0344"
})

describe("address ids", () => {
  it.effect.prop("every valid query has an id the SDK accepts back, keeping its letter and addition apart", { query: Address.AddressQuery }, ({ query }) =>
    Effect.gen(function*() {
      const key = keyOf(query)
      assert.deepStrictEqual(yield* keyFromId(idOf(key)), key)
      assert.strictEqual(key.houseLetter, query.houseLetter ?? "")
      assert.strictEqual(key.addition, query.addition ?? "")
    }))
})

describe("exact units", () => {
  it.effect.prop(
    "a row matches only when its addition is the letter and addition together; the bare number never stands in",
    { query: Address.AddressQuery, other: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{0,3}$/)) },
    ({ query, other }) =>
      Effect.sync(() => {
        const key = keyOf(query)
        const wanted = `${key.houseLetter}${key.addition}`
        const rows = [row(query, ""), row(query, other)]
        const matched = exactRow(rows, key)
        const exact = Arr.filter(rows, (r) => normalize(r.addition) === wanted)
        assert.strictEqual(matched.length, exact.length === 1 ? 1 : 0)
        for (const m of matched) assert.strictEqual(normalize(m.addition), wanted)
        // Another number never matches.
        assert.deepStrictEqual(exactRow([{ ...row(query, wanted), housenumber: Number(query.houseNumber) + 1 }], key), [])
      })
  )

  it.effect.prop(
    "a letter with an addition (`L X`) and an addition alone that reads the same (`LX`) each get their own row by written form",
    {
      query: Address.AddressQuery,
      letter: Schema.Literals([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"]),
      addition: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{1,3}$/)),
      swap: Schema.Boolean,
      lower: Schema.Boolean
    },
    ({ query, letter, addition, swap, lower }) =>
      Effect.sync(() => {
        const cased = (text: string) => (lower ? text.toLowerCase() : text)
        const spaced = row(query, cased(`${letter} ${addition}`))
        const joined = row(query, cased(`${letter}${addition}`))
        const rows = swap ? [joined, spaced] : [spaced, joined]
        const both = { ...keyOf(query), houseLetter: letter, addition }
        const alone = { ...keyOf(query), houseLetter: "", addition: `${letter}${addition}` }
        assert.deepStrictEqual(exactRow(rows, both), [spaced])
        assert.deepStrictEqual(exactRow(rows, alone), [joined])
        // A second row written the same way can't be told apart from the first.
        assert.deepStrictEqual(exactRow([...rows, { ...spaced, addressId: "2" }], both), [])
        assert.deepStrictEqual(exactRow([...rows, { ...joined, addressId: "2" }], alone), [])
      })
  )
})

const raw = Schema.Struct({
  fraction: Schema.Literals(["GFT", "PAPIER", "KERST", "KCA", "ONBEKEND"]),
  offset
})

describe("toSchedules", () => {
  it.effect.prop("keeps exactly the mapped entries, each day once, dates ascending per type", { list: Schema.Array(raw) }, ({ list }) =>
    Effect.sync(() => {
      const entry = testEntry({ codes: { GFT: "GREEN", PAPIER: "PAPER", KERST: "TREE", KCA: "SKIP" } })
      const entries = Arr.map(list, (e) => ({ date: day(e.offset), fraction: e.fraction }))
      const schedules = toSchedules(entry, "0000", entries)
      const got = Arr.flatMap(schedules, (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
      const want = Arr.dedupe(Arr.flatMap(entries, (e) =>
        Option.match(BurgerportaalPickupType.fromCode(entry.codes, e.fraction), {
          onNone: () => [],
          onSome: (type) => [`${e.date} ${PickupType.key(type)}`]
        })))
      assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
      for (const s of schedules) assert.deepStrictEqual(s.dates, Arr.sort(Arr.dedupe(s.dates), PlainDate.Order))
    }))

  const later = Schema.Literals(["GREY", "GREY_PACKAGES", "PAPER", "SKIP"])
  it.effect.prop(
    "each day is read under the code table in force that day",
    {
      list: Schema.Array(raw),
      switchAt: offset,
      remap: Schema.Struct({
        GFT: later,
        PAPIER: Schema.optionalKey(later),
        KERST: Schema.optionalKey(later),
        KCA: Schema.optionalKey(later)
      })
    },
    ({ list, switchAt, remap }) =>
      Effect.sync(() => {
        const codes = { GFT: "GREEN", PAPIER: "PAPER", KERST: "TREE", KCA: "SKIP" } as const
        const from = day(switchAt)
        const entry = testEntry({ codes, codesFrom: { from, codes: remap } })
        // GFT always means something else from the switch: a GFT day on each side of it is always there.
        const entries = [
          { date: day(switchAt - 1), fraction: "GFT" },
          { date: from, fraction: "GFT" },
          ...Arr.map(list, (e) => ({ date: day(e.offset), fraction: e.fraction }))
        ]
        const got = Arr.flatMap(toSchedules(entry, "0000", entries), (s) => Arr.map(s.dates, (d) => `${d} ${PickupType.key(s.type)}`))
        // Written out, not read through the SDK: each code's key before the switch (KCA skipped, a code the table
        // lacks under its own name), and from the switch the remapped key where there is one (SKIP: no day).
        const before: Readonly<Record<string, string | undefined>> = { GFT: "GREEN", PAPIER: "PAPER", KERST: "TREE", KCA: undefined, ONBEKEND: "ONBEKEND" }
        const remapped: Readonly<Record<string, string | undefined>> = remap
        const keyOn = (date: PlainDate.PlainDate, fraction: string) =>
          date >= from && fraction in remapped ? (remapped[fraction] === "SKIP" ? undefined : remapped[fraction]) : before[fraction]
        const want = Arr.dedupe(Arr.flatMap(entries, (e) => {
          const key = keyOn(e.date, e.fraction)
          return key === undefined ? [] : [`${e.date} ${key}`]
        }))
        assert.deepStrictEqual(Arr.sort(got, byString), Arr.sort(want, byString))
      })
  )

  const own = { from: "EveningBefore", instruction: "De eigen regel van de gemeente.", earliest: "20:00" } as const
  const shared = { from: "SameDay", instruction: "De regel van de hele organisatie." } as const
  const member = Schema.Literals(["0001", "0002", "0003"])
  it.effect.prop(
    "a municipality's own put-out rule wins, the organisation's applies only as `everywhere`, another member's never",
    { code: member, withShared: Schema.Boolean },
    ({ code, withShared }) =>
      Effect.sync(() => {
        const entry = testEntry({
          codes: { GFT: "GREEN" },
          putOut: { everywhere: withShared ? { GFT: shared } : {}, byMunicipality: { "0001": { GFT: own } } }
        })
        const [schedule] = toSchedules(entry, code, [{ date: day(1), fraction: "GFT" }])
        const want = code === "0001" ? own : withShared ? shared : undefined
        assert.deepStrictEqual(schedule?.putOut, want)
      })
  )
})
