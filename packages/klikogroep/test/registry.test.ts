/**
 * The registry and stream tables are consistent: no municipality twice, ids
 * unique, each portal's host and client id only as the pair seen live, the
 * coverage list in step, every put-out rule on a stream that is a kerbside
 * collection, and every stream seen live has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { Coverage, KlikoGroepPickupType, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))
const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
const [oudeIJsselstreek] = Registry.entries
const maassluis = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "klikogroep-maassluis"))

describe("registry", () => {
  it("lists each municipality once, and each collector id once; both served as unlisted, admitted by their live test", () => {
    assert.deepStrictEqual(served, ["1509", "0556"])
    assert.deepStrictEqual(excluded, [])
    assert.deepStrictEqual(Arr.flatMap(Registry.entries, (e) => Arr.map(e.unlisted, (u) => u.municipality.code)), ["1509", "0556"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("never serves a municipality it also excludes, and names `unlisted` only where it serves", () => {
    assert.deepStrictEqual(Arr.intersection(served, excluded), [])
    for (const e of Registry.entries) {
      for (const u of e.unlisted) assert.isTrue(Arr.some(e.served, (m) => m.code === u.municipality.code), `${e.id}: ${u.municipality.code}`)
    }
  })

  it("talks only to a portal's own host, with Kliko Groep's own client id for it", () => {
    assert.deepStrictEqual(Arr.map(Registry.entries, (e) => [e.portal.host, e.portal.clientId]), [
      ["https://cp-oudeijsselstreek.klikocontainermanager.com", "454"],
      ["https://cp-maassluis.klikocontainermanager.com", "505"]
    ])
    const forged = [
      { host: "https://cp-maassluis.klikocontainermanager.com", clientId: "454" },
      { host: "https://cp-oudeijsselstreek.klikocontainermanager.com", clientId: "505" },
      { host: "http://cp-maassluis.klikocontainermanager.com", clientId: "505" },
      { host: "https://cp-maassluis.klikocontainermanager.com.example", clientId: "505" },
      { host: "https://cp-other.klikocontainermanager.com", clientId: "1" }
    ]
    for (const portal of forged) {
      assert.isTrue(Option.isNone(Schema.decodeUnknownOption(Registry.Entry)({ ...maassluis, portal })), JSON.stringify(portal))
    }
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length, e.excluded.length]),
      [["Kliko Groep", "Gemeente Oude IJsselstreek", 1, 0], ["Kliko Groep", "Gemeente Maassluis", 1, 0]]
    )
  })

  it("a unit's reason says Kliko cannot tell the unit apart, never that the calendar leaves units out", () => {
    for (const e of Registry.entries) {
      for (const u of e.unlisted) {
        const unitReason = u.unitReason ?? ""
        assert.include(unitReason, "cannot tell from its answer which unit it is", e.id)
        assert.notMatch(unitReason, /does not (list|know)|not on it|leaves? out/, e.id)
        assert.include(unitReason, e.name, e.id)
      }
    }
  })

  it("credits Kliko Groep and the municipality on every answer", () => {
    for (const e of Registry.entries) {
      assert.include(e.attribution, "Kliko Groep")
      assert.include(e.attribution, e.name.replace("Gemeente ", ""))
      assert.include(e.attribution, "not affiliated")
    }
  })

  it("puts a rule only on streams that are a collection at the door", () => {
    for (const e of Registry.entries) {
      for (const code of Record.keys(e.putOut)) {
        const type = KlikoGroepPickupType.fromCode(e.codes, code)
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${e.id}: ${code}`)
      }
    }
  })
})

describe("stream tables", () => {
  it("cover every stream seen in the live calendars (December 2026), case included", () => {
    assert.deepStrictEqual(Record.keys(oudeIJsselstreek.codes), ["rest", "gft+e", "pbd", "papier"])
    assert.deepStrictEqual(Record.keys(maassluis.codes), ["GFT", "PMD", "OPK", "Rest"])
    assert.strictEqual(PickupType.key(Option.getOrThrow(KlikoGroepPickupType.fromCode(oudeIJsselstreek.codes, "pbd"))), "PACKAGES")
    assert.strictEqual(PickupType.key(Option.getOrThrow(KlikoGroepPickupType.fromCode(maassluis.codes, "gft"))), "gft")
  })

  it("leave an unseen stream unverified, never a bin to put out", () => {
    const type = Option.getOrThrow(KlikoGroepPickupType.fromCode(oudeIJsselstreek.codes, "kerstboom"))
    assert.isTrue(PickupType.isUnverified(type))
    assert.isFalse(PickupType.isKerbside(type))
  })
})

describe("put-out rules per type", () => {
  it("quotes Maassluis's own text, from 20.00 the evening before; claims none for Oude IJsselstreek, which publishes none", () => {
    assert.deepStrictEqual(Record.keys(maassluis.putOut), ["GFT", "PMD", "OPK", "Rest"])
    for (const rule of Record.values(maassluis.putOut)) {
      assert.strictEqual(rule.from, "EveningBefore")
      assert.strictEqual(rule.earliest, "20:00")
      assert.include(rule.instruction, "vanaf 20.00 uur")
      assert.include(rule.instruction, "voor 7.00 uur")
    }
    assert.deepStrictEqual(oudeIJsselstreek.putOut, {})
  })

  it("never lets two streams of one type carry different rules (the schedule takes the first stream's)", () => {
    for (const entry of Registry.entries) {
      const byType = Arr.groupBy(Record.toEntries(entry.codes), ([, rule]) => JSON.stringify(rule))
      for (const codes of Record.values(byType)) {
        const rules = Arr.dedupe(Arr.map(codes, ([code]) => JSON.stringify(entry.putOut[code] ?? null)))
        assert.strictEqual(rules.length, 1, `${entry.id}: ${codes.map(([c]) => c).join(", ")}`)
      }
    }
  })
})
