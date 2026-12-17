/**
 * Rewrites the coverage section of README.md from every provider registry
 * (the list in `scripts/registries.ts`). Run with `bun run coverage`.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { CoverageReport } from "../packages/core/src/index.ts"
import { entries } from "./registries.ts"

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const readme = yield* fs.readFileString("README.md")
  const next = CoverageReport.replaceIn(readme, entries)
  if (next === readme) return yield* Console.log("README.md coverage is up to date")
  yield* fs.writeFileString("README.md", next)
  yield* Console.log("README.md coverage rewritten")
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
