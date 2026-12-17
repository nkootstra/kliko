/**
 * The live test's reading of its own failure text, offline-tested (`outcome.test.ts`).
 *
 * A linked year whose file answers 302 to the home page fails closed in Kliko. The live test counts it
 * as `upstream302` (not a failure of Kliko's) only when the site's own link for that year redirects too
 * at the time of the check, the lead's decision: `failed:calendar: HTTP 302`, then optionally what the
 * SDK alone made of it in parentheses, then `; site now: page 200, files: …` with a file that is `HTTP 302`.
 */
const UPSTREAM_302 = /^failed:calendar: HTTP 302(?: \([^;]*\))?; site now: page 200, files: (.*)$/

export const isUpstream302 = (outcome: string): boolean => {
  const files = UPSTREAM_302.exec(outcome)?.[1]
  return files !== undefined && / HTTP 302\b/.test(` ${files}`)
}
