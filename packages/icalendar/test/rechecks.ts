/**
 * Left-out municipalities whose recheck has a date, and when each is due:
 * pure, so it is unit-tested apart from any site (`rechecks.test.ts`). The
 * live test lists each as a reminder in the nightly summary and fails with
 * "due" from the day after its date. No request is made: the reminder is the
 * date the registry's reason names, never a guess at when a site publishes.
 */

/** One dated recheck of a left-out municipality. */
export interface Recheck {
  readonly code: string
  readonly name: string
  /** The date the registry's reason names (`YYYY-MM-DD`). */
  readonly from: string
  /** What to do once due. */
  readonly then: string
}

export const RECHECKS: ReadonlyArray<Recheck> = [
  {
    code: "0385",
    name: "Edam-Volendam",
    // The registry's reason (checked 2026-12-14): "its 2027 calendar appears online only on 1 January".
    from: "2027-01-01",
    then: "Edam-Volendam says its 2027 calendar is online from this date. Check it by hand (shape only, never an address): " +
      "the registry has no source for it yet (`source: null`), so serving it needs the site configured, the live test's " +
      "oracle for it, and the full rule at 30 homes. If it is not online yet, update the reason and this date"
  }
]

/** Due from the day after the date, so the day itself never races the nightly run (as the dated starts). */
export const recheckDue = (from: string, today: string): boolean => from < today
