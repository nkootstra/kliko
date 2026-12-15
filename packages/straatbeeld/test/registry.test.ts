/**
 * The registry and stream tables are consistent: no municipality twice, ids
 * unique, hosts only Straatbeeld API hosts, the coverage list in step, every
 * put-out rule on a stream that is a kerbside collection, and every stream
 * seen live has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { Coverage, Registry, StraatbeeldPickupType } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))
const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
const [drimmelen] = Registry.entries

describe("registry", () => {
  it("lists each municipality once, and each collector id once", () => {
    assert.deepStrictEqual(served, [])
    assert.deepStrictEqual(excluded, ["1719"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("never serves a municipality it also excludes", () => {
    assert.deepStrictEqual(Arr.intersection(served, excluded), [])
  })

  it("talks only to a deployment's own Straatbeeld API host", () => {
    assert.deepStrictEqual(Arr.map(Registry.entries, (e) => e.host), ["https://drimmelen.api.straatbeeld.online"])
    for (const host of ["https://api.straatbeeld.online", "http://drimmelen.api.straatbeeld.online", "https://drimmelen.api.straatbeeld.online.example"]) {
      const forged = { ...drimmelen, host }
      assert.isTrue(Option.isNone(Schema.decodeUnknownOption(Registry.Entry)(forged)), host)
    }
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length, e.excluded.length]),
      [["Straatbeeld", "Gemeente Drimmelen", 0, 1]]
    )
  })

  it("puts a rule only on streams that are a collection at the door", () => {
    for (const e of Registry.entries) {
      for (const name of Record.keys(e.putOut)) {
        const type = StraatbeeldPickupType.fromName(e.names, name)
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${e.id}: ${name}`)
      }
    }
  })
})

describe("stream tables", () => {
  it("cover every stream seen in Drimmelen's live calendar (December 2026)", () => {
    for (const name of ["rest", "gft", "pbd", "papier"]) assert.isTrue(Record.has(drimmelen.names, name), name)
    assert.strictEqual(PickupType.key(Option.getOrThrow(StraatbeeldPickupType.fromName(drimmelen.names, "pbd"))), "PACKAGES")
  })

  it("leave an unseen stream unverified, never a bin to put out", () => {
    const type = Option.getOrThrow(StraatbeeldPickupType.fromName(drimmelen.names, "kerstboom"))
    assert.isTrue(PickupType.isUnverified(type))
    assert.isFalse(PickupType.isKerbside(type))
  })
})

describe("put-out rules per type", () => {
  it("never lets two streams of one type carry different rules (the schedule takes the first stream's)", () => {
    for (const entry of Registry.entries) {
      const byType = Arr.groupBy(Record.toEntries(entry.names), ([, rule]) => JSON.stringify(rule))
      for (const names of Record.values(byType)) {
        const rules = Arr.dedupe(Arr.map(names, ([name]) => JSON.stringify(entry.putOut[name] ?? null)))
        assert.strictEqual(rules.length, 1, `${entry.id}: ${names.map(([n]) => n).join(", ")}`)
      }
    }
  })

  it("quotes Drimmelen's own text and claims no time it does not state", () => {
    for (const rule of Record.values(drimmelen.putOut)) {
      assert.strictEqual(rule.from, "EveningBefore")
      assert.isUndefined(rule.earliest)
      assert.include(rule.instruction, "voor 7.00 uur")
    }
  })
})
