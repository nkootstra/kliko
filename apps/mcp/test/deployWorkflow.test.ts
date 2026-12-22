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
      const deploy = /^      - run: bun run (deploy|destroy) --stage /
      assert.lengthOf(steps.filter((step) => deploy.test(step)), file === "ci.yml" ? 2 : 1)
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
