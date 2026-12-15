/**
 * The registry as a coverage entry, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`).
 */
import type { CoverageReport } from "@kliko/core"
import { registry } from "./Registry.ts"

export const PLATFORM = "Omrin"

export const entries: ReadonlyArray<CoverageReport.Entry> = [{
  platform: PLATFORM,
  name: registry.name,
  website: registry.website,
  verifiedAt: registry.verifiedAt,
  served: registry.served,
  excluded: registry.excluded,
  upcoming: []
}]
