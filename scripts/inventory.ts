/**
 * Rewrites the generated section of docs/INVENTORY.md, the national coverage
 * inventory: Kliko's columns from every provider registry (as `bun run coverage`
 * reads them), the research columns from docs/inventory/municipalities.json.
 * Run with `bun run inventory`; `apps/mcp/test/inventory.test.ts` fails when
 * the page and its sources differ.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Schema from "effect/Schema"
import { Inventory } from "../packages/core/src/index.ts"
import { renderInventory } from "./inventory-provinces.ts"
import { entries } from "./registries.ts"

const PAGE = "docs/INVENTORY.md"
const DATA = "docs/inventory/municipalities.json"

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const file = yield* Schema.decodeUnknownEffect(Inventory.FileFromJson)(yield* fs.readFileString(DATA))
  const page = yield* fs.readFileString(PAGE)
  const next = renderInventory(page, entries, file)
  if (next === page) return yield* Console.log(`${PAGE} is up to date`)
  yield* fs.writeFileString(PAGE, next)
  yield* Console.log(`${PAGE} rewritten`)
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
