/**
 * How the live test checks a deployment whose first day in a municipality is
 * still ahead. Kept apart from `live.test.ts` so it runs offline too.
 */
import { Collector, type Municipality, PlainDate, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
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

/**
 * The deployment's last day in the municipality, once it has passed: the Calendar routes the
 * municipality elsewhere now, so sampling it here proves nothing. The case is due instead: drop
 * the municipality from `served` and its handover.
 */
export const handedOver = (window: Collector.Window, today: PlainDate.PlainDate): Option.Option<PlainDate.PlainDate> =>
  Option.filter(window.lastDay, (last) => last < today)

/**
 * How far a home's days are read to judge whether its calendar runs ahead. Through the last day
 * (fidelity is checked against this deployment's own days there), except in its last fortnight:
 * the days left are then too few to hold a collection for every home, so the judgement reads on
 * across the switch, the next collector's days included, as Kliko shows them.
 */
export const judgedThrough = (window: Collector.Window, today: PlainDate.PlainDate): PlainDate.PlainDate => {
  const far = PlainDate.addDays(today, 400)
  return Option.match(window.lastDay, {
    onNone: () => far,
    onSome: (last) => (PlainDate.addDays(last, -14) < today ? far : last < far ? last : far)
  })
}

/**
 * A home's verdict from its regular pickups: its own days through the last day, or, when the
 * judgement reads across the switch (`judgedThrough`), the days Kliko shows through then, which
 * hold the own days too. No day at all is no schedule; a day past `reach` is next year's.
 */
export const judgeHome = (
  own: ReadonlyArray<{ readonly date: PlainDate.PlainDate }>,
  across: Option.Option<ReadonlyArray<{ readonly date: PlainDate.PlainDate }>>,
  reach: PlainDate.PlainDate
): "noSchedule" | "nextYear" | "thisYearOnly" => {
  const judged = Option.getOrElse(across, () => own)
  if (judged.length === 0) return "noSchedule"
  return Arr.some(judged, (p) => p.date > reach) ? "nextYear" : "thisYearOnly"
}
