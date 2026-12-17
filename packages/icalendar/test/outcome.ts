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
const UPSTREAM_302 = /^failed:calendar: HTTP 302 \(kliko by year: ([^)]*)\); site now: page 200, files: (.*)$/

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
