/**
 * The repository's description on GitHub, written from the provider registries like the README's counts.
 *
 *   bun scripts/github-description.ts           exits 1 when GitHub shows another one (CI, on `main`)
 *   bun scripts/github-description.ts --apply   sets it (`bun run coverage:github`)
 *
 * Setting it needs admin rights on the repository, which a workflow's own token never has. So a maintainer sets it
 * after a merge that changes the count, with their own `gh` login, and CI only compares.
 */
import { execFileSync } from "node:child_process"
import { CoverageReport } from "../packages/core/src/index.ts"
import { entries } from "./registries.ts"

const REPOSITORY = "nkootstra/kliko"

const gh = (...args: ReadonlyArray<string>) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
const shown = () => gh("api", `repos/${REPOSITORY}`, "--jq", ".description // \"\"").trim()

const wanted = CoverageReport.repositoryDescription(entries)
if (process.argv.includes("--apply") && shown() !== wanted) gh("repo", "edit", REPOSITORY, "--description", wanted)

const now = shown()
if (now === wanted) console.log(`The GitHub description is up to date: ${wanted}`)
else {
  console.error(`The GitHub description is out of date.\n  shown:  ${now}\n  wanted: ${wanted}\nRun \`bun run coverage:github\` on main, then rerun this job.`)
  process.exitCode = 1
}
