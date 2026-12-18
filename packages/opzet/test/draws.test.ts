/**
 * Which key the Opzet live test draws a municipality's homes from (`drawsFor`), offline: its own key only where two
 * deployments serve the municipality, so their tests, in host blocks that run side by side, draw independently of
 * timing; the plain key everywhere else, so earlier runs' homes are drawn again from their seeds.
 */
import { assert, describe, it } from "@effect/vitest"
import { Municipality } from "@kliko/core"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { Deployment } from "../src/index.ts"
import { drawsFor } from "./liveClassify.ts"

const servedIn = (deployments: ReadonlyArray<Deployment.Deployment>) =>
  Arr.flatMap(deployments, (deployment) => Arr.map(deployment.served, (m) => ({ deployment, code: m.code })))
const sharedIn = (deployments: ReadonlyArray<Deployment.Deployment>) => {
  const served = servedIn(deployments)
  return Arr.dedupe(Arr.map(Arr.filter(served, (s) => Arr.filter(served, (t) => t.code === s.code).length > 1), (s) => s.code))
}

/** The registry as it was through 2026: Middelburg served by its shared host (until its handover) and its own. */
const middelburg = Municipality.make("0687", "Middelburg")
const through2026 = Arr.map(Deployment.deployments, (d) =>
  d.id === "middelburgvlissingen"
    ? { ...d, served: [...d.served, middelburg], excluded: Arr.filter(d.excluded, (e) => e.municipality.code !== middelburg.code) }
    : d)

describe("drawsFor", () => {
  it("names the municipalities two deployments serve (Middelburg, through 2026)", () => {
    assert.deepStrictEqual(sharedIn(through2026), ["0687"])
  })

  it.effect("gives each deployment on a shared municipality its own sequence, and every other one the plain key", () =>
    Effect.gen(function*() {
      const key = LiveSample.areaKey({ code: "0687" })
      const served = servedIn(through2026)
      const sharedCodes = sharedIn(through2026)
      for (const { deployment, code } of served) {
        const draws = yield* LiveSample.makeDraws(1)
        const mine = drawsFor(through2026, deployment, code, draws)
        yield* mine.nextInt(LiveSample.areaKey({ code }), 0, 10)
        const shared = Arr.contains(sharedCodes, code)
        assert.strictEqual(mine.namespace, shared ? deployment.id : undefined, `${deployment.id} ${code}`)
        assert.strictEqual(yield* draws.drawn(LiveSample.areaKey({ code })), shared ? 0 : 1, `${deployment.id} ${code}: the plain key is used only when not shared`)
      }
      const [first, second] = Arr.filter(served, (s) => s.code === "0687")
      if (first === undefined || second === undefined) return assert.fail("Middelburg is served twice")
      const draws = yield* LiveSample.makeDraws(1)
      const a = drawsFor(through2026, first.deployment, "0687", draws)
      const b = drawsFor(through2026, second.deployment, "0687", draws)
      // Whoever draws first, each deployment's first draw is the same.
      const aFirst = yield* a.nextInt(key, 0, 1_000_000)
      const bSecond = yield* b.nextInt(key, 0, 1_000_000)
      const again = yield* LiveSample.makeDraws(1)
      const bFirst = yield* drawsFor(through2026, second.deployment, "0687", again).nextInt(key, 0, 1_000_000)
      const aSecond = yield* drawsFor(through2026, first.deployment, "0687", again).nextInt(key, 0, 1_000_000)
      assert.strictEqual(aFirst, aSecond)
      assert.strictEqual(bSecond, bFirst)
    }))

  it.effect("draws Middelburg from the plain key now that one deployment serves it", () =>
    Effect.gen(function*() {
      const draws = yield* LiveSample.makeDraws(1)
      const own = Deployment.deployments.find((d) => d.id === "middelburg")
      if (own === undefined) return assert.fail("Middelburg's own host is registered")
      assert.isUndefined(drawsFor(Deployment.deployments, own, "0687", draws).namespace)
    }))
})
