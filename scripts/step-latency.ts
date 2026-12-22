/**
 * How long each collector's steps wait on upstream in production: p50, p99 and
 * max per collector (or locator) and step, from the Worker's `tool call` log
 * lines. Each lookup there reads `<source> <kind> <outcome>[ <ms>ms]`
 * (`apps/mcp/src/CallLog.ts`); a store hit has no time and is left out.
 * Use `--by-outcome` to separate results and include p95. With fewer than 100
 * samples, nearest-rank p99 equals the maximum.
 *
 *   bunx wrangler tail <worker> --format json > tail.json   (then Ctrl-C)
 *   bun scripts/step-latency.ts tail.json [more files...] [--by-outcome] [--json]
 *   bun scripts/step-latency.ts < export.json
 *
 * Input: `wrangler tail --format json` output (one pretty-printed event after
 * another), a Workers Logs export (a JSON array or one JSON value a line), or
 * anything else holding the line's fields. Each value is searched for objects
 * with `tool` and `lookups`, so the export's shape does not matter; a field
 * that holds JSON as text is read too. Text that is not JSON is skipped.
 *
 * Output: counts and milliseconds only. The lines hold no address, key or
 * argument (see "Logs and spans" in docs/ARCHITECTURE.md), and nothing here
 * prints anything but a source, a step, an outcome and numbers.
 */
import { readFileSync } from "node:fs"

/** One timed lookup: which collector or locator, which step, how it ended, how long it waited. */
export interface Timed {
  readonly source: string
  readonly kind: string
  readonly outcome: string
  readonly ms: number
}

/** One row of the report: a collector's step, its timed lookups by outcome, and their spread. */
export interface Row {
  readonly source: string
  readonly kind: string
  readonly count: number
  readonly outcomes: Readonly<Record<string, number>>
  readonly p50: number
  readonly p95?: number
  readonly p99: number
  readonly max: number
}

const LOOKUP = /^(\S+) (address|schedule|municipality) (miss|shared|stale|fail|uncached) (\d+)ms$/

/** A lookup string's parts, if it carries a time. */
export const parseLookup = (text: string): Timed | undefined => {
  const match = LOOKUP.exec(text)
  if (match === null) return undefined
  const [, source, kind, outcome, ms] = match
  return source && kind && outcome && ms ? { source, kind, outcome, ms: Number(ms) } : undefined
}

/** Every JSON value in `text`: a whole document, or values one after another (pretty-printed or a line each). */
export const jsonValues = (text: string): Array<unknown> => {
  try {
    return [JSON.parse(text)]
  } catch {
    // Values one after another: cut at each top-level object or array that closes.
  }
  const values: Array<unknown> = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === "\"") inString = false
      continue
    }
    if (c === "\"" && depth > 0) inString = true
    else if (c === "{" || c === "[") {
      if (depth === 0) start = i
      depth++
    } else if ((c === "}" || c === "]") && depth > 0) {
      depth--
      if (depth === 0) {
        try {
          values.push(JSON.parse(text.slice(start, i + 1)))
        } catch {
          // Not JSON after all: skipped.
        }
      }
    }
  }
  return values
}

/** Every timed lookup in the `tool call` lines anywhere in `value`. */
export const timedLookups = (value: unknown): Array<Timed> => {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed.startsWith("{") || trimmed.startsWith("[") ? jsonValues(trimmed).flatMap(timedLookups) : []
  }
  if (Array.isArray(value)) return value.flatMap(timedLookups)
  if (value === null || typeof value !== "object") return []
  const record = value as Record<string, unknown>
  const lookups = record["lookups"]
  if (typeof record["tool"] === "string" && Array.isArray(lookups)) {
    return lookups.flatMap((l) => {
      const timed = typeof l === "string" ? parseLookup(l) : undefined
      return timed === undefined ? [] : [timed]
    })
  }
  return Object.values(record).flatMap(timedLookups)
}

/** The `p`th percentile by nearest rank (p50 of 1..100 is 50, p99 is 99). */
export const percentile = (sorted: ReadonlyArray<number>, p: number): number =>
  sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0

/** One row per collector and step, slowest p99 first. */
export const report = (timed: ReadonlyArray<Timed>, { byOutcome = false } = {}): Array<Row> => {
  const groups = new Map<string, Array<Timed>>()
  for (const t of timed) {
    const key = `${t.source}\u0000${t.kind}\u0000${byOutcome ? t.outcome : ""}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [t])
    else group.push(t)
  }
  return [...groups.values()].map((all): Row => {
    const ms = all.map((t) => t.ms).sort((a, b) => a - b)
    const outcomes: Record<string, number> = {}
    for (const t of all) outcomes[t.outcome] = (outcomes[t.outcome] ?? 0) + 1
    const first = all[0]
    return {
      source: first?.source ?? "",
      kind: first?.kind ?? "",
      count: all.length,
      outcomes,
      p50: percentile(ms, 50),
      ...(byOutcome ? { p95: percentile(ms, 95) } : {}),
      p99: percentile(ms, 99),
      max: ms[ms.length - 1] ?? 0
    }
  }).sort((a, b) => b.p99 - a.p99 || a.source.localeCompare(b.source) || a.kind.localeCompare(b.kind))
}

/** The report as a Markdown table. */
export const markdown = (rows: ReadonlyArray<Row>, split = rows.some((r) => r.p95 !== undefined)): string => {
  return [
    `| Source | Step | Timed lookups | Outcomes | p50 ms |${split ? " p95 ms |" : ""} p99 ms | max ms |`,
    `| --- | --- | ---: | --- | ---: |${split ? " ---: |" : ""} ---: | ---: |`,
    ...rows.map((r) =>
      `| ${r.source} | ${r.kind} | ${r.count} | ${
        Object.entries(r.outcomes).sort(([a], [b]) => a.localeCompare(b)).map(([o, n]) => `${o} ${n}`).join(", ")
      } | ${r.p50} |${split ? ` ${r.p95 ?? ""} |` : ""} ${r.p99} | ${r.max} |`
    ),
    ...(split ? ["", "With fewer than 100 timed lookups in a row, nearest-rank p99 equals the maximum."] : [])
  ].join("\n")
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const files = args.filter((a) => !a.startsWith("--"))
  const texts = files.length > 0 ? files.map((f) => readFileSync(f, "utf8")) : [readFileSync(0, "utf8")]
  const timed = texts.flatMap((text) => jsonValues(text).flatMap(timedLookups))
  const byOutcome = args.includes("--by-outcome")
  const rows = report(timed, { byOutcome })
  if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2))
  else {
    console.log(`${timed.length} timed lookups (store hits have no time and are left out).\n`)
    console.log(markdown(rows, byOutcome))
  }
}
