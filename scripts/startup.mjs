/**
 * What each provider package costs a cold isolate, in V8 (Node, the engine
 * workerd runs): the time to evaluate its module (after effect and
 * @kliko/core, which every Worker pays anyway), and the time to build its SDK
 * layer and list its collectors (no request is made). Each import is measured
 * in a fresh process; the median of RUNS runs.
 *
 *   node scripts/startup.mjs        (after `bun run build`)
 *
 * Run from apps/mcp, where every @kliko package resolves.
 */
import { execFileSync } from "node:child_process"

const RUNS = Number(process.env.RUNS ?? 9)
/** Each provider package and its SDK service. */
const packages = {
  ximmio: "Ximmio", opzet: "Opzet", mijnafvalwijzer: "MijnAfvalwijzer", rova: "Rova", circulus: "Circulus",
  amsterdam: "Amsterdam", rd4: "Rd4", deafvalapp: "DeAfvalApp", afvalinfolijn: "Afvalinfolijn", irado: "Irado",
  reinis: "Reinis", burgerportaal: "Burgerportaal", omrin: "Omrin", mijnafvalhulp: "MijnAfvalhulp", icalendar: "ICalendar", montferland: "Montferland"
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

// Placeholder keys, so BurgerPortaal and Montferland build their collectors as production does (none is ever sent).
const env = { ...process.env, BURGERPORTAAL_API_KEY: "startup-measure-not-a-key", MONTFERLAND_API_KEY: "startup-measure-not-a-key" }
const child = (code) => Number(execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env }).trim())

const importCode = (pkg) => `
  await import("effect"); await import("effect/http"); await import("@kliko/core")
  const t = performance.now(); await import("@kliko/${pkg}"); console.log(performance.now() - t)`

const baseCode = `const t = performance.now(); await import("effect"); await import("effect/http"); await import("@kliko/core"); console.log(performance.now() - t)`

// The SDK's layer over a fetch client and PDOK's register (four SDKs need it), then its collectors.
const buildCode = (pkg, service) => `
  const Effect = await import("effect/Effect"); const Layer = await import("effect/Layer")
  const FetchHttpClient = await import("effect/http/FetchHttpClient")
  const { Pdok } = await import("@kliko/pdok")
  const P = await import("@kliko/${pkg}")
  const below = Layer.provideMerge(Pdok.layerRegister(), FetchHttpClient.layer)
  const t = performance.now()
  await Effect.runPromise(Effect.scoped(Effect.flatMap(Layer.build(Layer.provide(P.${service}.layer, below)), (ctx) => Effect.provideContext(P.collectors, ctx))))
  console.log(performance.now() - t)`

const rows = []
rows.push({ package: "effect + effect/http + @kliko/core", importMs: median(Array.from({ length: RUNS }, () => child(baseCode))) })
rows.push({ package: "@kliko/pdok", importMs: median(Array.from({ length: RUNS }, () => child(importCode("pdok")))), buildMs: null })
for (const [pkg, service] of Object.entries(packages)) {
  const importMs = median(Array.from({ length: RUNS }, () => child(importCode(pkg))))
  const buildMs = median(Array.from({ length: RUNS }, () => child(buildCode(pkg, service))))
  rows.push({ package: `@kliko/${pkg}`, importMs, buildMs })
}
for (const r of rows) console.log(JSON.stringify({ ...r, importMs: Math.round(r.importMs * 10) / 10, buildMs: r.buildMs == null ? null : Math.round(r.buildMs * 10) / 10 }))

// Marginal: every other provider imported and built first, then the one measured (as in the Worker, where the
// shared code is already paid for). And the whole set, as the Worker pays it.
const allCode = (last) => `
  const Effect = await import("effect/Effect"); const Layer = await import("effect/Layer")
  const FetchHttpClient = await import("effect/http/FetchHttpClient")
  const { Pdok } = await import("@kliko/pdok")
  const below = Layer.provideMerge(Pdok.layerRegister(), FetchHttpClient.layer)
  const packages = ${JSON.stringify(packages)}
  const build = async (pkg) => {
    const P = await import("@kliko/" + pkg)
    await Effect.runPromise(Effect.scoped(Effect.flatMap(Layer.build(Layer.provide(P[packages[pkg]].layer, below)), (ctx) => Effect.provideContext(P.collectors, ctx))))
  }
  const t0 = performance.now()
  for (const pkg of Object.keys(packages).filter((p) => p !== ${JSON.stringify(last)})) await build(pkg)
  const t1 = performance.now()
  ${last === null ? "" : `await build(${JSON.stringify(last)})`}
  console.log(${last === null ? "t1 - t0" : "performance.now() - t1"})`
console.log(JSON.stringify({ package: "every provider, imported and built", ms: Math.round(median(Array.from({ length: RUNS }, () => child(allCode(null)))) * 10) / 10 }))
for (const pkg of Object.keys(packages)) {
  console.log(JSON.stringify({ package: `@kliko/${pkg}`, marginalMs: Math.round(median(Array.from({ length: RUNS }, () => child(allCode(pkg)))) * 10) / 10 }))
}
