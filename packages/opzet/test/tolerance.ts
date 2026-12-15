/**
 * Deployments where the owner allows at most 1 in 30 sampled homes without next year's calendar,
 * judged by `LiveSample.nextYearVerdict` (a nightly sample that breaks it is rechecked at 30 fresh
 * homes). Every other deployment allows none. RWM: the owner's decision of 14 December 2026, after
 * 3 of 237 sampled Stein homes had 2026 paper pickups and nothing in 2027 (see VERIFICATION.md).
 * Venray: the owner's decision of 15 December 2026, after 3 of 104 sampled homes had only 2026
 * paper pickups ("Oud papier & karton") and nothing in 2027 (see VERIFICATION.md).
 */
export const TOLERATES_ONE_IN_30: ReadonlyArray<string> = ["rwm", "venray"]
