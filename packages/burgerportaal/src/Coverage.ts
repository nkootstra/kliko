/**
 * The registry as coverage entries, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`). An
 * organisation with no municipality served or left out yet is not listed.
 * While BurgerPortaal is paused (`Registry.paused`), every entry carries the
 * pause: its municipalities are listed as "paused (not served)", never as
 * served or left out.
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { paused, entries as registry } from "./Registry.ts"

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
      starts: entry.starts,
      ...(paused === null ? {} : { paused: { since: paused.since, reason: paused.reason } })
    }]
    : [])
