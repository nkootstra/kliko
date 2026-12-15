/**
 * Smoke-tests a deployed Kliko (a PR preview, or production after a deploy)
 * on the real workerd, KV and upstreams: one random address per platform,
 * drawn from PDOK at run time and never printed, through the MCP tools a
 * client uses. Run it by hand; it sends live traffic, so it is not part of CI.
 *
 *   bun scripts/smoke.ts https://kliko-…-pr-13-….workers.dev/mcp [samples]
 *
 * Paced under the guest rate limit (30 calls a minute), so a run takes about
 * two minutes per sample per platform set. Prints counts, collector names and
 * error kinds only. Exits non-zero when a
 * tool answers with something other than a result or a known refusal.
 */

const url = process.argv[2]
if (url === undefined) {
  console.error("usage: bun scripts/smoke.ts <mcp url> [samples per platform]")
  process.exit(2)
}
const samples = Number(process.argv[3] ?? "1")

/** One municipality per platform, each served on that platform. */
const PLATFORMS: ReadonlyArray<readonly [code: string, platform: string]> = [
  ["0141", "Ximmio"],
  ["0518", "Opzet"],
  ["0772", "MijnAfvalwijzer"],
  // Homes with their own bins only: most addresses are answered as not listed.
  ["0599", "MijnAfvalwijzer (Rotterdam)"],
  ["0193", "ROVA"],
  ["0200", "Circulus"],
  ["0363", "Amsterdam"],
  ["0935", "Rd4"],
  ["0794", "DeAfvalApp"],
  ["0826", "Afvalinfolijn"],
  ["0606", "Irado"],
  ["1992", "Reinis"],
  ["0715", "Afvalhulp"],
  ["0654", "iCalendar"]
  // BurgerPortaal is paused (packages/burgerportaal/src/Registry.ts): it serves nothing, so it has no row here.
]

const PDOK = "https://api.pdok.nl/bzk/locatieserver/search/v3_1/free"
const AGENT = { "User-Agent": "kliko-smoke" }

interface Doc {
  readonly postcode?: string
  readonly huisnummer?: number
  readonly huisletter?: string
  readonly huisnummertoevoeging?: string
}

const pdok = async (code: string, rows: number, start: number) => {
  const params = new URLSearchParams([
    ["q", "*"],
    ["fq", "type:adres"],
    ["fq", `gemeentecode:${code}`],
    ["fl", "postcode,huisnummer,huisletter,huisnummertoevoeging"],
    ["rows", String(rows)],
    ["start", String(start)]
  ])
  const body = (await (await fetch(`${PDOK}?${params}`, { headers: AGENT })).json()) as {
    response: { numFound: number; docs: ReadonlyArray<Doc> }
  }
  return body.response
}

const randomAddress = async (code: string): Promise<Record<string, string | number>> => {
  const { numFound } = await pdok(code, 0, 0)
  const [doc] = (await pdok(code, 1, Math.floor(Math.random() * Math.min(numFound, 10_000)))).docs
  if (doc?.postcode === undefined || doc.huisnummer === undefined) return randomAddress(code)
  return {
    postcode: doc.postcode,
    house_number: doc.huisnummer,
    ...(doc.huisletter === undefined ? {} : { house_letter: doc.huisletter }),
    ...(doc.huisnummertoevoeging === undefined ? {} : { addition: doc.huisnummertoevoeging })
  }
}

/** Guests may make 30 tool calls a minute; one every 2.2 s stays under it. */
const PACE_MS = 2_200
let last = 0

/** A postcode (its letters too) and every digit, masked: what a refusal may show of an address. */
const mask = (text: string) => text.replace(/\b\d{4}\s?[A-Za-z]{2}\b/g, "#### ##").replace(/\d/g, "#")

/** A tool call over MCP's HTTP transport: the result, or the refusal's text with the postcode and digits masked. */
const call = async (name: string, args: Record<string, unknown>): Promise<{ error?: string; result?: any }> => {
  await Bun.sleep(Math.max(0, last + PACE_MS - Date.now()))
  last = Date.now()
  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...AGENT,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18"
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  })
  const text = await response.text()
  // NotListed names the address first: count it by fixed words, before anything is parsed or formatted.
  if (/ is an address in [^"]*calendar does not list it/.test(text)) return { error: "Not listed on the calendar" }
  const json = text.startsWith("event:") || text.startsWith("data:")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).at(-1) ?? "{}"
    : text
  const message = JSON.parse(json)
  if (message.result === undefined) return { error: mask(`rpc: ${String(message.error?.message ?? response.status)}`) }
  const content = JSON.parse(message.result.content?.[0]?.text ?? "{}")
  const error = String(content.error ?? "refused")
  return message.result.isError
    ? { error: mask(error.split(" for ")[0]!).slice(0, 80) }
    : { result: content }
}

/** Refusals a random address may legitimately get: not a home, or no calendar there. */
const EXPECTED = [/^No address found/, /^Kliko does not cover/, /^Not listed on the calendar$/]

const counts = new Map<string, number>()
const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
let unexpected = 0

for (const [code, platform] of PLATFORMS) {
  for (let i = 0; i < samples; i++) {
    const address = await randomAddress(code)
    const lookup = await call("lookup_address", address)
    if (lookup.error !== undefined) {
      const expected = EXPECTED.some((p) => p.test(lookup.error!))
      if (!expected) unexpected++
      count(`${platform}: lookup ${expected ? "refused" : "FAILED"}: ${lookup.error}`)
      continue
    }
    count(`${platform}: lookup ok (${lookup.result.address.collector ?? "no collector known today"})`)
    if (lookup.result.partial_calendar !== undefined) count(`${platform}: partial_calendar note present`)
    for (const [tool, extra] of [
      ["get_upcoming_pickups", { days: 60 }],
      ["get_pickup_calendar", { months: 2 }],
      ["get_bins_to_put_out", {}],
      // The same lookup again: answered from the sealed KV cache this time.
      ["lookup_address", {}]
    ] as const) {
      const answer = await call(tool, { ...address, ...extra })
      if (answer.error !== undefined) unexpected++
      count(`${platform}: ${tool} ${answer.error === undefined ? "ok" : `FAILED: ${answer.error}`}`)
    }
  }
}

const refused = await call("lookup_address", { house_number: 1, house_letter: "A" })
count(`a number without a postcode: ${refused.error ?? "ANSWERED"}`)
if (refused.error === undefined) unexpected++

for (const [key, n] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) console.log(`${String(n).padStart(3)}  ${key}`)
console.log(unexpected === 0 ? "\nsmoke test passed" : `\n${unexpected} unexpected answers`)
process.exit(unexpected === 0 ? 0 : 1)
