/**
 * The live test's host blocks share servers (Opzet's 30 hostnames resolved to 8 addresses on 17 December
 * 2026), so this project runs at most two of them at once (`maxConcurrency: 2` in `vitest.config.ts`).
 * Five blocks built the way the live test builds them must never have more than two tests running.
 */
import { describe, expect, it } from "vitest"

const running = { now: 0, peak: 0 }
const step = () => new Promise((resolve) => setTimeout(resolve, 20))

describe("blocks shaped like the live test's", () => {
  for (const name of ["a", "b", "c", "d", "e"]) {
    describe(name, { concurrent: true }, () => {
      it.each([1, 2])("%s", { concurrent: false }, async () => {
        running.now++
        running.peak = Math.max(running.peak, running.now)
        await step()
        running.now--
      })
    })
  }
})

it("never has more than two blocks running at once", () => {
  expect(running.peak).toBe(2)
})
