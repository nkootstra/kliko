/** Which preview stages the sweep after a production deploy destroys (`scripts/preview-sweep.ts`). */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { isLeftOver, previewNumbers, SETTLED_MS, sweep } from "../../../scripts/preview-sweep.ts"

const CLOSED = "2026-12-20T12:00:00Z"
const closedFor = (ms: number) => Date.parse(CLOSED) + ms

describe("the preview sweep", () => {
  it("takes only stages named pr-<number>: never production, a laptop's stage or a name like them", () => {
    const listing = ["dev_local", "prod", "pr-9", "pr-116", "pr-", "pr-0", "pr-12-old", "xpr-3", "pr-prod", "PR-4"].map((stage) => `kliko/${stage}/`)
    assert.deepStrictEqual(previewNumbers([...listing, "other/pr-7/", "kliko/pr-8/Cache/"].join("\n")), [9, 116])
  })

  it("fails on a listing without any stage, rather than call it nothing to do", () => {
    assert.throws(() => previewNumbers(""), /named no stage/)
    assert.throws(() => previewNumbers("Something else\n"), /named no stage/)
  })

  it("destroys a stage only once its PR has been closed for an hour", () => {
    assert.isTrue(isLeftOver({ state: "closed", closed_at: CLOSED }, closedFor(SETTLED_MS)))
    assert.isFalse(isLeftOver({ state: "closed", closed_at: CLOSED }, closedFor(SETTLED_MS - 1)), "its own cleanup may still run")
    assert.isFalse(isLeftOver({ state: "open", closed_at: null }, closedFor(SETTLED_MS)))
    assert.isFalse(isLeftOver({ state: "open", closed_at: CLOSED }, closedFor(SETTLED_MS)), "reopened")
    assert.isFalse(isLeftOver({ state: "closed", closed_at: "unknown" }, closedFor(SETTLED_MS)))
    assert.isFalse(isLeftOver({}, closedFor(SETTLED_MS)), "an answer that is no PR")
  })

  it("destroys only the stages GitHub calls closed, and one that fails keeps none of the others", () => {
    const answers: Record<number, string> = {
      1: JSON.stringify({ state: "closed", closed_at: CLOSED }),
      2: JSON.stringify({ state: "open", closed_at: null }),
      3: "not JSON",
      4: JSON.stringify({ state: "closed", closed_at: CLOSED }),
      5: JSON.stringify({ message: "Not Found" }),
      6: JSON.stringify({ state: "closed", closed_at: CLOSED })
    }
    const pull = (number: number) => {
      const answer = answers[number]
      if (answer === undefined) throw new Error("gh failed")
      return answer
    }
    const destroyed: Array<number> = []
    const swept = sweep([1, 2, 3, 4, 5, 6, 7], pull, (number) => {
      if (number === 4) throw new Error("destroy failed")
      destroyed.push(number)
    })
    assert.deepStrictEqual(destroyed, [1, 6], "never an open PR's, nor one GitHub gave no readable answer about")
    assert.deepStrictEqual(swept, { found: [1, 4, 6], failed: [3, 4, 7] })
    // The listing finds the same stages.
    assert.deepStrictEqual(sweep([1, 2, 6], pull), { found: [1, 6], failed: [] })
  })

  it("runs in CI only after a production deploy that succeeded", () => {
    const workflow = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8")
    const job = workflow.split(/\n(?=  [\w-]+:\n)/).find((text) => text.startsWith("  sweep-previews:\n")) ?? ""
    assert.include(job, "if: github.event_name == 'push' && github.ref == 'refs/heads/main'")
    assert.include(job, "needs: deploy")
    assert.include(job, "bun scripts/preview-sweep.ts --apply")
  })
})
