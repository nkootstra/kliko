/**
 * The live strata's verdict, pure so it is unit-tested apart from Amsterdam (`treeNotice.test.ts`).
 *
 * Amsterdam's Christmas-tree notice on GFT rolcontainers (VERIFICATION.md, 19 and 21 December 2026) leaves those
 * GFT schedules undated through 17 January 2027, the owner's decision of 19 December. The owner decided on
 * 25 December that a stratum whose only fault is that notice is "due, ends 17 January 2027", not failing. Only
 * that notice, as recorded: GFT on `ROLCONTAIN` every week (interval 1), the window 2026-12-16 to 2027-01-17, a
 * text about Christmas trees until 17 January. Every other check runs first and fails as before; any other
 * undated schedule fails; and from 18 January (Europe/Amsterdam) the same notice fails again.
 */
import * as Arr from "effect/Array"

/** The notice's last day: through it, the stratum is due; from the day after, it fails. */
export const TREE_NOTICE_LAST_DAY = "2027-01-17"

/** The raw fields the notice is recognised by. */
export interface NoticeRow {
  readonly afvalwijzerFractieCode: string | null
  readonly afvalwijzerBasisroutetypeCode: string | null
  readonly afvalwijzerPerXWeken: string | null
  /** The days Amsterdam's apps show: a row without them is no collection, so it can never stand for an undated schedule. */
  readonly afvalwijzerOphaaldagen2: string | null
  readonly afvalwijzerAfvalkalenderMelding: string | null
  readonly afvalwijzerAfvalkalenderVan: string | null
  readonly afvalwijzerAfvalkalenderTot: string | null
}

/** Markup (the notice carries a link since 21 December) dropped, spaces folded, lower case. */
const fold = (value: string | null) => (value ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().toLowerCase()

/**
 * The recorded Christmas-tree notice: the row's type, container, interval and window exactly, a text about
 * Christmas trees that names its end, 17 January, and days listed (without them Kliko reads no pickup, not
 * `dated notice`, so such a row must never cover another undated schedule). The full text is not pinned: Amsterdam rewrote it with a link on
 * 21 December, and that text is not recorded anywhere (VERIFICATION.md).
 */
export const isTreeNotice = (row: NoticeRow): boolean => {
  const text = fold(row.afvalwijzerAfvalkalenderMelding)
  return fold(row.afvalwijzerFractieCode) === "gft" &&
    fold(row.afvalwijzerBasisroutetypeCode) === "rolcontain" &&
    fold(row.afvalwijzerPerXWeken) === "1" &&
    fold(row.afvalwijzerOphaaldagen2) !== "" &&
    (row.afvalwijzerAfvalkalenderVan ?? "").trim() === "2026-12-16T00:00:00" &&
    (row.afvalwijzerAfvalkalenderTot ?? "").trim() === "2027-01-17T00:00:00" &&
    text.startsWith("breng uw kerstboom") &&
    text.includes("17 januari") &&
    text.includes("kerstbomen")
}

/** A stratum's counts, as the live test reports them. */
export interface StratumTally {
  readonly tried: number
  readonly dated: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly differentDays: ReadonlyArray<string>
  /** Kliko's reasons for the schedules it left undated, by reason, with how many. */
  readonly unresolved: Readonly<Record<string, number>>
  /** Rows of the homes compared that hold the recorded Christmas-tree notice (counted with Kliko's reasons). */
  readonly treeNotices: number
}

export type StratumVerdict =
  | { readonly kind: "pass" }
  | { readonly kind: "fail"; readonly check: string }
  | { readonly kind: "due"; readonly message: string }

/**
 * The checks, in the live test's order; the first that fails decides. The Christmas-tree notice is allowed in
 * the "every reason is known" check only when it explains every `dated notice` and nothing else is unknown, and
 * only through its last day; it then makes the verdict "due", once every later check has passed too.
 */
export const judgeStratum = (
  tally: StratumTally,
  options: { readonly today: string; readonly accepted: ReadonlyArray<string>; readonly needsDated: boolean }
): StratumVerdict => {
  if (tally.failed.length > 0) return { kind: "fail", check: "no lookup failed" }
  if (tally.differentDays.length > 0) return { kind: "fail", check: "Kliko shows exactly the days the rules give, read separately" }
  if (tally.elsewhere !== 0) return { kind: "fail", check: "no address resolves at another collector" }
  if (tally.missedPlain + tally.missedSuffix !== 0) return { kind: "fail", check: "every home Amsterdam lists is found" }
  if (tally.tried <= 0) return { kind: "fail", check: "addresses were drawn" }
  const unknown = Arr.difference(Object.keys(tally.unresolved), options.accepted)
  const onlyTreeNotice = unknown.length === 1 && unknown[0] === "dated notice" && tally.treeNotices > 0 &&
    tally.unresolved["dated notice"] === tally.treeNotices && options.today <= TREE_NOTICE_LAST_DAY
  if (unknown.length > 0 && !onlyTreeNotice) return { kind: "fail", check: "every reason for leaving a schedule out is known" }
  if (options.needsDated && tally.dated <= 0) return { kind: "fail", check: "sampled homes have collections at the door" }
  return onlyTreeNotice
    ? {
      kind: "due",
      message: `Amsterdam's Christmas-tree notice leaves ${tally.treeNotices} GFT rolcontainer schedule(s) undated until it ends on ` +
        `${TREE_NOTICE_LAST_DAY} (the owner's decisions of 19 and 25 December 2026); from the day after, it fails`
    }
    : { kind: "pass" }
}

/** The reminder: not yet through the notice's last day, due from the day after (remove this rule then). */
export const treeNoticeReminderDue = (today: string): boolean => today > TREE_NOTICE_LAST_DAY

/** One value the weekly survey left out: Kliko's reading of its example row, and whether that row is the tree notice. */
export interface SurveyUnknown {
  readonly reading: string
  readonly treeNotice: boolean
}

/**
 * The weekly survey's unknown values, split: those whose example row is the recorded Christmas-tree notice, read as
 * `dated notice`, through its last day (due), and every other (failing, listed as before).
 */
export const splitSurveyUnknown = <A extends SurveyUnknown>(unknown: ReadonlyArray<A>, today: string) => {
  const isDue = (value: A) => value.reading === "unresolved: dated notice" && value.treeNotice && today <= TREE_NOTICE_LAST_DAY
  return { failing: Arr.filter(unknown, (value) => !isDue(value)), due: Arr.filter(unknown, isDue).length }
}

export type SurveyVerdict<A> =
  | { readonly kind: "pass" }
  | { readonly kind: "fail"; readonly unknown: ReadonlyArray<A> }
  | { readonly kind: "due"; readonly values: number }

/**
 * The weekly survey's verdict, in order: any unknown value that is not the tree notice fails and is listed, even
 * beside the notice; only then does the notice (through its last day) make the survey due; with neither, it passes.
 */
export const judgeSurvey = <A extends SurveyUnknown>(unknown: ReadonlyArray<A>, today: string): SurveyVerdict<A> => {
  const { failing, due } = splitSurveyUnknown(unknown, today)
  return failing.length > 0 ? { kind: "fail", unknown: failing } : due > 0 ? { kind: "due", values: due } : { kind: "pass" }
}

/** The weekly survey's "due" text, when the tree notice was its only unknown. */
export const surveyDueMessage = (values: number): string =>
  `Amsterdam's Christmas-tree notice is the only rule text Kliko does not read (${values} value(s)) until it ends on ` +
  `${TREE_NOTICE_LAST_DAY} (the owner's decisions of 19 and 25 December 2026); from the day after, it fails`
