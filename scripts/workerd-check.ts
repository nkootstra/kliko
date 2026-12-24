/**
 * Runs the SDKs inside workerd, the runtime Cloudflare deploys to, with no
 * network: `apps/mcp/test/workerd/harness.ts` makes every call, and workerd
 * sends every outbound request to `fixtures.ts` (the SDKs' own in-memory
 * upstreams, at the fake postcode 0000ZZ, plus misbehaving bodies).
 *
 *   bun run test:workerd
 *
 * A second Worker (`precache.ts`) runs the cache's refresh after the answer through Alchemy's per-event bridge,
 * over a KV namespace binding and a slow upstream (`precacheUpstream.ts`); `PC_MODE=inline` or `PC_MODE=fork`
 * replaces the Worker's `waitUntil` hand-off, to see those cases fail.
 *
 * Uses the Worker's compatibility date and flags. Exits non-zero when any
 * case fails. Prints case names, counts and error tags only.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import workerd from "workerd"

const COMPATIBILITY_DATE = "2026-11-24"
const COMPATIBILITY_FLAGS = ["nodejs_compat"]
const here = join(import.meta.dir, "..", "apps", "mcp", "test", "workerd")
const dir = await mkdtemp(join(tmpdir(), "kliko-workerd-"))

const bundle = async (entry: string, out: string) => {
  const result = await Bun.build({ entrypoints: [join(here, entry)], target: "browser", format: "esm", minify: false })
  if (!result.success) throw new Error(result.logs.map(String).join("\n"))
  const [output] = result.outputs
  if (output === undefined) throw new Error(`nothing bundled from ${entry}`)
  await writeFile(join(dir, out), await output.text())
}

await Promise.all([
  bundle("harness.ts", "harness.js"),
  bundle("fixtures.ts", "fixtures.js"),
  bundle("precache.ts", "precache.js"),
  bundle("precacheUpstream.ts", "precacheUpstream.js")
])

const port = 18_000 + Math.floor(Math.random() * 1_000)
const worker = (module: string, extra = "") => `(
  modules = [(name = "${module}", esModule = embed "${module}")],
  compatibilityDate = "${COMPATIBILITY_DATE}",
  compatibilityFlags = [${COMPATIBILITY_FLAGS.map((f) => `"${f}"`).join(", ")}],
  ${extra}
)`
await writeFile(
  join(dir, "config.capnp"),
  `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "harness", worker = ${worker("harness.js", `globalOutbound = "fixtures",`)}),
    (name = "fixtures", worker = ${worker("fixtures.js")}),
    (name = "precache", worker = ${worker("precache.js", `globalOutbound = "precacheUpstream", bindings = [(name = "CACHE", kvNamespace = "precacheUpstream")],`)}),
    (name = "precacheUpstream", worker = ${worker("precacheUpstream.js")}),
  ],
  sockets = [
    (name = "http", address = "127.0.0.1:${port}", http = (), service = "harness"),
    (name = "precache", address = "127.0.0.1:${port + 1}", http = (), service = "precache"),
  ],
);
`
)

const server = Bun.spawn([workerd, "serve", join(dir, "config.capnp"), "--verbose"], { stdout: "inherit", stderr: "inherit" })

const waitUntilUp = async (deadline: number): Promise<void> => {
  const up = await fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false)
  if (up) return
  if (Date.now() > deadline) throw new Error("workerd did not start")
  await Bun.sleep(200)
  return waitUntilUp(deadline)
}

interface Asked {
  readonly ok: boolean
  readonly ms?: number
  readonly error?: string
}

/** One `/kept/ask`, or how it ended when aborted. */
const ask = (query: string, signal?: AbortSignal): Promise<Asked> =>
  fetch(`http://127.0.0.1:${port}/kept/ask?${query}`, signal === undefined ? {} : { signal }).then(
    (response) => response.json() as Promise<Asked>,
    () => ({ ok: false, error: "aborted" })
  )
const looked = (): Promise<number> =>
  fetch(`http://127.0.0.1:${port}/kept/stats`).then((response) => response.json() as Promise<{ looked: number }>).then((s) => s.looked)
const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * `Upstream.keepAnswers` across requests, as the Worker meets it. A request in flight is never joined: on
 * Workers a waiter woken by another request's I/O hangs on its own next fetch, and a cancelled leader would
 * strand it. So requests asking at once each look up, every one is answered and can fetch afterwards, and an
 * aborted request touches no other; a finished answer is read by a later request, which can fetch afterwards.
 */
const crossRequest = async (): Promise<ReadonlyArray<{ name: string; ok: boolean; detail: string }>> => {
  const before = await looked()
  const [leader, ...others] = await Promise.all([
    ask("key=a:600"),
    after(100).then(() => ask("key=a:600&after=1")),
    after(200).then(() => ask("key=a:600&after=1"))
  ])
  const first = await looked()
  const atOnce = {
    name: "keepAnswers: requests asking at once never wait on another's lookup, and each fetches afterwards",
    ok: [leader, ...others].every((r) => r?.ok === true) && first - before === 3,
    detail: `${[leader, ...others].filter((r) => r.ok).length} of 3 answered${others.map((w) => w.ok ? "" : ` (${w.error})`).join("")}, ${first - before} lookups`
  }
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 150)
  const [aborted, other] = await Promise.all([ask("key=b:600", abort.signal), after(100).then(() => ask("key=b:600&after=1"))])
  const second = await looked()
  const untouched = {
    name: "keepAnswers: a request is answered when another asking at once is aborted",
    ok: aborted.error === "aborted" && other.ok,
    detail: `other ${other.ok ? `answered in ${other.ms} ms` : `failed: ${other.error}`}, ${second - first} lookups`
  }
  const warm = await ask("key=c:50")
  const later = await ask("key=c:50&after=1")
  const third = await looked()
  const reused = {
    name: "keepAnswers: a later request reads a finished answer without a lookup, and fetches afterwards",
    ok: warm.ok && later.ok && third - second === 1,
    detail: `${[warm, later].filter((r) => r.ok).length} of 2 answered${later.ok ? "" : ` (${later.error})`}, ${third - second} lookup`
  }
  return [atOnce, untouched, reused]
}

/** One `/maw/ask`, or how it ended when aborted. */
const askMaw = (query: string, signal?: AbortSignal): Promise<Asked> =>
  fetch(`http://127.0.0.1:${port}/maw/ask?${query}`, signal === undefined ? {} : { signal }).then(
    (response) => response.json() as Promise<Asked>,
    () => ({ ok: false, error: "aborted" })
  )
const pages = (): Promise<number> =>
  fetch(`http://127.0.0.1:${port}/maw/stats`).then((response) => response.json() as Promise<{ pages: number }>).then((s) => s.pages)

/**
 * MijnAfvalwijzer's page cache across requests, the same three cases as `keepAnswers` (each on its own address,
 * so none reads another's page): a page in flight is never joined, an abort strands no one, a finished page is
 * read by a later request.
 */
const mawCrossRequest = async (): Promise<ReadonlyArray<{ name: string; ok: boolean; detail: string }>> => {
  const before = await pages()
  const all = await Promise.all([
    askMaw("number=1"),
    after(100).then(() => askMaw("number=1&after=1")),
    after(200).then(() => askMaw("number=1&after=1"))
  ])
  const first = await pages()
  const atOnce = {
    name: "MijnAfvalwijzer: requests asking for one page at once never wait on another's read, and each fetches afterwards",
    ok: all.every((r) => r?.ok === true) && first - before === 3,
    detail: `${all.filter((r) => r.ok).length} of 3 answered${all.map((w) => w.ok ? "" : ` (${w.error})`).join("")}, ${first - before} page reads`
  }
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 150)
  const [aborted, other] = await Promise.all([askMaw("number=2A", abort.signal), after(100).then(() => askMaw("number=2A&after=1"))])
  const untouched = {
    name: "MijnAfvalwijzer: a request is answered when another asking for the page at once is aborted",
    ok: aborted.error === "aborted" && other.ok,
    detail: `other ${other.ok ? `answered in ${other.ms} ms` : `failed: ${other.error}`}`
  }
  const second = await pages()
  const warm = await askMaw("number=3")
  const later = await askMaw("number=3&after=1")
  const third = await pages()
  const reused = {
    name: "MijnAfvalwijzer: a later request reads a finished page without asking again, and fetches afterwards",
    ok: warm.ok && later.ok && third - second === 1,
    detail: `${[warm, later].filter((r) => r.ok).length} of 2 answered${later.ok ? "" : ` (${later.error})`}, ${third - second} page read`
  }
  return [atOnce, untouched, reused]
}

/** One `/inflight/ask`, or how it ended when aborted. */
const askInFlight = (query: string, signal?: AbortSignal): Promise<Asked> =>
  fetch(`http://127.0.0.1:${port}/inflight/ask?${query}`, signal === undefined ? {} : { signal }).then(
    (response) => response.json() as Promise<Asked>,
    () => ({ ok: false, error: "aborted" })
  )
const inFlightStats = (): Promise<{ loads: number; size: number }> =>
  fetch(`http://127.0.0.1:${port}/inflight/stats`).then((response) => response.json() as Promise<{ loads: number; size: number }>)

/**
 * InFlight across requests, as the Worker meets it: a waiter in another request must be answered by the shared
 * load and still do I/O of its own afterwards; an aborted leader must not strand it; nothing stays in flight.
 */
const inFlightCrossRequest = async (): Promise<ReadonlyArray<{ name: string; ok: boolean; detail: string }>> => {
  const before = await inFlightStats()
  const [leader, ...waiters] = await Promise.all([
    askInFlight("key=a&ms=600"),
    after(100).then(() => askInFlight("key=a&after=1")),
    after(200).then(() => askInFlight("key=a&after=1"))
  ])
  const first = await inFlightStats()
  const waited = [leader, ...waiters].every((r) => r?.ok === true)
  const shared = {
    name: "InFlight: waiters in other requests share the leader's load and fetch afterwards",
    ok: waited && first.loads - before.loads === 1 && first.size === 0,
    detail: `${waiters.filter((w) => w.ok).length} of 2 waiters answered, ${first.loads - before.loads} load, ${first.size} in flight`
  }
  const abort = new AbortController()
  setTimeout(() => abort.abort(), 150)
  const [aborted, waiter] = await Promise.all([askInFlight("key=b&ms=600", abort.signal), after(100).then(() => askInFlight("key=b&after=1"))])
  await after(100)
  const second = await inFlightStats()
  const stranded = {
    name: "InFlight: a waiter is answered when the leader's request is aborted",
    ok: aborted.error === "aborted" && waiter.ok && second.loads - first.loads === 1 && second.size === 0,
    detail: `waiter ${waiter.ok ? `answered in ${waiter.ms} ms` : `failed: ${waiter.error}`}, ${second.loads - first.loads} load, ${second.size} in flight`
  }
  return [shared, stranded]
}

interface PrecacheStats {
  readonly started: number
  readonly finished: number
  readonly puts: number
}

/** `precache.ts`'s cache: `PC_MODE=inline` or `fork` swaps the Worker's `waitUntil` hand-off out, to see these fail. */
const precacheMode = process.env["PC_MODE"] ?? "alchemy"
const precacheBase = `http://127.0.0.1:${port + 1}`
const precacheStats = (): Promise<PrecacheStats> => fetch(`${precacheBase}/stats`).then((r) => r.json() as Promise<PrecacheStats>)
const askPrecache = (query: string, signal?: AbortSignal): Promise<Asked & { readonly after?: string }> =>
  fetch(`${precacheBase}/ask?mode=${precacheMode}&${query}`, signal === undefined ? {} : { signal }).then(
    (response) => response.json() as Promise<Asked>,
    () => ({ ok: false, error: "aborted" })
  )
/** The stats once `ok` holds, or as they are at `ms`. */
const precacheUntil = async (ok: (s: PrecacheStats) => boolean, ms: number): Promise<PrecacheStats> => {
  const end = Date.now() + ms
  const look = async (): Promise<PrecacheStats> => {
    const s = await precacheStats()
    if (ok(s) || Date.now() > end) return s
    await after(50)
    return look()
  }
  return look()
}
/**
 * Reads `home`'s window once and waits until it is stored, then until it is past its refresh age (1 s). Returns when
 * it was seen stored: no later than the window was read, so 4 s on it has expired.
 */
const warm = async (home: string): Promise<number> => {
  const before = await precacheStats()
  await askPrecache(`home=${home}&ms=10`)
  await precacheUntil((s) => s.puts > before.puts, 5_000)
  const stored = Date.now()
  await after(1_300)
  return stored
}

/**
 * A calendar read again after the answer (`refreshAfter`), through Alchemy's per-event bridge and the Worker's
 * `waitUntil`, with a KV binding as the store: the answer is sent while the upstream still holds the refresh; the
 * refresh then finishes and is stored (a question after the first window expired is a hit); a question that misses
 * during the refresh shares it and can fetch afterwards; and a client that drops its request does not stop it.
 */
const precacheCases = async (): Promise<ReadonlyArray<{ name: string; ok: boolean; detail: string }>> => {
  const t0 = await warm("sent")
  const s0 = await precacheStats()
  const answer = await askPrecache("home=sent&ms=2000")
  const s1 = await precacheStats()
  const s2 = await precacheUntil((s) => s.puts > s0.puts && s.finished > s0.finished, 6_000)
  // 4.5 s after the first window was stored it has expired (fresh 4 s); the refresh began 1.3 s in, so a hit now is
  // the refreshed window.
  await after(Math.max(0, 4_500 - (Date.now() - t0)))
  const s3 = await precacheStats()
  const later = await askPrecache("home=sent&ms=10")
  const s4 = await precacheStats()
  const inFlight = answer.ok && s1.started === s0.started + 1 && s1.finished === s0.finished && s1.puts === s0.puts
  const sent = {
    name: "pre-cache: an old calendar is answered while the upstream still holds its refresh",
    ok: inFlight,
    detail: `answered in ${answer.ms} ms; refresh ${inFlight ? "still in flight" : "not in flight"} at the answer`
  }
  const stored = {
    name: "pre-cache: the refresh outlives the answer and is stored under waitUntil",
    ok: s2.finished === s0.finished + 1 && s2.puts === s0.puts + 1 && later.ok && s4.started === s3.started,
    detail: `${s2.finished - s0.finished} refresh finished, ${s2.puts - s0.puts} stored; after the first window expired: ${s4.started === s3.started ? "a hit" : "a miss"}`
  }

  const j0at = await warm("join")
  const j0 = await precacheStats()
  const trigger = await askPrecache("home=join&ms=5000")
  await after(Math.max(0, 4_500 - (Date.now() - j0at)))
  const joined = await askPrecache("home=join&ms=10&after=1")
  const j1 = await precacheUntil((s) => s.puts > j0.puts, 5_000)
  const shared = {
    name: "pre-cache: a question that misses during the refresh shares it, and fetches afterwards",
    ok: trigger.ok && joined.ok && joined.after === "ok" && j1.started - j0.started === 1,
    detail: `${joined.ok ? `answered in ${joined.ms} ms` : `failed: ${joined.error}`}, ${j1.started - j0.started} upstream read for both`
  }

  // The request stays open after the window (`hold`); the client drops it once the refresh has reached the upstream.
  const a0 = await warm("abort").then(() => precacheStats())
  const abort = new AbortController()
  const asked = askPrecache("home=abort&ms=1500&hold=3000", abort.signal)
  await precacheUntil((s) => s.started > a0.started, 3_000)
  abort.abort()
  const gone = await asked
  const a1 = await precacheUntil((s) => s.puts > a0.puts, 5_000)
  const dropped = {
    name: "pre-cache: a refresh set off by a request the client drops still finishes and is stored",
    ok: gone.error === "aborted" && a1.started - a0.started === 1 && a1.puts - a0.puts === 1,
    detail: `request ${gone.error === "aborted" ? "dropped" : "not dropped"}; ${a1.started - a0.started} started, ${a1.finished - a0.finished} finished, ${a1.puts - a0.puts} stored`
  }
  return [sent, stored, shared, dropped]
}

const exitCode = await waitUntilUp(Date.now() + 30_000)
  .then(() => fetch(`http://127.0.0.1:${port}/run`))
  .then((response) => response.text())
  .then(async (body) => {
    const results = [
      ...body.trim().split("\n").map((line) => JSON.parse(line) as { name: string; ok: boolean; detail: string }),
      ...(await crossRequest()),
      ...(await mawCrossRequest()),
      ...(await inFlightCrossRequest()),
      ...(await precacheCases())
    ]
    for (const r of results) console.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}: ${r.detail}`)
    const failed = results.filter((r) => !r.ok).length
    console.log(`\n${results.length - failed} of ${results.length} workerd cases passed (workerd ${COMPATIBILITY_DATE}, ${COMPATIBILITY_FLAGS.join(", ")})`)
    return failed === 0 ? 0 : 1
  })
  .catch((error: unknown) => {
    console.error(String(error))
    return 1
  })
  .finally(() => {
    server.kill()
    return rm(dir, { recursive: true, force: true })
  })

process.exit(exitCode)
