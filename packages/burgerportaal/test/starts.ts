/**
 * The live test's reminders for BurgerPortaal's dated starts (Houten at RMN, Oisterwijk at BAT), pure so they
 * are unit-tested apart from BurgerPortaal (`starts.test.ts`). One line per start in the nightly summary: due
 * from the day after its first day, when the switch has happened and the entry (and the README's "from <day>")
 * should go.
 */
import type { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import type { Registry } from "../src/index.ts"

/** One start's reminder: its organisation, municipality and day, and whether it is due. */
export interface StartReminder {
  readonly watch: string
  readonly code: string
  readonly due: boolean
}

/** Every start in the registry, as a reminder on `today`. */
export const startReminders = (entries: ReadonlyArray<Registry.Entry>, today: PlainDate.PlainDate): ReadonlyArray<StartReminder> =>
  Arr.flatMap(entries, (entry) =>
    Arr.map(entry.starts, (start) => ({
      watch: `${entry.name} starts in ${start.municipality.name} on ${start.firstDay}`,
      code: start.municipality.code,
      due: start.firstDay < today
    })))
