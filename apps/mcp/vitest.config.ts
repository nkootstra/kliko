import { fileURLToPath } from "node:url"
import { defineProject } from "vitest/config"

export default defineProject({
  resolve: {
    // Test against the packages' source, so their edits mark these tests as affected.
    alias: {
      "@kliko/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
      "@kliko/mijnafvalwijzer": fileURLToPath(new URL("../../packages/mijnafvalwijzer/src/index.ts", import.meta.url)),
      "@kliko/opzet": fileURLToPath(new URL("../../packages/opzet/src/index.ts", import.meta.url)),
      "@kliko/pdok": fileURLToPath(new URL("../../packages/pdok/src/index.ts", import.meta.url)),
      "@kliko/afvalinfolijn": fileURLToPath(new URL("../../packages/afvalinfolijn/src/index.ts", import.meta.url)),
      "@kliko/amsterdam": fileURLToPath(new URL("../../packages/amsterdam/src/index.ts", import.meta.url)),
      "@kliko/circulus": fileURLToPath(new URL("../../packages/circulus/src/index.ts", import.meta.url)),
      "@kliko/deafvalapp": fileURLToPath(new URL("../../packages/deafvalapp/src/index.ts", import.meta.url)),
      "@kliko/burgerportaal": fileURLToPath(new URL("../../packages/burgerportaal/src/index.ts", import.meta.url)),
      "@kliko/irado": fileURLToPath(new URL("../../packages/irado/src/index.ts", import.meta.url)),
      "@kliko/reinis": fileURLToPath(new URL("../../packages/reinis/src/index.ts", import.meta.url)),
      "@kliko/omrin": fileURLToPath(new URL("../../packages/omrin/src/index.ts", import.meta.url)),
      "@kliko/mijnafvalhulp": fileURLToPath(new URL("../../packages/mijnafvalhulp/src/index.ts", import.meta.url)),
      "@kliko/icalendar": fileURLToPath(new URL("../../packages/icalendar/src/index.ts", import.meta.url)),
      "@kliko/montferland": fileURLToPath(new URL("../../packages/montferland/src/index.ts", import.meta.url)),
      "@kliko/straatbeeld": fileURLToPath(new URL("../../packages/straatbeeld/src/index.ts", import.meta.url)),
      "@kliko/klikogroep": fileURLToPath(new URL("../../packages/klikogroep/src/index.ts", import.meta.url)),
      "@kliko/rd4": fileURLToPath(new URL("../../packages/rd4/src/index.ts", import.meta.url)),
      "@kliko/rova": fileURLToPath(new URL("../../packages/rova/src/index.ts", import.meta.url)),
      "@kliko/ximmio": fileURLToPath(new URL("../../packages/ximmio/src/index.ts", import.meta.url))
    }
  },
  // Time is virtual in tests, so this only stops a hang: a property test on a busy CI machine can pass 5 s.
  test: { name: "mcp", include: ["test/**/*.test.ts"], testTimeout: 30_000 }
})
