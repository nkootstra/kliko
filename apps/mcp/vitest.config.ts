import { fileURLToPath } from "node:url"
import { defineProject } from "vitest/config"

export default defineProject({
  resolve: {
    // Test against the packages' source, so their edits mark these tests as affected.
    alias: {
      "@kliko/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
      "@kliko/twentemilieu": fileURLToPath(new URL("../../packages/twentemilieu/src/index.ts", import.meta.url))
    }
  },
  test: { name: "mcp", include: ["test/**/*.test.ts"] }
})
