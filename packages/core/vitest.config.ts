import { defineProject } from "vitest/config"

export default defineProject({
  test: {
    name: "core",
    include: ["test/**/*.test.ts"],
    // Time is virtual in tests, so this only stops a hang: a property test on a busy CI machine can pass 5 s.
    testTimeout: 30_000
  }
})
