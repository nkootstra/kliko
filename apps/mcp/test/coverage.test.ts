/**
 * Coverage across platforms: the README's list is the registries, the counts
 * cannot be inflated, and the production calendar refuses a municipality or
 * collector id claimed twice.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Amsterdam } from "@kliko/amsterdam"
import { Rd4 } from "@kliko/rd4"
import { DeAfvalApp } from "@kliko/deafvalapp"
import { Afvalinfolijn } from "@kliko/afvalinfolijn"
import { Irado } from "@kliko/irado"
import { Burgerportaal } from "@kliko/burgerportaal"
import { Reinis } from "@kliko/reinis"
import { ICalendar } from "@kliko/icalendar"
import { Omrin } from "@kliko/omrin"
import { MijnAfvalhulp } from "@kliko/mijnafvalhulp"
import { Montferland } from "@kliko/montferland"
import { Straatbeeld } from "@kliko/straatbeeld"
import { KlikoGroep } from "@kliko/klikogroep"
import { Circulus } from "@kliko/circulus"
import { Calendar, CoverageReport, Inventory, Municipality, PlainDate, ResponseCache, Testing } from "@kliko/core"
import { MijnAfvalwijzer } from "@kliko/mijnafvalwijzer"
import { Opzet } from "@kliko/opzet"
import { Registry as RovaRegistry, Rova } from "@kliko/rova"
import { Ximmio } from "@kliko/ximmio"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { provincesOf } from "../../../scripts/inventory-provinces.ts"
import { entries } from "../../../scripts/registries.ts"
import * as Collectors from "../src/Collectors.ts"


const inventory = Schema.decodeUnknownSync(Inventory.FileFromJson)(readFileSync(new URL("../../../docs/inventory/municipalities.json", import.meta.url), "utf8"))
const provinces = provincesOf(inventory)

const production = Calendar.layer(Collectors.all).pipe(
  Layer.provide(Layer.mergeAll(Ximmio.layerTest(), Opzet.layerTest(), MijnAfvalwijzer.layerTest(), Rova.layerTest(), Circulus.layerTest(), Amsterdam.layerTest(), Rd4.layerTest(), DeAfvalApp.layerTest(), Afvalinfolijn.layerTest(), Irado.layerTest(), Reinis.layerTest(), Burgerportaal.layerTest(), Omrin.layerTest(), MijnAfvalhulp.layerTest(), ICalendar.layerTest(), Montferland.layerTest(), Straatbeeld.layerTest(), KlikoGroep.layerTest())),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(Testing.layerLocator())
)

describe("coverage", () => {
  it.effect("the README lists exactly the registries (run `bun run coverage` after changing one)", () =>
    Effect.sync(() => {
      const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8")
      assert.include(readme, CoverageReport.START, "the README has a coverage section")
      assert.strictEqual(CoverageReport.replaceIn(readme, entries, provinces), readme)
    }))

  it.effect("the README lists every Dutch municipality under one province, covered or not, adding up to the stated count", () =>
    Effect.sync(() => {
      const section = CoverageReport.markdown(entries, provinces)
      const overview = Array.from(section.matchAll(/^\| \[(.+)\]\(#(.+)\) \| (\d+) \| (\d+) \|$/gm))
      assert.strictEqual(Arr.reduce(overview, 0, (sum, m) => sum + Number(m[3])), CoverageReport.municipalityCount(entries))
      assert.strictEqual(Arr.reduce(overview, 0, (sum, m) => sum + Number(m[4])), inventory.rows.length)
      const codes = Arr.flatMap(provinces, (p) => Arr.map(p.municipalities, (m) => m.code))
      assert.strictEqual(Arr.dedupe(codes).length, codes.length)
      const headings = Array.from(section.matchAll(/^### (.+)$/gm), (m) => (m[1] ?? "").toLowerCase())
      for (const [, , anchor] of overview) assert.include(headings, anchor)
    }))

  it.effect("says per municipality whether Kliko covers it: yes, some addresses, from a day, planned, no with the reason, paused, no", () =>
    Effect.sync(() => {
      const m = (code: string) => Municipality.make(code, `Testdorp ${code}`)
      const report: ReadonlyArray<CoverageReport.Entry> = [{
        platform: "A", name: "Now", website: "https://a.example", verifiedAt: "2026-12-12",
        served: [m("9991"), m("9992"), m("9993")],
        unlisted: [{ municipality: m("9992"), listed: "homes with their own bins only" }],
        starts: [{ municipality: m("9993"), firstDay: "2027-01-01" }],
        upcoming: [{ municipality: m("9994"), from: "2027-02-01", until: "Vorige" }],
        excluded: [{ municipality: m("9995"), reason: "no calendar" }]
      }, {
        platform: "P", name: "Off", website: "https://p.example", verifiedAt: "2026-12-12", served: [m("9997")], excluded: [],
        paused: { since: "2026-12-16", reason: "the owner's pause" }
      }]
      const province = (name: string, all: ReadonlyArray<string>) => ({ name, municipalities: Arr.map(all, (code) => ({ code, name: `Testdorp ${code}`, population: 1, ...(code === "9998" ? { calendar: "https://dorp.example/afval" } : {}) })) })
      const markdown = CoverageReport.markdown(report, [province("Zuid", ["9998", "9997", "9996", "9995", "9994"]), province("Noord", ["9993", "9992", "9991"])])
      const at = Arr.map([
        "| [Noord](#noord) | 3 | 3 |\n| [Zuid](#zuid) | 0 | 5 |",
        "### Noord",
        "| Testdorp 9991 | Yes | [Now](https://a.example) | A |",
        "| Testdorp 9992 | Some addresses | [Now](https://a.example) (homes with their own bins only) | A |",
        "| Testdorp 9993 | From 2027-01-01 | [Now](https://a.example) (from 2027-01-01) | A |",
        "### Zuid",
        "| Testdorp 9994 | Not yet ([planned](#announced-moves)) | [Now](https://a.example) (from 2027-02-01, not verified yet) | A |",
        "| Testdorp 9995 | No ([why](#left-out-and-why)) | [Now](https://a.example) | A |",
        "| Testdorp 9996 | No ([details](docs/INVENTORY.md)) | | |",
        "| Testdorp 9997 | No ([paused](#left-out-and-why)) | [Off](https://p.example) | P |",
        "| Testdorp 9998 | No ([details](docs/INVENTORY.md)) | [official calendar page](https://dorp.example/afval) | |"
      ], (line) => {
        assert.include(markdown, line)
        return markdown.indexOf(line)
      })
      assert.deepStrictEqual(at, Arr.sort(at, Order.Number), "in this order")
    }))

  it.effect("the counts in the README's and INSTALL.md's text are the registries' (run `bun run coverage` after changing one)", () =>
    Effect.sync(() => {
      // Each count the texts give, so replacing a marker with a typed number fails too.
      const given = {
        "README.md": ["BurgerPortaal", "Circulus", "DeAfvalApp", "Omrin", "ROVA", "municipalities", "platforms", "platforms"],
        "INSTALL.md": ["municipalities"]
      }
      for (const [file, keys] of Object.entries(given)) {
        const text = readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8")
        assert.deepStrictEqual(Array.from(text.matchAll(/<!-- count:([^>]+?) -->/g), (m) => m[1] ?? "").sort(), keys, file)
        assert.strictEqual(CoverageReport.fillCounts(text, entries), text, file)
        assert.notInclude(text, "-->unknown<!-- /count -->", `${file}: every count names something the registries have`)
        // A count typed by hand drifts unseen: outside the generated section it stands between its markers.
        const typed = CoverageReport.replaceIn(text, []).replace(/<!-- count:[^>]+ -->[^<]*<!-- \/count -->/g, "")
        assert.notMatch(typed, /\b[23]\d\d\+? (?:Dutch )?municipalities\b/, file)
      }
    }))

  it.effect("writes each marked count from the registries, and shows a key that names nothing", () =>
    Effect.sync(() => {
      const base = { website: "https://a.example", verifiedAt: "2026-12-12", excluded: [] }
      const m = (code: string) => Municipality.make(code, `Testdorp ${code}`)
      const report: ReadonlyArray<CoverageReport.Entry> = [
        { ...base, platform: "A", name: "One", served: [m("9991"), m("9992")] },
        { ...base, platform: "A", name: "Two", served: [m("9993")] },
        { ...base, platform: "B C", name: "Three", served: [m("9993"), m("9994")] },
        { ...base, platform: "P", name: "Paused", served: [m("9995")], paused: { since: "2026-12-16", reason: "owner's pause" } },
        { ...base, platform: "N", name: "None", served: [] }
      ]
      const marked = (key: string, value: string) => `<!-- count:${key} -->${value}<!-- /count -->`
      const keys = ["municipalities", "platforms", "A", "B C", "P", "Nobody"]
      assert.strictEqual(
        CoverageReport.fillCounts(Arr.join(Arr.map(keys, (key) => marked(key, "0")), " and "), report),
        Arr.join(Arr.zipWith(keys, ["4", "2", "3", "2", "0", "unknown"], marked), " and ")
      )
      assert.include(CoverageReport.repositoryDescription(report), "for 4 Dutch municipalities across 2 collection platforms")
    }))

  it.effect("the repository's description fits GitHub's 350 characters", () =>
    Effect.sync(() => assert.isAtMost(CoverageReport.repositoryDescription(entries).length, 350)))

  it.effect("the production calendar builds over every platform: no municipality or id is claimed twice", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(Effect.service(Calendar.Calendar).pipe(Effect.provide(production)))
      assert.isTrue(Exit.isSuccess(exit), Exit.isFailure(exit) ? String(exit.cause) : "")
    }))

  it.effect("the registries the README reports and the collectors the Worker runs cover the same municipalities", () =>
    Effect.gen(function*() {
      const calendar = yield* Effect.service(Calendar.Calendar).pipe(Effect.provide(production))
      /** Served municipalities and those served from a known day, as sorted distinct codes. */
      const codes = (coverages: ReadonlyArray<{
        readonly served: ReadonlyArray<Municipality.Municipality>
        readonly starts?: ReadonlyArray<{ readonly municipality: Municipality.Municipality }> | undefined
      }>) =>
        Arr.sort(
          Arr.dedupe(Arr.flatMap(coverages, (c) => [...Arr.map(c.served, (m) => m.code), ...Arr.map(c.starts ?? [], (s) => s.municipality.code)])),
          Order.String
        )
      // A platform paused in code yields no collector; its entries carry the pause.
      const live = Arr.filter(entries, (entry) => entry.paused === undefined)
      const run = codes(Arr.map(calendar.collectors, (c) => c.coverage))
      const reported = codes(live)
      assert.deepStrictEqual(Arr.difference(run, reported), [], "run by the Worker, missing from scripts/registries.ts")
      assert.deepStrictEqual(Arr.difference(reported, run), [], "in scripts/registries.ts, not run by the Worker")
      assert.strictEqual(calendar.collectors.length, live.length, "one registry entry per collector")
    }))

  it.effect("a collector that serves a municipality moving to ROVA hands it over the day before the move", () =>
    Effect.gen(function*() {
      const calendar = yield* Effect.service(Calendar.Calendar).pipe(Effect.provide(production))
      Arr.forEach(RovaRegistry.registry.upcoming, (move) => {
        const current = Arr.findFirst(calendar.collectors, (c) => Arr.some(c.coverage.served, (m) => m.code === move.municipality.code))
        if (current._tag === "None") return
        const handover = Arr.findFirst(current.value.coverage.handovers ?? [], (h) => h.municipality.code === move.municipality.code)
        assert.isTrue(handover._tag === "Some", `${current.value.id} serves ${move.municipality.name} but declares no handover`)
        if (handover._tag === "Some") {
          assert.strictEqual(handover.value.lastDay, PlainDate.addDays(move.from, -1), `${move.municipality.name}'s last day`)
          assert.strictEqual(handover.value.to, "ROVA")
        }
      })
    }))

  it.effect("counts a municipality once, even when two collectors list it", () =>
    Effect.sync(() => {
      const twice: CoverageReport.Entry = { ...entries[0]!, name: "Copy", served: entries[0]!.served }
      assert.strictEqual(CoverageReport.municipalityCount([...entries, twice]), CoverageReport.municipalityCount(entries))
    }))

  it.effect("lists a paused platform's municipalities apart, as paused (not served), never counted as served", () =>
    Effect.sync(() => {
      const zandvoort = Municipality.make("0473", "Zandvoort")
      const serves = { platform: "B", name: "Serves", website: "https://b.example", verifiedAt: "2026-12-12", served: [Municipality.make("0363", "Amsterdam")], excluded: [] }
      const paused: CoverageReport.Entry = {
        platform: "P",
        name: "Paused",
        website: "https://p.example",
        verifiedAt: "2026-12-16",
        served: [zandvoort],
        excluded: [],
        paused: { since: "2026-12-16", reason: "the owner's pause" }
      }
      const markdown = CoverageReport.markdown([serves, paused])
      assert.strictEqual(CoverageReport.municipalityCount([serves, paused]), 1)
      assert.include(markdown, "Kliko answers for 1 municipalities through 1 collectors on 1 platforms (B: 1), last verified on 2026-12-12.")
      assert.include(markdown, "Paused (not served)")
      assert.include(markdown, "| Zandvoort | [Paused](https://p.example) | P | paused since 2026-12-16: the owner's pause |")
      assert.notInclude(markdown, "| Zandvoort | [Paused](https://p.example) | P |\n")
      // The same platform unpaused counts and lists it as served.
      const unpaused = CoverageReport.markdown([serves, { ...paused, paused: undefined }])
      assert.include(unpaused, "| Zandvoort | [Paused](https://p.example) | P |")
      assert.notInclude(unpaused, "Paused (not served)")
    }))

  it.effect("lists a municipality one collector leaves out but another serves only as served", () =>
    Effect.sync(() => {
      const zandvoort = Municipality.make("0473", "Zandvoort")
      const markdown = CoverageReport.markdown([
        { platform: "A", name: "Left", website: "https://a.example", verifiedAt: "2026-12-12", served: [], excluded: [{ municipality: zandvoort, reason: "no calendar" }] },
        { platform: "B", name: "Serves", website: "https://b.example", verifiedAt: "2026-12-12", served: [zandvoort], excluded: [] }
      ])
      assert.include(markdown, "| Zandvoort | [Serves](https://b.example) | B |")
      assert.notInclude(markdown, "no calendar")
    }))

  it.effect("shows a dated switch as both collectors with their days, old first, counted once", () =>
    Effect.sync(() => {
      const testdorp = Municipality.make("9995", "Testdorp")
      const switching: ReadonlyArray<CoverageReport.Entry> = [
        {
          platform: "B", name: "Aanvang", website: "https://b.example", verifiedAt: "2026-12-12", served: [testdorp], excluded: [],
          starts: [{ municipality: testdorp, firstDay: "2027-01-01" }]
        },
        {
          platform: "A", name: "Zuid", website: "https://a.example", verifiedAt: "2026-12-12", served: [testdorp], excluded: [],
          handovers: [{ municipality: testdorp, lastDay: "2026-12-31", to: "Aanvang" }]
        }
      ]
      const markdown = CoverageReport.markdown(switching)
      const old = "| Testdorp | [Zuid](https://a.example) (until 2026-12-31, then Aanvang) | A |"
      const next = "| Testdorp | [Aanvang](https://b.example) (from 2027-01-01) | B |"
      assert.include(markdown, `${old}\n${next}`)
      assert.strictEqual(CoverageReport.municipalityCount(switching), 1)
      const fromNone = CoverageReport.markdown([{
        ...switching[0]!,
        starts: [{ municipality: testdorp, firstDay: "2027-01-01", previous: { collector: "Vorige", website: "https://vorige.example" } }]
      }])
      assert.include(fromNone, "| Testdorp | [Aanvang](https://b.example) (from 2027-01-01; Vorige until then) | B |")
    }))

  it.effect("lists an upcoming municipality as coming, never as served or counted", () =>
    Effect.sync(() => {
      const testdorp = Municipality.make("9995", "Testdorp")
      const entry: CoverageReport.Entry = {
        platform: "A", name: "Next", website: "https://a.example", verifiedAt: "2026-12-12", served: [], excluded: [],
        upcoming: [{ municipality: testdorp, from: "2027-07-01", until: "Old collector" }]
      }
      const markdown = CoverageReport.markdown([entry])
      assert.include(markdown, "| Testdorp | 2027-07-01 | [Next](https://a.example) | Old collector |")
      assert.strictEqual(CoverageReport.municipalityCount([entry]), 0)
      assert.strictEqual(CoverageReport.servedRows([entry]).length, 0)
      assert.notInclude(CoverageReport.markdown([{ ...entry, upcoming: [] }]), "Coming")
    }))

  it.effect("breaks the registries down by what Kliko does today, each municipality once, the served ones adding up to the stated count", () =>
    Effect.sync(() => {
      const b = CoverageReport.breakdown(entries)
      assert.strictEqual(b.served + b.partial + b.fromDate, CoverageReport.municipalityCount(entries))
      const named = Arr.dedupe(Arr.flatMap(entries, (e) => [
        ...Arr.map(e.served, (m) => m.code),
        ...Arr.map(e.excluded, (x) => x.municipality.code),
        ...Arr.map(e.upcoming ?? [], (u) => u.municipality.code)
      ]))
      assert.strictEqual(b.served + b.partial + b.fromDate + b.announced + b.paused + b.leftOut, named.length)
    }))

  it.effect("puts each kind of municipality in its own row: every address, some addresses, a dated start, an announced move, paused, left out", () =>
    Effect.sync(() => {
      const m = (code: string) => Municipality.make(code, `Testdorp ${code}`)
      const base = { website: "https://a.example", verifiedAt: "2026-12-12", excluded: [] }
      const report: ReadonlyArray<CoverageReport.Entry> = [
        {
          ...base,
          platform: "A",
          name: "Now",
          served: [m("9991"), m("9992"), m("9993")],
          unlisted: [{ municipality: m("9992"), listed: "homes with their own bins only" }],
          starts: [{ municipality: m("9993"), firstDay: "2027-01-01" }],
          upcoming: [{ municipality: m("9994"), from: "2027-03-01", until: "Elders" }],
          excluded: [{ municipality: m("9996"), reason: "next year's calendar not published" }, { municipality: m("9991"), reason: "listed and served" }]
        },
        { ...base, platform: "P", name: "Paused", served: [m("9995")], paused: { since: "2026-12-16", reason: "owner's pause" } }
      ]
      assert.deepStrictEqual(CoverageReport.breakdown(report), { served: 1, partial: 1, fromDate: 1, announced: 1, paused: 1, leftOut: 1 })
      const markdown = CoverageReport.markdown(report)
      assert.include(markdown, "| Answers today, for every address | 1 |")
      assert.include(markdown, "| Answers from a recorded first day, when a new collector starts (before it: no data) | 1 |")
    }))
})
