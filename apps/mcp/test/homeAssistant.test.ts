/**
 * The comparison with the Home Assistant integrations (docs/HOME-ASSISTANT.md): the page is exactly what its
 * sources render, every row's category follows from its references, and neither the page nor its data holds
 * anything shaped like an id or a key.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { CoverageReport, Inventory } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { REPOS } from "../../../scripts/home-assistant-extract.ts"
import { DataFromJson, render, ResearchFromJson } from "../../../scripts/home-assistant-page.ts"
import { entries } from "../../../scripts/registries.ts"

const page = readFileSync(new URL("../../../docs/HOME-ASSISTANT.md", import.meta.url), "utf8")
const dataText = readFileSync(new URL("../../../docs/inventory/home-assistant.json", import.meta.url), "utf8")
const researchText = readFileSync(new URL("../../../docs/inventory/home-assistant-research.json", import.meta.url), "utf8")
const inventory = Schema.decodeUnknownSync(Inventory.FileFromJson)(
  readFileSync(new URL("../../../docs/inventory/municipalities.json", import.meta.url), "utf8")
)
const data = Schema.decodeUnknownSync(DataFromJson)(dataText)
const research = Schema.decodeUnknownSync(ResearchFromJson)(researchText)

describe("home assistant comparison", () => {
  it.effect("the page shows exactly its sources (run `bun run inventory` after changing one)", () =>
    Effect.sync(() => {
      assert.strictEqual(render(data, entries, inventory, research), page)
    }))

  it.effect("has a row for every municipality Kliko does not fully serve, and only those", () =>
    Effect.sync(() => {
      const notFull = Inventory.rows(entries, inventory).filter((r) => r.kliko.status !== "admitted").map((r) => r.research.code)
      assert.deepStrictEqual(
        Object.keys(research.rows).toSorted(),
        notFull.toSorted(),
        "add or remove the row in docs/inventory/home-assistant-research.json, then run `bun run inventory`"
      )
      assert.include(page, `| Today (registries) | ${CoverageReport.municipalityCount(entries)} | ${inventory.rows.length} |`)
    }))

  it.effect("refuses a category its references do not give", () =>
    Effect.sync(() => {
      // Utrecht is named by the integrations, but no Kliko live run has passed: listed, not proven, so category 2.
      const utrecht = research.rows["0344"]
      assert.isDefined(utrecht)
      if (utrecht === undefined) return
      const claimed = { ...research, rows: { ...research.rows, "0344": { ...utrecht, category: 1 as const } } }
      assert.throws(() => render(data, entries, inventory, claimed), "0344 Utrecht (gemeente) is category 1")
      const proven = { ...research, rows: { ...research.rows, "0344": { ...utrecht, category: 3 as const } } }
      assert.throws(() => render(data, entries, inventory, proven), "but its references and evidence give 2")
    }))

  it.effect("leaves a municipality with no readable source out of the projections", () =>
    Effect.sync(() => {
      // Haaksbergen's complexity is large: no source Kliko could read without a new design.
      const haaksbergen = research.rows["0158"]
      assert.isDefined(haaksbergen)
      if (haaksbergen === undefined) return
      assert.strictEqual(haaksbergen.complexity, "large")
      const counted = { ...research, rows: { ...research.rows, "0158": { ...haaksbergen, projection: "best" as const } } }
      assert.throws(() => render(data, entries, inventory, counted), "0158 Haaksbergen has complexity large")
    }))

  it.effect("reads GraafG's organisation table, which names Leiden", () =>
    Effect.sync(() => {
      const named = data.municipalities["0546"]?.named ?? []
      const refs = named.map((id) => data.references[id])
      assert.isTrue(refs.some((r) => r?.[0] === "graafg" && r[1] === "docs/api.md"))
    }))

  it.effect("pins the commits the script checks", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(data.repos.map((r) => [r.name, r.commit]), REPOS.map((r) => [r.name, r.commit]))
    }))

  it.effect("holds no id, key or token", () =>
    Effect.sync(() => {
      for (const text of [page, dataText, researchText]) {
        const bare = REPOS.reduce((t, r) => t.replaceAll(r.commit, ""), text)
        assert.notMatch(bare, /\d{9,}/, "no run of nine or more digits")
        assert.notMatch(bare, /AIza/, "no Google API key")
        assert.notMatch(bare, /\b[0-9a-f]{32,}\b/, "no long hex token")
      }
      // The renderer refuses one too.
      const id = data.municipalities["0344"]?.named?.[0] ?? ""
      const ref = data.references[id]
      assert.isDefined(ref)
      if (ref === undefined) return
      const leaked = { ...data, references: { ...data.references, [id]: [ref[0], ref[1], ref[2], "123456789012345678", ref[4], ref[5]] as const } }
      assert.throws(() => render(leaked, entries, inventory, research), "shaped like an id")
    }))
})
