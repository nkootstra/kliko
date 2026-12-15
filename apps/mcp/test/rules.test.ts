/**
 * The code rules' oxlint plugin (`scripts/oxlint/kliko.ts`) over its corpus:
 * every line of `Bad.ts` reports exactly the ids its `// expect:` comment names,
 * `Good.ts` and `Testing.ts` report nothing, and every rule the plugin defines is on.
 */
import { assert, describe, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const bad = "scripts/oxlint/fixtures/Bad.ts"
const good = "scripts/oxlint/fixtures/Good.ts"
const testing = "scripts/oxlint/fixtures/Testing.ts"
const read = (path: string) => readFileSync(new URL(path, new URL("../../../", import.meta.url)), "utf8")

const Report = Schema.Struct({
  diagnostics: Schema.Array(Schema.Struct({
    code: Schema.optional(Schema.String),
    filename: Schema.String,
    labels: Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Number }) }))
  }))
})

/** oxlint over the corpus, as the `lint` scripts run it, as `file:line` -> sorted ids. */
const lint = (files: ReadonlyArray<string>) => {
  const run = spawnSync(
    "bun",
    ["--bun", "oxlint", "-c", ".oxlintrc.json", "--report-unused-disable-directives-severity=error", "-f", "json", ...files],
    { cwd: root, encoding: "utf8" }
  )
  const report = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(run.stdout)
  const found = Arr.map(report.diagnostics, (d) => ({
    where: `${d.filename}:${d.labels[0]?.span.line ?? 0}`,
    // `kliko(cast)` -> `kliko/cast`; a disable that silences nothing has no code.
    id: d.code === undefined ? "unused-directive" : d.code.replace(/^(.+)\((.+)\)$/, "$1/$2")
  }))
  return { status: run.status, found: sorted(Arr.groupBy(found, (f) => f.where), (f) => f.id) }
}

const sorted = <A>(groups: Record.ReadonlyRecord<string, ReadonlyArray<A>>, id: (a: A) => string) =>
  Record.map(groups, (as) => Arr.sort(Arr.map(as, id), Order.String))

/** `// expect: a, b` names the ids of the next line; `// expect-this-line:` its own. */
const expected = (file: string) =>
  sorted(
    Arr.groupBy(
      Arr.flatMap(read(file).split("\n"), (line, index) => {
        const next = /^\s*\/\/ expect: (.+)$/.exec(line)
        const own = /^\s*\/\/ expect-this-line: ([\w/-]+)/.exec(line)
        const ids = next?.[1]?.split(",") ?? (own?.[1] === undefined ? [] : [own[1]])
        const where = `${file}:${next ? index + 2 : index + 1}`
        return Arr.map(ids, (id) => ({ where, id: id.trim() }))
      }),
      (e) => e.where
    ),
    (e) => e.id
  )

const config = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
  rules: Schema.Record(Schema.String, Schema.String)
})))(read(".oxlintrc.json"))

describe("code rules (oxlint)", () => {
  it.effect("Bad.ts reports exactly the expected ids on each line", () =>
    Effect.sync(() => {
      const { found, status } = lint([bad])
      assert.strictEqual(status, 1)
      assert.deepStrictEqual(found, expected(bad))
    }))

  it.effect("Good.ts reports nothing", () =>
    Effect.sync(() => {
      const { found, status } = lint([good])
      assert.deepStrictEqual(found, {})
      assert.strictEqual(status, 0)
    }))

  it.effect("Testing.ts reports nothing for what a package's Testing.ts may do", () =>
    Effect.sync(() => {
      const { found, status } = lint([testing])
      assert.deepStrictEqual(found, {})
      assert.strictEqual(status, 0)
    }))

  it.effect("a `node:` import is reported (the regex scanner this replaced never saw it)", () =>
    Effect.sync(() => {
      const line = read(bad).split("\n").indexOf(`import * as Fs from "node:fs"`) + 1
      assert.isAbove(line, 0)
      assert.deepStrictEqual(lint([bad]).found[`${bad}:${line}`], ["kliko/node"])
    }))

  it.effect("every rule the config turns on is exercised by Bad.ts", () =>
    Effect.sync(() => {
      const exercised = new Set(Arr.flatten(Record.values(expected(bad))))
      Record.keys(config.rules).forEach((rule) => assert.isTrue(exercised.has(rule), `${rule} has no bad case`))
    }))

  it.effect("every rule the plugin defines is an error in the config, and the config names no other kliko rule", () =>
    Effect.sync(() => {
      const plugin = read("scripts/oxlint/kliko.ts")
      const body = plugin.slice(plugin.indexOf("const rules = {"), plugin.indexOf("export default"))
      const defined = Arr.map([...body.matchAll(/^  (?:"([\w-]+)"|([a-z]+)): (?:rule\(|\{)/gm)], (m) => `kliko/${m[1] ?? m[2] ?? ""}`)
      assert.strictEqual(defined.length, 26)
      defined.forEach((rule) => assert.strictEqual(config.rules[rule], "error", `${rule} is on`))
      Record.keys(config.rules).filter((rule) => rule.startsWith("kliko/")).forEach((rule) =>
        assert.isTrue(defined.includes(rule), `${rule} is defined`))
    }))
})
