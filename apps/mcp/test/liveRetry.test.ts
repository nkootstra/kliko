/**
 * A live test asks a failed home once more (`CoreTesting.retryFailedOnce`) and must judge the second answer like any
 * other. Until 25 December 2026 the helper returned `flaky:<first reason>` instead, so a home that first timed out and
 * then showed other days, resolved elsewhere, was not found or had days this year only read only as flaky. The
 * helper's result is now a record (`Retried`) that the types keep apart from an outcome; this keeps every live test on
 * it: none builds or reads a `flaky:` outcome of its own, and each reports its flaky homes through `flakyOf`.
 */
import { assert, describe, it } from "@effect/vitest"
import { existsSync, readdirSync, readFileSync } from "node:fs"

const packages = new URL("../../../packages/", import.meta.url)

/** The files that judge sampled homes: each package's live test, and the classify modules some keep apart. */
const judging = readdirSync(packages).flatMap((pkg) =>
  ["live.test.ts", "liveClassify.ts"]
    .map((file) => new URL(`${pkg}/test/${file}`, packages))
    .filter((url) => existsSync(url))
    .map((url) => ({ name: url.pathname.split("/packages/")[1] ?? url.pathname, source: readFileSync(url, "utf8") }))
)

/** BurgerPortaal's loop over its homes (`test/refusal.ts`), which asks each under its latch through the helper. */
const askEach = readFileSync(new URL("burgerportaal/test/refusal.ts", packages), "utf8")

/** The refusal latch's `ask` (`@kliko/pdok/testing` `LiveRefusal`), which asks every home through the helper. */
const liveRefusal = readFileSync(new URL("pdok/testing/LiveRefusal.ts", packages), "utf8")

/** A live test retries through the helper, through BurgerPortaal's `askEach`, or through `LiveRefusal`'s `latch.ask`; both call it for every home. */
const retrying = judging.filter(
  (f) => f.source.includes("retryFailedOnce(") || f.source.includes("askEach(") || f.source.includes("latch.ask("),
)

describe("live tests judge a retried home's second answer", () => {
  it("finds the live tests that retry a failed home", () => {
    // 18 files on 25 December 2026; a drop means a test stopped retrying, or this scan stopped finding them.
    assert.isAtLeast(retrying.length, 18)
  })

  it("BurgerPortaal's askEach asks every home through the helper", () => {
    // Through its latch's `ask`, which calls the helper for each home and counts the home once, by its second answer.
    assert.include(askEach, ": latch.ask(attempt(home), pace)")
    assert.include(askEach, "CoreTesting.retryFailedOnce(once(attempt), wait)")
  })

  it("LiveRefusal's ask asks every home through the helper", () => {
    assert.include(liveRefusal, "CoreTesting.retryFailedOnce(guard(attempt), wait)")
  })

  it("no live test builds or reads a `flaky:` outcome of its own", () => {
    const own = judging.filter((f) => /[`"']flaky:/.test(f.source)).map((f) => f.name)
    assert.deepStrictEqual(own, [], "only CoreTesting.retryFailedOnce makes a flaky lookup, beside the home's outcome")
  })

  it("every live test that retries reports its flaky homes through CoreTesting.flakyOf", () => {
    const silent = retrying.filter((f) => !f.source.includes("CoreTesting.flakyOf(")).map((f) => f.name)
    assert.deepStrictEqual(silent, [], "a flaky lookup is counted and reported, not dropped")
  })

  it("no live test retries a home by hand", () => {
    // A home asked twice outside the helper would decide again which answer counts.
    const byHand = judging.filter((f) => /startsWith\("failed:"\)\s*\?\s*Effect\.(delay|andThen|flatMap)/.test(f.source)).map((f) => f.name)
    assert.deepStrictEqual(byHand, [])
  })
})
