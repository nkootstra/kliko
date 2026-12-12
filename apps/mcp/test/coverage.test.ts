/**
 * Coverage across platforms: the README's list is the registries, the counts
 * cannot be inflated, and the production calendar refuses a municipality or
 * collector id claimed twice.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { Calendar, CoverageReport, Municipality, ResponseCache, Testing } from "@kliko/core"
import { Coverage as MawCoverage, MijnAfvalwijzer } from "@kliko/mijnafvalwijzer"
import { Coverage as OpzetCoverage, Opzet } from "@kliko/opzet"
import { Coverage as XimmioCoverage, Ximmio } from "@kliko/ximmio"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Collectors from "../src/Collectors.ts"

const entries = [...XimmioCoverage.entries, ...OpzetCoverage.entries, ...MawCoverage.entries]

const production = Calendar.layer(Collectors.all).pipe(
  Layer.provide(Layer.mergeAll(Ximmio.layerTest(), Opzet.layerTest(), MijnAfvalwijzer.layerTest())),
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

  it.effect("the production calendar builds over every platform: no municipality or id is claimed twice", () =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(Effect.service(Calendar.Calendar).pipe(Effect.provide(production)))
      assert.isTrue(Exit.isSuccess(exit), Exit.isFailure(exit) ? String(exit.cause) : "")
    }))

  it.effect("counts a municipality once, even when two collectors list it", () =>
    Effect.sync(() => {
      const twice: CoverageReport.Entry = { ...entries[0]!, name: "Copy", served: entries[0]!.served }
      assert.strictEqual(CoverageReport.municipalityCount([...entries, twice]), CoverageReport.municipalityCount(entries))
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
})
