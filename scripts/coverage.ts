/**
 * Rewrites the coverage section of README.md from the tenant registry
 * (`packages/ximmio/src/Tenant.ts`). Run with `bun run coverage`.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { Coverage } from "../packages/ximmio/src/index.ts"

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const readme = yield* fs.readFileString("README.md")
  const next = Coverage.replaceIn(readme)
  if (next === readme) return yield* Console.log("README.md coverage is up to date")
  yield* fs.writeFileString("README.md", next)
  yield* Console.log("README.md coverage rewritten")
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
