/**
 * Destroys the preview stages (`pr-<number>`) whose pull request is closed.
 *
 *   bun scripts/preview-sweep.ts           lists them (changes nothing)
 *   bun scripts/preview-sweep.ts --apply   destroys them (CI, after each production deploy)
 *
 * `preview-cleanup.yml` destroys a stage when its PR closes, but leaves some behind: GitHub starts no workflow for
 * a PR closed with merge conflicts, and a PR closed while its checks run is deployed after its cleanup. This finds
 * both, because it starts from what is deployed.
 */
import { execFileSync } from "node:child_process"

/** How long a PR must be closed: by then its own cleanup, or a preview deploy still under way, has ended. */
export const SETTLED_MS = 60 * 60 * 1000

/** The PR numbers with a stage, from `alchemy state list kliko`. Only `pr-<number>`: never `prod` or a `dev_` stage. */
export const previewNumbers = (listing: string): ReadonlyArray<number> => {
  const stages = Array.from(listing.matchAll(/^kliko\/([^/\s]+)\/$/gm), ([, stage]) => stage ?? "")
  // It runs after a production deploy, so an empty list is a list it could not read, never "nothing to do".
  if (stages.length === 0) throw new Error("alchemy state list named no stage of kliko")
  return stages.flatMap((stage) => /^pr-([1-9]\d*)$/.exec(stage)?.[1] ?? []).map(Number).sort((a, b) => a - b)
}

/** Whether a PR's stage may go: GitHub says it is closed, and has been for `SETTLED_MS`. Anything else keeps it. */
export const isLeftOver = (pull: { readonly state?: unknown; readonly closed_at?: unknown }, now: number): boolean =>
  pull.state === "closed" && typeof pull.closed_at === "string" && now - Date.parse(pull.closed_at) >= SETTLED_MS

if (import.meta.main) {
  const apply = process.argv.includes("--apply")
  const read = (command: string, ...args: ReadonlyArray<string>) =>
    execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 120_000 })
  const failed: Array<number> = []
  let found = 0
  for (const number of previewNumbers(read("bunx", "alchemy", "state", "list", "kliko", "--no-input"))) {
    try {
      // Asked right before the destroy, so a PR reopened meanwhile keeps its stage.
      if (!isLeftOver(JSON.parse(read("gh", "api", `repos/{owner}/{repo}/pulls/${number}`)), Date.now())) continue
      found += 1
      console.log(`pr-${number}: its PR is closed${apply ? ", destroying it" : ""}`)
      if (apply) execFileSync("bun", ["run", "destroy", "--stage", `pr-${number}`, "--no-input", "--yes"], { stdio: ["ignore", "inherit", "inherit"], timeout: 300_000 })
    } catch {
      // One stage that fails must not keep the others: the job fails at the end, and the next deploy tries again.
      failed.push(number)
    }
  }
  console.log(`${found} preview stages of closed PRs${apply ? `, ${failed.length} failed` : " (nothing destroyed: pass --apply)"}`)
  if (failed.length > 0) {
    console.error(`Failed: ${failed.map((number) => `pr-${number}`).join(", ")}`)
    process.exitCode = 1
  }
}
