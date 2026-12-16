/**
 * The outage alarm. On 14 December 2026 Afvalhulp refused every address for
 * an evening with its ordinary "not found" text, and one refusal looks like
 * the next: only the share tells them apart. About 1 in 17 random plain
 * addresses is refused on an ordinary day (6 of 104 in runs 1 to 6; see `VERIFICATION.md`), so more
 * than half of at least four is an outage, not Afvalhulp's address list.
 * Plain addresses only (units are refused far more often), first answers only.
 */
export const outage = (tally: { readonly plainTried: number; readonly missedPlain: number; readonly notListedPlain: number }) =>
  tally.plainTried >= 4 && (tally.missedPlain + tally.notListedPlain) * 2 > tally.plainTried
