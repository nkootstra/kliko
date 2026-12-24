/**
 * For the pre-cache workerd check (`precache.ts`): a slow upstream that holds each window read as long as it is told,
 * and the KV namespace's backend (workerd turns the binding's calls into HTTP requests to this service). It counts
 * reads started and finished and values stored; it answers counts only.
 */
const counts = { started: 0, finished: 0, puts: 0 }
const values = new Map<string, string>()

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.hostname === "upstream.kliko.test") {
      if (url.pathname === "/stats") return new Response(JSON.stringify(counts))
      if (url.pathname === "/quick") return new Response("ok")
      if (url.pathname === "/hold") {
        await new Promise((resolve) => setTimeout(resolve, Number(url.searchParams.get("ms") ?? "0")))
        return new Response("held")
      }
      counts.started++
      await new Promise((resolve) => setTimeout(resolve, Number(url.searchParams.get("ms") ?? "0")))
      counts.finished++
      return new Response(JSON.stringify({ dates: ["2027-01-05", "2027-01-19"] }), { headers: { "content-type": "application/json" } })
    }
    const key = decodeURIComponent(url.pathname.slice(1))
    if (request.method === "GET") {
      const value = values.get(key)
      return value === undefined ? new Response(null, { status: 404 }) : new Response(value)
    }
    if (request.method === "PUT") {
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
