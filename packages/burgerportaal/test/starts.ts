/**
 * The live test's lines for BurgerPortaal's dated starts (Houten at RMN, Oisterwijk at BAT), pure so they
 * are unit-tested apart from BurgerPortaal (`starts.test.ts`). One line per start in the nightly summary:
 * "not yet" until its first day, "switched" from the day after. Never due: the entry stays, so a past day
 * before the switch stays a gap, never the new collector's answer.
 */
import type { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import type { Registry } from "../src/index.ts"

/** One start's line: its organisation, municipality and day, and whether its first day has passed. */
export interface StartReminder {
  readonly watch: string
  readonly code: string
  readonly passed: boolean
}

/** Every start in the registry, as a reminder on `today`. */
export const startReminders = (entries: ReadonlyArray<Registry.Entry>, today: PlainDate.PlainDate): ReadonlyArray<StartReminder> =>
  Arr.flatMap(entries, (entry) =>
    Arr.map(entry.starts, (start) => ({
      watch: `${entry.name} starts in ${start.municipality.name} on ${start.firstDay}`,
      code: start.municipality.code,
      passed: start.firstDay < today
    })))
