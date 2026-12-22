/**
 * The registry and code tables are consistent: no municipality twice, ids
 * unique, the coverage list in step, every put-out rule on a code that is a
 * kerbside collection, and every code seen live has a rule.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import { Coverage, DeAfvalAppPickupType, Registry } from "../src/index.ts"

const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => m.code))
const entry = (id: string) => Option.getOrThrow(Arr.findFirst(Registry.entries, (e) => e.id === id))

describe("registry", () => {
  it("uses Maashorst's kitchen caddy and excludes the repair café and compost giveaway", () => {
    const { codes } = entry("maashorst")
    const type = Option.getOrThrow(DeAfvalAppPickupType.fromCode(codes, "SNOEIAFVAL"))
    assert.strictEqual(PickupType.key(type), "Keukenemmer")
    assert.isTrue(PickupType.isKerbside(type))
    for (const code of ["REPAIR", "COMPOST"]) {
      assert.isTrue(Option.isNone(DeAfvalAppPickupType.fromCode(codes, code)))
    }
  })

  it("lists each municipality once, and each collector id once", () => {
    assert.deepStrictEqual(served, ["0794", "1982", "0755", "1991"])
    const ids = Arr.map(Registry.entries, (e) => e.id)
    assert.deepStrictEqual(ids, Arr.dedupe(ids))
  })

  it("never serves a municipality it also excludes", () => {
    const excluded = Arr.flatMap(Registry.entries, (e) => Arr.map(e.excluded, (x) => x.municipality.code))
    assert.deepStrictEqual(Arr.intersection(served, excluded), [])
  })

  it("is the coverage list, entry for entry", () => {
    assert.deepStrictEqual(
      Arr.map(Coverage.entries, (e) => [e.platform, e.name, e.served.length, e.excluded.length]),
      [
        ["DeAfvalApp", "Blink", 1, 0],
        ["DeAfvalApp", "Gemeente Land van Cuijk", 1, 0],
        ["DeAfvalApp", "Gemeente Boekel", 1, 0],
        ["DeAfvalApp", "Gemeente Maashorst", 1, 0]
      ]
    )
  })

  it("puts a rule only on codes that are a collection at the door", () => {
    for (const e of Registry.entries) {
      for (const code of Record.keys(e.putOut)) {
        const type = DeAfvalAppPickupType.fromCode(e.codes, code)
        assert.isTrue(Option.match(type, { onNone: () => false, onSome: PickupType.isKerbside }), `${e.id}: ${code}`)
      }
    }
  })
})

describe("code tables", () => {
  it("cover every code seen in the live calendars (December 2026)", () => {
    for (const code of ["REST", "GFT", "PMD", "PAPIER", "KERSTBOOM"]) assert.isTrue(Record.has(entry("helmond").codes, code), code)
    for (const id of ["landvancuijk", "boekel"]) {
      for (const code of ["ZAK_BLAUW", "GFT", "PBP", "PAPIER", "KERSTBOOM"]) assert.isTrue(Record.has(entry(id).codes, code), `${id} ${code}`)
    }
  })

  it("read Land van Cuijk's blue bag as residual waste and PBP as packaging", () => {
    const codes = entry("landvancuijk").codes
    assert.strictEqual(PickupType.key(Option.getOrThrow(DeAfvalAppPickupType.fromCode(codes, "ZAK_BLAUW"))), "GREY")
    assert.strictEqual(PickupType.key(Option.getOrThrow(DeAfvalAppPickupType.fromCode(codes, "PBP"))), "PACKAGES")
  })

  it("leave an unseen code unverified, never a bin to put out", () => {
    const type = Option.getOrThrow(DeAfvalAppPickupType.fromCode(entry("helmond").codes, "SNOEIAFVAL"))
    assert.isTrue(PickupType.isUnverified(type))
    assert.isFalse(PickupType.isKerbside(type))
  })
})

describe("put-out times", () => {
  it("records an earliest time only where the collector's own text states it", () => {
    const timed = Arr.flatMap(Registry.entries, (entry) =>
      Arr.filter(Record.values(entry.putOut), (rule) => rule.earliest !== undefined))
    assert.isAbove(timed.length, 0)
    for (const rule of timed) {
      assert.include(rule.instruction, (rule.earliest ?? "").replace(":", "."))
    }
  })
})

describe("put-out rules per type", () => {
  it("never lets two codes of one type carry different rules (the schedule takes the first code's)", () => {
    for (const entry of Registry.entries) {
      const byType = Arr.groupBy(Record.toEntries(entry.codes), ([, rule]) => JSON.stringify(rule))
      for (const codes of Record.values(byType)) {
        const rules = Arr.dedupe(Arr.map(codes, ([code]) => JSON.stringify(entry.putOut[code] ?? null)))
        assert.strictEqual(rules.length, 1, `${entry.id}: ${codes.map(([c]) => c).join(", ")}`)
      }
    }
  })
})
