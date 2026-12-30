/**
 * The live tests whose collector never answers 403 or 429 for one address stop at its first 403 or 429, and after three
 * lookups in a row that fail on network or timeout (`LiveRefusal` in `@kliko/pdok/testing`; BurgerPortaal has its own
 * latch, `test/refusal.ts`). Read from their source:
 * every home goes through the latch, every wait after a lookup waits only while the collector answers, and every
 * neighbour and own-answer lookup is guarded. The latch itself is tested in `packages/pdok/test/LiveRefusal.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const source = (pkg: string) => readFileSync(new URL(`../../../packages/${pkg}/test/live.test.ts`, import.meta.url), "utf8")

const LATCHED = [
  { pkg: "irado", name: "Irado", homes: "latch.ask(classify(collectorId, s, tallies, path))", guarded: 2, waits: 3 },
  { pkg: "omrin", name: "Omrin", homes: "latch.ask(classify(area.code, s, tallies))", guarded: 2, waits: 2 },
  { pkg: "rd4", name: "Rd4", homes: "latch.ask(classify(collectorId, s, seen, fidelity, stopped))", guarded: 2, waits: 2 }
] as const

describe("live tests that stop at the collector's first 403 or 429, or once it is unreachable", () => {
  it.each(LATCHED)("$pkg: one latch, and every home asked through it", ({ pkg, name, homes }) => {
    const text = source(pkg)
    assert.strictEqual(text.split(`LiveRefusal.makeLatch("${name}")`).length - 1, 1)
    assert.include(text, homes)
    // No home is retried outside the latch: a refused home would be asked again, and every later one too.
    assert.notInclude(text, "CoreTesting.retryFailedOnce(")
  })

  it.each(LATCHED)("$pkg: neighbours and own answers are guarded, and every wait after a lookup stops with the latch", ({ pkg, guarded, waits }) => {
    const text = source(pkg)
    assert.strictEqual(text.split("latch.guard(").length - 1, guarded)
    assert.strictEqual(text.split("latch.halted() ? Effect.void : Effect.sleep(").length - 1, waits)
  })

  it("Omrin draws its homes through drawHomes, under the file's latch", () => {
    // What its draws do after a refusal, and what a later municipality reports, is tested in `packages/omrin/test/draws.test.ts`.
    assert.include(source("omrin"), "const drawn = yield* drawHomes({")
    assert.include(source("omrin"), "refusal: latch,")
  })

  it.each(["omrin", "rd4"])("%s: an ordinary PDOK draw failure stays a neighbour's outcome; only a refusal fails the test", (pkg) => {
    assert.strictEqual(source(pkg).split("Effect.catchIf((error) => !LiveSample.isRefused(error), (error) =>").length - 1, 1)
  })

  it("Rd4's oracle never waits out a 429, and a refused neighbour lookup fails its test", () => {
    const text = source("rd4")
    assert.notMatch(text, /while: \(e\) => e\._tag === "OracleHttpError" && e\.status === 429/)
    assert.include(text, "assert.deepStrictEqual(outcomes.filter(LiveRefusal.isRefusal), [], \"Rd4 refused no neighbour lookup\")")
  })
})
