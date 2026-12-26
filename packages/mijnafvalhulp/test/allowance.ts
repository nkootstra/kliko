/**
 * Terneuzen's allowance: the owner's decision of 16 December 2026. At most 1
 * in 30 sampled homes may be without a calendar, judged by
 * `LiveSample.nextYearVerdict` as for MijnAfvalwijzer, DeAfvalApp and Opzet's
 * RWM and Venray (a nightly sample under 30 that breaks it is rechecked at 30
 * fresh homes and judged on those alone).
 *
 * "Without a calendar" here is one thing only: Afvalhulp accepted the address,
 * then showed another page in place of its calendar (`NOT_A_CALENDAR_PAGE`),
 * and still did in a new session 30 seconds later. Any other unreadable page,
 * one that reads 30 seconds later (transient), and a home with pickups this
 * year but none next year still fail at once. Kliko itself keeps answering
 * such a home as unavailable: the allowance is the live check's, not the SDK's.
 */
import { LiveSample } from "@kliko/pdok/testing"
import { NOT_A_CALENDAR_PAGE } from "../src/schemas/Page.ts"

/** The collector's fixed detail when the calendar page after an accepted address cannot be read. */
export const PAGE_UNREADABLE = "page: unreadable response"

/**
 * Whether a failed lookup gets the allowance's diagnosis: the collector could
 * not read the calendar page, and nothing else (no other operation, no HTTP
 * status, no transport failure that merely mentions the page).
 */
export const diagnosable = (error: { readonly _tag: string; readonly detail?: string }): boolean =>
  error._tag === "CollectorUnavailable" && error.detail === PAGE_UNREADABLE

/**
 * Whether a lookup that met an unreadable page counts as a home without a
 * calendar: the SDK's own issue, in a new session at once and again 30
 * seconds later, is Afvalhulp's other page both times. Both are lookups
 * (`findAddresses`), which always ask Afvalhulp and never read a calendar
 * the SDK kept.
 */
export const isNoCalendar = (issues: { readonly now: string; readonly later: string }): boolean =>
  issues.now === NOT_A_CALENDAR_PAGE && issues.later === NOT_A_CALENDAR_PAGE

/** The counts `nextYearVerdict` reads: the homes without a calendar take the place of "this year only". */
export const allowanceCounts = (
  tally: { readonly nextYear: number; readonly noCalendar: number },
  asked: number
): LiveSample.NextYearCounts => ({ asked, nextYear: tally.nextYear, thisYearOnly: tally.noCalendar })

/** The verdict on a sample's homes without a calendar. */
export const allowanceVerdict = (
  tally: { readonly nextYear: number; readonly noCalendar: number },
  asked: number,
  stage: "first" | "recheck"
): LiveSample.Verdict => LiveSample.nextYearVerdict(allowanceCounts(tally, asked), stage)
