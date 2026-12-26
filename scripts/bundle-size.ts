/**
 * The Worker's bundle, measured: bytes (raw and gzip) and each package's share,
 * for what loads at startup (the entry chunk and every chunk it imports
 * statically; chunks reached only by a dynamic import are deploy-time code
 * that never loads in the Worker). Bundled with the rolldown Alchemy itself
 * uses, as Alchemy does by default (`minify: "dce-only"`), with workerd's
 * conditions. An approximation of Alchemy's bundle, not the bundle itself:
 * Alchemy adds its own plugins.
 *
 *   bun scripts/bundle-size.ts [entry] [--minify] [--max-gzip=<bytes>]
 *
 * With `--max-gzip`, exits non-zero when the startup code's gzip is larger.
 */
import { dirname } from "node:path"
import { gzipSync } from "node:zlib"

const alchemy = dirname(Bun.resolveSync("alchemy/package.json", process.cwd()))
const { rolldown } = await import(Bun.resolveSync("rolldown", alchemy))

const entry = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "apps/mcp/src/worker.ts"
const minify = process.argv.includes("--minify") ? true : "dce-only"

interface Chunk {
  readonly type: "chunk"
  readonly fileName: string
  readonly code: string
  readonly isEntry: boolean
  readonly imports: ReadonlyArray<string>
  readonly modules: Record<string, { readonly renderedLength: number }>
}

const bundle = await rolldown({
  input: entry,
  platform: "browser",
  resolve: { conditionNames: ["workerd", "worker", "browser", "import", "module", "default"] },
  external: [/^cloudflare:/, /^node:/],
  logLevel: "silent"
})
const out = await bundle.generate({ format: "esm", minify })
const chunks: ReadonlyArray<Chunk> = out.output.filter((o: { type: string }) => o.type === "chunk")
const byName = new Map(chunks.map((c) => [c.fileName, c]))
const loaded = new Set<string>()
const visit = (name: string): void => {
  if (loaded.has(name)) return
  loaded.add(name)
  for (const next of byName.get(name)?.imports ?? []) visit(next)
}
for (const c of chunks.filter((c) => c.isEntry)) visit(c.fileName)
const startup = chunks.filter((c) => loaded.has(c.fileName))
const code = startup.map((c) => c.code).join("\n")

const packageOf = (id: string): string => {
  const local = id.match(/\/(packages|apps)\/([^/]+)\//)
  if (local) return local[1] === "apps" ? `apps/${local[2]}` : `@kliko/${local[2]}`
  const dep = id.match(/node_modules\/\.bun\/(@?[^@/]+(?:\+[^@/]+)?)@/)
  return dep?.[1] === undefined ? "other" : dep[1].replace("+", "/")
}
const shares: Record<string, number> = {}
for (const c of startup) for (const [id, m] of Object.entries(c.modules)) shares[packageOf(id)] = (shares[packageOf(id)] ?? 0) + m.renderedLength

console.log(JSON.stringify({
  minify,
  chunks: { startup: startup.length, deployOnly: chunks.length - startup.length },
  bytes: code.length,
  gzip: gzipSync(code).length,
  modules: startup.reduce((n, c) => n + Object.keys(c.modules).length, 0)
}))
for (const [name, bytes] of Object.entries(shares).sort((a, b) => b[1] - a[1])) console.log(String(bytes).padStart(9), name)
const max = process.argv.find((a) => a.startsWith("--max-gzip="))
if (max !== undefined && gzipSync(code).length > Number(max.slice("--max-gzip=".length))) {
  console.error(`over budget: ${gzipSync(code).length} bytes gzip, budget ${max.slice("--max-gzip=".length)}`)
  process.exit(1)
}
