import { fileURLToPath } from "node:url"
import { defineProject } from "vitest/config"

export default defineProject({
  resolve: {
    // Test against core's source, so core edits mark these tests as affected.
    alias: {
      "@kliko/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
      // For the Leusden cross-check only (`test/live-crosscheck.test.ts`).
      "@kliko/mijnafvalwijzer": fileURLToPath(new URL("../mijnafvalwijzer/src/index.ts", import.meta.url)),
      // Listed first: the entry below would also catch this subpath.
      "@kliko/pdok/testing": fileURLToPath(new URL("../pdok/testing/index.ts", import.meta.url)),
      "@kliko/pdok": fileURLToPath(new URL("../pdok/src/index.ts", import.meta.url))
    }
  },
  test: {
    name: "rova",
    include: ["test/**/*.test.ts"],
    // Time is virtual in tests, so this only stops a hang: a property test on a busy CI machine can pass 5 s.
    testTimeout: 30_000
  }
})
