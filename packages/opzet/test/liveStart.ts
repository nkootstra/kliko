/**
 * How the live test checks a deployment whose first day in a municipality is
 * still ahead. Kept apart from `live.test.ts` so it runs offline too.
 */
import { Collector, type Municipality, type PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import type { Deployment } from "../src/index.ts"

/** The deployment's own window in a municipality, from the registry. */
export const windowOf = (deployment: Deployment.Deployment, municipality: Municipality.Municipality): Collector.Window =>
  Collector.windowOf({ served: deployment.served, excluded: [], handovers: deployment.handovers, starts: deployment.starts }, municipality)

/**
 * A deployment that starts in a municipality another deployment serves until then: the real stack resolves its
 * addresses at the other one until the first day. Asked alone (with its start, as the Calendar answers a start with
 * no collector before it), it is proven before the day. Otherwise the real stack routes to it already.
 */
export const aloneBeforeStart = (
  deployments: ReadonlyArray<Deployment.Deployment>,
  deployment: Deployment.Deployment,
  municipality: Municipality.Municipality,
  today: PlainDate.PlainDate
): boolean =>
  CoreTesting.startsLater(windowOf(deployment, municipality), today) &&
  Arr.some(deployments, (d) => d.id !== deployment.id && Arr.some(d.served, (m) => m.code === municipality.code))

/** The deployments the live test asks about a municipality: the deployment alone before such a start, else all. */
export const deploymentsFor = (
  deployments: Arr.NonEmptyReadonlyArray<Deployment.Deployment>,
  deployment: Deployment.Deployment,
  municipality: Municipality.Municipality,
  today: PlainDate.PlainDate
): Arr.NonEmptyReadonlyArray<Deployment.Deployment> =>
  aloneBeforeStart(deployments, deployment, municipality, today) ? [deployment] : deployments
