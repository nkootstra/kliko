/**
 * The Worker bundle Alchemy deploys, built the way `alchemy deploy` builds it: Alchemy's own `WorkerBundle` with
 * the Worker's props (its compatibility, the Effect entry with no extra exports, no `build` override, no `rules`).
 * That adds what a plain rolldown call leaves out: Alchemy's virtual entry and bridge, the workerd compatibility
 * plugins, `keepNames` and `strictExecutionOrder`. Nothing is written or uploaded; no credential is needed.
 *
 * `WorkerBundle` is not in `@alchemy.run/cloudflare`'s exports map, so this imports its source file by path. An
 * Alchemy upgrade that moves it fails here with the path it looked for, rather than measuring something else.
 *
 * A passive output plugin records each chunk's static imports and modules. It changes no output: the bundle's
 * hash is the same with and without it (checked by `apps/mcp/test/shippedBundle.test.ts`).
 *
 * Used by `bundle-size.ts` (the CI budget) and `startup.ts` (cold start in workerd).
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import type * as Path from "effect/Path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

/** The Worker's entry and props, as `apps/mcp/src/worker.ts` declares them. */
export const WORKER = {
  id: "KlikoMcp",
  main: join(root, "apps", "mcp", "src", "worker.ts"),
  compatibility: { date: "2026-11-24", flags: ["nodejs_compat"] },
  stack: { name: "kliko", stage: "prod" }
} as const

/** Where Alchemy keeps `WorkerBundle`, relative to the `@alchemy.run/cloudflare` package. */
export const WORKER_BUNDLE_SOURCE = "src/Workers/Sources/Rolldown.ts"

/** The installed `@alchemy.run/cloudflare`: its directory and version. */
const cloudflarePackage = (from: string) => {
  const pkg = join(from, "node_modules", "@alchemy.run", "cloudflare")
  const version: string = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).version
  return { dir: pkg, version }
}

/**
 * The path of Alchemy's `WorkerBundle` source under `from` (the repository root), or an error that names the
 * path and the Alchemy version when it has moved.
 */
export const workerBundleSource = (from: string = root): string => {
  const pkg = cloudflarePackage(from)
  const file = join(pkg.dir, WORKER_BUNDLE_SOURCE)
  const source = existsSync(file) ? readFileSync(file, "utf8") : ""
  if (!/export const WorkerBundle\b/.test(source)) {
    throw new Error(
      `Alchemy's WorkerBundle is not at ${WORKER_BUNDLE_SOURCE} in @alchemy.run/cloudflare ${pkg.version}. ` +
        `An Alchemy upgrade moved it: find where makeRolldownSource builds Workers and update scripts/shippedBundle.ts.`
    )
  }
  return file
}

export interface Chunk {
  readonly fileName: string
  readonly code: string
  /** Chunks this one imports statically, so they load with it. */
  readonly imports: ReadonlyArray<string>
  readonly modules: Readonly<Record<string, { readonly renderedLength: number }>>
}

export interface ShippedBundle {
  /** Every JavaScript chunk Alchemy would upload, the entry (`worker.js`) first. */
  readonly chunks: ReadonlyArray<Chunk>
  /** The chunks that load when the isolate starts: the entry and what it imports statically, transitively. */
  readonly startup: ReadonlyArray<Chunk>
  /** Alchemy's hash of the whole output, as its deploy compares it. */
  readonly hash: string
}

/** The part of Alchemy's `WorkerBundle` service used here. */
interface Bundler {
  readonly build: (options: unknown) => Effect.Effect<{
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string | Uint8Array }>
    readonly hash: string
  }, unknown>
}

interface OutputChunk {
  readonly type: string
  readonly fileName: string
  readonly isEntry: boolean
  readonly imports: ReadonlyArray<string>
  readonly modules: Record<string, { readonly renderedLength: number }>
}

/** The entry (the first chunk) and every chunk it imports statically, transitively. */
export const startupChunks = (chunks: ReadonlyArray<Chunk>): ReadonlyArray<Chunk> => {
  const byName = new Map(chunks.map((c) => [c.fileName, c]))
  const loaded = new Set<string>()
  const visit = (name: string): void => {
    if (loaded.has(name)) return
    loaded.add(name)
    for (const next of byName.get(name)?.imports ?? []) visit(next)
  }
  if (chunks[0] !== undefined) visit(chunks[0].fileName)
  return chunks.filter((c) => loaded.has(c.fileName))
}

/** Builds the Worker with Alchemy's `WorkerBundle`. `observe: false` leaves out the passive plugin. */
export const buildShippedBundle = async (options: { readonly observe?: boolean } = {}): Promise<ShippedBundle> => {
  const { WorkerBundle }: { readonly WorkerBundle: Effect.Effect<Bundler, never, FileSystem.FileSystem | Path.Path> } =
    await import(workerBundleSource())
  const seen = new Map<string, OutputChunk>()
  const observer = {
    name: "kliko-observe-chunks",
    generateBundle(_: unknown, bundle: Record<string, OutputChunk>) {
      for (const output of Object.values(bundle)) if (output.type === "chunk") seen.set(output.fileName, output)
    }
  }
  const build = Effect.gen(function*() {
    const bundler = yield* WorkerBundle
    return yield* bundler.build({
      id: WORKER.id,
      main: WORKER.main,
      compatibility: { date: WORKER.compatibility.date, flags: [...WORKER.compatibility.flags] },
      entry: { kind: "effect", exports: {} },
      stack: WORKER.stack,
      extraOptions: options.observe === false ? undefined : { output: { plugins: [observer] } },
      rules: undefined
    })
  })
  const output = await Effect.runPromise(build.pipe(Effect.provide(NodeServices.layer)))
  const chunks = output.files
    .filter((f) => f.path.endsWith(".js"))
    .map((f): Chunk => {
      const info = seen.get(f.path)
      // Without the observer's record a chunk's imports are unknown, and the startup set would silently shrink.
      if (options.observe !== false && info === undefined) {
        throw new Error(`no chunk record for ${f.path}: Alchemy no longer passes build.output.plugins to rolldown`)
      }
      return {
        fileName: f.path,
        code: typeof f.content === "string" ? f.content : new TextDecoder().decode(f.content),
        imports: info?.imports ?? [],
        modules: info?.modules ?? {}
      }
    })
  const entry = chunks[0]
  if (entry === undefined) throw new Error("Alchemy's WorkerBundle produced no JavaScript")
  if (options.observe !== false && seen.get(entry.fileName)?.isEntry !== true) {
    throw new Error(`Alchemy's first output file, ${entry.fileName}, is not the entry chunk`)
  }
  return { chunks, startup: startupChunks(chunks), hash: output.hash }
}
