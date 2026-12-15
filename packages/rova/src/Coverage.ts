/**
 * The registry as a coverage entry, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`).
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { registry } from "./Registry.ts"

export const PLATFORM = "ROVA"

export const entries: ReadonlyArray<CoverageReport.Entry> = [{
  platform: PLATFORM,
  name: registry.name,
  website: registry.website,
  verifiedAt: registry.verifiedAt,
  served: Arr.map(registry.served, (s) => s.municipality),
  excluded: registry.excluded,
  starts: registry.starts,
  upcoming: Arr.map(registry.upcoming, (u) => ({ municipality: u.municipality, from: u.from, until: u.until }))
}]
