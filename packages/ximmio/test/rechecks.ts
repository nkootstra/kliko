/**
 * Dated rechecks of the ACV municipalities left out for 2027 gaps (`ACV_GAPS` in `Tenant.ts`), pure so they are
 * unit-tested apart from Ximmio (`rechecks.test.ts`). A reminder makes no requests: it fails the nightly check with
 * "due" once its day has passed, so a person runs the survey.
 *
 * Why a date and not a sampling watch (survey of 23 December 2026, `VERIFICATION.md`): the homes without 2027 days
 * are a kind of home, not a share of every street. In Wageningen, homes with paper and PMD and no rest bin (one of
 * the 20 also had GFT); in Ede, PMD-only homes in Otterlo (2 of 15 addresses drawn there); in Utrechtse Heuvelrug,
 * homes with only the Christmas-tree round. A four-home watch over a municipality would mostly draw complete homes and read "published",
 * or need 30-home rechecks most nights. ACV redraws its routes from 1 January 2027, so the first week shows whether
 * the calendar was completed.
 */
import * as Arr from "effect/Array"

/** The steps are in `.github/live-check.md`; remove each entry when its survey is recorded. */
const SURVEY = "the type survey (test/live-survey.test.ts: it draws until 30 homes have 2026 days, at most 90), then the live test at 30 homes on a branch that serves it"

export const RECHECKS = [
  { code: "0228", name: "Ede", after: "2027-01-04", survey: `${SURVEY}; survey Otterlo on its own too (KLIKO_SURVEY_TOWN=Otterlo)` },
  { code: "0339", name: "Renswoude", after: "2027-01-04", survey: SURVEY },
  { code: "0279", name: "Scherpenzeel", after: "2027-01-04", survey: SURVEY },
  { code: "0345", name: "Veenendaal", after: "2027-01-04", survey: `${SURVEY} (paper)` },
  { code: "0289", name: "Wageningen", after: "2027-01-04", survey: `${SURVEY} (homes with paper and PMD and no rest bin)` },
  // ACV starts here on 1 January 2027, so it has no 2026 days to compare with (see `.github/live-check.md`).
  {
    code: "1581",
    name: "Utrechtse Heuvelrug",
    after: "2027-01-04",
    survey: "the type survey (no 2026 baseline at ACV, so it draws all 90: count tree-only homes and homes without rest or PMD), " +
      "then the live test at 30 homes on a branch that serves it, with its start"
  }
]

/** Due from the day after `after`. */
export const recheckDue = (after: string, today: string): boolean => after < today

/** The rechecks of municipalities not served yet: one under test has its own live test. */
export const pendingRechecks = (codesUnderTest: ReadonlyArray<string>) =>
  Arr.filter(RECHECKS, (r) => !Arr.contains(codesUnderTest, r.code))
