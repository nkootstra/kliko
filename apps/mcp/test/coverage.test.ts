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
import { Calendar, CoverageReport, Municipality, PlainDate, ResponseCache, Testing } from "@kliko/core"
import { MijnAfvalwijzer } from "@kliko/mijnafvalwijzer"
import { Opzet } from "@kliko/opzet"
import { Registry as RovaRegistry, Rova } from "@kliko/rova"
import { Ximmio } from "@kliko/ximmio"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import { entries } from "../../../scripts/registries.ts"
import * as Collectors from "../src/Collectors.ts"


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
      assert.strictEqual(CoverageReport.replaceIn(readme, entries), readme)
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
