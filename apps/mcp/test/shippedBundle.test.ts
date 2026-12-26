/**
 * The bundle CI budgets and `startup.ts` times is the one Alchemy builds for deploy: built through Alchemy's own
 * `WorkerBundle` with the Worker's props, not a hand-made rolldown call. Needs `bun run build` (the bundle reads
 * the packages' dist).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { assert, describe, it } from "vitest"
import { measure } from "../../../scripts/bundle-size.ts"
import {
  buildShippedBundle,
  type Chunk,
  compatibilitySource,
  startupChunks,
  WORKER,
  workerBundleSource
} from "../../../scripts/shippedBundle.ts"

describe("the measured Worker bundle", () => {
  it("is Alchemy's deploy bundle: its virtual Worker entry and bridge load at startup, and observing it changes nothing", async () => {
    const observed = await buildShippedBundle()
    const m = measure(observed)
    assert.include(m.moduleIds, "\0virtual:alchemy-entry:worker")
    assert.isTrue(m.moduleIds.some((id) => id.endsWith("/alchemy/lib/Workers/Workerd/WorkerBridge.js")))
    assert.strictEqual(observed.chunks[0]?.fileName, "worker.js")
    // The flags production runs with are the props plus Alchemy's defaults, not the props as written.
    assert.deepStrictEqual(observed.compatibility, {
      date: WORKER.compatibility.date,
      flags: [...WORKER.compatibility.flags, "new_module_registry"]
    })
    // The passive chunk observer must not alter what Alchemy would upload.
    const plain = await buildShippedBundle({ observe: false })
    assert.strictEqual(observed.hash, plain.hash)
  }, 120_000)

  it("uses the props worker.ts declares", () => {
    const source = readFileSync(WORKER.main, "utf8")
    const { date, flags } = WORKER.compatibility
    assert.include(source, `compatibility: { date: "${date}", flags: [${flags.map((f) => `"${f}"`).join(", ")}] }`)
    assert.include(source, `Cloudflare.Worker<KlikoMcp>()(\n  "${WORKER.id}",`)
    // The helper builds with no `build` override, no module `rules` and the bundler on, as the deploy does today.
    const props = source.slice(source.indexOf(`"${WORKER.id}",`), source.indexOf("\n  }),"))
    assert.include(props, "compatibility:")
    assert.notMatch(props, /\b(build|rules|bundle|exports|isExternal):/)
  })

  it("counts the entry and what it imports statically, not chunks reached only by a dynamic import", () => {
    const chunk = (fileName: string, imports: ReadonlyArray<string>): Chunk => ({ fileName, code: "", imports, modules: {} })
    const names = startupChunks([
      chunk("worker.js", ["a.js", "cloudflare:workers"]),
      chunk("a.js", ["b.js"]),
      chunk("b.js", []),
      chunk("deploy.js", ["a.js"])
    ]).map((c) => c.fileName)
    assert.deepStrictEqual(names, ["worker.js", "a.js", "b.js"])
  })

  it("fails with the path and the Alchemy version when an upgrade moves WorkerBundle or getCompatibility", () => {
    const root = mkdtempSync(join(tmpdir(), "kliko-alchemy-"))
    const pkg = join(root, "node_modules", "@alchemy.run", "cloudflare")
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ version: "9.9.9-moved" }))
    assert.throws(
      () => workerBundleSource(root),
      /WorkerBundle is not at src\/Workers\/Sources\/Rolldown\.ts in @alchemy\.run\/cloudflare 9\.9\.9-moved/
    )
    assert.throws(
      () => compatibilitySource(root),
      /getCompatibility is not at src\/Workers\/Compatibility\.ts in @alchemy\.run\/cloudflare 9\.9\.9-moved/
    )
  })
})
