/**
 * Rewrites the coverage section of README.md from every provider registry
 * (`packages/ximmio/src/Tenant.ts`, `packages/opzet/src/Deployment.ts`,
 * `packages/mijnafvalwijzer/src/Registry.ts`, `packages/rova/src/Registry.ts`,
 * `packages/circulus/src/Registry.ts`, `packages/amsterdam/src/Registry.ts`,
 * `packages/rd4/src/Registry.ts`, `packages/deafvalapp/src/Registry.ts`,
 * `packages/afvalinfolijn/src/Registry.ts`, `packages/irado/src/Registry.ts`, `packages/reinis/src/Registry.ts`,
 * `packages/burgerportaal/src/Registry.ts`, `packages/omrin/src/Registry.ts`,
 * `packages/mijnafvalhulp/src/Registry.ts`, `packages/icalendar/src/Registry.ts`).
 * Run with `bun run coverage`.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import { CoverageReport } from "../packages/core/src/index.ts"
import { Coverage as MawCoverage } from "../packages/mijnafvalwijzer/src/index.ts"
import { Coverage as OpzetCoverage } from "../packages/opzet/src/index.ts"
import { Coverage as AmsterdamCoverage } from "../packages/amsterdam/src/index.ts"
import { Coverage as CirculusCoverage } from "../packages/circulus/src/index.ts"
import { Coverage as Rd4Coverage } from "../packages/rd4/src/index.ts"
import { Coverage as DeAfvalAppCoverage } from "../packages/deafvalapp/src/index.ts"
import { Coverage as AfvalinfolijnCoverage } from "../packages/afvalinfolijn/src/index.ts"
import { Coverage as IradoCoverage } from "../packages/irado/src/index.ts"
import { Coverage as ICalendarCoverage } from "../packages/icalendar/src/index.ts"
import { Coverage as ReinisCoverage } from "../packages/reinis/src/index.ts"
import { Coverage as BurgerportaalCoverage } from "../packages/burgerportaal/src/index.ts"
import { Coverage as OmrinCoverage } from "../packages/omrin/src/index.ts"
import { Coverage as MijnAfvalhulpCoverage } from "../packages/mijnafvalhulp/src/index.ts"
import { Coverage as RovaCoverage } from "../packages/rova/src/index.ts"
import { Coverage as XimmioCoverage } from "../packages/ximmio/src/index.ts"

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const readme = yield* fs.readFileString("README.md")
  const next = CoverageReport.replaceIn(readme, [
    ...XimmioCoverage.entries,
    ...OpzetCoverage.entries,
    ...MawCoverage.entries,
    ...RovaCoverage.entries,
    ...CirculusCoverage.entries,
    ...AmsterdamCoverage.entries,
    ...Rd4Coverage.entries,
    ...DeAfvalAppCoverage.entries,
    ...AfvalinfolijnCoverage.entries,
    ...IradoCoverage.entries,
    ...ReinisCoverage.entries,
    ...BurgerportaalCoverage.entries,
    ...OmrinCoverage.entries,
    ...MijnAfvalhulpCoverage.entries,
    ...ICalendarCoverage.entries
  ])
  if (next === readme) return yield* Console.log("README.md coverage is up to date")
  yield* fs.writeFileString("README.md", next)
  yield* Console.log("README.md coverage rewritten")
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
