/**
 * The registry as coverage entries, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`). An
 * organisation with no municipality served or left out yet is not listed.
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { entries as registry } from "./Registry.ts"

export const PLATFORM = "BurgerPortaal"

export const entries: ReadonlyArray<CoverageReport.Entry> = Arr.flatMap(registry, (entry): ReadonlyArray<CoverageReport.Entry> =>
  Arr.isReadonlyArrayNonEmpty(entry.served) || Arr.isReadonlyArrayNonEmpty(entry.excluded)
    ? [{
      platform: PLATFORM,
      name: entry.name,
      website: entry.website,
      verifiedAt: entry.verifiedAt,
      served: entry.served,
      excluded: entry.excluded,
      starts: entry.starts
    }]
    : [])
