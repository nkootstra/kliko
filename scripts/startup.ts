/**
 * What a cold isolate costs, measured on the bundle Alchemy builds for deploy (`shippedBundle.ts`) and served in
 * the installed workerd, the runtime Cloudflare deploys to, with the compatibility date and flags the deploy sends
 * (Alchemy's `getCompatibility`, so `new_module_registry` too). A script to run by hand, not a CI gate: the figures
 * move with the machine and its load, so compare a change with main in the same session.
 *
 *   bun scripts/startup.ts [--no-providers]     (after `bun run build`; RUNS=9 by default)
 *
 * Each run starts a fresh workerd and reports two figures, as medians over RUNS runs, each minus the same figure
 * for a one-line Worker started the same way (runs interleaved):
 *   - module load: spawn until workerd says it is listening (it loads and evaluates the modules first);
 *   - first request: the first MCP `initialize`, which builds the Worker's layers.
 * workerd's clock stands still while code runs, so the Worker cannot time itself; these are timed from outside.
 *
 * Nothing leaves the machine: KV and the guest limit are local stubs and every outbound request gets a 503. The
 * cache secret and the BurgerPortaal key are placeholders (the key so its collectors build as in production).
 *
 * Then, unless `--no-providers`, each provider package's marginal cost in V8 (Node, unbundled, from apps/mcp):
 * every other provider imported and built first, then the one measured, as in the Worker where the shared code is
 * already paid for. An upper bound for one package, not a cold-start figure.
 */
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import workerd from "workerd"
import { buildShippedBundle } from "./shippedBundle.ts"

const RUNS = Number(process.env.RUNS ?? 9)
const PLACEHOLDERS = {
  KLIKO_CACHE_SECRET: "startup-measure-placeholder-not-a-secret",
  BURGERPORTAAL_API_KEY: "startup-measure-not-a-key"
}

const median = (xs: ReadonlyArray<number>): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? Number.NaN
const round = (ms: number) => Math.round(ms * 10) / 10

const stubs = {
  "trivial.js": `export default { fetch() { return new Response("{}") } }`,
  "deny.js": `export default { fetch() { return new Response("offline", { status: 503 }) } }`,
  "kv.js": `const values = new Map()
export default { async fetch(request) {
  const key = decodeURIComponent(new URL(request.url).pathname.split("/").pop())
  if (request.method === "GET") { const v = values.get(key); return v === undefined ? new Response(null, { status: 404 }) : new Response(v) }
  if (request.method === "PUT") { values.set(key, await request.text()); return new Response(null) }
  if (request.method === "DELETE") { values.delete(key); return new Response(null) }
  return new Response(null, { status: 405 }) } }`,
  "limiter.js": `import { WorkerEntrypoint } from "cloudflare:workers"
export default class extends WorkerEntrypoint { async limit() { return { success: true } } fetch() { return new Response("") } }`
}

const dir = await mkdtemp(join(tmpdir(), "kliko-startup-"))
const servers = new Set<ReturnType<typeof Bun.spawn>>()

const workerdRuns = async () => {
  const bundle = await buildShippedBundle()
  await mkdir(join(dir, "kliko"))
  for (const chunk of bundle.chunks) await writeFile(join(dir, "kliko", chunk.fileName), chunk.code)
  for (const [name, code] of Object.entries(stubs)) await writeFile(join(dir, name), code)

  const { date, flags } = bundle.compatibility
  const compat = `compatibilityDate = "${date}", compatibilityFlags = [${flags.map((f) => `"${f}"`).join(", ")}]`
  const stub = (name: string) => `(name = "${name.replace(".js", "")}", worker = (modules = [(name = "${name}", esModule = embed "${name}")], ${compat}))`
  const config = (port: number, kliko: boolean) => {
    const modules = kliko
      ? bundle.chunks.map((c) => `(name = "${c.fileName}", esModule = embed "kliko/${c.fileName}")`).join(", ")
      : `(name = "worker.js", esModule = embed "trivial.js")`
    const bindings = kliko
      ? `bindings = [(name = "Cache", kvNamespace = "kv"), (name = "GUEST_LIMIT", service = "limiter"), ${
        Object.entries(PLACEHOLDERS).map(([name, value]) => `(name = "${name}", text = "${value}")`).join(", ")
      }],`
      : ""
    return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = (modules = [${modules}], ${compat}, globalOutbound = "deny", ${bindings})),
    ${stub("deny.js")}, ${stub("kv.js")}, ${stub("limiter.js")},
  ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")],
);`
  }

  const initialize = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "startup", version: "0" } }
  })
  const post = (port: number) =>
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: initialize
    })

  const once = async (kliko: boolean) => {
    const port = 19_000 + Math.floor(Math.random() * 1_000)
    const file = join(dir, `config-${port}.capnp`)
    await writeFile(file, config(port, kliko))
    const start = performance.now()
    const server = Bun.spawn([workerd, "serve", file], { stdout: "ignore", stderr: "pipe" })
    servers.add(server)
    try {
      const reader = server.stderr.getReader()
      const decoder = new TextDecoder()
      let log = ""
      while (!log.includes("Listening")) {
        const { value, done } = await reader.read()
        if (done) throw new Error(`workerd exited before listening: ${log.slice(0, 400)}`)
        log += decoder.decode(value)
      }
      const listening = performance.now()
      const response = await post(port)
      const text = await response.text()
      const answered = performance.now()
      // A Worker that fails fast would give flattering numbers: only a served `initialize` counts.
      if (kliko && (response.status !== 200 || !text.includes("serverInfo"))) {
        throw new Error(`initialize was not served (status ${response.status})`)
      }
      return { load: listening - start, first: answered - listening }
    } finally {
      server.kill()
      await server.exited
      servers.delete(server)
    }
  }

  // One discarded pair first, so the first sample does not pay for cold files and caches.
  await once(false)
  await once(true)
  const trivial: Array<{ load: number; first: number }> = []
  const kliko: Array<{ load: number; first: number }> = []
  for (let i = 0; i < RUNS; i++) {
    trivial.push(await once(false))
    kliko.push(await once(true))
  }
  const figure = (runs: typeof kliko, key: "load" | "first") => median(runs.map((r) => r[key]))
  console.log(JSON.stringify({
    runs: RUNS,
    loadAverage: loadavg().map((l) => round(l)),
    oneLineWorker: { listenMs: round(figure(trivial, "load")), firstRequestMs: round(figure(trivial, "first")) },
    kliko: { listenMs: round(figure(kliko, "load")), firstRequestMs: round(figure(kliko, "first")) },
    moduleLoadMs: round(figure(kliko, "load") - figure(trivial, "load")),
    firstRequestMs: round(figure(kliko, "first") - figure(trivial, "first"))
  }))
}

/** Each provider package and its SDK service. */
const packages = {
  ximmio: "Ximmio", opzet: "Opzet", mijnafvalwijzer: "MijnAfvalwijzer", rova: "Rova", circulus: "Circulus",
  amsterdam: "Amsterdam", rd4: "Rd4", deafvalapp: "DeAfvalApp", afvalinfolijn: "Afvalinfolijn", irado: "Irado",
  reinis: "Reinis", burgerportaal: "Burgerportaal", omrin: "Omrin", mijnafvalhulp: "MijnAfvalhulp", icalendar: "ICalendar",
  montferland: "Montferland", straatbeeld: "Straatbeeld", klikogroep: "KlikoGroep"
}

const providerRuns = () => {
  const cwd = join(import.meta.dir, "..", "apps", "mcp")
  const env = { ...process.env, BURGERPORTAAL_API_KEY: PLACEHOLDERS.BURGERPORTAAL_API_KEY }
  const child = (code: string) => Number(execFileSync("node", ["--input-type=module", "-e", code], { encoding: "utf8", env, cwd }).trim())
  // Every other provider imported and built first (its SDK layer over a fetch client and PDOK's register, then its
  // collectors listed; no request is made), then the one measured.
  const allCode = (last: string) => `
    const Effect = await import("effect/Effect"); const Layer = await import("effect/Layer")
    const FetchHttpClient = await import("effect/http/FetchHttpClient")
    const { Pdok } = await import("@kliko/pdok")
    const below = Layer.provideMerge(Pdok.layerRegister(), FetchHttpClient.layer)
    const packages = ${JSON.stringify(packages)}
    const build = async (pkg) => {
      const P = await import("@kliko/" + pkg)
      await Effect.runPromise(Effect.scoped(Effect.flatMap(Layer.build(Layer.provide(P[packages[pkg]].layer, below)), (ctx) => Effect.provideContext(P.collectors, ctx))))
    }
    for (const pkg of Object.keys(packages).filter((p) => p !== ${JSON.stringify(last)})) await build(pkg)
    const t = performance.now()
    await build(${JSON.stringify(last)})
    console.log(performance.now() - t)`
  for (const pkg of Object.keys(packages)) {
    const runs = Array.from({ length: RUNS }, () => child(allCode(pkg)))
    console.log(JSON.stringify({ package: `@kliko/${pkg}`, marginalMs: round(median(runs)) }))
  }
}

try {
  await workerdRuns()
  if (!process.argv.includes("--no-providers")) providerRuns()
} finally {
  for (const server of servers) server.kill()
  await rm(dir, { recursive: true, force: true })
}
