/**
 * The live test's reading of its own failure text, offline-tested (`outcome.test.ts`).
 *
 * A linked year whose file answers 302 to the home page fails closed in Kliko. The live test counts it
 * as `upstream302` (not a failure of Kliko's) only when, at the time of the check, the site's own link
 * redirects for exactly the year Kliko failed on: the live test asks the SDK alone once per year
 * (`(kliko by year: 2026 HTTP 302, 2027 read)`), and every year that failed there must be a year whose
 * file the site now redirects (`files: 2026 HTTP 302, …`). A year that failed in another way, or a
 * redirect for some other year only, is a failure. Counting it apart is the owner's decision of
 * 17 December 2026 (see VERIFICATION.md), and bounded by `withinOneIn`.
 */
// `failed:<reason>: <detail>` (the reason of an HTTP 302 is `refused`); the older `failed:<detail>` is read too,
// for reports written before the reason was added.
const UPSTREAM_302 = /^failed:(?:refused: )?calendar: HTTP 302 \(kliko by year: ([^)]*)\); site now: page 200, files: (.*)$/

const byYear = (text: string): ReadonlyArray<readonly [string, string]> =>
  text.split(", ").flatMap((part) => {
    const matched = /^(\d{4}) (.+)$/.exec(part)
    if (matched === null) return [["?", part] as const]
    const [, year, kind] = matched
    return year === undefined || kind === undefined ? [["?", part] as const] : [[year, kind] as const]
  })

export const isUpstream302 = (outcome: string): boolean => {
  const matched = UPSTREAM_302.exec(outcome)
  if (matched === null) return false
  const [, kliko, files] = matched
  if (kliko === undefined || files === undefined) return false
  const klikoYears = byYear(kliko)
  const failing = klikoYears.filter(([, kind]) => kind !== "read")
  const redirected = byYear(files).filter(([, kind]) => kind === "HTTP 302").map(([year]) => year)
  return failing.length > 0 && failing.every(([year, kind]) => kind === "HTTP 302" && redirected.includes(year))
}

/**
 * At most 1 in `n` of `homes`; a run of fewer than `n` homes may hold one, so a nightly sample of four is not
 * failed by a single home the rate allows (a proof run of `n` or more is held to the rate itself).
 */
export const withinOneIn = (count: number, homes: number, n: number): boolean => count * n <= Math.max(homes, n)

/** A sample's counts of addresses the site does not know (`plain`: homes with no letter or addition). */
export interface Unknowns {
  readonly plain: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly notListedPlain: number
  readonly notListedSuffix: number
}

/**
 * What breaks the rules for addresses a site does not know, as fixed wording (empty: none).
 * - A collector with `unlisted` (Borsele, the owner's decision of 18 December 2026): every sampled address is the
 *   register's, so one its calendar does not know is NotListed, never "not found"; plain ones at most 1 in
 *   `notListedRate` (one in a run of fewer).
 * - Any other (Goes): never NotListed; plain "not found" at most 1 in `plainRate` (the owner's decision of
 *   17 December 2026), or none when it has no rate.
 */
export const unknownProblems = (
  counts: Unknowns,
  rules: { readonly unlisted: boolean; readonly notListedRate: number; readonly plainRate: number | undefined }
): ReadonlyArray<string> =>
  rules.unlisted
    ? [
      ...(counts.missedPlain + counts.missedSuffix > 0 ? ["a real address the calendar does not know is not found instead of NotListed"] : []),
      ...(withinOneIn(counts.notListedPlain, counts.plain, rules.notListedRate) ? [] : [`more than 1 in ${rules.notListedRate} plain addresses not listed`])
    ]
    : [
      ...(counts.notListedPlain + counts.notListedSuffix > 0 ? ["NotListed where the registry names no unlisted municipality"] : []),
      ...(rules.plainRate === undefined
        ? (counts.missedPlain > 0 ? ["a plain address not found"] : [])
        : (withinOneIn(counts.missedPlain, counts.plain, rules.plainRate) ? [] : [`more than 1 in ${rules.plainRate} plain addresses not found`]))
    ]

/**
 * Goes's units with an addition (the owner's decision of 18 December 2026): about half are unknown to Goes, so a
 * nightly sample where none resolves is rechecked with 30 fresh units, judged on those alone, and fails only if none
 * of them resolves either. A recheck is never rechecked.
 */
export const unitsVerdict = (resolved: number, stage: "first" | "recheck"): "pass" | "recheck" | "fail" =>
  resolved > 0 ? "pass" : stage === "first" ? "recheck" : "fail"
