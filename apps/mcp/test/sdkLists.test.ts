/**
 * Lists outside `packages/` that must name every provider SDK and that no type or other test ties to the packages:
 * the Worker's platform names (`KLIKO_DISABLED_PROVIDERS`), the workerd check's platforms and the issue guard's SDKs.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Provider } from "../src/Availability.ts"
import { root, sdkPackages } from "./sdkPackages.ts"

describe("every SDK package is listed", () => {
  it("in the platforms KLIKO_DISABLED_PROVIDERS can name", () => {
    assert.deepStrictEqual([...Provider.literals].sort(), sdkPackages())
  })

  it.each([
    ["the workerd check's harness", "apps/mcp/test/workerd/harness.ts"],
    ["the issue guard", "apps/mcp/test/issueGuard.test.ts"]
  ])("in %s, which imports each SDK it runs", (_, file) => {
    const text = readFileSync(join(root, file), "utf8")
    const imported = [...text.matchAll(/from "@kliko\/([a-z0-9]+)"/g)].map((m) => m[1]!)
    const sdks = Array.from(new Set(imported)).filter((name) => !["core", "pdok"].includes(name)).sort()
    assert.deepStrictEqual(sdks, sdkPackages())
  })
})
