/**
 * An entry's `endsBeforeTree` rule through the real SDK over the in-memory BurgerPortaal: a regular bin whose last
 * listed day comes before the home's last tree day comes back as a collection without further days (`no_further_days`)
 * beside its days. A bin left out altogether gets nothing. An entry or municipality that declares nothing answers as before.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Municipality, PickupType, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { Burgerportaal, Registry, toCollector } from "../src/index.ts"
import { testEntry } from "./helpers.ts"

const UTRECHT = Municipality.make("0344", "Utrecht")
const ELSEWHERE = Municipality.make("9002", "Anderdorp")
const ORGANISATION = "452048812597339479"
const CODES = { GFT: "GREEN", PK: "PAPER", RST: "GREY", RSTPMD: "GREY_PACKAGES", KERST: "TREE", KGA: "MOBILE_DROP_OFF" } as const

const unit = (houseNumber: number, pickups: ReadonlyArray<readonly [string, string]>) => ({
  postCode: "0000ZZ",
  houseNumber,
  addition: "",
  municipalityId: UTRECHT.code,
  pickups: Arr.map(pickups, ([date, fraction]) => ({ date, fraction }))
})

/**
 * 1 GFT, paper and the tree, all bins after the tree; 2 GFT after the tree, no paper; 3 residual waste and paper ending
 * before the tree; 4 the tree only; 5 a drop-off and the tree; 6 a combined residual-and-PMD bin, no paper; 7 bins and
 * no tree day.
 */
const homes = {
  [ORGANISATION]: [
    unit(1, [["2026-12-29", "GFT"], ["2027-01-13", "KERST"], ["2027-02-02", "PK"], ["2027-02-09", "GFT"]]),
    unit(2, [["2026-12-29", "GFT"], ["2027-01-13", "KERST"], ["2027-02-09", "GFT"]]),
    unit(3, [["2026-12-28", "RST"], ["2026-12-30", "PK"], ["2027-01-15", "KERST"]]),
    unit(4, [["2027-01-13", "KERST"]]),
    unit(5, [["2027-01-09", "KGA"], ["2027-01-13", "KERST"]]),
    unit(6, [["2027-01-04", "RSTPMD"], ["2027-01-13", "KERST"], ["2027-02-01", "RSTPMD"]]),
    unit(7, [["2026-12-28", "RST"], ["2026-12-29", "GFT"]])
  ]
}

const entry = (endsBeforeTree?: Registry.Entry["endsBeforeTree"]) =>
  testEntry({ codes: CODES, ...(endsBeforeTree === undefined ? {} : { endsBeforeTree }) })

/** Each home's undated schedules as `TYPE:reason`, and its dated types. */
const read = (e: Registry.Entry, houseNumber: number) =>
  Effect.gen(function*() {
    const collector = toCollector(e, yield* Burgerportaal)
    const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber }))
    const [address] = yield* collector.findAddresses(query)
    const schedules = yield* collector.schedules({
      addressId: address!.id,
      from: PlainDate.PlainDate.make("2026-10-26"),
      to: PlainDate.PlainDate.make("2027-12-28"),
      municipality: UTRECHT
    })
    return {
      undated: Arr.flatMap(schedules, (s) => s.unresolved === undefined ? [] : [`${PickupType.key(s.type)}:${s.unresolved}`]),
      dated: Arr.flatMap(schedules, (s) => s.unresolved === undefined ? [PickupType.key(s.type)] : [])
    }
  })

const DECLARED = [{ municipality: UTRECHT }]

describe("endsBeforeTree", () => {
  it.effect("a bin whose last listed day comes before the tree day, its days kept; none without a tree day", () =>
    Effect.gen(function*() {
      const ended = yield* read(entry(DECLARED), 3)
      assert.deepStrictEqual(ended.undated, ["GREY:no_further_days", "PAPER:no_further_days"])
      assert.deepStrictEqual(ended.dated, ["GREY", "PAPER", "TREE"])
      // No tree day to run on to; bins after the tree day; a combined bin after it.
      for (const houseNumber of [7, 1, 6]) assert.deepStrictEqual((yield* read(entry(DECLARED), houseNumber)).undated, [], `${houseNumber}`)
    }).pipe(Effect.provide(Burgerportaal.layerTest(homes))))

  it.effect("a bin the listing leaves out gets nothing, and so does a home with no bin at all", () =>
    Effect.gen(function*() {
      // 2 has GFT and no paper: Kliko can't tell a stopped paper round from no paper bin, so it says nothing.
      for (const houseNumber of [2, 4, 5]) assert.deepStrictEqual((yield* read(entry(DECLARED), houseNumber)).undated, [], `${houseNumber}`)
    }).pipe(Effect.provide(Burgerportaal.layerTest(homes))))

  it.effect("an entry that declares nothing, or only for another municipality, answers exactly as before", () =>
    Effect.gen(function*() {
      for (const houseNumber of [1, 2, 3, 4, 5, 6, 7]) {
        const before = yield* read(entry(), houseNumber)
        assert.deepStrictEqual(before.undated, [], `${houseNumber}`)
        assert.deepStrictEqual(yield* read(entry([{ municipality: ELSEWHERE }]), houseNumber), before)
      }
    }).pipe(Effect.provide(Burgerportaal.layerTest(homes))))

  it.effect("no registry entry declares it, and declaring it changes the declaring entry's cache version only", () =>
    Effect.gen(function*() {
      const api = yield* Burgerportaal
      assert.isTrue(Arr.every(Registry.entries, (e) => e.endsBeforeTree === undefined))
      // Stored answers depend on it, so it is part of the version; an entry without it encodes as before.
      assert.notStrictEqual(toCollector(entry(DECLARED), api).cacheVersion, toCollector(entry(), api).cacheVersion)
      assert.notInclude(toCollector(entry(), api).cacheVersion, "endsBeforeTree")
    }).pipe(Effect.provide(Burgerportaal.layerTest(homes))))
})
