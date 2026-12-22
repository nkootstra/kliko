/**
 * The registry and stream rules are consistent: no municipality twice, ids
 * unique (collectors and GSD's municipalities), the coverage list in step,
 * every put-out rule on a stream that is a collection at the door and quoted
 * with no earliest time it does not state, and every stream name seen live
 * has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { AfvalinfolijnPickupType, Coverage, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))

describe("registry", () => {
  it("lists each municipality once, each collector id once, and each GSD municipality once", () => {
    assert.deepStrictEqual(served, ["0893", "0826"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
    const gsd = Arr.map(Registry.entries, (e) => e.municipalityId)
    assert.deepStrictEqual(gsd, [42, 57, 38])
  })

  it("leaves Texel, Gennep and Venray to the platforms that answer for them", () => {
    for (const code of ["0448", "0907", "0984"]) {
      assert.isFalse(Arr.contains(served, code), code)
      assert.isFalse(Arr.some(Registry.entries, (e) => Arr.some(e.excluded, (x) => x.municipality.code === code)), code)
    }
  })

  it("leaves Landsmeer out until its 2027 calendar is published, and says so", () => {
    const landsmeer = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "landsmeer"))
    assert.deepStrictEqual(landsmeer.served, [])
    assert.deepStrictEqual(Arr.map(landsmeer.excluded, (x) => x.municipality.code), ["0415"])
    assert.include(landsmeer.excluded[0]?.reason ?? "", "2027 not yet published")
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length]),
      [["Afvalinfolijn", "Gemeente Bergen (L)", 1], ["Afvalinfolijn", "Gemeente Oosterhout", 1], ["Afvalinfolijn", "Gemeente Landsmeer", 0]]
    )
  })

  it("puts a rule only on streams that are a collection at the door", () => {
    for (const entry of Registry.entries) {
      for (const name of Record.keys(entry.putOut)) {
        const type = AfvalinfolijnPickupType.fromName(entry.streams, name)
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${entry.id}: ${name}`)
      }
    }
  })

  it("records no earliest time: Bergen (L)'s 7.30 is when the collection starts, not when the container may go out", () => {
    for (const entry of Registry.entries) {
      for (const rule of Record.values(entry.putOut)) assert.isUndefined(rule.earliest)
    }
  })
})

describe("stream rules", () => {
  it("cover every stream name seen in the live calendars (December 2026)", () => {
    const seen: Record<string, ReadonlyArray<string>> = {
      bergenlimburg: ["Restafval", "GFT+E afval", "PMD afval", "Oud papier", "KCA"],
      oosterhout: ["Fijn huishoudelijk restafval", "Groente, fruit en tuinafval", "Plastic, Blik en Drankenkartons", "Papier"]
    }
    for (const entry of Registry.entries) {
      for (const name of seen[entry.id] ?? []) assert.isTrue(Record.has(entry.streams, name), `${entry.id}: ${name}`)
    }
  })

  it("maps Oosterhout's Kerstbomen to a kerbside Christmas tree collection", () => {
    const entry = Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === "oosterhout"))
    const type = Option.getOrThrow(AfvalinfolijnPickupType.fromName(entry.streams, "Kerstbomen"))
    assert.strictEqual(PickupType.key(type), "TREE")
    assert.deepStrictEqual(entry.putOut["Kerstbomen"], {
      from: "SameDay",
      instruction: "Leg uw kerstboom op de inzameldag vóór 07.30 uur aan de straat."
    })
    assert.isTrue(PickupType.isKerbside(type))
  })

  it("show Bergen (L)'s KCA as a drop-off day at a stop, never a bin to put out", () => {
    const [bergen] = Registry.entries
    const type = Option.getOrThrow(AfvalinfolijnPickupType.fromName(bergen.streams, "KCA"))
    assert.strictEqual(PickupType.key(type), "MOBILE_DROP_OFF")
    assert.isFalse(PickupType.isKerbside(type))
  })

  it("leave an unseen stream unverified, never a bin to put out", () => {
    for (const entry of Registry.entries) {
      const type = Option.getOrThrow(AfvalinfolijnPickupType.fromName(entry.streams, "Snoeiafval"))
      assert.isTrue(PickupType.isUnverified(type))
      assert.isFalse(PickupType.isKerbside(type))
    }
  })
})
