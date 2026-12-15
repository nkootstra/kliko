/**
 * The live test's oracle for `NotListed`, its pure part: which spellings of a
 * unit's letter and addition the site is asked under, and the verdict over
 * its answers. Test-only, sharing nothing with the SDK; the requests are made
 * in `live.test.ts`.
 */
import * as Arr from "effect/Array"
import * as Option from "effect/Option"

/**
 * Every way the site's path can spell a unit's letter and addition: the SDK's
 * (`A`, `2`, `A-2`) and the others a resident might type (`A2`, `A 2`,
 * lower case). Written here, sharing nothing with the SDK.
 */
export const suffixForms = (houseLetter: string, addition: string): ReadonlyArray<string> => {
  const letter = houseLetter.trim()
  const extra = addition.trim()
  const both = letter !== "" && extra !== ""
  const forms = both
    ? [`${letter}-${extra}`, `${letter}${extra}`, `${letter} ${extra}`]
    : [`${letter}${extra}`]
  return Arr.dedupe(Arr.flatMap(forms, (form) => [form.toUpperCase(), form.toLowerCase()]))
}

/** The site's answer for one spelling, in fixed words: `page` (200), `unknown` (its redirect to `/error`) or `status N`. */
export type PathAnswer = "page" | "unknown" | `status ${number}`

/**
 * The verdict over the answers, the site's own spelling (the SDK's) first:
 * `page` when any spelling has a calendar page; `unknown` only when the own
 * spelling redirects to "unknown address" and every other one does too or
 * answers 404 (a path the site does not route); else the first other answer,
 * which fails the live test.
 */
export const siteVerdict = (answers: ReadonlyArray<PathAnswer>): string => {
  const [own, ...others] = answers
  return Arr.contains(answers, "page")
    ? "page"
    : own !== "unknown"
    ? own ?? "no spelling"
    : Option.getOrElse(Arr.findFirst(others, (a) => a !== "unknown" && a !== "status 404"), () => "unknown")
}
