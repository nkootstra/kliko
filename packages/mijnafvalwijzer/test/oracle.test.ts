/**
 * The live oracle's verdict for `NotListed` (test/oracle.ts), offline: a
 * Rotterdam address counts as not listed only when the site has no calendar
 * for it under any spelling. The own spelling (the SDK's, first) must redirect
 * to "unknown address"; another spelling may also answer 404.
 */
import { assert, describe, it } from "@effect/vitest"
import { type PathAnswer, siteVerdict, suffixForms } from "./oracle.ts"

describe("live oracle: the site's verdict over every spelling", () => {
  const cases: ReadonlyArray<readonly [ReadonlyArray<PathAnswer>, string, string]> = [
    [["unknown"], "unknown", "a plain number the site does not know"],
    [["unknown", "unknown", "unknown"], "unknown", "every spelling unknown"],
    [["unknown", "status 404", "unknown", "status 404"], "unknown", "other spellings may 404"],
    [["status 404"], "status 404", "the own spelling must redirect, never 404"],
    [["status 404", "unknown"], "status 404", "an own-spelling 404 is not rescued by another spelling"],
    [["page"], "page", "the own spelling has a calendar"],
    [["unknown", "status 404", "page"], "page", "any spelling with a calendar means it is shown"],
    [["status 503", "page"], "page", "a calendar anywhere wins over a failure"],
    [["status 503"], "status 503", "another status fails"],
    [["unknown", "status 503"], "status 503", "another status at another spelling fails"],
    [["unknown", "status 404", "status 500"], "status 500", "the first status that is not 404"],
    [[], "no spelling", "no answer at all is never unknown"]
  ]

  for (const [answers, expected, why] of cases) {
    it(`${why}: ${answers.join(", ") || "none"} gives ${expected}`, () => {
      assert.strictEqual(siteVerdict(answers), expected)
    })
  }

  it("asks the SDK's spelling first, then the others, upper and lower case, each once", () => {
    assert.deepStrictEqual(suffixForms("", ""), [""])
    assert.deepStrictEqual(suffixForms("a", ""), ["A", "a"])
    assert.deepStrictEqual(suffixForms("", "2"), ["2"])
    assert.deepStrictEqual(suffixForms("A", "bis"), ["A-BIS", "a-bis", "ABIS", "abis", "A BIS", "a bis"])
  })
})
