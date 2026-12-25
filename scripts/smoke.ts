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
 * tool answers with something other than a result, a known refusal or an
 * answer the owner accepted for some homes (`ACCEPTED`, confirmed at one more home). "Kliko does not cover" is a
 * known refusal only where no collector in Kliko answers today (`coveredOn`, from the registries). A platform none
 * of whose homes got past the lookup is listed as "not proven tonight": no proof, and no failure for that alone.
 */
import { EMPTY_ACCEPTED, type Table, UNPROVEN } from "../packages/burgerportaal/test/emptyShare.ts"
import type { CoverageReport } from "../packages/core/src/index.ts"
import { entries as REGISTRIES } from "./registries.ts"

const url = process.argv[2] ?? ""
const samples = Number(process.argv[3] ?? "1")

/**
 * One municipality per platform, each served on that platform, except Montferland (its afvalwijzer), left out
 * while its 2027 paper overview is incomplete (expected in the last week of January 2027): until it is served it is
 * expected to be refused (`EXPECTED_ON`). Drimmelen (Straatbeeld) is served since #436, so a refusal there fails.
 */
export const PLATFORMS: ReadonlyArray<readonly [code: string, platform: string]> = [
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
  ["0654", "iCalendar"],
  ["0080", "Omrin"],
  // Moerdijk: no empty calendar among 120 homes at admission, so its "cannot read" is never accepted (`ACCEPTED`).
  ["1709", "BurgerPortaal"],
  ["1955", "Montferland afvalwijzer"],
  ["1719", "Straatbeeld"],
  // Both Kliko Groep calendars list some homes only: an unknown address or a unit is answered as not listed.
  ["1509", "Kliko Groep"],
  ["0556", "Kliko Groep (Maassluis)"]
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

/**
 * A tool call over MCP's HTTP transport: the result, or the refusal's text with the postcode and digits masked and,
 * when a collector or PDOK could not answer, its `reason`.
 */
const call = async (name: string, args: Record<string, unknown>): Promise<{ error?: string; reason?: string; result?: any }> => {
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, last + PACE_MS - Date.now())))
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
  if (/ is an address in [^"]*(calendar does not list it|Kliko does not answer for this unit)/.test(text)) return { error: "Not listed on the calendar" }
  const json = text.startsWith("event:") || text.startsWith("data:")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).at(-1) ?? "{}"
    : text
  const message = JSON.parse(json)
  if (message.result === undefined) return { error: mask(`rpc: ${String(message.error?.message ?? response.status)}`) }
  const content = JSON.parse(message.result.content?.[0]?.text ?? "{}")
  const error = String(content.error ?? "refused")
  return message.result.isError
    ? { error: mask(error.split(" for ")[0]!).slice(0, 80), ...(typeof content.reason === "string" && /^[A-Za-z]{1,32}$/.test(content.reason) ? { reason: content.reason } : {}) }
    : { result: content }
}

/** Refusals a random address may legitimately get anywhere: not a home, or a home the calendar does not list. */
const EXPECTED = [/^No address found/, /^Not listed on the calendar$/]

/** "Kliko does not cover <municipality> (yet)": no collector in Kliko answers there today (see {@link coveredOn}). */
const NOT_COVERED = /^Kliko does not cover/

/**
 * Whether a collector in Kliko answers for municipality `code` on `today` (`YYYY-MM-DD`, Europe/Amsterdam), from the
 * registries: one that serves it and has not handed it over before today. One that starts there later answers too
 * (with its days from its first day; the Calendar never says "does not cover" then), and so does the next
 * collector of a switch once its first day has come. Where this holds, "Kliko does not cover" is a fault.
 */
export const coveredOn = (code: string, today: string, entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES): boolean =>
  entries.some((entry) =>
    entry.served.some((m) => m.code === code) &&
    !(entry.handovers ?? []).some((h) => h.municipality.code === code && h.lastDay < today))

/**
 * Refusals expected on these platforms only: Montferland is listed as left out at its afvalwijzer, so it is refused
 * as "Kliko does not answer for …" (with or without the collector named; the text is cut at " for "). Anywhere else
 * that refusal is a failure, Drimmelen at Straatbeeld included: it is served.
 */
export const EXPECTED_ON: Readonly<Record<string, ReadonlyArray<RegExp>>> = {
  "Montferland afvalwijzer": [/^(?:.+ collects in .+, but )?Kliko does not answer$/]
}

/**
 * Whether a refused lookup on `platform`, at a home in municipality `code` on `today`, is one a random address may get
 * there (`EXPECTED`, `EXPECTED_ON`, and "does not cover" only where no collector in Kliko answers today).
 */
export const expectedRefusal = (
  platform: string,
  code: string,
  error: string,
  today: string,
  entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES
): boolean =>
  [...EXPECTED, ...(EXPECTED_ON[platform] ?? [])].some((p) => p.test(error)) ||
  (NOT_COVERED.test(error) && !coveredOn(code, today, entries))

/**
 * Platforms none of whose homes tonight got past the lookup (every one drawn was refused, as expected or not): the
 * smoke proves nothing about their pickup tools tonight. Listed as "not proven tonight", never counted as a failure
 * for that alone (a refusal that is not expected is counted already).
 */
export const notProven = (platforms: ReadonlyArray<string>, reached: ReadonlyArray<string>): ReadonlyArray<string> =>
  platforms.filter((platform, i) => !reached.includes(platform) && platforms.indexOf(platform) === i)

/** Today in Europe/Amsterdam, as `YYYY-MM-DD`. */
const amsterdamToday = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())

/** The tools asked after a lookup succeeds, in order; the three pickup tools come first. */
const PICKUP_TOOLS = ["get_upcoming_pickups", "get_pickup_calendar", "get_bins_to_put_out"] as const

/**
 * Lasting answers the owner accepted for some homes of a platform: counted apart, never as a failure, when
 * all three pickup tools give it. Not proof the platform works: one more random home of that platform is
 * asked, and the same answer there too counts as unexpected (`acceptedTwice`), so a regression that gives
 * it for every home still fails the run.
 *
 * Each is told by the tool error's `reason` (`FailureReason` in `@kliko/core`), never by its words: the words are
 * for the model, and the same words answer faults too.
 *
 * - BurgerPortaal: an address with no pickup at all (204), mostly flats, is `noDays` ("cannot read") until the
 *   registry's `emptyCalendar` says `NoKerbside` was proven (the owner's acceptance; see its README). Only in a
 *   municipality whose admission had such homes (`EMPTY_ACCEPTED` in its live test's `emptyShare.ts`); where the
 *   admission recorded none, as at Moerdijk (0 of 120), it is a failure at once. Its other lasting faults (an
 *   unreadable answer, a municipality the collector does not serve) say "cannot read" too, and are failures.
 * - Reinis: a home Reinis has no published day for, without saying it has no rounds (`noData`, 4 of 29
 *   random homes at admission; see its VERIFICATION.md), is `noDays` ("not answering right now", the same words as
 *   an outage, which is a failure); the second home tells it from a fault on every home. Smoke triage only (the
 *   team lead's decision of 17 December 2026), not a tolerance of the live test.
 */
export const ACCEPTED: Readonly<Record<string, { readonly reason: string; readonly label: string; readonly where?: (code: string) => boolean }>> = {
  BurgerPortaal: {
    reason: "noDays",
    label: "cannot read (an empty calendar, accepted by the owner)",
    where: (code) => admittedWithEmpty(code)
  },
  Reinis: { reason: "noDays", label: "not answering (no collection data for the home, noData)" }
}

/**
 * Whether a BurgerPortaal municipality's admission recorded homes with no days in any stratum, or the owner accepted a
 * stratum there unproven: only there is an empty calendar an answer the owner accepted.
 */
export const admittedWithEmpty = (code: string, table: Table = EMPTY_ACCEPTED): boolean =>
  Object.values(table).some((municipalities) =>
    Object.values(municipalities[code] ?? {}).some((share) => share === UNPROVEN || (share !== undefined && share.empty > 0)))

/**
 * The accepted answer's label when all three pickup tools failed with this platform's accepted `reason`, in a
 * municipality it is accepted in (`where`); otherwise undefined. `reasons` holds each tool's error reason, undefined
 * for an answer or an error without one.
 */
export const acceptedAnswer = (platform: string, code: string, reasons: ReadonlyArray<string | undefined>): string | undefined => {
  const accepted = ACCEPTED[platform]
  if (accepted === undefined || reasons.length !== PICKUP_TOOLS.length) return undefined
  if (accepted.where !== undefined && !accepted.where(code)) return undefined
  return reasons.every((r) => r === accepted.reason) ? accepted.label : undefined
}

/** How one home went: its lookup refused (not a home), answered (with or without failures, counted), or the accepted answer. */
export type HomeOutcome = { readonly refused: true } | { readonly refused: false; readonly accepted: string | undefined }

/** At most this many draws to find a home whose lookup succeeds, when confirming an accepted answer. */
export const CONFIRM_DRAWS = 3

/**
 * One sample of a platform: one home, and when it gave the platform's accepted answer, one more home that
 * reaches the pickup tools (up to {@link CONFIRM_DRAWS} draws past refused lookups). Returns the failure
 * to count, or undefined: the accepted answer again, or no home in three draws, is a failure.
 */
export const sampleOnce = async (askHome: () => Promise<HomeOutcome>): Promise<string | undefined> => {
  const first = await askHome()
  if (first.refused || first.accepted === undefined) return undefined
  for (let draw = 0; draw < CONFIRM_DRAWS; draw++) {
    const next = await askHome()
    if (next.refused) continue
    return next.accepted === undefined ? undefined : "the accepted answer twice in a row (acceptedTwice)"
  }
  return `no home to confirm the accepted answer at in ${CONFIRM_DRAWS} draws (confirmUnreached)`
}

if (import.meta.main) {
  if (url === "") {
    console.error("usage: bun scripts/smoke.ts <mcp url> [samples per platform]")
    process.exit(2)
  }
  const counts = new Map<string, number>()
  const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)
  let unexpected = 0
  const reached = new Set<string>()

  /** One random home of a platform through every tool; returns the accepted answer's label when it got one. */
  const askHome = async (code: string, platform: string): Promise<HomeOutcome> => {
    const address = await randomAddress(code)
    const lookup = await call("lookup_address", address)
    if (lookup.error !== undefined) {
      const expected = expectedRefusal(platform, code, lookup.error, amsterdamToday())
      if (!expected) unexpected++
      count(`${platform}: lookup ${expected ? "refused" : "FAILED"}: ${lookup.error}`)
      // A failed lookup is already counted as unexpected; either way the home never reached the pickup tools.
      return { refused: true }
    }
    reached.add(platform)
    count(`${platform}: lookup ok (${lookup.result.address.collector ?? "no collector known today"})`)
    if (lookup.result.partial_calendar !== undefined) count(`${platform}: partial_calendar note present`)
    const extras = { get_upcoming_pickups: { days: 60 }, get_pickup_calendar: { months: 2 }, get_bins_to_put_out: {} }
    const errors: Array<string | undefined> = []
    const reasons: Array<string | undefined> = []
    for (const tool of PICKUP_TOOLS) {
      const answer = await call(tool, { ...address, ...extras[tool] })
      errors.push(answer.error === undefined ? undefined : `${answer.error}${answer.reason === undefined ? "" : ` (${answer.reason})`}`)
      reasons.push(answer.reason)
    }
    const accepted = acceptedAnswer(platform, code, reasons)
    if (accepted !== undefined) count(`${platform}: pickup tools ${accepted}`)
    else {
      PICKUP_TOOLS.forEach((tool, i) => {
        if (errors[i] !== undefined) unexpected++
        count(`${platform}: ${tool} ${errors[i] === undefined ? "ok" : `FAILED: ${errors[i]}`}`)
      })
    }
    // The same lookup again: answered from the sealed KV cache this time.
    const again = await call("lookup_address", address)
    if (again.error !== undefined) unexpected++
    count(`${platform}: lookup_address ${again.error === undefined ? "ok" : `FAILED: ${again.error}`}`)
    return { refused: false, accepted }
  }

  for (const [code, platform] of PLATFORMS) {
    for (let i = 0; i < samples; i++) {
      const failure = await sampleOnce(() => askHome(code, platform))
      if (failure !== undefined) {
        unexpected++
        count(`${platform}: FAILED: ${failure}`)
      }
    }
  }

  const refused = await call("lookup_address", { house_number: 1, house_letter: "A" })
  count(`a number without a postcode: ${refused.error ?? "ANSWERED"}`)
  if (refused.error === undefined) unexpected++

  for (const [key, n] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) console.log(`${String(n).padStart(3)}  ${key}`)
  const unproven = notProven(PLATFORMS.map(([, platform]) => platform), [...reached])
  if (unproven.length > 0) console.log(`\nnot proven tonight (every home drawn was refused): ${unproven.join(", ")}`)
  console.log(unexpected === 0 ? "\nsmoke test passed" : `\n${unexpected} unexpected answers`)
  process.exit(unexpected === 0 ? 0 : 1)
}
