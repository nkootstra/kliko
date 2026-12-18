/**
 * Which key the Opzet live test draws a municipality's homes from (`drawsFor`), offline: its own key only where two
 * deployments serve the municipality, so their tests, in host blocks that run side by side, draw independently of
 * timing; the plain key everywhere else, so earlier runs' homes are drawn again from their seeds.
 */
import { assert, describe, it } from "@effect/vitest"
import { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { Deployment } from "../src/index.ts"
import { drawsFor } from "./liveClassify.ts"

const served = Arr.flatMap(Deployment.deployments, (deployment) => Arr.map(deployment.served, (m) => ({ deployment, code: m.code })))
const sharedCodes = Arr.dedupe(Arr.map(Arr.filter(served, (s) => Arr.filter(served, (t) => t.code === s.code).length > 1), (s) => s.code))

describe("drawsFor", () => {
  it("names the municipalities two deployments serve (Middelburg, December 2026)", () => {
    assert.deepStrictEqual(sharedCodes, ["0687"])
  })

  it.effect("gives each deployment on a shared municipality its own sequence, and every other one the plain key", () =>
    Effect.gen(function*() {
      const key = LiveSample.areaKey({ code: "0687" })
      for (const { deployment, code } of served) {
        const draws = yield* LiveSample.makeDraws(1)
        const mine = drawsFor(Deployment.deployments, deployment, code, draws)
        yield* mine.nextInt(LiveSample.areaKey({ code }), 0, 10)
        const shared = Arr.contains(sharedCodes, code)
        assert.strictEqual(mine.namespace, shared ? deployment.id : undefined, `${deployment.id} ${code}`)
        assert.strictEqual(yield* draws.drawn(LiveSample.areaKey({ code })), shared ? 0 : 1, `${deployment.id} ${code}: the plain key is used only when not shared`)
      }
      const [first, second] = Arr.filter(served, (s) => s.code === "0687")
      if (first === undefined || second === undefined) return assert.fail("Middelburg is served twice")
      const draws = yield* LiveSample.makeDraws(1)
      const a = drawsFor(Deployment.deployments, first.deployment, "0687", draws)
      const b = drawsFor(Deployment.deployments, second.deployment, "0687", draws)
      // Whoever draws first, each deployment's first draw is the same.
      const aFirst = yield* a.nextInt(key, 0, 1_000_000)
      const bSecond = yield* b.nextInt(key, 0, 1_000_000)
      const again = yield* LiveSample.makeDraws(1)
      const bFirst = yield* drawsFor(Deployment.deployments, second.deployment, "0687", again).nextInt(key, 0, 1_000_000)
      const aSecond = yield* drawsFor(Deployment.deployments, first.deployment, "0687", again).nextInt(key, 0, 1_000_000)
      assert.strictEqual(aFirst, aSecond)
      assert.strictEqual(bSecond, bFirst)
    }))
})
