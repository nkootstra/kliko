/** Which preview stages the sweep after a production deploy destroys (`scripts/preview-sweep.ts`). */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { isLeftOver, previewNumbers, SETTLED_MS } from "../../../scripts/preview-sweep.ts"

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

  it("runs in CI only after a production deploy that succeeded", () => {
    const workflow = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8")
    const job = workflow.split(/\n(?=  [\w-]+:\n)/).find((text) => text.startsWith("  sweep-previews:\n")) ?? ""
    assert.include(job, "if: github.event_name == 'push' && github.ref == 'refs/heads/main'")
    assert.include(job, "needs: deploy")
    assert.include(job, "bun scripts/preview-sweep.ts --apply")
  })
})
