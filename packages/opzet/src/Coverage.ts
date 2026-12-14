/**
 * The deployment registry as coverage entries, for the README's coverage
 * list (`CoverageReport` in `@kliko/core`, written by `bun run coverage`).
 */
import type { CoverageReport } from "@kliko/core"
import * as Arr from "effect/Array"
import { type Deployment, deployments } from "./Deployment.ts"

export const PLATFORM = "Opzet"

/** The given deployments as coverage entries. */
export const entriesFor = (list: ReadonlyArray<Deployment>): ReadonlyArray<CoverageReport.Entry> =>
  Arr.map(list, (deployment) => ({
    platform: PLATFORM,
    name: deployment.name,
    website: deployment.website,
    verifiedAt: deployment.verifiedAt,
    served: deployment.served,
    excluded: deployment.excluded,
    handovers: deployment.handovers,
    starts: deployment.starts
  }))

/** Every deployment in the registry. */
export const entries: ReadonlyArray<CoverageReport.Entry> = entriesFor(deployments)
