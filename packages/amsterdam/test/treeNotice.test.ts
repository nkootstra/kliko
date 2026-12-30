/**
 * The live strata's verdict for Amsterdam's Christmas-tree notice (`treeNotice.ts`): "due" only for that notice,
 * only through 17 January 2027, and only when every other check holds.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import * as TreeNotice from "./treeNotice.ts"

const TREES = "Breng uw kerstboom van 28 december tot en met 17 januari naar een Inleverplek in de buurt. Of naar een Recyclepunt. Op 1 januari halen we geen kerstbomen op."
/** The same sentences with a link in them, as Amsterdam rewrote the notice on 21 December (its exact text is not recorded). */
const LINKED =
  "Breng uw kerstboom van 28 december tot en met 17 januari naar een <a href=\"https://www.amsterdam.nl/afval/\" target=\"_blank\">Inleverplek in de buurt</a>. Of naar een Recyclepunt. Op 1 januari halen we geen kerstbomen op."

const row = (fields: Partial<TreeNotice.NoticeRow> = {}): TreeNotice.NoticeRow => ({
  afvalwijzerFractieCode: "GFT",
  afvalwijzerBasisroutetypeCode: "ROLCONTAIN",
  afvalwijzerPerXWeken: "1",
  afvalwijzerOphaaldagen2: "donderdag",
  afvalwijzerAfvalkalenderMelding: TREES,
  afvalwijzerAfvalkalenderVan: "2026-12-16T00:00:00",
  afvalwijzerAfvalkalenderTot: "2027-01-17T00:00:00",
  ...fields
})

describe("the recorded Christmas-tree notice", () => {
  it("is recognised in its plain and its linked wording", () => {
    assert.isTrue(TreeNotice.isTreeNotice(row()))
    assert.isTrue(TreeNotice.isTreeNotice(row({ afvalwijzerAfvalkalenderMelding: LINKED })))
  })

  it.each([
    ["the rolcontainer notice", row({ afvalwijzerAfvalkalenderMelding: "Op 25 en 26 december en 1 januari legen we geen rolcontainers." })],
    ["a notice about GFT itself", row({ afvalwijzerAfvalkalenderMelding: "Op 1 januari legen we geen GFT-containers." })],
    ["no notice", row({ afvalwijzerAfvalkalenderMelding: null })]
  ] as const)("other text is not it: %s", (_, other) => {
    assert.isFalse(TreeNotice.isTreeNotice(other))
  })

  it.each([
    ["a later end", row({ afvalwijzerAfvalkalenderTot: "2027-01-24T00:00:00" })],
    ["an earlier start", row({ afvalwijzerAfvalkalenderVan: "2026-12-01T00:00:00" })],
    ["no start", row({ afvalwijzerAfvalkalenderVan: null })],
    ["next year's window", row({ afvalwijzerAfvalkalenderVan: "2027-12-16T00:00:00", afvalwijzerAfvalkalenderTot: "2028-01-17T00:00:00" })]
  ] as const)("a moved window is not it: %s", (_, moved) => {
    assert.isFalse(TreeNotice.isTreeNotice(moved))
  })

  it.each([
    ["residual waste", row({ afvalwijzerFractieCode: "Rest" })],
    ["paper", row({ afvalwijzerFractieCode: "Papier" })],
    ["a GFT row that is no collection", row({ afvalwijzerBasisroutetypeCode: "BIJREST" })],
    ["every 4 weeks", row({ afvalwijzerPerXWeken: "4" })]
  ] as const)("on another type, container or interval it is not it: %s", (_, other) => {
    assert.isFalse(TreeNotice.isTreeNotice(other))
  })

  it.each([
    ["no days", row({ afvalwijzerOphaaldagen2: null })],
    ["blank days", row({ afvalwijzerOphaaldagen2: " " })]
  ] as const)("a row without days is not it, so it never covers another undated schedule: %s", (_, other) => {
    assert.isFalse(TreeNotice.isTreeNotice(other))
  })
})

describe("a stratum's verdict", () => {
  const ACCEPTED = ["4-weekly without a start date"]
  const clean: TreeNotice.StratumTally = {
    tried: 6,
    dated: 6,
    elsewhere: 0,
    missedPlain: 0,
    missedSuffix: 0,
    failed: [],
    differentDays: [],
    unresolved: {},
    treeNotices: 0
  }
  const trees: TreeNotice.StratumTally = { ...clean, unresolved: { "dated notice": 2 }, treeNotices: 2 }
  const judge = (tally: TreeNotice.StratumTally, today: string, needsDated = true) =>
    TreeNotice.judgeStratum(tally, { today, accepted: ACCEPTED, needsDated })
  const kind = (tally: TreeNotice.StratumTally, today: string, needsDated = true) => {
    const verdict = judge(tally, today, needsDated)
    return verdict.kind === "fail" ? `fail: ${verdict.check}` : verdict.kind
  }
  const UNKNOWN = "fail: every reason for leaving a schedule out is known"

  it("passes when everything holds, and with a reason Kliko knowingly leaves out", () => {
    assert.strictEqual(kind(clean, "2026-12-25"), "pass")
    assert.strictEqual(kind({ ...clean, unresolved: { "4-weekly without a start date": 1 } }, "2026-12-25"), "pass")
  })

  it("is due when the Christmas-tree notice explains every undated schedule, through its last day", () => {
    assert.strictEqual(kind(trees, "2026-12-25"), "due")
    assert.strictEqual(kind(trees, "2027-01-17"), "due")
    assert.strictEqual(kind({ ...trees, unresolved: { "dated notice": 1, "4-weekly without a start date": 1 }, treeNotices: 1 }, "2027-01-01"), "due")
    const verdict = judge(trees, "2026-12-25")
    assert.include(verdict.kind === "due" ? verdict.message : "", "ends on 2027-01-17")
  })

  it("fails again from 18 January, with the same notice", () => {
    assert.strictEqual(kind(trees, "2027-01-18"), UNKNOWN)
    assert.strictEqual(kind(trees, "2027-06-01"), UNKNOWN)
  })

  it("fails when another undated schedule is in the stratum", () => {
    // A dated notice that is not the tree notice, beside it.
    assert.strictEqual(kind({ ...trees, unresolved: { "dated notice": 3 } }, "2026-12-25"), UNKNOWN)
    // Another reason beside it.
    assert.strictEqual(kind({ ...trees, unresolved: { "dated notice": 2, frequency: 1 } }, "2026-12-25"), UNKNOWN)
    // A dated notice where no home holds the tree notice (other text, or a moved window).
    assert.strictEqual(kind({ ...clean, unresolved: { "dated notice": 1 } }, "2026-12-25"), UNKNOWN)
    // More tree-notice rows than Kliko left undated: Kliko dated one, which is not what was recorded.
    assert.strictEqual(kind({ ...trees, unresolved: { "dated notice": 1 } }, "2026-12-25"), UNKNOWN)
  })

  it("fails on a wrong date, a failed lookup or a missed home, even in a home with the notice", () => {
    assert.strictEqual(kind({ ...trees, differentDays: ["differs: 1 missing, 0 extra"] }, "2026-12-25"), "fail: Kliko shows exactly the days the rules give, read separately")
    assert.strictEqual(kind({ ...trees, failed: ["failed:CollectorUnavailable"] }, "2026-12-25"), "fail: no lookup failed")
    assert.strictEqual(kind({ ...trees, elsewhere: 1 }, "2026-12-25"), "fail: no address resolves at another collector")
    assert.strictEqual(kind({ ...trees, missedPlain: 1 }, "2026-12-25"), "fail: every home Amsterdam lists is found")
    assert.strictEqual(kind({ ...trees, tried: 0 }, "2026-12-25"), "fail: addresses were drawn")
  })

  it("fails when no sampled home has collections at the door, notice or not, where the stratum needs them", () => {
    assert.strictEqual(kind({ ...trees, dated: 0 }, "2026-12-25"), "fail: sampled homes have collections at the door")
    assert.strictEqual(kind({ ...trees, dated: 0 }, "2026-12-25", false), "due")
  })
})

describe("the weekly survey's unknown values", () => {
  const tree = { what: "afvalwijzerAfvalkalenderMelding", reading: "unresolved: dated notice", treeNotice: true }
  const treeEnd = { what: "afvalwijzerAfvalkalenderTot", reading: "unresolved: dated notice", treeNotice: true }
  const other = { what: "afvalwijzerAfvalkalenderMelding", reading: "unresolved: dated notice", treeNotice: false }
  const frequency = { what: "afvalwijzerAfvalkalenderFrequentie", reading: "unresolved: frequency", treeNotice: false }
  const notADatedNotice = { what: "afvalwijzerAfvalkalenderMelding", reading: "unresolved: notice", treeNotice: true }

  it("leaves the tree notice's values out of the unknown list through its last day, and makes the test due", () => {
    assert.deepStrictEqual(TreeNotice.splitSurveyUnknown([tree, treeEnd], "2026-12-28"), { failing: [], due: 2 })
    assert.deepStrictEqual(TreeNotice.splitSurveyUnknown([tree, treeEnd], "2027-01-17"), { failing: [], due: 2 })
    assert.include(TreeNotice.surveyDueMessage(2), "ends on 2027-01-17")
  })

  it("keeps them unknown from 18 January", () => {
    assert.deepStrictEqual(TreeNotice.splitSurveyUnknown([tree, treeEnd], "2027-01-18"), { failing: [tree, treeEnd], due: 0 })
  })

  it("keeps every other unknown value failing and listed, beside the tree notice too", () => {
    assert.deepStrictEqual(TreeNotice.splitSurveyUnknown([tree, other, frequency, notADatedNotice], "2026-12-28"), {
      failing: [other, frequency, notADatedNotice],
      due: 1
    })
  })
})

describe("the weekly survey's verdict", () => {
  const tree = { what: "afvalwijzerAfvalkalenderMelding", reading: "unresolved: dated notice", treeNotice: true }
  const frequency = { what: "afvalwijzerAfvalkalenderFrequentie", reading: "unresolved: frequency", treeNotice: false }
  const other = { what: "afvalwijzerAfvalkalenderMelding", reading: "unresolved: dated notice", treeNotice: false }

  it("fails and lists every other unknown value, also beside the notice", () => {
    assert.deepStrictEqual(TreeNotice.judgeSurvey([tree, frequency], "2026-12-28"), { kind: "fail", unknown: [frequency] })
    assert.deepStrictEqual(TreeNotice.judgeSurvey([other, tree], "2026-12-28"), { kind: "fail", unknown: [other] })
  })

  it("is due with the notice only, through its last day", () => {
    assert.deepStrictEqual(TreeNotice.judgeSurvey([tree], "2026-12-28"), { kind: "due", values: 1 })
    assert.deepStrictEqual(TreeNotice.judgeSurvey([tree], "2027-01-18"), { kind: "fail", unknown: [tree] })
  })

  it("passes with neither", () => {
    assert.deepStrictEqual(TreeNotice.judgeSurvey([], "2026-12-28"), { kind: "pass" })
  })
})

describe("the reminder", () => {
  it("is not due through 17 January, and due from 18 January", () => {
    assert.isFalse(TreeNotice.treeNoticeReminderDue("2026-12-25"))
    assert.isFalse(TreeNotice.treeNoticeReminderDue("2027-01-17"))
    assert.isTrue(TreeNotice.treeNoticeReminderDue("2027-01-18"))
  })
})

describe("the live test's wiring", () => {
  // The live test can't run offline, so this pins, in its source and its classifier's (`liveClassify.ts`), that the
  // strata are judged here and the notice rows are counted with Kliko's reasons, and that no reason was added to the
  // accepted ones.
  const source = ["./live.test.ts", "./liveClassify.ts"].map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n").replace(/\s+/g, " ")

  it("judges every stratum with judgeStratum and today's date, and fails a due verdict with \"due:\"", () => {
    assert.include(source, "const verdict = TreeNotice.judgeStratum(tally, { today: yield* PlainDate.today(), accepted: KNOWN_UNRESOLVED,")
    assert.include(source, "if (verdict.kind === \"due\") assert.fail(`due: ${verdict.message}`)")
    assert.include(source, "tally.treeNotices.push((listings[0] ?? []).filter(TreeNotice.isTreeNotice).length)")
    for (const part of ["const verdict = TreeNotice.judgeSurvey(", "treeNotice: TreeNotice.isTreeNotice(decoded)", "if (verdict.kind === \"due\") assert.fail(`due: ${TreeNotice.surveyDueMessage(verdict.values)}`)"]) assert.include(source, part)
  })

  it("accepts no new reason", () => {
    assert.include(source, "const KNOWN_UNRESOLVED: ReadonlyArray<string> = [\"4-weekly without a start date\"]")
  })
})
