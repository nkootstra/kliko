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
 * known refusal only where no collector in Kliko serves the municipality (`coveredOn`, from the registries); where
 * one does, one other home is drawn and only a second such answer fails (`judgeLookup`). A platform none of whose
 * homes got past the lookup is "not proven tonight", counted in the last line; when none was proven, nothing was
 * tested and the run fails (`smokeVerdict`).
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

/** "Kliko does not cover <municipality> (yet).": no collector in Kliko answers for the municipality PDOK files the home under. */
const NOT_COVERED = /^Kliko does not cover (.+?) \(yet\)\.?$/

/**
 * Whether a collector in Kliko serves municipality `code`, from the registries. One that starts there later counts:
 * the Calendar answers with its days from its first day. After a collector's last day the Calendar names who collects
 * there now ("… collects in …, but Kliko does not answer"), never "does not cover", so a handover changes nothing here.
 */
export const coveredOn = (code: string, entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES): boolean =>
  entries.some((entry) => entry.served.some((m) => m.code === code))

/**
 * Refusals expected on these platforms only: Montferland is listed as left out at its afvalwijzer, so it is refused
 * as "Kliko does not answer for …" (with or without the collector named; the text is cut at " for "). Anywhere else
 * that refusal is a failure, Drimmelen at Straatbeeld included: it is served. A platform here is refused by design,
 * so it is never listed as "not proven".
 */
export const EXPECTED_ON: Readonly<Record<string, ReadonlyArray<RegExp>>> = {
  "Montferland afvalwijzer": [/^(?:.+ collects in .+, but )?Kliko does not answer$/]
}

/**
 * What a lookup at a random home of `platform` in municipality `code` means for the smoke:
 * - `answered`: no refusal; the home goes on to the pickup tools, and the platform is proven tonight;
 * - `refused`: a refusal a random address may get there (`EXPECTED`, `EXPECTED_ON`, and "does not cover" where no
 *   collector in Kliko serves the municipality);
 * - `neighbour`: "does not cover" another municipality while `code` is served. A real home here can sit on a postcode
 *   PDOK files under an unserved neighbour, and then the answer is right: one other home is drawn (`sampleOnce`),
 *   and only a second such answer fails. `municipality` is the neighbour's name, or a fixed phrase when it does not
 *   read as one. A "does not cover" that names the smoke municipality itself (its name in the registry, exactly) is
 *   `failed` at once: that is no neighbour;
 * - `failed`: anything else.
 */
export type LookupVerdict =
  | { readonly kind: "answered" }
  | { readonly kind: "refused" }
  | { readonly kind: "neighbour"; readonly municipality: string }
  | { readonly kind: "failed" }

export const judgeLookup = (
  platform: string,
  code: string,
  error: string | undefined,
  entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES
): LookupVerdict => {
  if (error === undefined) return { kind: "answered" }
  if ([...EXPECTED, ...(EXPECTED_ON[platform] ?? [])].some((p) => p.test(error))) return { kind: "refused" }
  const notCovered = NOT_COVERED.exec(error)
  if (notCovered === null) return { kind: "failed" }
  if (!coveredOn(code, entries)) return { kind: "refused" }
  const name = notCovered[1] ?? ""
  // The smoke municipality itself, by its registry name: Kliko says it does not cover a municipality it serves.
  if (entries.some((entry) => entry.served.some((m) => m.code === code && m.name === name))) return { kind: "failed" }
  return { kind: "neighbour", municipality: /^[\p{L}' .-]{1,60}$/u.test(name) ? name : "a neighbouring municipality" }
}

/** Whether a refused lookup is one a random address may get there ({@link judgeLookup}'s `refused`). */
export const expectedRefusal = (platform: string, code: string, error: string, entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES): boolean =>
  judgeLookup(platform, code, error, entries).kind === "refused"

/** The registry's platform for each smoke label that differs from it (`CoverageReport.Entry.platform`); others are their own. */
export const REGISTRY_PLATFORM: Readonly<Record<string, string>> = {
  "MijnAfvalwijzer (Rotterdam)": "MijnAfvalwijzer",
  "Kliko Groep (Maassluis)": "Kliko Groep",
  Amsterdam: "Amsterdam open data"
}

/**
 * The collector names a lookup at a home in municipality `code` may answer with today (`YYYY-MM-DD`, Europe/Amsterdam)
 * when the platform under test answers it: the name of each of that platform's registry entries serving `code` whose
 * window holds today. Before a later start (none serving before it) the answer names who collects until then, or no
 * one (`null`); after a last day the entry answers no more. So a dated switch moves the name on its day, never early.
 *
 * Names are compared, not platforms, and a name can belong to two platforms: Helmond's "Blink" is a DeAfvalApp
 * collector and a Ximmio one. There a misroute to Ximmio's Blink is the one wrong answer this check cannot see.
 */
export const expectedCollectors = (
  platform: string,
  code: string,
  today: string,
  entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES
): ReadonlyArray<string | null> =>
  entries
    .filter((entry) => entry.platform === (REGISTRY_PLATFORM[platform] ?? platform) && entry.served.some((m) => m.code === code))
    .flatMap((entry) => {
      const start = (entry.starts ?? []).find((s) => s.municipality.code === code)
      const end = (entry.handovers ?? []).find((h) => h.municipality.code === code)
      if (end !== undefined && end.lastDay < today) return []
      if (start !== undefined && today < start.firstDay) return [start.previous?.collector ?? null]
      return [entry.name]
    })

/**
 * One lookup's part in the night, from {@link judgeLookup}: whether it proves the platform (`reached`: only an answered
 * lookup whose collector is one {@link expectedCollectors} allows today), whether it counts as unexpected, the line to
 * count (none for a right answer: the run counts it with the collector's name), and, for a home that goes no further,
 * its outcome for {@link sampleOnce}. A wrong collector is a failure, printed with collector names only.
 */
export const lookupStep = (
  platform: string,
  code: string,
  lookup: { readonly error?: string | undefined; readonly collector?: string | null | undefined },
  today: string,
  entries: ReadonlyArray<CoverageReport.Entry> = REGISTRIES
): { readonly reached: boolean; readonly unexpected: number; readonly line?: string; readonly outcome?: HomeOutcome } => {
  const error = lookup.error
  const verdict = judgeLookup(platform, code, error, entries)
  switch (verdict.kind) {
    case "answered": {
      const collector = lookup.collector ?? null
      const expected = expectedCollectors(platform, code, today, entries)
      if (expected.includes(collector)) return { reached: true, unexpected: 0 }
      const names = (names: ReadonlyArray<string | null>) => names.map((n) => n ?? "no collector known today").join(" or ")
      return {
        reached: false,
        unexpected: 1,
        line: `${platform}: lookup FAILED: answered by ${names([collector])}, expected ${expected.length === 0 ? "none of this platform" : names(expected)}`,
        outcome: { refused: true }
      }
    }
    case "refused":
      return { reached: false, unexpected: 0, line: `${platform}: lookup refused: ${error}`, outcome: { refused: true } }
    case "neighbour":
      return {
        reached: false,
        unexpected: 0,
        line: `${platform}: note: a home filed under ${verdict.municipality} ("does not cover"); another home is drawn`,
        outcome: { refused: true, neighbour: verdict.municipality }
      }
    case "failed":
      return { reached: false, unexpected: 1, line: `${platform}: lookup FAILED: ${error}`, outcome: { refused: true } }
  }
}

/** Today in Europe/Amsterdam, as `YYYY-MM-DD`: the day the registries' windows are read on. */
const amsterdamToday = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())

/**
 * Platforms none of whose homes tonight got past the lookup: the smoke proves nothing about their pickup tools
 * tonight. Platforms refused by design (`EXPECTED_ON`) are left out. Never a failure for that alone (a refusal that is
 * not expected is counted already), unless no platform at all was proven ({@link smokeVerdict}).
 */
export const notProven = (platforms: ReadonlyArray<string>, reached: ReadonlyArray<string>): ReadonlyArray<string> =>
  platforms.filter((platform, i) => EXPECTED_ON[platform] === undefined && !reached.includes(platform) && platforms.indexOf(platform) === i)

/** The run's last line and exit code: non-zero on an unexpected answer, or when no platform was proven (nothing was tested). */
export const smokeVerdict = (
  unexpected: number,
  platforms: ReadonlyArray<string>,
  reached: ReadonlyArray<string>
): { readonly unproven: ReadonlyArray<string>; readonly line: string; readonly exitCode: number } => {
  const unproven = notProven(platforms, reached)
  const judged = platforms.filter((platform, i) => EXPECTED_ON[platform] === undefined && platforms.indexOf(platform) === i)
  const nothing = judged.length > 0 && unproven.length === judged.length
  const tail = `${unproven.length} not proven`
  const line = nothing
    ? `nothing was tested: every platform not proven (${tail})`
    : unexpected === 0
    ? `smoke test passed, ${tail}`
    : `${unexpected} unexpected answers, ${tail}`
  return { unproven, line, exitCode: unexpected === 0 && !nothing ? 0 : 1 }
}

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

/**
 * How one home went: its lookup refused (not a home; `neighbour` when it was "does not cover" a neighbour of a served
 * municipality), answered (with or without failures, counted), or the accepted answer.
 */
export type HomeOutcome =
  | { readonly refused: true; readonly neighbour?: string }
  | { readonly refused: false; readonly accepted: string | undefined }

/** At most this many draws to find a home whose lookup succeeds, when confirming an accepted answer. */
export const CONFIRM_DRAWS = 3

/**
 * One sample of a platform: one home, and when it gave the platform's accepted answer, one more home that
 * reaches the pickup tools (up to {@link CONFIRM_DRAWS} draws past refused lookups). Returns the failure
 * to count, or undefined: the accepted answer again, or no home in three draws, is a failure.
 */
export const sampleOnce = async (askHome: () => Promise<HomeOutcome>): Promise<string | undefined> => {
  const drawn = await askHome()
  // "Does not cover" a neighbour of a served municipality: right for a home PDOK files there, so one other home is drawn.
  const neighbourTwice = "\"does not cover\" a neighbour at two homes in a row of a served municipality (notCoveredTwice)"
  const atNeighbour = (home: HomeOutcome) => home.refused && home.neighbour !== undefined
  const first = atNeighbour(drawn) ? await askHome() : drawn
  if (atNeighbour(drawn) && atNeighbour(first)) return neighbourTwice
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
    const step = lookupStep(platform, code, { error: lookup.error, collector: lookup.result?.address?.collector ?? null }, amsterdamToday())
    unexpected += step.unexpected
    if (step.line !== undefined) count(step.line)
    if (step.reached) reached.add(platform)
    // A refused home never reaches the pickup tools.
    if (step.outcome !== undefined) return step.outcome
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
  const verdict = smokeVerdict(unexpected, PLATFORMS.map(([, platform]) => platform), [...reached])
  if (verdict.unproven.length > 0) console.log(`\nnot proven tonight (every home drawn was refused): ${verdict.unproven.join(", ")}`)
  console.log(`\n${verdict.line}`)
  process.exit(verdict.exitCode)
}
