/**
 * `scripts/step-latency.ts`: the p50, p99 and max per collector and step that
 * can inform step deadlines, read from `tool call` log lines in the
 * shapes `wrangler tail --format json` and a Workers Logs export give them.
 * Every line here is made up: fake sources, no address.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { jsonValues, markdown, parseLookup, percentile, report, timedLookups } from "../../../scripts/step-latency.ts"

/** A `tool call` line's fields, as `CallLog.logged` writes them. */
const line = (lookups: ReadonlyArray<string>) => ({
  tool: "get_next_pickup",
  caller: "guest",
  ending: "answered",
  toolError: false,
  code: null,
  ms: 900,
  lookups,
  upstream: { requests: 1, ok: 1 }
})

/** One `wrangler tail --format json` event: Effect's default logger passes the fields as console.log's last argument. */
const tailEvent = (lookups: ReadonlyArray<string>) => ({
  outcome: "ok",
  scriptName: "kliko",
  logs: [{ message: ["[12:00:00.000] INFO (#12):", "tool call", line(lookups)], level: "log", timestamp: 0 }],
  exceptions: []
})

describe("step latency from the tool call lines", () => {
  it.effect("reads a lookup's source, step, outcome and time; a store hit or anything else has none", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(parseLookup("hvc schedule miss 812ms"), { source: "hvc", kind: "schedule", outcome: "miss", ms: 812 })
      assert.deepStrictEqual(parseLookup("pdok municipality shared 3ms"), { source: "pdok", kind: "municipality", outcome: "shared", ms: 3 })
      assert.isUndefined(parseLookup("hvc schedule hit"))
      assert.isUndefined(parseLookup("hvc schedule miss"))
      assert.isUndefined(parseLookup("hvc schedule sideways 12ms"))
    }))

  it.effect("finds the lines in wrangler tail's pretty-printed events, one after another, and in an export a line each", () =>
    Effect.sync(() => {
      const tail = [tailEvent(["a address miss 100ms", "a schedule hit"]), tailEvent(["a address shared 40ms"])]
        .map((e) => JSON.stringify(e, null, 2)).join("\n")
      assert.deepStrictEqual(jsonValues(tail).flatMap(timedLookups).map((t) => t.ms), [100, 40])
      // An export with the fields under its own keys, a line each, one holding the line as JSON text; noise skipped.
      const exported = [
        JSON.stringify({ $metadata: { level: "info" }, source: line(["b schedule miss 7ms"]) }),
        "not json at all",
        JSON.stringify({ message: JSON.stringify(line(["b schedule stale 9ms"])) })
      ].join("\n")
      assert.deepStrictEqual(jsonValues(exported).flatMap(timedLookups).map((t) => `${t.outcome} ${t.ms}`), ["miss 7", "stale 9"])
      // A whole JSON array is one value.
      assert.lengthOf(jsonValues(JSON.stringify([tailEvent(["c address miss 1ms"])])).flatMap(timedLookups), 1)
    }))

  it.effect("p50, p99 and max by nearest rank, per collector and step, slowest p99 first, with outcomes counted", () =>
    Effect.sync(() => {
      const ms = Array.from({ length: 100 }, (_, i) => i + 1)
      assert.deepStrictEqual([percentile(ms, 50), percentile(ms, 99), percentile([7], 99), percentile([], 50)], [50, 99, 7, 0])
      const rows = report([
        ...ms.map((n) => ({ source: "slow", kind: "schedule", outcome: n === 100 ? "fail" : "miss", ms: n * 100 })),
        { source: "fast", kind: "address", outcome: "miss", ms: 5 },
        { source: "fast", kind: "address", outcome: "shared", ms: 3 }
      ])
      assert.deepStrictEqual(rows, [
        { source: "slow", kind: "schedule", count: 100, outcomes: { miss: 99, fail: 1 }, p50: 5000, p99: 9900, max: 10000 },
        { source: "fast", kind: "address", count: 2, outcomes: { miss: 1, shared: 1 }, p50: 3, p99: 5, max: 5 }
      ])
      assert.include(markdown(rows), "| slow | schedule | 100 | fail 1, miss 99 | 5000 | 9900 | 10000 |")
    }))

  it.effect("separates cold fetches from waits, failures, stale and uncached results", () =>
    Effect.sync(() => {
      const timed = timedLookups(line([
        ...Array.from({ length: 100 }, (_, i) => `a schedule miss ${100 - i}ms`),
        "a schedule shared 2ms", "a schedule fail 9000ms", "a schedule stale 5000ms",
        "a schedule uncached 800ms", "a schedule hit", "a address miss 1ms", "b schedule miss 3ms"
      ]))
      const rows = report(timed, { byOutcome: true })
      assert.deepStrictEqual(rows.map((r) => [r.source, r.kind, r.outcomes, r.p95, r.p99]), [
        ["a", "schedule", { fail: 1 }, 9000, 9000],
        ["a", "schedule", { stale: 1 }, 5000, 5000],
        ["a", "schedule", { uncached: 1 }, 800, 800],
        ["a", "schedule", { miss: 100 }, 95, 99],
        ["b", "schedule", { miss: 1 }, 3, 3],
        ["a", "schedule", { shared: 1 }, 2, 2],
        ["a", "address", { miss: 1 }, 1, 1]
      ])
      assert.include(markdown(rows), "| a | schedule | 100 | miss 100 | 50 | 95 | 99 | 100 |")
      assert.include(markdown(rows), "fewer than 100")
      assert.notInclude(markdown(report(timed)), "p95")
    }))
})
