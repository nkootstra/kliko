/** The README's coverage list is the registry: one cannot drift from the other. */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import * as Effect from "effect/Effect"
import { Coverage } from "../src/index.ts"

describe("README coverage", () => {
  it.effect("matches the tenant registry (run `bun run coverage` after changing it)", () =>
    Effect.sync(() => {
      const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8")
      assert.include(readme, Coverage.START, "the README has a coverage section")
      assert.strictEqual(Coverage.replaceIn(readme), readme)
    }))
})
