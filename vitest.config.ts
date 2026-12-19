import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*"],
    // `no-match` fails a run whose `-t` pattern matched no test (vitest would exit 0 having run nothing).
    reporters: ["default", "./scripts/vitest/no-match.ts"]
  }
})
