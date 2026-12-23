/**
 * Dated rechecks of the ACV municipalities left out for 2027 gaps (`ACV_GAPS` in `Tenant.ts`), pure so they are
 * unit-tested apart from Ximmio (`rechecks.test.ts`). A reminder makes no requests: it fails the nightly check with
 * "due" once its day has passed, so a person runs the survey.
 *
 * Why a date and not a sampling watch (survey of 23 December 2026, `VERIFICATION.md`): the homes without 2027 days
 * are a kind of home, not a share of every street. In Wageningen they are homes with only paper and PMD rounds; in
 * Ede, PMD-only homes in Otterlo (2 of 15 addresses drawn there); in Utrechtse Heuvelrug, homes with only the
 * Christmas-tree round. A four-home watch over a municipality would mostly draw complete homes and read "published",
 * or need 30-home rechecks most nights. ACV redraws its routes from 1 January 2027, so the first week shows whether
 * the calendar was completed.
 */
import * as Arr from "effect/Array"

/** Run on a branch with the municipality under `served`; remove each entry when its survey is recorded. */
const SURVEY = "ACV at 30 homes (KLIKO_LIVE_SAMPLES=30), and each home's 2027 types against its October–December 2026 types"

export const RECHECKS = [
  { code: "0228", name: "Ede", after: "2027-01-04", survey: `${SURVEY}, with Otterlo sampled on its own` },
  { code: "0339", name: "Renswoude", after: "2027-01-04", survey: SURVEY },
  { code: "0279", name: "Scherpenzeel", after: "2027-01-04", survey: SURVEY },
  { code: "0345", name: "Veenendaal", after: "2027-01-04", survey: `${SURVEY} (paper)` },
  { code: "0289", name: "Wageningen", after: "2027-01-04", survey: `${SURVEY} (homes with only paper and PMD)` },
  // ACV starts here on 1 January 2027, so it has no 2026 days to compare with: count the homes with only the
  // Christmas-tree round, and those without rest or PMD, against the previous collector's calendar.
  {
    code: "1581",
    name: "Utrechtse Heuvelrug",
    after: "2027-01-04",
    survey: "ACV at 30 homes (KLIKO_LIVE_SAMPLES=30), counting homes with only the Christmas-tree round or without rest or PMD, " +
      "against the previous collector's calendar"
  }
]

/** Due from the day after `after`. */
export const recheckDue = (after: string, today: string): boolean => after < today

/** The rechecks of municipalities not served yet: one under test has its own live test. */
export const pendingRechecks = (codesUnderTest: ReadonlyArray<string>) =>
  Arr.filter(RECHECKS, (r) => !Arr.contains(codesUnderTest, r.code))
