/**
 * Enforces the AGENTS.md application-code rules on `packages/<pkg>/src` and
 * `apps/<app>/src`. Run with `bun scripts/check-rules.ts` (the `lint` task).
 *
 * It is a line scanner, not a parser: comments are skipped and a line can opt
 * out with a trailing `// rules-allow: <rule> (<reason>)`, which should be rare
 * and is listed in the output so reviews see it.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"

interface Rule {
  readonly id: string
  readonly pattern: RegExp
  readonly why: string
}

const rules: ReadonlyArray<Rule> = [
  { id: "async", pattern: /(^|[^.\w$])(async|await)\b/, why: "use Effect.gen" },
  { id: "try-catch", pattern: /\btry\s*\{|\}\s*catch\b|(^|[^.\w])catch\s*\(/, why: "use typed errors and Effect.catchTag" },
  { id: "fetch", pattern: /(^|[^.\w])fetch\s*\(/, why: "use HttpClient" },
  { id: "promise", pattern: /\bPromise\b|\.then\s*\(/, why: "no Promises outside the Worker boundary" },
  { id: "throw", pattern: /\bthrow\b/, why: "fail in the error channel" },
  { id: "any", pattern: /:\s*any\b|<any>|\bas any\b|Array<any>/, why: "no any" },
  { id: "cast", pattern: /\bas (?!const\b)[A-Za-z_{[(]/, why: "decode with Schema instead of casting" },
  { id: "process-env", pattern: /process\.env/, why: "read configuration through Config" },
  { id: "date", pattern: /new Date\b|Date\.now\(/, why: "use Clock / DateTime" },
  { id: "switch", pattern: /\bswitch\s*\(/, why: "use Match" },
  { id: "bun", pattern: /\bBun\.|from "bun"|@effect\/platform-bun/, why: "application code must run on workerd" },
  { id: "node", pattern: /from "node:|@effect\/platform-node/, why: "application code must run on workerd" },
  { id: "data-error", pattern: /Data\.TaggedError|Data\.Error\b/, why: "typed errors use Schema.TaggedError" },
  { id: "tag-compare", pattern: /\._tag\s*[!=]==|[!=]==\s*[\w.]*\._tag\b/, why: "use Match, $match, $is or catchTag" },
  { id: "mutable-collection", pattern: /\bnew (Map|Set|WeakMap)\b/, why: "use effect/Array, Record, HashMap or HashSet" },
  { id: "loop", pattern: /\b(for|while)\s*\(/, why: "use effect/Array combinators or Effect.forEach" },
  { id: "let", pattern: /(^|[^.\w$])let\s/, why: "bind once with const" },
  { id: "native-sort", pattern: /(?<!\b(?:Arr|Array|Chunk))\.sort\(|\.localeCompare\(/, why: "sort with Arr.sort and an Order" },
  {
    id: "unbounded-body",
    pattern: /\b(response|res|r)\.(text|json|arrayBuffer)\b/,
    why: "read upstream bodies with Upstream.readText/readJson (a size cap), or a streamed read with its own cap"
  },
  { id: "die-message", pattern: /Effect\.die\(\s*["'`]/, why: "fail with a typed error, or die with an Error built for it" }
]

/** Strips comments and string contents so patterns only see code. */
const codeOf = (line: string, inBlockComment: boolean): { code: string; inBlockComment: boolean } => {
  let code = ""
  let block = inBlockComment
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    const next = line[i + 1]
    if (block) {
      if (c === "*" && next === "/") {
        block = false
        i++
      }
      continue
    }
    if (quote !== null) {
      if (c === "\\") {
        i++
      } else if (c === quote) {
        quote = null
        code += c
      }
      continue
    }
    if (c === "/" && next === "/") break
    if (c === "/" && next === "*") {
      block = true
      i++
      continue
    }
    if (c === "\"" || c === "'" || c === "`") {
      quote = c
      code += c
      continue
    }
    code += c ?? ""
  }
  return { code, inBlockComment: block }
}

/** Import and export lines legitimately contain `as` (namespace imports). */
const isModuleLine = (code: string) =>
  /^\s*(import|export)\b.*\bfrom\s+["']/.test(code) ||
  /^\s*export \* as /.test(code) ||
  // a renamed specifier inside a multi-line import/export list
  /^\s*(type\s+)?[A-Za-z_$][\w$]* as [A-Za-z_$][\w$]*,?\s*$/.test(code)

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..")

  // Inside a package, check its own src; at the repo root, check every package.
  const cwdSrc = path.resolve("src")
  const roots: Array<string> = path.resolve(".") !== root && (yield* fs.exists(cwdSrc)) ? [cwdSrc] : []
  for (const group of roots.length > 0 ? [] : ["packages", "apps"]) {
    const groupDir = path.join(root, group)
    if (!(yield* fs.exists(groupDir))) continue
    for (const name of yield* fs.readDirectory(groupDir)) {
      const src = path.join(groupDir, name, "src")
      if (yield* fs.exists(src)) roots.push(src)
    }
  }

  const files = (yield* Effect.forEach(roots, (dir) =>
    fs.readDirectory(dir, { recursive: true }).pipe(Effect.map((entries) => entries.map((entry) => path.join(dir, entry))))
  )).flat().filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))

  const violations: Array<string> = []
  const allowed: Array<string> = []
  for (const file of files) {
    const lines = (yield* fs.readFileString(file)).split("\n")
    let inBlockComment = false
    lines.forEach((line, index) => {
      const result = codeOf(line, inBlockComment)
      inBlockComment = result.inBlockComment
      const allow = /\/\/ rules-allow: ([\w-]+)/.exec(line)?.[1]
      for (const rule of rules) {
        if (rule.id === "cast" && isModuleLine(result.code)) continue
        if (!rule.pattern.test(result.code)) continue
        const where = `${path.relative(root, file)}:${index + 1}`
        if (allow === rule.id) allowed.push(`${where} [${rule.id}] ${line.trim()}`)
        else violations.push(`${where} [${rule.id}] ${rule.why}: ${line.trim()}`)
      }
    })
  }

  for (const entry of allowed) yield* Console.log(`allowed  ${entry}`)
  if (violations.length > 0) {
    for (const entry of violations) yield* Console.error(entry)
    return yield* Effect.fail(`${violations.length} rule violation(s) in ${files.length} files`)
  }
  yield* Console.log(`rules ok: ${files.length} files checked`)
})

program.pipe(Effect.provide(BunServices.layer), BunRuntime.runMain)
