/**
 * For the pre-cache workerd check (`precache.ts`): a slow upstream that holds each window read as long as it is told,
 * and the KV namespace's backend (workerd turns the binding's calls into HTTP requests to this service). It counts
 * reads started and finished and values stored; it answers counts only.
 *
 * `/gate?held=1` holds every window read asked with `gate=1` until `/gate?held=0`; `/kvctl?holdPuts=1` holds every KV
 * write likewise, and `getStatus` / `putStatus` make KV reads or writes fail. Held calls look again every 10 ms on
 * their own timer (never woken by another request, which workerd would drop).
 */
const counts = { started: 0, finished: 0, puts: 0 }
const values = new Map<string, string>()
let gate = false
let kv = { holdPuts: false, getStatus: 200, putStatus: 200 }
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const whileHeld = async (held: () => boolean): Promise<void> => {
  while (held()) await wait(10)
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.hostname === "upstream.kliko.test") {
      if (url.pathname === "/stats") return new Response(JSON.stringify(counts))
      if (url.pathname === "/gate") {
        gate = url.searchParams.get("held") === "1"
        return new Response("{}")
      }
      if (url.pathname === "/kvctl") {
        kv = {
          holdPuts: url.searchParams.get("holdPuts") === "1",
          getStatus: Number(url.searchParams.get("getStatus") ?? "200"),
          putStatus: Number(url.searchParams.get("putStatus") ?? "200")
        }
        return new Response("{}")
      }
      if (url.pathname === "/quick") return new Response("ok")
      if (url.pathname === "/hold") {
        await new Promise((resolve) => setTimeout(resolve, Number(url.searchParams.get("ms") ?? "0")))
        return new Response("held")
      }
      counts.started++
      await wait(Number(url.searchParams.get("ms") ?? "0"))
      if (url.searchParams.get("gate") === "1") await whileHeld(() => gate)
      counts.finished++
      const status = Number(url.searchParams.get("status") ?? "200")
      if (status !== 200) return new Response("{}", { status })
      return new Response(JSON.stringify({ dates: ["2027-01-05", "2027-01-19"] }), { headers: { "content-type": "application/json" } })
    }
    const key = decodeURIComponent(url.pathname.slice(1))
    if (request.method === "GET") {
      if (kv.getStatus !== 200) return new Response(null, { status: kv.getStatus })
      const value = values.get(key)
      return value === undefined ? new Response(null, { status: 404 }) : new Response(value)
    }
    if (request.method === "PUT") {
      await whileHeld(() => kv.holdPuts)
      if (kv.putStatus !== 200) return new Response(null, { status: kv.putStatus })
      values.set(key, await request.text())
      counts.puts++
      return new Response(null)
    }
    if (request.method === "DELETE") {
      values.delete(key)
      return new Response(null)
    }
    return new Response(null, { status: 405 })
  }
}
