/**
 * The national coverage inventory (docs/INVENTORY.md): its Kliko columns are
 * the registries', every municipality is in it exactly once, and its counts
 * agree with the README's.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Coverage as AmsterdamCoverage } from "@kliko/amsterdam"
import { Coverage as Rd4Coverage } from "@kliko/rd4"
import { Coverage as DeAfvalAppCoverage } from "@kliko/deafvalapp"
import { Coverage as AfvalinfolijnCoverage } from "@kliko/afvalinfolijn"
import { Coverage as IradoCoverage } from "@kliko/irado"
import { Coverage as BurgerportaalCoverage } from "@kliko/burgerportaal"
import { Coverage as ReinisCoverage } from "@kliko/reinis"
import { Coverage as ICalendarCoverage } from "@kliko/icalendar"
import { Coverage as OmrinCoverage } from "@kliko/omrin"
import { Coverage as MijnAfvalhulpCoverage } from "@kliko/mijnafvalhulp"
import { Coverage as CirculusCoverage } from "@kliko/circulus"
import { CoverageReport, Inventory, Municipality } from "@kliko/core"
import { Coverage as MawCoverage } from "@kliko/mijnafvalwijzer"
import { Coverage as OpzetCoverage } from "@kliko/opzet"
import { Coverage as RovaCoverage } from "@kliko/rova"
import { Coverage as XimmioCoverage } from "@kliko/ximmio"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

const entries = [...XimmioCoverage.entries, ...OpzetCoverage.entries, ...MawCoverage.entries, ...RovaCoverage.entries, ...CirculusCoverage.entries, ...AmsterdamCoverage.entries, ...Rd4Coverage.entries, ...DeAfvalAppCoverage.entries, ...AfvalinfolijnCoverage.entries, ...IradoCoverage.entries, ...ReinisCoverage.entries, ...BurgerportaalCoverage.entries, ...OmrinCoverage.entries, ...MijnAfvalhulpCoverage.entries, ...ICalendarCoverage.entries]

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
      assert.strictEqual(Inventory.replaceIn(page, entries, file), page)
    }))

  it.effect("lists every one of the 342 municipalities of 2026 exactly once", () =>
    Effect.sync(() => {
      assert.strictEqual(file.rows.length, 342)
      assert.strictEqual(Arr.dedupe(codes).length, 342, "no CBS code twice")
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
      assert.strictEqual(total, 342)
      // The README counts a collector's dated start as served; the inventory calls it future-dated.
      const live = Arr.filter(entries, (e) => e.paused === undefined)
      const servedByEntry = (code: string) => Arr.some(live, (e) => Arr.some(e.served, (m) => m.code === code))
      const served = Arr.filter(all, (r) =>
        r.kliko.status === "admitted" || r.kliko.status === "partial" || (r.kliko.status === "future-dated" && servedByEntry(r.research.code))).length
      assert.strictEqual(served, CoverageReport.municipalityCount(entries))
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
      assert.strictEqual(kliko([{ ...base, served: [], upcoming: [{ municipality: amsterdam, from: "2027-01-01", until: "X" }] }], research("0363")), "future-dated")
      assert.strictEqual(kliko([{ ...base, served: [amsterdam], paused: { since: "2026-12-16", reason: "r" } }], research("0363")), "sdk-not-admitted")
      assert.strictEqual(kliko([{ ...base, served: [], excluded: [{ municipality: zandvoort, reason: "r" }] }], research("0473")), "sdk-not-admitted")
      assert.strictEqual(kliko([], research("0473", { platform: "MijnAfvalwijzer", klikoPlatform: "MijnAfvalwijzer" })), "sdk-not-admitted")
      assert.strictEqual(kliko([], research("0473", { platform: "PDF only" })), "unsupported-platform")
      assert.strictEqual(kliko([], research("0473")), "unknown")
      // A left-out entry beside a served one: served, counted once.
      assert.strictEqual(kliko([{ ...base, served: [], excluded: [{ municipality: zandvoort, reason: "r" }] }, { ...base, name: "D", served: [zandvoort] }], research("0473")), "admitted")
    }))

  it.effect("the generated status of Oisterwijk, Leusden and Rotterdam", () =>
    Effect.sync(() => {
      assert.strictEqual(statusOf("0824"), "future-dated", "BAT from 4 January 2027")
      assert.strictEqual(statusOf("0327"), "future-dated", "announced move to ROVA")
      assert.strictEqual(statusOf("0599"), "partial", "homes with their own bins only")
    }))
})
