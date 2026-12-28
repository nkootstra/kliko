/**
 * The Worker's bundle, measured: bytes (raw and gzip) and each package's share, for what loads at startup (the
 * entry chunk and every chunk it imports statically; chunks reached only by a dynamic import are deploy-time code
 * that never loads in the Worker). Built by Alchemy's own `WorkerBundle` with the deploy's props (see
 * `shippedBundle.ts`), so this is the program `alchemy deploy` would upload, reconstructed locally: nothing is
 * uploaded. Gzip is summed per file, since each chunk is its own module.
 *
 *   bun scripts/bundle-size.ts [--max-gzip=<bytes>]     (after `bun run build`)
 *
 * With `--max-gzip`, exits non-zero when the startup code's gzip is larger.
 */
import { gzipSync } from "node:zlib"
import { buildShippedBundle, type ShippedBundle } from "./shippedBundle.ts"

export interface Measure {
  readonly chunks: { readonly startup: number; readonly deployOnly: number }
  readonly bytes: number
  readonly gzip: number
  readonly modules: number
  /** Module ids in the startup chunks. */
  readonly moduleIds: ReadonlyArray<string>
  /** Rendered bytes per package, largest first. */
  readonly shares: ReadonlyArray<readonly [string, number]>
}

const packageOf = (id: string): string => {
  const local = id.match(/\/(packages|apps)\/([^/]+)\//)
  if (local) return local[1] === "apps" ? `apps/${local[2]}` : `@kliko/${local[2]}`
  const dep = id.match(/node_modules\/\.bun\/(@?[^@/]+(?:\+[^@/]+)?)@/)
  return dep?.[1] === undefined ? "other" : dep[1].replace("+", "/")
}

export const measure = (bundle: ShippedBundle): Measure => {
  const { startup } = bundle
  const moduleIds = startup.flatMap((c) => Object.keys(c.modules))
  const shares: Record<string, number> = {}
  for (const c of startup) {
    for (const [id, m] of Object.entries(c.modules)) shares[packageOf(id)] = (shares[packageOf(id)] ?? 0) + m.renderedLength
  }
  return {
    chunks: { startup: startup.length, deployOnly: bundle.chunks.length - startup.length },
    bytes: startup.reduce((n, c) => n + Buffer.byteLength(c.code), 0),
    gzip: startup.reduce((n, c) => n + gzipSync(c.code).length, 0),
    modules: moduleIds.length,
    moduleIds,
    shares: Object.entries(shares).sort((a, b) => b[1] - a[1])
  }
}

if (import.meta.main) {
  const m = measure(await buildShippedBundle())
  console.log(JSON.stringify({ chunks: m.chunks, bytes: m.bytes, gzip: m.gzip, modules: m.modules }))
  for (const [name, bytes] of m.shares) console.log(String(bytes).padStart(9), name)
  const max = process.argv.find((a) => a.startsWith("--max-gzip="))
  if (max !== undefined && m.gzip > Number(max.slice("--max-gzip=".length))) {
    console.error(`over budget: ${m.gzip} bytes gzip, budget ${max.slice("--max-gzip=".length)}`)
    process.exit(1)
  }
}
