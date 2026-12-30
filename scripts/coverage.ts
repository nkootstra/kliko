/**
 * Rewrites the coverage section of README.md, and the marked counts in README.md and INSTALL.md, from every
 * provider registry (the list in `scripts/registries.ts`). The README lists the municipalities by province, from
 * docs/inventory/. Run with `bun run coverage`.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Schema from "effect/Schema"
import { CoverageReport, Inventory } from "../packages/core/src/index.ts"
import { provincesOf } from "./inventory-provinces.ts"
import { entries } from "./registries.ts"

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const inventory = yield* Schema.decodeUnknownEffect(Inventory.FileFromJson)(yield* fs.readFileString("docs/inventory/municipalities.json"))
  const provinces = provincesOf(inventory)
  for (const file of ["README.md", "INSTALL.md"]) {
    const text = yield* fs.readFileString(file)
    const next = CoverageReport.fillCounts(CoverageReport.replaceIn(text, entries, provinces), entries)
    if (next !== text) yield* fs.writeFileString(file, next)
    yield* Console.log(next === text ? `${file} is up to date` : `${file} rewritten`)
  }
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
