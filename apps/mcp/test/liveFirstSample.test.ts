/**
 * A first sample cut off at its limit writes the homes judged so far, marked incomplete (`LiveSample.firstSample`),
 * so an admission sample of 30 to 100 homes that runs out of time still leaves its counts. These packages' live tests
 * can't run offline, so this pins, in their sources, that every sample they take is a first sample handed a
 * `progress` callback, or a recheck. Their limits are checked in each package's `liveLimits.test.ts`.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const PACKAGES = ["mijnafvalwijzer", "mijnafvalhulp", "rova", "circulus"] as const

/** The lines that take a sample neither as a first sample handing over its progress nor as a recheck. */
export const unwiredSamples = (source: string): ReadonlyArray<string> =>
  source.split("\n").flatMap((line, at) =>
    /\bsample\(/.test(line) && !/recheckSample\(/.test(line) && !/^\s*\(progress\b.*=>\s*sample\(.*,\s*progress\),?$/.test(line)
      ? [`line ${at + 1}: ${line.trim()}`]
      : []
  )

/** The lines of a tally that count the whole draw (`sampled`) instead of the homes judged: cut off, they don't add up to `tried`. */
export const countsWholeDraw = (source: string): ReadonlyArray<string> =>
  source.split("\n").flatMap((line, at) => /\bsampled\.(filter|length)\b|Arr\.\w+\(sampled, \(x\)/.test(line) ? [`line ${at + 1}: ${line.trim()}`] : [])

const sourceOf = (name: string) => readFileSync(fileURLToPath(new URL(`../../../packages/${name}/test/live.test.ts`, import.meta.url)), "utf8")

describe("the live tests' first samples write how far they got", () => {
  it.each(PACKAGES)("%s: every sample is a first sample with its progress, or a recheck", (name) => {
    const source = sourceOf(name)
    assert.deepStrictEqual(unwiredSamples(source), [])
    assert.deepStrictEqual(countsWholeDraw(source), [])
    assert.include(source, "LiveSample.firstSample(")
    assert.include(source, `from "./liveLimits.ts"`)
  })

  it("would catch a sample taken whole, and leaves a first sample and a recheck alone", () => {
    const source = [
      `const tally = yield* sample(municipality.code, yield* LiveSample.samplesWanted)`,
      `(progress: (sofar: Tally) => void) => sample(code, samples, progress),`,
      `const recheck = yield* LiveSample.recheckSample((n) => sample(entry, { code }, n))`
    ].join("\n")
    assert.deepStrictEqual(unwiredSamples(source), ["line 1: const tally = yield* sample(municipality.code, yield* LiveSample.samplesWanted)"])
  })

  it("would catch a tally that counts the whole draw, and leaves one over the homes judged alone", () => {
    const source = "withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,\nwithSuffix: Arr.filter(judged, (x) => x.hasSuffix).length,"
    assert.deepStrictEqual(countsWholeDraw(source), ["line 1: withSuffix: Arr.filter(sampled, (x) => x.hasSuffix).length,"])
  })
})
