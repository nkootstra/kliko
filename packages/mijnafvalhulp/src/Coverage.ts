/**
 * The registry as coverage entries, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`).
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { entries as registry } from "./Registry.ts"

export const PLATFORM = "Afvalhulp"

export const entries: ReadonlyArray<CoverageReport.Entry> = Arr.map(registry, (entry) => ({
  platform: PLATFORM,
  name: entry.name,
  website: entry.website,
  verifiedAt: entry.verifiedAt,
  served: entry.served,
  excluded: entry.excluded,
  unlisted: entry.unlisted,
  upcoming: []
}))
