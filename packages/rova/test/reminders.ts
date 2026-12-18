/**
 * When the live test's ROVA reminders are due, pure so they are unit-tested
 * apart from ROVA (`reminders.test.ts`). Dates in, a boolean out.
 */
import type { PlainDate } from "@kliko/core"

/** A move to ROVA: due from its date on, or earlier once ROVA lists the municipality (`listedNow`). */
export const moveDue = (from: string, today: PlainDate.PlainDate, listedNow: boolean): boolean => listedNow || today >= from

/** A dated start: passed from the day after its first day (as `Testing.startsPassed`). Kept, never due. */
export const startPassed = (firstDay: string, today: PlainDate.PlainDate): boolean => firstDay < today
