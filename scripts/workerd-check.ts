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
 * `WORKERD_ONLY=burgerportaal` runs only the cross-request cases for BurgerPortaal's token keeper, with InFlight's
 * and the harness's controls beside them. `WORKERD_ONLY=concurrency` runs only the cache's cases with five
 * requests each.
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
const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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

type Case = { name: string; ok: boolean; detail: string }

/** One `/ctl/ask`, or how it ended when aborted. */
const askControl = (query: string): Promise<Asked> =>
  fetch(`http://127.0.0.1:${port}/ctl/ask?${query}`).then((r) => r.json() as Promise<Asked>, () => ({ ok: false, error: "aborted" }))

const summary = (all: ReadonlyArray<Asked>) => {
  const errors = [...new Set(all.flatMap((r) => r.ok ? [] : [r.error ?? "?"]))]
  return `${all.filter((r) => r.ok).length} of ${all.length} answered, slowest ${Math.max(...all.map((r) => r.ms ?? -1))} ms` +
    (errors.length === 0 ? "" : `; failures: ${errors.join(", ")}`)
}

/**
 * The harness's own controls for a wake-up across requests, so the BurgerPortaal cases below test Kliko, not the
 * harness: a request waiting on a one-permit semaphore (the lock BurgerPortaal's token keeper held over a sign-in
 * until 26 December 2026) or on a `Deferred`, released by a slow fetch in another request that then ends, hangs on
 * its own fetch afterwards. InFlight's polling, which works, is checked above. If workerd ever stops canceling such
 * continuations, these two fail: then the cross-request rules in InFlight.ts and token.ts can be reconsidered.
 */
const controlCases = async (): Promise<ReadonlyArray<Case>> => {
  const run = async (kind: string) => {
    await fetch(`http://127.0.0.1:${port}/ctl/reset`)
    return Promise.all([
      askControl(`kind=${kind}&lead=1&ms=800`),
      after(100).then(() => askControl(`kind=${kind}&ms=10`)),
      after(200).then(() => askControl(`kind=${kind}&ms=10`))
    ])
  }
  const lock = await run("lock")
  const deferred = await run("deferred")
  return [
    {
      name: "control: requests woken through another request's semaphore hang on their own fetch",
      ok: lock[0]?.ok === true && lock.slice(1).every((r) => r.error === "TimeoutError"),
      detail: summary(lock)
    },
    {
      name: "control: requests woken through another request's Deferred hang on their own fetch",
      ok: deferred[0]?.ok === true && deferred.slice(1).every((r) => r.error === "TimeoutError"),
      detail: summary(deferred)
    }
  ]
}

/** One `/bp/ask`, or how it ended when aborted. */
const askBp = (query: string, signal?: AbortSignal): Promise<Asked> =>
  fetch(`http://127.0.0.1:${port}/bp/ask?${query}`, signal === undefined ? {} : { signal }).then(
    (r) => r.json() as Promise<Asked>,
    () => ({ ok: false, error: "aborted" })
  )
const bpReset = (query: string) => fetch(`http://127.0.0.1:${port}/bp/reset?${query}`).then((r) => r.text())
const bpStats = (): Promise<{ signUps: number; refreshes: number }> =>
  fetch(`http://127.0.0.1:${port}/bp/stats`).then((r) => r.json() as Promise<{ signUps: number; refreshes: number }>)
const HOMES = ["1", "2A", "2B", "5", "6-12"]

/** `n` requests for different homes, 100 ms apart, the first one signing in (aborted at `abortAt`, if given). */
const together = (n: number, via: string, abortAt?: number) => {
  const abort = new AbortController()
  if (abortAt !== undefined) setTimeout(() => abort.abort(), abortAt)
  return Promise.all(HOMES.slice(0, n).map((home, i) =>
    after(i * 100).then(() => askBp(`home=${home}&via=${via}`, i === 0 && abortAt !== undefined ? abort.signal : undefined))))
}

/**
 * BurgerPortaal's token keeper across requests, as the Worker meets it: one keeper per isolate, requests for
 * different homes arriving while one of them signs in (a sign-in of 800 ms over a real fetch). Each request must be
 * answered and fetch afterwards, with one sign-in at a time; when the sign-in fails, every waiting request must
 * fail at once with the sign-in's failure, not hang.
 */
const burgerportaalCases = async (): Promise<ReadonlyArray<Case>> => {
  const cases: Array<Case> = []
  for (const via of ["direct", "inflight"]) {
    for (const n of [2, 5]) {
      await bpReset("ms=800")
      const all = await together(n, via)
      const s = await bpStats()
      // A later request, alone, for another home: the keeper must not stay stuck.
      const alone = await after(1_000).then(() => askBp(`home=3&via=${via}`))
      cases.push({
        name: `BurgerPortaal (${via}): ${n} requests for different homes during a cold sign-in are answered, with one sign-up`,
        ok: all.every((r) => r.ok) && s.signUps === 1 && s.refreshes === 0 && alone.ok,
        detail: `${summary(all)}; ${s.signUps} sign-ups, ${s.refreshes} refreshes; a later request ${alone.ok ? `answered in ${alone.ms} ms` : `failed after ${alone.ms} ms: ${alone.error}`}`
      })
    }
    // A token within 5 minutes of its expiry (`MARGIN`) is renewed: issued for 302 s, it is due 2 s later.
    await bpReset("ms=800&expires=302")
    const first = await askBp(`home=1&via=${via}`)
    await after(2_500)
    const renewing = await together(5, via)
    const r = await bpStats()
    cases.push({
      name: `BurgerPortaal (${via}): 5 requests during a renewal at expiry are answered, with one refresh`,
      ok: first.ok && renewing.every((x) => x.ok) && r.signUps === 1 && r.refreshes === 1,
      detail: `${summary(renewing)}; ${r.signUps} sign-ups, ${r.refreshes} refreshes`
    })
    await bpReset("ms=800")
    const cut = await together(5, via, 300)
    const c = await bpStats()
    const rest = cut.slice(1)
    // A later request, alone, for another home: the cancelled sign-in must not leave the keeper stuck.
    const lone = await askBp(`home=3&via=${via}`)
    cases.push({
      // Directly, the cancelled request's sign-in dies with it: a waiting request takes over after `ABANDONED` (21 s).
      // In the Worker the lookup runs under the request's `waitUntil` (inflight) and finishes for the others.
      name: `BurgerPortaal (${via}): when the signing-in request is cancelled, the others are answered, and so is a later lone request`,
      ok: cut[0]?.error === "aborted" && rest.every((x) => x.ok) && c.signUps <= (via === "direct" ? 2 : 1) && lone.ok,
      detail: `${summary(rest)}; ${c.signUps} sign-ups; a later request ${lone.ok ? `answered in ${lone.ms} ms` : `failed after ${lone.ms} ms: ${lone.error}`}`
    })
    // A 500 is asked again within the sign-in's 2 s budget (a sign-up only after a 5xx); a 429 or a timeout never.
    for (const [label, query, most] of [["500", "status=500", 4], ["429", "status=429", 1], ["a timeout", "stall=1", 1]] as const) {
      await bpReset(`ms=800&${query}`)
      const failed = await together(5, via)
      const f = await bpStats()
      cases.push({
        name: `BurgerPortaal (${via}): when the sign-in fails with ${label}, every waiting request fails within seconds, with one sign-in`,
        ok: failed.every((x) => x.error === "CollectorUnavailable" && (x.ms ?? Infinity) < 5_000) && f.signUps >= 1 && f.signUps <= most,
        detail: `${summary(failed)}; ${f.signUps} sign-up attempts`
      })
    }
  }
  return cases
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
const askPrecache = (query: string, signal?: AbortSignal): Promise<Asked & { readonly after?: string; readonly outcome?: string }> =>
  fetch(`${precacheBase}/ask?${query.includes("mode=") ? "" : `mode=${precacheMode}&`}${query}`, signal === undefined ? {} : { signal }).then(
    (response) => response.json() as Promise<Asked>,
    // A request given up on by `bounded` timed out; one the case cancelled was aborted.
    () => ({ ok: false, error: signal?.reason instanceof DOMException && signal.reason.name === "TimeoutError" ? "timed out" : "aborted" })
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
/** How long the harness keeps a window fresh (`scheduleFresh`, 10 s), and how long `warm` lets it age first. */
const PRECACHE_FRESH = 10_000
const PRECACHE_AGED = 3_000
/**
 * Reads `home`'s window once and waits until it is stored, then 3 s, well past its refresh age (1 s). Returns when it
 * was seen stored: no later than the window was read, so 10 s on it has expired, while a refresh set off now stays
 * fresh 3 s longer than that. The margins are seconds each way, so a busy machine does not tip a case.
 */
const warm = async (home: string): Promise<number> => {
  const before = await precacheStats()
  await askPrecache(`home=${home}&ms=10`)
  await precacheUntil((s) => s.puts > before.puts, 5_000)
  const stored = Date.now()
  await after(PRECACHE_AGED)
  return stored
}
/** Waits until `ms` after `since`: past the first window's freshness, within the refreshed one's. */
const until = (since: number, ms: number): Promise<void> => after(Math.max(0, ms - (Date.now() - since)))

/**
 * A calendar read again after the answer (`refreshAfter`), through Alchemy's per-event bridge and the Worker's
 * `waitUntil`, with a KV binding as the store: the answer is sent while the upstream still holds the refresh; the
 * refresh then finishes and is stored (a question after the first window expired is a hit); a question that misses
 * during the refresh shares it, with one upstream read for both, and can fetch afterwards; and a client that drops
 * its request does not stop it.
 */
const precacheCases = async (): Promise<ReadonlyArray<{ name: string; ok: boolean; detail: string }>> => {
  const t0 = await warm("sent")
  const s0 = await precacheStats()
  // The upstream holds the refresh 4 s: the answer has that long to arrive first.
  const answer = await askPrecache("home=sent&ms=4000")
  const s1 = await precacheStats()
  const s2 = await precacheUntil((s) => s.puts > s0.puts && s.finished > s0.finished, 8_000)
  await until(t0, PRECACHE_FRESH + 500)
  const s3 = await precacheStats()
  const later = await askPrecache("home=sent&ms=10")
  const s4 = await precacheStats()
  const inFlight = answer.ok && answer.outcome === "hit" && s1.started === s0.started + 1 && s1.finished === s0.finished && s1.puts === s0.puts
  const sent = {
    name: "pre-cache: an old calendar is answered while the upstream still holds its refresh",
    ok: inFlight,
    detail: `answered (${answer.outcome}) in ${answer.ms} ms; refresh ${inFlight ? "still in flight" : "not in flight"} at the answer`
  }
  const stored = {
    name: "pre-cache: the refresh outlives the answer and is stored under waitUntil",
    ok: s2.finished === s0.finished + 1 && s2.puts === s0.puts + 1 && later.ok && later.outcome === "hit" && s4.started === s3.started,
    detail: `${s2.finished - s0.finished} refresh finished, ${s2.puts - s0.puts} stored; after the first window expired: ${later.outcome}, ${s4.started - s3.started} upstream read`
  }

  // The upstream holds the refresh 12 s, so it is still running when the first window expires.
  const j0at = await warm("join")
  const j0 = await precacheStats()
  const trigger = await askPrecache("home=join&ms=12000")
  await until(j0at, PRECACHE_FRESH + 500)
  const jm = await precacheStats()
  const joined = await askPrecache("home=join&ms=10&after=1")
  const j1 = await precacheUntil((s) => s.puts > j0.puts && s.finished > j0.finished, 8_000)
  await after(500)
  const j2 = await precacheStats()
  const shared = {
    name: "pre-cache: a question that misses during the refresh shares it, and fetches afterwards",
    ok: trigger.ok && trigger.outcome === "hit" && jm.started - j0.started === 1 && jm.finished === j0.finished &&
      joined.ok && joined.outcome === "shared" && joined.after === "ok" && j2.started - j0.started === 1 && j1.puts - j0.puts === 1,
    detail: `${joined.ok ? `answered (${joined.outcome}) in ${joined.ms} ms` : `failed: ${joined.error}`}, ${j2.started - j0.started} upstream read for both, ${j1.puts - j0.puts} stored`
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

/** Sent, answered, failed, p50 and maximum latency of a group of requests (an aborted one counts as sent, not failed). */
const tally = (all: ReadonlyArray<Asked>) => {
  const ms = all.flatMap((r) => r.ms === undefined ? [] : [r.ms]).sort((a, b) => a - b)
  const errors = [...new Set(all.flatMap((r) => r.ok || r.error === "aborted" ? [] : [r.error ?? "?"]))]
  return `${all.length} sent, ${all.filter((r) => r.ok).length} answered, ${all.filter((r) => !r.ok && r.error !== "aborted").length} failed` +
    `, p50 ${ms[Math.floor(ms.length / 2)] ?? "-"} ms, max ${ms.at(-1) ?? "-"} ms` + (errors.length === 0 ? "" : ` (${errors.join(", ")})`)
}

/** `n` requests 100 ms apart. */
const overlapping = <T>(n: number, ask: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => after(i * 100).then(() => ask(i))))
const control = (path: string, query: string) => fetch(`${precacheBase}/${path}?${query}`).then((r) => r.text())
/** Gives up on a request after 20 s ("timed out"), so a case that hangs fails instead of stalling the run. */
const bounded = () => AbortSignal.timeout(20_000)
const kvReads = (): Promise<number> => fetch(`${precacheBase}/kvreads`).then((r) => r.json() as Promise<{ kvReads: number }>).then((s) => s.kvReads)
/** Waits until `ok` holds, looking every 20 ms, for at most 20 s. */
const until20s = async (ok: () => Promise<boolean>, end = Date.now() + 20_000): Promise<void> => {
  if ((await ok()) || Date.now() > end) return
  await after(20)
  return until20s(ok, end)
}
let homes = 0
/** A home no case has asked before, so its window starts cold. */
const freshHome = (label: string) => `${label}-${++homes}`

/**
 * The Worker's cache (ResponseCache over a KV binding, its InFlight and `waitUntil` hand-offs, through Alchemy's
 * bridge) with five requests each. Where a case needs requests to overlap, the upstream holds the read at a gate
 * until they have all joined it, instead of relying on how long a read takes.
 */
const cacheConcurrencyCases = async (): Promise<ReadonlyArray<Case>> => {
  const cases: Array<Case> = []
  {
    // The leader's read waits at the gate; 4 more requests join it; the leader's request is cancelled; the gate opens.
    // With a plain fork in place of waitUntil (PC_MODE=fork) the read dies with the leader and the others fail at
    // InFlight's 30 s deadline.
    const home = freshHome("cut")
    await control("gate", "held=1")
    const before = await precacheStats()
    const abort = new AbortController()
    const leader = askPrecache(`home=${home}&gate=1`, abort.signal)
    await precacheUntil((s) => s.started > before.started, 10_000)
    const others = overlapping(4, () => askPrecache(`home=${home}&gate=1&after=1`, bounded()))
    await after(1_000)
    const joined = (await precacheStats()).started - before.started
    abort.abort()
    const cut = await leader
    await control("gate", "held=0")
    const rest = await others
    const reads = (await precacheStats()).started - before.started
    cases.push({
      name: "cache: 4 requests waiting on a read whose leader's request is cancelled are answered from that read",
      ok: cut.error === "aborted" && joined === 1 && reads === 1 && rest.every((r) => r.ok && r.outcome === "shared" && r.after === "ok"),
      detail: `${tally([cut, ...rest])}; ${reads} upstream read`
    })
  }
  {
    // KV holds every write until released: the answers must come first, and the writes land after their requests end.
    // Writing inline (PC_MODE=inline) holds the answers; a plain fork (PC_MODE=fork) loses the writes.
    await control("kvctl", "holdPuts=1")
    const before = await precacheStats()
    const answers = await overlapping(5, () => askPrecache(`home=${freshHome("write")}`, bounded()))
    const atAnswers = (await precacheStats()).puts - before.puts
    await control("kvctl", "")
    const stored = await precacheUntil((s) => s.puts - before.puts >= 5, 10_000)
    cases.push({
      name: "cache: 5 requests are answered while KV holds their writes, which land once it takes them",
      ok: answers.every((r) => r.ok) && atAnswers === 0 && stored.puts - before.puts === 5,
      detail: `${tally(answers)}; ${atAnswers} stored while held, ${stored.puts - before.puts} after`
    })
  }
  {
    // A failing KV read counts as a miss (`read` in ResponseCache.ts); the window is read from the upstream instead.
    await control("kvctl", "getStatus=500")
    const home = freshHome("kv")
    const answers = await overlapping(5, () => askPrecache(`home=${home}&after=1`, bounded()))
    await control("kvctl", "")
    cases.push({
      name: "cache: with every KV read failing, 5 requests are answered from the upstream",
      ok: answers.every((r) => r.ok && r.after === "ok"),
      detail: tally(answers)
    })
  }
  {
    // Stored, then past its 1 s freshness; the upstream fails (500) at the gate, which opens once all 5 requests have
    // read the store (and so joined the read), or after 20 s.
    const home = freshHome("stale")
    const before = await precacheStats()
    await askPrecache(`mode=stale&home=${home}`)
    await precacheUntil((s) => s.puts > before.puts, 10_000)
    await after(1_500)
    await control("gate", "held=1")
    const start = (await precacheStats()).started
    const read = await kvReads()
    const answers = overlapping(5, () => askPrecache(`mode=stale&home=${home}&status=500&gate=1&after=1`, bounded()))
    await until20s(async () => (await kvReads()) - read >= 5)
    await control("gate", "held=0")
    const all = await answers
    const reads = (await precacheStats()).started - start
    cases.push({
      name: "cache: in an outage, 5 requests sharing one failed read are each answered from the stale window",
      ok: all.every((r) => r.ok && r.outcome === "stale" && r.after === "ok") && reads === 1,
      detail: `${tally(all)}; ${reads} upstream read`
    })
  }
  return cases
}

const exitCode = await waitUntilUp(Date.now() + 30_000)
  .then(() => process.env["WORKERD_ONLY"] !== undefined ? "" : fetch(`http://127.0.0.1:${port}/run`).then((response) => response.text()))
  .then(async (body) => {
    const only = process.env["WORKERD_ONLY"] === "burgerportaal"
    const results = process.env["WORKERD_ONLY"] === "concurrency"
      ? await cacheConcurrencyCases()
      : only
      ? [...(await inFlightCrossRequest()), ...(await controlCases()), ...(await burgerportaalCases())]
      : [
        ...body.trim().split("\n").map((line) => JSON.parse(line) as { name: string; ok: boolean; detail: string }),
        ...(await crossRequest()),
        ...(await mawCrossRequest()),
        ...(await inFlightCrossRequest()),
        ...(await controlCases()),
        ...(await burgerportaalCases()),
        ...(await precacheCases()),
        ...(await cacheConcurrencyCases())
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
