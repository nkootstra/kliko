import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"

const bindings = [
  "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "KLIKO_CACHE_SECRET", "KLIKO_AUTH_TOKEN",
  "KLIKO_DEFAULT_POSTCODE", "KLIKO_DEFAULT_HOUSE_NUMBER", "KLIKO_DEFAULT_HOUSE_LETTER",
  "AMSTERDAM_API_KEY", "BURGERPORTAAL_API_KEY"
]

describe("deployment credentials", () => {
  for (const file of ["ci.yml", "preview-cleanup.yml"]) {
    it(`${file} supplies secrets only to the steps that need them`, () => {
      const workflow = readFileSync(new URL(`../../../.github/workflows/${file}`, import.meta.url), "utf8")
      const steps = workflow.split(/\n(?=      - |  \w+:)/)
      const deploy = /^      - run: bun (run (deploy|destroy) --stage |scripts\/preview-sweep\.ts --apply)/
      assert.lengthOf(steps.filter((step) => deploy.test(step)), file === "ci.yml" ? 3 : 1)
      for (const step of steps) {
        const names = Array.from(step.matchAll(/secrets\.(\w+)/g), ([, name]) => name)
        if (deploy.test(step)) {
          assert.sameMembers(names, step.includes("--stage prod") ? [...bindings, "KLIKO_DOMAIN"] : bindings)
        } else {
          assert.deepStrictEqual(names, step.includes("echo \"Deployed") ? ["KLIKO_DOMAIN"] : [])
        }
      }
    })
  }
})

describe("pre-caching", () => {
  it("reaches PR previews from the repository variable, and the production deploy not at all", () => {
    const workflow = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8")
    const code = workflow.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n")
    const [settings = "", body = ""] = code.split("\njobs:\n")
    const jobs = body.split(/\n(?=  [\w-]+:\n)/)
    const job = (name: string) => jobs.find((text) => text.startsWith(`  ${name}:\n`)) ?? ""
    assert.include(job("deploy"), "bun run deploy --stage prod")
    assert.notInclude(job("deploy"), "PRECACHE")
    assert.notInclude(settings, "PRECACHE", "no workflow-wide setting passes it on")
    assert.include(job("preview"), "KLIKO_PRECACHE: ${{ vars.KLIKO_PRECACHE }}")
  })
})

describe("the required check", () => {
  const workflow = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8")
  const code = workflow.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n")
  const jobs = new Map((code.split("\njobs:\n")[1] ?? "").split(/\n(?=  [\w-]+:\n)/).map((text) => [text.slice(2, text.indexOf(":")), text]))
  const job = (name: string) => jobs.get(name) ?? ""
  const needs = (name: string) => (/^    needs: \[?([^\]\n]*)\]?$/m.exec(job(name))?.[1] ?? "").split(",").map((need) => need.trim()).filter(Boolean)
  const commands = [
    "bun run typecheck", "bun run lint", "bun run test", "bun run test:workerd",
    "bun scripts/bundle-size.ts --max-gzip=490000"
  ]
  const runs = (text: string, command: string) => new RegExp(`^      - run: ${command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( #.*)?$`, "m").test(text)

  it("waits for every lane that runs a check, and the deploys wait for it", () => {
    const lanes = needs("check")
    for (const command of commands) {
      assert.isTrue(lanes.some((lane) => runs(job(lane), command)), `${command} runs in a lane check needs`)
    }
    for (const lane of lanes) assert.deepStrictEqual(needs(lane), [], `${lane} starts at once`)
    assert.deepStrictEqual(needs("deploy"), ["check"])
    assert.deepStrictEqual(needs("preview"), ["check"])
  })

  it("passes only when every lane passed, and never skips", () => {
    const lanes = needs("check")
    assert.include(job("check"), "    if: always()")
    assert.include(job("check"), "RESULTS: ${{ join(needs.*.result, ' ') }}")
    assert.include(job("check"), `test "$RESULTS" = "${lanes.map(() => "success").join(" ")}"`)
  })

  it("runs the tests and the workerd check side by side, so neither waits for the other", () => {
    const lane = (command: string) => needs("check").filter((name) => runs(job(name), command))
    assert.lengthOf(lane("bun run test"), 1)
    assert.lengthOf(lane("bun run test:workerd"), 1)
    assert.notDeepEqual(lane("bun run test"), lane("bun run test:workerd"))
  })
})
