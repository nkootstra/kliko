/**
 * The live test's host blocks share servers (Opzet's 30 hostnames resolved to 8 addresses on 17 December
 * 2026), so this project runs at most two of them at once (`maxConcurrency: 2` in `vitest.config.ts`), and
 * within a block, one host's municipalities one after another. Five blocks built the way the live test builds
 * them (`it.live.each` from `@effect/vitest`, options last, inside a concurrent `describe`) must never have more
 * than two tests running, nor two of one block.
 */
import { describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { expect, it as vitestIt } from "vitest"

const NAMES = ["a", "b", "c", "d", "e"] as const
const running = { now: 0, peak: 0 }
const inBlock: Record<string, { now: number; peak: number }> = Object.fromEntries(NAMES.map((name) => [name, { now: 0, peak: 0 }]))

describe("blocks shaped like the live test's", () => {
  for (const name of NAMES) {
    describe(name, { concurrent: true }, () => {
      it.live.each([1, 2, 3])("%s", () =>
        Effect.gen(function*() {
          const block = inBlock[name] ?? { now: 0, peak: 0 }
          running.now++
          block.now++
          running.peak = Math.max(running.peak, running.now)
          block.peak = Math.max(block.peak, block.now)
          yield* Effect.sleep("20 millis")
          running.now--
          block.now--
        }), { timeout: 5_000, concurrent: false })
    })
  }
})

vitestIt("never has more than two blocks running at once, and they do run side by side", () => {
  expect(running.peak).toBe(2)
})

vitestIt("runs one host's municipalities one after another: never two tests of one block at once", () => {
  expect(Object.values(inBlock).map((block) => block.peak)).toEqual(NAMES.map(() => 1))
})
