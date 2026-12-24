/**
 * The national coverage inventory (docs/INVENTORY.md): its Kliko columns are
 * the registries', every municipality is in it exactly once, and its counts
 * agree with the README's.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { CoverageReport, Inventory, Municipality } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { provinceTotals, renderInventory } from "../../../scripts/inventory-provinces.ts"
import { entries } from "../../../scripts/registries.ts"

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8")
const file = Schema.decodeUnknownSync(Inventory.FileFromJson)(read("docs/inventory/municipalities.json"))
const codes = Arr.map(file.rows, (r) => r.code)
const statusOf = (code: string) => {
  const row = Arr.findFirst(Inventory.rows(entries, file), (r) => r.research.code === code)
  return row._tag === "Some" ? row.value.kliko.status : undefined
}

describe("inventory", () => {
  it.effect("the page shows exactly the registries and the data file (run `bun run inventory` after changing either)", () =>
    Effect.sync(() => {
      const page = read("docs/INVENTORY.md")
      assert.include(page, Inventory.START, "the page has a generated section")
      assert.include(page, "### Population by province")
      assert.strictEqual(renderInventory(page, entries, file), page)
    }))

  it.effect("lists every one of the 341 municipalities of 2027 exactly once", () =>
    Effect.sync(() => {
      assert.strictEqual(file.rows.length, 341)
      assert.strictEqual(Arr.dedupe(codes).length, 341, "no CBS code twice")
      assert.strictEqual(Arr.dedupe([...codes, "1696"]).length, 342, "the 2026 list also had Wijdemeren")
    }))

  it.effect("counts the October 2026 population of Wijdemeren once, under Hilversum", () =>
    Effect.sync(() => {
      assert.strictEqual(statusOf("1696"), undefined)
      assert.strictEqual(statusOf("0402"), "admitted")
      const hilversum = file.rows.find((row) => row.code === "0402")
      assert.strictEqual(hilversum?.population, 94_420 + 24_621)
      assert.strictEqual(Arr.reduce(file.rows, 0, (sum, row) => sum + row.population), 18_202_147)
    }))

  it.effect("assigns each municipality and its population to one province across the Wijdemeren merger", () =>
    Effect.sync(() => {
      const today = provinceTotals(Inventory.rows(entries, file))
      assert.lengthOf(today, 12)
      assert.strictEqual(today.reduce((sum, province) => sum + province.municipalities, 0), file.rows.length)
      assert.strictEqual(today.reduce((sum, province) => sum + province.population, 0), 18_202_147)
      const wijdemerenPopulation = file.rows.find((row) => row.code === "1696")?.population ?? 1
      const merged = file.rows.filter((row) => row.code !== "1696").map((row) =>
        row.code === "0402" && file.rows.length === 342 ? { ...row, population: row.population + wijdemerenPopulation } : row)
      const before = [
        ...merged.map((row) => row.code === "0402" ? { ...row, population: row.population - wijdemerenPopulation } : row),
        { code: "1696", name: "Wijdemeren", population: wijdemerenPopulation }
      ]
      const current = provinceTotals(Inventory.rows(entries, { ...file, rows: before }))
      assert.strictEqual(current.reduce((sum, province) => sum + province.municipalities, 0), 342)
      const next = provinceTotals(Inventory.rows(entries, { ...file, rows: merged }))
      assert.strictEqual(next.reduce((sum, province) => sum + province.municipalities, 0), 341)
      assert.deepStrictEqual(next.map(({ name, population }) => [name, population]),
        current.map(({ name, population }) => [name, population]))
    }))

  it.effect("fails province reporting if an unrelated municipality is missing", () =>
    Effect.sync(() => {
      const incomplete = { ...file, rows: file.rows.filter((row) => row.code !== "0402") }
      assert.throws(() => provinceTotals(Inventory.rows(entries, incomplete)), "0402")
    }))

  it.effect("every municipality a registry names is in the list", () =>
    Effect.sync(() => {
      const named = Arr.flatMap(entries, (e) => [
        ...e.served,
        ...Arr.map(e.excluded, (x) => x.municipality),
        ...Arr.map(e.upcoming ?? [], (u) => u.municipality)
      ])
      assert.deepStrictEqual(Arr.filter(Arr.dedupe(Arr.map(named, (m) => m.code)), (c) => !Arr.contains(codes, c)), [])
    }))

  it.effect("counts each municipality once, and the served ones are the README's count", () =>
    Effect.sync(() => {
      const all = Inventory.rows(entries, file)
      const total = Arr.reduce(Inventory.counts(all), 0, (sum, [, n]) => sum + n)
      assert.strictEqual(total, 341)
      // The README counts a collector's dated start as served; the inventory calls it future-dated.
      const served = Arr.filter(all, (r) =>
        r.kliko.status === "admitted" || r.kliko.status === "partial" || r.kliko.status === "future-dated").length
      assert.strictEqual(served, CoverageReport.municipalityCount(entries))
      // And the number the README states, so a README rendered from other entries cannot pass.
      const stated = /Kliko answers for (\d+) municipalities/.exec(read("README.md"))
      assert.isNotNull(stated, "the README states how many municipalities Kliko answers for")
      assert.strictEqual(served, Number(stated?.[1]))
    }))

  it.effect("a research row names only a platform Kliko reads as Kliko's", () =>
    Effect.sync(() => {
      const platforms = Arr.dedupe(Arr.map(entries, (e) => e.platform))
      const unknown = Arr.filter(file.rows, (r) => r.klikoPlatform !== undefined && !Arr.contains(platforms, r.klikoPlatform))
      assert.deepStrictEqual(Arr.map(unknown, (r) => r.code), [])
    }))

  it.effect("a calendar page in the data is a public page, never one with a postcode in it", () =>
    Effect.sync(() => {
      const withPostcode = Arr.filter(file.rows, (r) => /\b[1-9]\d{3}\s?[A-Z]{2}\b/.test(`${r.calendar ?? ""} ${r.source ?? ""}`))
      assert.deepStrictEqual(Arr.map(withPostcode, (r) => r.code), [])
    }))

  it.effect("status follows the registries: served, dated start, left out, research only", () =>
    Effect.sync(() => {
      const amsterdam = Municipality.make("0363", "Amsterdam")
      const zandvoort = Municipality.make("0473", "Zandvoort")
      const base = { platform: "P", name: "C", website: "https://c.example", verifiedAt: "2026-12-12", excluded: [] }
      const research = (code: string, extra: Partial<Inventory.Research> = {}): Inventory.Research => ({ code, name: code, population: 1, ...extra })
      const kliko = (es: ReadonlyArray<CoverageReport.Entry>, r: Inventory.Research) => Inventory.klikoOf(es, r).status
      assert.strictEqual(kliko([{ ...base, served: [amsterdam] }], research("0363")), "admitted")
      assert.strictEqual(kliko([{ ...base, served: [amsterdam], unlisted: [{ municipality: amsterdam, listed: "some" }] }], research("0363")), "partial")
      assert.strictEqual(kliko([{ ...base, served: [amsterdam], starts: [{ municipality: amsterdam, firstDay: "2027-01-04" }] }], research("0363")), "future-dated")
      assert.strictEqual(kliko([{ ...base, served: [], upcoming: [{ municipality: amsterdam, from: "2027-01-01", until: "X" }] }], research("0363")), "upcoming-unverified")
      assert.strictEqual(kliko([{ ...base, served: [amsterdam], paused: { since: "2026-12-16", reason: "r" } }], research("0363")), "sdk-not-admitted")
      assert.strictEqual(kliko([{ ...base, served: [], excluded: [{ municipality: zandvoort, reason: "r" }] }], research("0473")), "sdk-not-admitted")
      assert.strictEqual(kliko([], research("0473", { platform: "MijnAfvalwijzer", klikoPlatform: "MijnAfvalwijzer" })), "sdk-not-admitted")
      assert.strictEqual(kliko([], research("0473", { platform: "PDF only" })), "unsupported-platform")
      assert.strictEqual(kliko([], research("0473")), "unknown")
      // A left-out entry beside a served one: served, counted once.
      assert.strictEqual(kliko([{ ...base, served: [], excluded: [{ municipality: zandvoort, reason: "r" }] }, { ...base, name: "D", served: [zandvoort] }], research("0473")), "admitted")
    }))

  it.effect("counts municipal populations once across a handover and separates registered starts from announced moves", () =>
    Effect.sync(() => {
      const current = Municipality.make("0363", "Amsterdam")
      const future = Municipality.make("0473", "Zandvoort")
      const announced = Municipality.make("0599", "Rotterdam")
      const unsupported = Municipality.make("0344", "Utrecht")
      const base = { name: "Collector", website: "https://c.example", verifiedAt: "2026-12-12", excluded: [] }
      const research = [current, future, announced, unsupported].map(({ code, name }, index) => ({ code, name, population: index + 1 }))
      const registries = [
        { ...base, platform: "Old", served: [current], unlisted: [{ municipality: current, listed: "some" }],
          handovers: [{ municipality: current, lastDay: "2026-12-31", to: "Collector" }] },
        { ...base, platform: "New", served: [current, future], starts: [current, future].map((municipality) => ({ municipality, firstDay: "2027-01-01" })),
          upcoming: [{ municipality: announced, from: "2027-01-01", until: "Collector" }] }
      ]
      const page = Inventory.markdown(registries, { municipalities: "CBS", population: "CBS", rows: research })
      assert.include(page, "| future-dated | 1 | 2 |")
      assert.include(page, "| upcoming-unverified | 1 | 3 |")
      assert.include(page, "| Without registered coverage or an announced move | 1 | 4 |")
      assert.include(page, "| Old | partial | 1 | 1 |")
      assert.include(page, "| New | future-dated | 1 | 2 |")
      assert.include(page, "| New | upcoming-unverified | 1 | 3 |")
      assert.include(page, "| New | 1 | 3 | Rotterdam (upcoming-unverified) |")
      assert.notInclude(page, "| New | partial |")
    }))

  it.effect("the generated status of Oisterwijk, Leusden and Rotterdam", () =>
    Effect.sync(() => {
      assert.strictEqual(statusOf("0824"), "future-dated", "BAT from 4 January 2027")
      assert.strictEqual(statusOf("0327"), "upcoming-unverified", "announced move to ROVA")
      assert.strictEqual(statusOf("0599"), "partial", "homes with their own bins only")
    }))
})
