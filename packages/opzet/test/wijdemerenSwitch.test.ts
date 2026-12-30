/**
 * The Wijdemeren switch check's judgement, offline: how PDOK's two document types and GAD place former Wijdemeren
 * homes, and the three outcomes (`wijdemerenSwitch.ts`).
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { gadCode, type Home, MIN_HOMES, NEW, OLD, type Placed, tally, townAt, verdict } from "./wijdemerenSwitch.ts"

const moved: Placed = { address: NEW, postcode: [NEW], gad: NEW }
const homes = (n: number, home: Home = moved): ReadonlyArray<Home> => Arr.makeBy(n, () => home)

describe("verdict", () => {
  it(`moved: ${MIN_HOMES} homes at 0402 in both PDOK document types and at GAD`, () =>
    assert.strictEqual(verdict(tally(homes(MIN_HOMES)), false, 0), "moved"))

  it("not moved: one home still 1696 in the address documents", () =>
    assert.strictEqual(verdict(tally([...homes(MIN_HOMES), { ...moved, address: OLD }]), false, 0), "notMoved"))

  it("not moved: one postcode document still 1696, alone or beside 0402", () => {
    assert.strictEqual(verdict(tally([...homes(MIN_HOMES), { ...moved, postcode: [OLD] }]), false, 0), "notMoved")
    assert.strictEqual(verdict(tally([...homes(MIN_HOMES), { ...moved, postcode: [NEW, OLD] }]), false, 0), "notMoved")
  })

  it("not moved: GAD still gives 1696 for one home, or for one unit at its number", () => {
    assert.strictEqual(verdict(tally([...homes(MIN_HOMES), { ...moved, gad: OLD }]), false, 0), "notMoved")
    assert.strictEqual(verdict(tally([...homes(MIN_HOMES), { ...moved, gad: `${NEW}+${OLD}` }]), false, 0), "notMoved")
  })

  it("not moved while PDOK still has any address document under 1696, every sampled home at 0402 or not", () => {
    assert.strictEqual(verdict(tally(homes(MIN_HOMES)), false, 1), "notMoved")
    assert.strictEqual(verdict(tally([]), true, 10_531), "notMoved")
  })

  it("not moved even from a check that stopped early: 1696 is evidence", () =>
    assert.strictEqual(verdict(tally([{ ...moved, gad: OLD }]), true, 0), "notMoved"))

  it("cannot judge: a check that stopped (a refusal, an outage), however many homes", () =>
    assert.strictEqual(verdict(tally(homes(MIN_HOMES)), true, 0), "cannotJudge"))

  it("cannot judge: too few homes, or nothing ran", () => {
    assert.strictEqual(verdict(tally(homes(MIN_HOMES - 1)), false, 0), "cannotJudge")
    assert.strictEqual(verdict(tally([]), false, 0), "cannotJudge")
    assert.strictEqual(verdict(tally(homes(MIN_HOMES * 2, { miss: "drawEmpty" })), false, 0), "cannotJudge")
  })

  it("cannot judge: a home unknown at GAD, without a GAD code, without a postcode document, or placed elsewhere", () => {
    for (const odd of [{ ...moved, gad: "notFound" }, { ...moved, gad: "none" }, { ...moved, postcode: [] }, { ...moved, address: "0363" }]) {
      assert.strictEqual(verdict(tally([...homes(MIN_HOMES), odd]), false, 0), "cannotJudge")
    }
  })
})

describe("tally", () => {
  it("counts each source's codes per home, and the misses", () =>
    assert.deepStrictEqual(tally([moved, { address: OLD, postcode: [NEW, OLD], gad: "notFound" }, { miss: "drawEmpty" }, { miss: "repeat" }]), {
      drawn: 4,
      homes: 2,
      address: { [NEW]: 1, [OLD]: 1 },
      postcode: { [NEW]: 1, [`${NEW}+${OLD}`]: 1 },
      gad: { [NEW]: 1, notFound: 1 },
      misses: { drawEmpty: 1, repeat: 1 }
    }))
})

describe("helpers", () => {
  it("GAD's gemeenteId as a code", () => {
    assert.strictEqual(gadCode(402), NEW)
    assert.strictEqual(gadCode(1696), OLD)
    assert.strictEqual(gadCode(null), "none")
    assert.strictEqual(gadCode(undefined), "none")
  })

  it("a draw falls in the town its address count covers", () => {
    assert.deepStrictEqual(Arr.map([0, 9, 10, 14, 15, 29], (d) => townAt([10, 5, 15], d)), [0, 0, 1, 1, 2, 2])
  })
})
