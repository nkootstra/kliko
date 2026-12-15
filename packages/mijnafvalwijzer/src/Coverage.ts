/**
 * The registry as coverage entries, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`).
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { type Entry, entries as registry } from "./Registry.ts"

export const PLATFORM = "MijnAfvalwijzer"

/** The given registry entries as coverage entries. */
export const entriesFor = (list: ReadonlyArray<Entry>): ReadonlyArray<CoverageReport.Entry> =>
  Arr.map(list, (entry) => ({
    platform: PLATFORM,
    name: entry.name,
    website: entry.website,
    verifiedAt: entry.verifiedAt,
    served: entry.served,
    excluded: entry.excluded,
    ...(entry.unlisted === undefined ? {} : { unlisted: entry.unlisted })
  }))

/** Every entry in the registry. */
export const entries: ReadonlyArray<CoverageReport.Entry> = entriesFor(registry)
