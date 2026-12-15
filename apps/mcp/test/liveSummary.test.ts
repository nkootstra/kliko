/**
 * The nightly live check's public summary (`scripts/live-summary.ts`): the
 * publication watches get their own section, grouped by verdict, with counts
 * only. Fixtures use the fake CBS code 9999 and "Testdorp".
 */
import { assert, describe, it } from "@effect/vitest"
import { failuresChanged, summarise } from "../../../scripts/live-summary.ts"

const results = (status: "passed" | "failed") => ({
  testResults: [{ name: "/x/packages/opzet/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status }] }]
})

const section = (markdown: string) => markdown.split("## Publication watches")[1]?.split("\n## ")[0] ?? ""

describe("live summary: publication watches", () => {
  const reports = [
    { watch: "Testdorp 2027", code: "9999", verdict: "notYet", asked: 4, published: 0, notYet: 3, unjudged: 1, failed: [] },
    { watch: "Testdorp paper", code: "9998", verdict: "due", asked: 4, published: 2, notYet: 2, unjudged: 0, failed: [] },
    { watch: "Testdorp 2027", code: "9997", verdict: "unjudged", asked: 4, published: 0, notYet: 0, unjudged: 2, failed: ["ProbeFailed", "ProbeFailed"] },
    { watch: "Testdorp moves to Testcollector", code: "9996", verdict: "due" },
    { watch: "Dated starts past their first day", code: "", verdict: "notYet" }
  ]

  it("groups watches as due, could not judge and not yet, with counts", () => {
    const watches = section(summarise(results("failed"), reports).markdown)
    const due = watches.indexOf("### Due")
    const unjudged = watches.indexOf("### Could not judge")
    const notYet = watches.indexOf("### Not yet")
    assert.isTrue(due >= 0 && due < unjudged && unjudged < notYet, "due first, then could not judge, then not yet")
    assert.include(watches, "- Testdorp paper, CBS 9998 (4 of 4 homes judged, 2 published)")
    assert.include(watches, "- Testdorp moves to Testcollector, CBS 9996\n")
    assert.include(watches, "- Testdorp 2027, CBS 9997 (0 of 4 homes judged, 2 failed)")
    assert.include(watches, "- Testdorp 2027, CBS 9999 (3 of 4 homes judged)")
    assert.include(watches, "- Dated starts past their first day\n", "a reminder over many municipalities names no code")
  })

  it("keeps watch lines out of the municipality table, and prints no failure tag", () => {
    const { markdown } = summarise(results("passed"), reports)
    assert.notInclude(markdown, "## Counts per municipality", "no line here has `tried`")
    assert.notInclude(markdown, "ProbeFailed")
  })

  it("scrubs a postcode-like run from a watch's name", () => {
    const { markdown } = summarise(results("passed"), [{ watch: "Teststraat 1, 0000 ZZ Testdorp", code: "9999", verdict: "notYet", asked: 1, published: 0, notYet: 1, unjudged: 0, failed: [] }])
    assert.notInclude(markdown, "0000 ZZ")
  })

  it("leaves the section out when no watch reported", () => {
    const { markdown, passed } = summarise(results("passed"), [{ entry: "test", code: "9999", tried: 4, nextYear: 4 }])
    assert.notInclude(markdown, "## Publication watches")
    assert.include(markdown, "## Counts per municipality")
    assert.isTrue(passed)
  })
})

describe("live summary: whether the run passed", () => {
  it("a run where no live test ran is not a pass", () => {
    const none = summarise({ testResults: [] }, [])
    assert.isFalse(none.passed)
    assert.match(none.markdown, /^# Live check: FAILED/)
    const skipped = summarise({ testResults: [{ name: "/x/packages/opzet/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "skipped" }] }] }, [])
    assert.isFalse(skipped.passed, "skipped tests are not a run")
    assert.isFalse(summarise({}, []).passed, "no results file at all")
  })
})

describe("live summary: when the issue gets a new comment", () => {
  const watch = (verdict: string, judged: number) => ({ watch: "Testdorp 2027", code: "9999", verdict, asked: 4, published: verdict === "due" ? 1 : 0, notYet: judged, unjudged: 4 - judged, failed: [] })
  const night = (...reports: ReadonlyArray<Record<string, unknown>>) => summarise(results("failed"), reports).markdown

  it("a watch that turns from could not judge to due is a change", () => {
    assert.isTrue(failuresChanged(night(watch("unjudged", 0)), night(watch("due", 3))))
  })

  it("the same failures and verdicts with other counts are not", () => {
    assert.isFalse(failuresChanged(night(watch("notYet", 1)), night(watch("notYet", 4))))
    assert.isFalse(failuresChanged(night(watch("unjudged", 0)), night({ ...watch("unjudged", 0), failed: ["ProbeFailed"] })))
  })

  it("an issue opened before the summary had watches is compared on its failures alone", () => {
    const old = "# Live check: FAILED\n\n## Failed\n\n- opzet: live: Testdorp\n\n## Counts per municipality\n"
    assert.isFalse(failuresChanged(old, night(watch("notYet", 3))), "the new section alone is no change")
    assert.isTrue(failuresChanged(old, summarise({ testResults: [{ name: "/x/packages/rova/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "failed" }] }] }, []).markdown))
  })
})

describe("live summary: per platform, and due apart from failing", () => {
  const assertion = (fullName: string, status: string, duration: number, message?: string) => ({
    fullName,
    status,
    duration,
    failureMessages: message === undefined ? [] : [`${message}\n    at Teststraat 1, 0000 ZZ Testdorp`]
  })
  const run = {
    testResults: [
      {
        name: "/x/packages/rova/test/live.test.ts",
        assertionResults: [
          assertion("live: Testdorp", "passed", 1500),
          assertion("live: moving to ROVA, Testdorp", "failed", 700, "AssertionError: due since 2027-01-01: ROVA lists 0000ZZ: expected false to be true"),
          assertion("live: Teststad", "skipped", 0)
        ]
      },
      {
        name: "/x/packages/opzet/test/live.test.ts",
        assertionResults: [
          assertion("live: Testdorp", "failed", 2400, "AssertionError: some sampled home has a calendar to judge: expected +0 to be above +0"),
          assertion("live: Testdorp 2027 watch", "failed", 300, "AssertionError: due: GAD now lists 2027: expected true to be false"),
          assertion("live: Testdorp due date", "failed", 300, "Error: due: not an assertion")
        ]
      }
    ]
  }
  const { markdown, passed } = summarise(run, [])

  it("splits the failures into due and failing, with the same lines as before", () => {
    const failed = markdown.split("## Failed")[1]?.split("\n## ")[0] ?? ""
    const due = failed.split("### Failing")[0] ?? ""
    const failing = failed.split("### Failing")[1] ?? ""
    assert.include(due, "- rova: live: moving to ROVA, Testdorp")
    assert.include(due, "- opzet: live: Testdorp # watch")
    assert.include(failing, "- opzet: live: Testdorp\n")
    assert.include(failing, "- opzet: live: Testdorp due date", "only an assertion that starts with due is due")
    assert.isFalse(passed, "due still fails the run")
    assert.include(markdown, "1 of 5 live tests passed; 2 of the 4 failing are due.")
  })

  it("counts each platform's tests", () => {
    assert.include(markdown, "| opzet | 3 | 0 | 1 | 2 | 0 |\n")
    assert.include(markdown, "| rova | 2 | 1 | 1 | 0 | 1 |\n")
    assert.notInclude(markdown, "Seconds", "time per package is #100's wall minutes, not a sum of test durations")
  })

  it("a run whose only failures are due still fails", () => {
    const dueOnly = summarise({
      testResults: [{
        name: "/x/packages/rova/test/live.test.ts",
        assertionResults: [
          assertion("live: Testdorp", "passed", 100),
          assertion("live: moving to ROVA, Testdorp", "failed", 100, "AssertionError: due since 2027-01-01: x: expected false to be true")
        ]
      }]
    }, [])
    assert.isFalse(dueOnly.passed)
    assert.match(dueOnly.markdown, /^# Live check: FAILED/)
    assert.include(dueOnly.markdown, "1 of 2 live tests passed; 1 of the 1 failing are due.")
    assert.notInclude(dueOnly.markdown, "### Failing", "no fault to list")
  })

  it("never prints a failure message", () => {
    assert.notInclude(markdown, "ROVA lists")
    assert.notInclude(markdown, "0000")
    assert.notInclude(markdown, "Teststraat")
    assert.notInclude(markdown, "expected")
  })

  it("an issue body from before the split compares the same", () => {
    const old = "# Live check: FAILED\n\n## Failed\n\n- rova: live: moving to ROVA, Testdorp\n- opzet: live: Testdorp\n- opzet: live: Testdorp # watch\n- opzet: live: Testdorp due date\n\n## Counts per municipality\n"
    assert.isFalse(failuresChanged(old, markdown))
  })

  it("a test moving from due to failing is a change; due to due is not", () => {
    const night = (message: string) =>
      summarise({
        testResults: [{
          name: "/x/packages/rova/test/live.test.ts",
          assertionResults: [assertion("live: moving to ROVA, Testdorp", "failed", 700, message)]
        }]
      }, []).markdown
    const due = night("AssertionError: due since 2027-01-01: x")
    const failing = night("Error: upstream answered 503")
    assert.isTrue(failuresChanged(due, failing))
    assert.isFalse(failuresChanged(due, night("AssertionError: due since 2027-01-02: y")))
    assert.isFalse(failuresChanged(failing, night("Error: upstream answered 502")))
  })
})
