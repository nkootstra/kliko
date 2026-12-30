/**
 * The nightly issue and the `live-tasks` snapshot name each failing live test by its scrubbed full name
 * (`scripts/live-summary.ts`, every digit becomes "#"). A `.each` title that prints a case object (`%s` of an
 * object) is cut short by Vitest (`{ id: 'avalex', …(4) }: { code: '0603', …(2) }`), so two municipalities of one
 * deployment read alike, and two failures became one task. Titles name their fields with `$` instead.
 */
import { assert, describe, it } from "@effect/vitest"
import { existsSync, readdirSync, readFileSync } from "node:fs"

/** Every `.each(…)` call's title, the literal right after its argument list, in any quote. */
export const eachTitles = (source: string): ReadonlyArray<string> => {
  const titles: Array<string> = []
  for (const match of source.matchAll(/\.each\(/g)) {
    let depth = 1
    let at = (match.index ?? 0) + match[0].length
    while (at < source.length && depth > 0) {
      const ch = source[at]
      if (ch === "(") depth++
      else if (ch === ")") depth--
      at++
    }
    const title = /^\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/.exec(source.slice(at))
    if (title?.[2] !== undefined) titles.push(title[2])
  }
  return titles
}

/** A printf placeholder (`%s`, `%o`, `%j`, …): Vitest prints an object argument short there. */
const printsCase = (title: string) => /%[sdifjoOp#]/.test(title.replace(/%%/g, ""))

describe("live test titles", () => {
  it("name each case's fields, never print a case object", () => {
    const packages = new URL("../../../packages/", import.meta.url)
    const files = readdirSync(packages).filter((pkg) => existsSync(new URL(`${pkg}/test/live.test.ts`, packages)))
    assert.isAbove(files.length, 0)
    for (const pkg of files) {
      const titles = eachTitles(readFileSync(new URL(`${pkg}/test/live.test.ts`, packages), "utf8"))
      assert.deepStrictEqual(titles.filter(printsCase), [], pkg)
    }
  })

  it("reads a title after nested parentheses, in any quote", () => {
    assert.deepStrictEqual(eachTitles("it.live.each(Arr.map(cases, (c) => f(c)))(`%s: %s`, () => {})\nit.each(x)('$id', f)"), ["%s: %s", "$id"])
    assert.isTrue(printsCase("%s: %s"))
    assert.isFalse(printsCase("$tenant.id: $municipality.name, 100%% sure"))
  })
})
