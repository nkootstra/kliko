/**
 * The nightly live check's public summary (`scripts/live-summary.ts`): the
 * publication watches get their own section, grouped by verdict, with counts
 * only. Fixtures use the fake CBS code 9999 and "Testdorp".
 */
import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"
import { changeKey, failuresChanged, maintenanceSnapshot, maintenanceTasks, rerunPattern, scrub, summarise } from "../../../scripts/live-summary.ts"
import { LiveSample, PublicationWatch } from "../../../packages/pdok/testing/index.ts"
import { neighbourVerdict } from "../../../packages/burgerportaal/test/neighbours.ts"
import { CollectorUnavailable, Upstream } from "@kliko/core"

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
    { watch: "Dated starts past their first day", code: "", verdict: "notYet" },
    { watch: "Testcollector starts in Testdorp on 2027-01-01", code: "9995", verdict: "switched" }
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

  it("lists a switch whose day has passed last, as kept, never under due", () => {
    const watches = section(summarise(results("passed"), reports).markdown)
    const switched = watches.indexOf("### Switched: kept in the registry, so days before the switch stay gaps")
    assert.isAbove(switched, watches.indexOf("### Not yet"))
    assert.include(watches.slice(switched), "- Testcollector starts in Testdorp on 2027-01-01, CBS 9995")
    assert.notInclude(watches.slice(0, switched), "Testcollector starts in Testdorp")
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

describe("live summary: draws per area", () => {
  it("lists each area's PDOK count and draws, the last line per area standing, and keeps them out of the counts table", () => {
    const { markdown } = summarise(results("passed"), [
      { draws: "9999", holds: 120, drawn: 6 },
      { draws: "9999", holds: 120, drawn: 96 },
      { draws: "9999", filter: "huisnummertoevoeging:[* TO *]", holds: 40, drawn: 6 },
      { draws: "9998", namespace: "testdeployment", holds: 300, drawn: 7 }
    ])
    const section = markdown.split("<summary>Draws per area")[1] ?? ""
    assert.include(section, "| 9999 |  |  | 120 | 96 |")
    assert.notInclude(section, "| 120 | 6 |", "a recheck's later line replaces the first")
    assert.include(section, "| 9999 | huisnummertoevoeging:[* TO *] |  | 40 | 6 |")
    assert.include(section, "| 9998 |  | testdeployment | 300 | 7 |")
    assert.notInclude(markdown, "## Counts per municipality", "no draws line has `tried`")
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
  // Any counts a watch can report: homes asked, judged either way, not judged, and probes that failed.
  const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }))
  const counts = Schema.Struct({
    asked: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
    published: count,
    notYet: count,
    unjudged: count,
    failed: Schema.Array(Schema.Literals(["ProbeFailed", "Timeout"]))
  })
  const VERDICTS = ["due", "notYet", "unjudged", "switched"] as const
  const verdict = Schema.Literals(VERDICTS)
  const watchWith = (v: string, c: typeof counts.Type) => ({ watch: "Testdorp 2027", code: "9999", verdict: v, ...c })

  it.prop("a watch whose counts change and verdict stays is no change", { v: verdict, before: counts, after: counts }, ({ after, before, v }) => {
    assert.isFalse(failuresChanged(night(watchWith(v, before)), night(watchWith(v, after))))
  })

  it.prop(
    "a watch whose verdict changes is a change, whatever its counts",
    { from: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })), step: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })), c: counts },
    ({ c, from, step }) => {
      // Two different verdicts by construction: the next one round, one to three steps on.
      const v1 = VERDICTS[from] ?? "due"
      const v2 = VERDICTS[(from + step) % VERDICTS.length] ?? "due"
      assert.isTrue(failuresChanged(night(watchWith(v1, c)), night(watchWith(v2, c))), `${v1} to ${v2}`)
    }
  )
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

describe("live summary: PDOK refusing a draw", () => {
  const assertion = (fullName: string, status: string, message?: string) => ({
    fullName,
    status,
    failureMessages: message === undefined ? [] : [`${message}\n    at Teststraat 1, 0000 ZZ Testdorp`]
  })
  /** The failure messages a refused test ends with, one per shape, as the live tests produce them. */
  const shapes = {
    // A sample that met the refusal (randomAddresses), or a neighbour check that lets the refusal through.
    sample: "SampleShort: refused by PDOK: HTTP 429",
    neighbour: "SampleFailed: refused by PDOK: HTTP 429",
    // DeAfvalApp's and Afvalinfolijn's `mapError(tagOnly)`: the error reduced to its tag and status.
    tagOnly: LiveSample.failureTag(new LiveSample.SampleFailed({ reason: "RefusedBefore", status: 429 })),
    // A publication watch whose probe met it: "could not judge", with the failure's tag.
    watch: `AssertionError: ${
      PublicationWatch.message("unjudged", { asked: 2, published: 0, notYet: 1, unjudged: 0, failed: [PublicationWatch.tagOf(new LiveSample.SampleFailed({ reason: "HttpClientError", status: 429 }))] }, "unused")
    }: expected 'unjudged' to equal 'notYet'`
  }
  const run = {
    testResults: [
      {
        name: "/x/packages/opzet/test/live.test.ts",
        assertionResults: [
          assertion("live: Testdorp", "failed", shapes.sample),
          assertion("live: Testdorp neighbour", "failed", shapes.neighbour),
          assertion("live: Testdorp 2027 watch", "failed", shapes.watch),
          assertion("live: Teststad", "failed", "AssertionError: no lookup failed: expected [ 'failed:x' ] to deeply equal []"),
          assertion("live: Testerdam", "passed")
        ]
      },
      { name: "/x/packages/deafvalapp/test/live.test.ts", assertionResults: [assertion("live: Testdorp is not ours", "failed", shapes.tagOnly)] },
      {
        name: "/x/packages/rova/test/live.test.ts",
        assertionResults: [assertion("live: Testdorp", "failed", "AssertionError: no lookup failed"), assertion("live: Teststad 2027 watch", "failed", "AssertionError: due: published")]
      }
    ]
  }
  const reports = [{ draws: "9999", holds: 100, drawn: 2, refused: 429 }]
  const { markdown, passed } = summarise(run, reports, 77, 6)
  const failed = markdown.split("## Failed")[1]?.split("\n## ")[0] ?? ""
  const refusedGroup = failed.split("### Due")[0] ?? ""

  it("lists a refused test of every shape with its status under its own heading, first, never as failing or due", () => {
    assert.include(refusedGroup, "### Refused by PDOK: stop, do not rerun until it answers again")
    assert.include(refusedGroup, "PDOK answered HTTP 429 to a draw")
    for (const name of ["opzet: live: Testdorp (HTTP 429)", "opzet: live: Testdorp neighbour (HTTP 429)", "opzet: live: Testdorp # watch (HTTP 429)", "deafvalapp: live: Testdorp is not ours (HTTP 429)"]) {
      assert.include(refusedGroup, `- ${name}`)
    }
    const failing = (failed.split("### Failing")[1] ?? "").split("<details>")[0] ?? ""
    assert.include(failing, "- opzet: live: Teststad")
    assert.include(failing, "- rova: live: Testdorp")
    assert.notInclude(failing, "watch")
    assert.include(failed.split("### Due")[1]?.split("### Failing")[0] ?? "", "- rova: live: Teststad # watch", "a due watch that met no refusal stays due")
    assert.isFalse(passed)
  })

  it("exports every refused test as Refused, never Failing with a replay", () => {
    const snapshot = maintenanceSnapshot(markdown, "101", [], 77, 6)
    const verdicts = Object.fromEntries(snapshot.tasks.map((t) => [t.check, t.verdict]))
    assert.deepStrictEqual(verdicts, {
      "live: Testdorp (HTTP 429)": "Refused",
      "live: Testdorp neighbour (HTTP 429)": "Refused",
      "live: Testdorp # watch (HTTP 429)": "Refused",
      "live: Testdorp is not ours (HTTP 429)": "Refused",
      "live: Teststad": "Failing",
      "live: Testdorp": "Failing",
      "live: Teststad # watch": "Due"
    })
    const tasks = maintenanceTasks(markdown, "101")
    assert.include(tasks, "| 101 | Refused | deafvalapp: live: Testdorp is not ours (HTTP 429) |")
    assert.include(tasks, "For Refused, do not replay")
  })

  it("takes the rerun commands from the packages that met the refusal only, and tells the rest to wait", () => {
    const rerun = markdown.split("Rerun one failing test")[1]?.split("</details>")[0] ?? ""
    assert.include(rerun, "--project rova")
    assert.notInclude(rerun, "--project opzet")
    assert.notInclude(rerun, "--project deafvalapp")
    assert.include(rerun, "wait until it answers again before rerunning anything")
    const seedSection = markdown.split("## Run seed")[1]?.split("\n## ")[0] ?? ""
    assert.include(seedSection, "Never rerun deafvalapp, opzet, which met it, until then.")
    assert.include(seedSection, "KLIKO_LIVE_SEED=77")
    const unrefused = { testResults: [{ name: "/x/packages/opzet/test/live.test.ts", assertionResults: [assertion("live: Teststad", "failed", "AssertionError: no lookup failed")] }] }
    const clean = summarise(unrefused, [], 77, 6).markdown
    assert.include(clean, "Rerun one failing test", "without a refusal, the commands stay")
    assert.notInclude(clean, "wait until it answers again")
  })

  it("fails the run on a refusal in the counts alone, and then reruns nothing, since no package can be named", () => {
    const clean = { testResults: [{ name: "/x/packages/opzet/test/live.test.ts", assertionResults: [assertion("live: Testdorp", "passed")] }] }
    for (const line of [
      { draws: "9999", holds: -1, drawn: 1, refused: 403 },
      { watch: "Testdorp 2027", code: "9999", verdict: "unjudged", asked: 1, published: 0, notYet: 0, unjudged: 0, failed: ["SampleFailed HTTP 403"] },
      { entry: "burgerportaal", code: "9999", tried: 0, failed: ["stopped: SampleShort HTTP 403"] },
      { survey: "types 2027 against 2026", code: "9999", verdict: "incomplete", incomplete: true, stopped: "pdok: RefusedBefore (refused by PDOK: HTTP 403)" }
    ]) {
      const night = summarise(clean, [line], 77, 6)
      assert.isFalse(night.passed, JSON.stringify(line))
      assert.match(night.markdown, /^# Live check: FAILED/)
      assert.include(night.markdown, "PDOK answered HTTP 403 to a draw")
      assert.include(night.markdown, "No package is to be rerun")
      assert.notInclude(night.markdown, "KLIKO_LIVE_SEED=77")
    }
    // A neighbour test's own `refused` count and a 503 are no refusal by PDOK.
    assert.isTrue(summarise(clean, [{ code: "9999", stratum: "neighbour", refused: 4, tried: 4 }, { draws: "9999", holds: 10, drawn: 4 }], 77, 6).passed)
    assert.isTrue(summarise(clean, [{ watch: "w", code: "9999", verdict: "notYet", asked: 1, published: 0, notYet: 1, unjudged: 0, failed: [] }]).passed)
  })

  it("never prints a failure message, and the issue tracks a refused test apart", () => {
    assert.notInclude(markdown, "0000")
    assert.notInclude(markdown, "Teststraat")
    assert.notInclude(markdown, "could not judge")
    assert.include(changeKey(markdown), "refused - opzet: live: Testdorp (HTTP 429)")
  })
})

describe("live summary: time per package", () => {
  const file = (pkg: string, minutes: number, status: "passed" | "failed" = "passed") => ({
    name: `/x/packages/${pkg}/test/live.test.ts`,
    startTime: 1_000_000,
    endTime: 1_000_000 + minutes * 60_000,
    assertionResults: [{ fullName: "live: Testdorp 0000ZZ", status }]
  })

  it("prints each package's wall time, slowest first, and nothing else about the tests", () => {
    const { markdown } = summarise({ testResults: [file("rova", 4.24), file("opzet", 31.5), file("irado", 0.96)] }, [])
    const times = markdown.split("## Time per package")[1] ?? ""
    assert.include(times, "| Package | Minutes |")
    const rows = times.split("\n").filter((l) => /^\| [a-z]/.test(l) && !l.startsWith("| Package"))
    assert.deepStrictEqual(rows, ["| opzet | 31.5 |", "| rova | 4.2 |", "| irado | 1.0 |"])
    assert.notInclude(times, "Testdorp")
    assert.notInclude(times, "0000ZZ")
  })

  it("leaves out files that are not live tests or carry no times, and the section when none has", () => {
    const other = { name: "/x/packages/core/test/calendar.test.ts", startTime: 0, endTime: 600_000, assertionResults: [] }
    const untimed = { name: "/x/packages/rd4/test/live.test.ts", assertionResults: [{ fullName: "live: Testdorp", status: "passed" }] }
    assert.notInclude(summarise({ testResults: [other, untimed] }, []).markdown, "## Time per package")
    const times = summarise({ testResults: [other, untimed, file("circulus", 2)] }, []).markdown.split("## Time per package")[1] ?? ""
    assert.include(times, "| circulus | 2.0 |")
    assert.notInclude(times, "| core |")
    assert.notInclude(times, "| rd4 |")
  })

  it("prints the run's span, from the earliest start to the latest end, not the sum or the slowest", () => {
    const at = (pkg: string, startMinute: number, minutes: number) => ({
      ...file(pkg, minutes),
      startTime: 1_000_000 + startMinute * 60_000,
      endTime: 1_000_000 + (startMinute + minutes) * 60_000
    })
    // Three files: two side by side from minute 0, one queued at minute 20; the run spans 0 to 45.
    const { markdown } = summarise({ testResults: [at("opzet", 0, 30), at("rova", 0, 20), at("irado", 20, 25)] }, [])
    const lines = markdown.split("\n").filter((l) => l.startsWith("Run span:"))
    assert.deepStrictEqual(lines, ["Run span: 45.0 minutes, from the first live test file's start to the last one's end; compare this with the job's 120-minute limit."])
    assert.isTrue(markdown.indexOf("Run span:") > markdown.indexOf("## Time per package"))
  })

  it("does not count as a change for the live-check issue", () => {
    const before = summarise({ testResults: [file("opzet", 30, "failed")] }, []).markdown
    const after = summarise({ testResults: [file("opzet", 41, "failed")] }, []).markdown
    assert.notStrictEqual(before, after)
    assert.isFalse(failuresChanged(before, after))
    const spanOf = (markdown: string) => markdown.split("\n").find((l) => l.startsWith("Run span:"))
    assert.notStrictEqual(spanOf(before), spanOf(after))
  })
})

describe("live summary: skipped areas", () => {
  const run = {
    testResults: [{
      name: "/x/packages/burgerportaal/test/live.test.ts",
      assertionResults: [
        { fullName: "live rmn: Testdorp", status: "passed" },
        { fullName: "live rmn: Testdorp, units with an addition", status: "skipped" }
      ]
    }]
  }
  const reports = [
    { entry: "burgerportaal", code: "9999", tried: 30, nextYear: 30, thisYearOnly: 0, failed: [], flaky: [], differentDays: [] },
    { entry: "burgerportaal", code: "9999", stratum: "units with an addition", skipped: "too few addresses with a postcode", available: 6 }
  ]

  it("lists each skipped area in its own section, with its stratum, CBS code, reason and count", () => {
    const { markdown } = summarise(run, reports)
    const skipped = markdown.split("## Skipped, not proven")[1]?.split("\n## ")[0] ?? ""
    assert.include(skipped, "- burgerportaal: units with an addition, CBS 9999: too few addresses with a postcode (6 available)")
    assert.notInclude(markdown.split("## Counts per municipality")[1] ?? "", "units with an addition", "never a row of counts")
  })

  it("never counts a skipped area as a pass", () => {
    const { markdown } = summarise(run, reports)
    assert.include(markdown, "1 of 1 live tests passed")
    assert.include(markdown, "| burgerportaal | 1 | 1 | 0 | 0 | 1 |", "ran 1, passed 1, skipped 1")
  })

  it("leaves the section out when nothing was skipped", () => {
    assert.notInclude(summarise(run, reports.slice(0, 1)).markdown, "## Skipped")
  })
})

describe("live summary: the run seed", () => {
  const withSeed = (seed: number) => summarise(results("failed"), [], seed, 6).markdown

  it("prints the seed and how to rerun a package with it, and nothing else about the homes", () => {
    const markdown = withSeed(123456)
    assert.include(markdown, "Seed: 123456")
    assert.include(markdown, "KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=6 KLIKO_LIVE_SEED=123456 bunx vitest run --project <pkg> test/live.test.ts")
  })

  it("prints no seed section when there is none", () => {
    assert.notInclude(summarise(results("failed"), []).markdown, "Run seed")
  })

  it("a seed that changes every night is no change for the issue", () => {
    assert.isFalse(failuresChanged(withSeed(111), withSeed(222)))
    assert.isFalse(failuresChanged(summarise(results("failed"), []).markdown, withSeed(222)))
  })
})

describe("live summary: homes known to the data API only", () => {
  it("lists each run's apiOnly count with its verdicts, and none when there are none", () => {
    const reports = [
      { entry: "burgerportaal", code: "9999", stratum: "letter", tried: 10, nextYear: 9, apiOnly: 1, apiOnlyVerdicts: ["same as the bare number (52 days)"] },
      { entry: "burgerportaal", code: "9998", tried: 6, nextYear: 6, apiOnly: 0, apiOnlyVerdicts: [] }
    ]
    const { markdown } = summarise(results("passed"), reports)
    const listed = markdown.split("## Known to the data API only (accepted, at most 1 in 30)")[1]?.split("\n## ")[0] ?? ""
    assert.include(listed, "- burgerportaal: letter, CBS 9999: 1 of 10 (same as the bare number (# days))", "verdicts are scrubbed of numbers")
    assert.notInclude(listed, "CBS 9998")
    assert.notInclude(summarise(results("passed"), [reports[1] ?? {}]).markdown, "Known to the data API only")
  })
})

describe("live summary: homes ROVA's GRIP refused", () => {
  it("lists each municipality's published, unpublished and unread counts, none without a refusal, and never in the issue's comparison", () => {
    const reports = [
      { entry: "rova", code: "9999", tried: 6, nextYear: 5, failed: ["failed:addressGone: grip: x"], gripRefused: { published: 0, unpublished: 1, unread: 0 } },
      { entry: "rova", code: "9998", tried: 6, nextYear: 6, gripRefused: { published: 0, unpublished: 0, unread: 0 } }
    ]
    const { markdown } = summarise(results("failed"), reports)
    const listed = markdown.split("## Homes GRIP refused, by their calendar (a diagnostic, never a verdict)")[1]?.split("\n## ")[0] ?? ""
    // The whole section, line by line: any field beyond the counts (a detail, a label) fails here.
    assert.deepStrictEqual(listed.split("\n").filter((l) => l !== ""), ["- rova, CBS 9999: 1 refused: 0 published, 1 unpublished, 0 unread"])
    assert.notInclude(summarise(results("passed"), [reports[1] ?? {}]).markdown, "Homes GRIP refused")
    const other = [{ ...reports[0], gripRefused: { published: 1, unpublished: 0, unread: 0 } }, reports[1] ?? {}]
    assert.isFalse(failuresChanged(markdown, summarise(results("failed"), other).markdown), "counts that move are no change for the issue")
  })
})

describe("live summary: a neighbour check that was not refused", () => {
  const base = { entry: "burgerportaal", code: "9999", stratum: "neighbour", collector: "testcollector", refused: 3, tried: 4 }
  const markdownOf = (line: Record<string, unknown>) => summarise(results("failed"), [line]).markdown
  const row = (line: Record<string, unknown>) =>
    (markdownOf(line).split("## Counts per municipality")[1] ?? "").split("\n").find((l) => l.startsWith("| burgerportaal: neighbour")) ?? ""

  it("names each lookup that was not refused and the slowest lookup, so a timeout and a found address read apart", () => {
    assert.include(row({ ...base, verdicts: ["CollectorUnavailable (address: timeout)"], ms: [2244, 405, 604, 10704] }), "| CollectorUnavailable (address: timeout), slowest lookup 10704 ms |")
    assert.include(row({ ...base, verdicts: ["found"], ms: [700, 300, 450, 520] }), "| found, slowest lookup 700 ms |")
    assert.include(row({ ...base, refused: 2, verdicts: ["CollectorUnavailable (calendar: HTTP 503)", "CollectorUnavailable"], ms: [1, 2, 3, 4] }), "| CollectorUnavailable (calendar: HTTP 503), CollectorUnavailable, slowest lookup 4 ms |")
  })

  it("prints the verdicts BurgerPortaal's neighbour check builds from an outage as they are", () => {
    const verdicts = [
      new Upstream.TransportError({ operation: "signIn", reason: "timeout", detail: "no token" }),
      new Upstream.TransportError({ operation: "address", reason: "network", detail: "reset" }),
      new Upstream.UpstreamHttpError({ operation: "calendar", status: 503, retryAfterSeconds: null }),
      new Upstream.UpstreamDecodeError({ operation: "address", issue: "Teststraat 12 0000ZZ" })
    ].map((error) => neighbourVerdict(Upstream.toUnavailable("Testcollector", error)))
    // Without the API key the portal is not asked (BurgerPortaal's `Client.ts`, `NotConfigured`).
    const switchedOff = neighbourVerdict(new CollectorUnavailable({ collector: "Testcollector", transient: false, reason: "switchedOff", detail: "switched off: no API key" }))
    assert.include(
      row({ ...base, refused: 0, verdicts: [...verdicts, switchedOff], ms: [1, 2, 3, 4, 5] }),
      "| CollectorUnavailable (signIn: timeout), CollectorUnavailable (address: network), CollectorUnavailable (calendar: HTTP 503), CollectorUnavailable (address: unreadable response), CollectorUnavailable (switched off: no API key), slowest lookup 5 ms |"
    )
  })

  it("prints fixed words only: a verdict of any other shape is \"other\", whatever it holds", () => {
    for (const verdict of ["CollectorUnavailable (Teststraat 12)", "CollectorUnavailable (calendar: 0000ZZ)", "Teststraat", "found 0000ZZ"]) {
      const printed = row({ ...base, verdicts: [verdict], ms: [1] })
      assert.include(printed, "| other, slowest lookup 1 ms |", verdict)
      assert.notMatch(printed, /Teststraat|0000ZZ|12/)
    }
  })

  it("prints nothing when every lookup was refused, and a new verdict or timing is no change for the issue", () => {
    const clean = row({ ...base, refused: 4, verdicts: [], ms: [2244, 405, 604, 9000] })
    assert.match(clean, /\| {2}\|$/, "an empty Failures column")
    assert.notInclude(clean, "slowest")
    assert.isFalse(failuresChanged(markdownOf({ ...base, verdicts: [], ms: [1, 2, 3, 4] }), markdownOf({ ...base, verdicts: ["found"], ms: [9000, 2, 3, 4] })))
  })
})

it("reports Irado pairs beyond the website calendar without changing the issue verdict", () => {
  const summary = (unverifiedPairs: unknown) =>
    summarise(results("passed"), [{ entry: "irado", code: "0606", tried: 6, unverifiedPairs }]).markdown
  assert.include(summary(2), "CBS 0606: 2 unverified")
  assert.isFalse(failuresChanged(summary(0), summary(2)))
  for (const invalid of [-1, 0.5, "private", Number.MAX_SAFE_INTEGER + 1]) {
    assert.strictEqual(summary(invalid), summary(0))
  }
})

describe("live summary: Amsterdam table draws", () => {
  const summary = (drawMisses: unknown, tried = 0) =>
    summarise(results("failed"), [{ entry: "amsterdam", code: "9999", tried, failed: ["lookup"], drawMisses }]).markdown

  it("appends fixed draw counts only to an empty sample's Failures cell without changing the issue key", () => {
    const markdown = summary({ zeroMatches: 6 })
    assert.include(markdown, "| lookup, zeroMatches 6 |")
    assert.strictEqual(changeKey(markdown), changeKey(summary(undefined)))
    assert.strictEqual(summary({ zeroMatches: 5 }, 1), summary(undefined, 1))
    assert.include(summary({ httpServer: 2, httpClient: 1 }), "| lookup, httpClient 1, httpServer 2 |")
  })

  it("shows other HTTP failures when no address was drawn", () => {
    assert.include(summary({ http: 2 }), "| lookup, http 2 |")
  })

  it("keeps other HTTP failures alongside zero matches", () => {
    assert.include(summary({ http: 2, zeroMatches: 4 }), "| lookup, zeroMatches 4, http 2 |")
  })

  it("ignores private keys, invalid counts and non-records", () => {
    const privateText = "https://example.invalid/private"
    const mixed = {
      [privateText]: 1, Teststraat: 2, missingCount: -1, emptyPage: 0.5, unusableRow: "0000ZZ",
      decode: { error: privateText }, transport: Number.MAX_SAFE_INTEGER + 1, httpClient: "6", zeroMatches: 0
    }
    assert.include(summary(mixed), "| lookup, zeroMatches 0 |")
    assert.strictEqual(summary(mixed), summary({ zeroMatches: 0 }))
    for (const value of [null, privateText, Object.assign([], { zeroMatches: 1 }), Object.assign(new Error(privateText), { zeroMatches: 1 }), Object.create({ zeroMatches: 1 })]) {
      assert.strictEqual(summary(value), summary(undefined))
    }
  })
})

describe("live summary: an upstream's HTTP status survives the scrub", () => {
  const failures = (failed: ReadonlyArray<string>) => {
    const { markdown } = summarise(results("failed"), [{ entry: "test", code: "9999", tried: 4, nextYear: 1, failed }])
    return markdown.split("## Counts per municipality")[1] ?? ""
  }

  it("tells a rate limit, a block and an outage apart in the Failures column", () => {
    const table = failures(["failed:Testcollector lookup: HTTP 429", "failed:Testcollector calendar: HTTP 403", "failed:Testcollector calendar: HTTP 503"])
    assert.include(table, "failed:Testcollector lookup: HTTP 429")
    assert.include(table, "failed:Testcollector calendar: HTTP 403")
    assert.include(table, "failed:Testcollector calendar: HTTP 503")
  })

  it("keeps the failure's reason before the detail, and reads the older lines without one alike", () => {
    const table = failures([
      "failed:rateLimited: Testcollector lookup: HTTP 429",
      "failed:refused: Testcollector calendar: HTTP 403",
      "failed:upstreamError: Testcollector calendar: HTTP 503",
      "flaky:timeout: Testcollector calendar: timeout",
      "failed:Testcollector calendar: HTTP 404"
    ])
    assert.include(table, "failed:rateLimited: Testcollector lookup: HTTP 429")
    assert.include(table, "failed:refused: Testcollector calendar: HTTP 403")
    assert.include(table, "failed:upstreamError: Testcollector calendar: HTTP 503")
    assert.include(table, "flaky:timeout: Testcollector calendar: timeout")
    assert.include(table, "failed:Testcollector calendar: HTTP 404")
  })

  it("keeps the SDK's issue after the detail, so failures of one kind can be told apart, numbers scrubbed", () => {
    const table = failures([
      "failed:unreadable: result: unreadable response; issue: the page lists no year for a known address",
      "failed:unreadable: result: unreadable response; issue: the page names another address than was sent",
      "failed:unreadable: calendar: unreadable response; issue: line 12 is not a code and its days"
    ])
    assert.include(table, "failed:unreadable: result: unreadable response; issue: the page lists no year for a known address")
    assert.include(table, "failed:unreadable: result: unreadable response; issue: the page names another address than was sent")
    assert.include(table, "issue: line # is not a code and its days")
  })

  it("still scrubs every other number, and a postcode, even right after HTTP", () => {
    const table = failures(["failed:Teststraat 12 HTTP 4290", "failed:HTTP 0000ZZ", "differs: 2 missing, 1 extra", "failed:HTTP 999"])
    assert.include(table, "failed:Teststraat # HTTP #")
    assert.include(table, "failed:HTTP ####XX")
    assert.include(table, "differs: # missing, # extra")
    assert.include(table, "failed:HTTP #", "a number that is no HTTP status goes")
    assert.notMatch(table, /Teststraat 12|4290|0000ZZ|HTTP 999/)
  })
})

describe("live summary: the scrub, for any text", () => {
  it.prop(
    "keeps an HTTP status in the SDKs' wording, whatever the status",
    { status: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })), prefix: Schema.Literals(["failed:schedules", "refused by PDOK", "calendar"]) },
    ({ prefix, status }) => {
      assert.isTrue(scrub(`${prefix}: HTTP ${status}`).endsWith(`HTTP ${status}`))
    }
  )

  // Any text, with postcode-like runs and "HTTP <number>" runs (statuses, numbers that are none, a digit more) spliced in.
  // Postcode-like runs are 0000 to 0999, which no Dutch postcode uses, so a printed counterexample is never a real one.
  const piece = Schema.Union([
    Schema.String,
    Schema.Struct({
      digits: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })),
      space: Schema.Boolean,
      letters: Schema.Literals(["ZZ", "AB", "XY"])
    }),
    Schema.Struct({
      http: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })),
      more: Schema.UndefinedOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 })))
    })
  ])
  const textOf = (p: typeof piece.Type): string =>
    typeof p === "string"
      ? p
      : "digits" in p
      ? `${String(p.digits).padStart(4, "0")}${p.space ? " " : ""}${p.letters}`
      : `HTTP ${p.http}${p.more ?? ""}`

  it.prop("leaves no digit outside an HTTP status, and no postcode", { pieces: Schema.Array(piece) }, ({ pieces }) => {
    const out = scrub(pieces.map(textOf).join(""))
    assert.notMatch(out.replace(/HTTP [1-5]\d\d(?!\d)/g, ""), /\d/, out)
    assert.notMatch(out, /\d{4}\s?[A-Z]{2}/, out)
  })
})

describe("live summary: a -t pattern per failing test", () => {
  // As vitest names an Opzet test inside its host block (fake deployment and CBS code).
  const nested = {
    ancestorTitles: ["live: every served municipality", "testdeploy"],
    title: "{ id: 'testdeploy', name: 'Test', …(3) }: { code: '9999', name: 'Testdorp' }",
    fullName: "live: every served municipality testdeploy { id: 'testdeploy', name: 'Test', …(3) }: { code: '9999', name: 'Testdorp' }"
  }
  // vitest's own full name for `-t`: describe names joined with " > " (createTaskName).
  const vitestName = [...nested.ancestorTitles, nested.title].join(" > ")

  it("matches the name vitest matches -t against, where the printed name does not, and prints no digit", () => {
    const pattern = rerunPattern(nested)
    assert.isTrue(new RegExp(pattern).test(vitestName))
    assert.isFalse(new RegExp(nested.fullName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(vitestName), "the space-joined name matches nothing")
    assert.notMatch(pattern, /\d/)
    assert.isFalse(new RegExp(pattern).test(vitestName.replace("Testdorp", "Elders")), "another municipality is not matched")
  })

  it("pastes inside double quotes: no $, backtick, quote, backslash or ! a shell would read", () => {
    const pattern = rerunPattern({ title: "a $b `c` \"d\" e\\f g! !!", fullName: "" })
    assert.notMatch(pattern.replace(/\\[^$`"\\!]/g, ""), /[$`"\\!]/)
    assert.isTrue(new RegExp(pattern).test("a $b `c` \"d\" e\\f g! !!"))
  })

  it("prints no digit for a title with an HTTP status, which scrub keeps, and still matches it", () => {
    const title = "Testdorp answers HTTP 503 at 4 homes"
    const pattern = rerunPattern({ title, fullName: "" })
    assert.notMatch(pattern, /\d/)
    assert.isTrue(new RegExp(pattern).test(title))
    assert.isTrue(new RegExp(pattern).test("Testdorp answers HTTP 429 at 12 homes"))
  })

  it("lists one rerun command per failing test in a block the issue's comparison never reads", () => {
    const failing = { testResults: [{ name: "/x/packages/opzet/test/live.test.ts", assertionResults: [{ ...nested, status: "failed" }] }] }
    const { markdown } = summarise(failing, [], 123, 6)
    assert.include(markdown, `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=6 KLIKO_LIVE_SEED=123 bunx vitest run --project opzet packages/opzet/test/live.test.ts -t "${rerunPattern(nested)}"`)
    assert.strictEqual(changeKey(markdown), changeKey(markdown.replace(/<details><summary>Rerun[\s\S]*?<\/details>\n/, "")))
  })
})

describe("live-check maintenance tasks", () => {
  const failing = summarise(results("failed"), [], 42).markdown
  const repeated = failing.replace("- opzet: live: Testdorp", "- opzet: live: Testdorp\n- opzet: live: Testdorp")
  const due = failing.replace("## Failed", "## Failed\n### Due")
  const previous = failing + maintenanceTasks(failing, "101")
  const priors = [{ run: "101", text: JSON.stringify(maintenanceSnapshot(failing, "101")) }]

  it("keeps the first run for a continuing failure without notifying on repeats", () => {
    const tasks = maintenanceTasks(repeated, "102", priors, results("failed"))
    assert.include(tasks, "Latest run: 102")
    assert.strictEqual(tasks.split("| 101 | Failing | opzet: live: Testdorp | yes, in 102 |").length, 2)
    assert.isFalse(failuresChanged(previous, repeated + tasks))
  })

  it("starts a fresh task on a change of verdict and drops resolved tasks", () => {
    const tasks = maintenanceTasks(due, "102", priors, results("failed"))
    assert.include(tasks, "| 102 | Due | opzet: live: Testdorp | yes, in 102 |")
    assert.notInclude(tasks, "101")
    assert.isTrue(failuresChanged(previous, due + tasks))
    assert.strictEqual(maintenanceTasks(summarise(results("passed"), []).markdown, "102", priors, results("passed")), "")
  })

  it("keeps the original report when the appendix would overflow the issue body", () => {
    assert.isEmpty(maintenanceTasks(failing.padEnd(65_400), "102", priors))
  })

  it("never republishes free text from the previous issue body or assertion details", () => {
    const tasks = maintenanceTasks(failing + "\n## Notes\n- private", "102", priors, results("failed"))
    assert.include(tasks, "| 101 | Failing | opzet: live: Testdorp | yes, in 102 |")
    assert.notInclude(tasks, "private")
  })
})

describe("live summary: collections that stop while others go on", () => {
  const reports = [
    { entry: "gemeente-assen", code: "9999", tried: 6, nextYear: 6, stoppedTypes: { PACKAGES: 5 } },
    { entry: "rova", code: "9998", tried: 6, nextYear: 6, stoppedTypes: {} },
    { entry: "rova", code: "9997", tried: 6, nextYear: 6, stoppedTypes: { PAPER: 0 } },
    { entry: "rmn", stratum: "units", recheck: true, code: "9996", tried: 30, nextYear: 30, stoppedTypes: { PAPER: 2, GREEN: 0 } }
  ]

  it("lists the counts per type and municipality, and never fails a passing run", () => {
    const { markdown, passed } = summarise(results("passed"), reports)
    assert.isTrue(passed)
    assert.match(markdown, /^# Live check: passed/)
    const part = markdown.split("## Collections that stop while the home's others go on")[1]?.split("\n## ")[0] ?? ""
    assert.include(part, "- gemeente-assen, CBS 9999: PACKAGES 5 of 6 homes")
    assert.notInclude(part, "9998")
    assert.notInclude(part, "9997", "a type counted at zero homes is no stop")
    assert.include(part, "- rmn: units (recheck), CBS 9996: PAPER 2 of 30 homes", "the stratum and the recheck, as in the counts table")
    assert.include(part, "31 January in December, otherwise two weeks out")
  })

  it("reads counts by type from stoppedTypes, never the string a stopped test writes", () => {
    const stoppedTest = { entry: "omrin", code: "9995", tried: 6, nextYear: 6, stopped: "timeout after 300 s" }
    assert.notInclude(summarise(results("passed"), [stoppedTest]).markdown, "Collections that stop")
  })

  it("is left out when nothing stopped", () => {
    assert.notInclude(summarise(results("passed"), [reports[1] ?? {}, reports[2] ?? {}]).markdown, "Collections that stop")
  })
})

describe("live summary: Amsterdam's weekly survey", () => {
  const weekly = (markdown: string) => markdown.split("## Amsterdam, weekly checks")[1]?.split("\n## ")[0] ?? ""

  it("prints only fixed paper labels and safe counts after a complete pass", () => {
    const show = (paper: unknown, incomplete = false) => weekly(summarise(results("passed"), [
      { stratum: "weekly survey", values: 1, paper, incomplete }
    ]).markdown)
    assert.include(show({ rows: 0 }), "Interval 1 Papier slash rows: 0")
    assert.notInclude(show({ rows: 0 }, true), "Papier")
    for (const rows of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, "Teststraat", null]) {
      assert.notInclude(show({ rows }), "Papier")
    }
    assert.notInclude(show(Object.create({ rows: 1 })), "Papier")
    assert.notInclude(show({ get rows() { throw new Error("unexpected access") } }), "Papier")
    const key = (rows: number) => changeKey(summarise(results("failed"), [{ stratum: "weekly survey", paper: { rows } }]).markdown)
    assert.strictEqual(key(0), key(5))
    const report = show({ rows: 2, complete: 1, allPast: 1, short: -3, invalid: "Teststraat", Testdorp: 5 })
    assert.include(report, "complete 1")
    assert.include(report, "allPast 1")
    assert.notInclude(show({ rows: 1, allPast: -1 }), "allPast")
    assert.notInclude(report, "Test")
    assert.notInclude(report, "-3")
  })

  it("says how far a survey cut off got, and that nothing was judged", () => {
    const { markdown } = summarise(results("failed"), [
      { code: "9999", stratum: "weekly survey", incomplete: true, pagesRead: 41, pages: 59, rows: 410000, requests: 41 }
    ])
    assert.include(weekly(markdown), "- Whole-table survey: cut off after 41 of 59 pages (410000 rows read); no rule value was judged.")
  })

  it("counts the rule values of a survey that finished", () => {
    const { markdown } = summarise(results("passed"), [{ code: "9999", stratum: "weekly survey", values: 84, rows: 585055, requests: 59 }])
    assert.include(weekly(markdown), "- Whole-table survey: 84 rule values read.")
  })

  it("shows the Christmas-tree notice's values and its end, only when there are any", () => {
    const line = (treeNoticeValues: number) =>
      weekly(summarise(results("failed"), [{ code: "9999", stratum: "weekly survey", values: 84, rows: 585055, requests: 59, treeNoticeValues, treeNoticeUntil: "2027-01-17" }]).markdown)
    assert.include(line(2), "  - Christmas-tree notice (due until 2027-01-17): 2 values")
    assert.notInclude(line(0), "Christmas-tree notice")
    const withUntil = (treeNoticeUntil: string) =>
      weekly(summarise(results("failed"), [{ code: "9999", stratum: "weekly survey", values: 84, rows: 585055, requests: 59, treeNoticeValues: 2, treeNoticeUntil }]).markdown)
    // The date is the counts line's own, never one written into the summary.
    assert.include(withUntil("2027-02-01"), "  - Christmas-tree notice (due until 2027-02-01): 2 values")
    // Anything but a date is never printed.
    const notADate = withUntil("Teststraat 1")
    assert.include(notADate, "  - Christmas-tree notice (due until its end): 2 values")
    assert.notInclude(notADate, "Teststraat")
    // A counts line from before the notice: no line, no error.
    const before = weekly(summarise(results("passed"), [{ code: "9999", stratum: "weekly survey", values: 84, rows: 585055, requests: 59 }]).markdown)
    assert.include(before, "- Whole-table survey: 84 rule values read.")
    assert.notInclude(before, "Christmas-tree notice")
  })
})
