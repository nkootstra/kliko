import { fileURLToPath } from "node:url"
import { defineProject } from "vitest/config"

export default defineProject({
  resolve: {
    // Test against core's source, so core edits mark these tests as affected.
    alias: {
      "@kliko/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      // Listed first: the entry below would also catch this subpath.
      "@kliko/pdok/testing": fileURLToPath(new URL("../pdok/testing/index.ts", import.meta.url)),
      "@kliko/pdok": fileURLToPath(new URL("../pdok/src/index.ts", import.meta.url))
    }
  },
  test: {
    name: "opzet",
    include: ["test/**/*.test.ts"],
    // The live test's host blocks run side by side (`hostBlocks`): at most two at a time, because
    // Opzet's hostnames share servers (30 resolved to 8 addresses on 17 December 2026). A shared
    // server sees at most two lookups at once.
    maxConcurrency: 2
  }
})
