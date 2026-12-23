/**
 * The tenant registry as coverage entries, for the README's coverage list
 * (`CoverageReport` in `@kliko/core`, written by `bun run coverage`).
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { type Tenant, tenants } from "./Tenant.ts"

export const PLATFORM = "Ximmio"

/** The given tenants as coverage entries. */
export const entriesFor = (list: ReadonlyArray<Tenant>): ReadonlyArray<CoverageReport.Entry> =>
  Arr.map(list, (tenant) => ({
    platform: PLATFORM,
    name: tenant.name,
    website: tenant.website,
    verifiedAt: tenant.verifiedAt,
    served: tenant.served,
    excluded: tenant.excluded,
    ...(tenant.starts === undefined ? {} : { starts: tenant.starts })
  }))

/** Every tenant in the registry. */
export const entries: ReadonlyArray<CoverageReport.Entry> = entriesFor(tenants)
