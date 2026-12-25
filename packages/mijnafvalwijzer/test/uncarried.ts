/**
 * `Entry.uncarried` in the live test, in a module of its own so `uncarried.test.ts` checks it offline: a type an
 * entry declares its calendar does not carry must never show up at a sampled home. If one does, the declaration is
 * out of date and the note would be wrong for homes like it, so the test fails.
 */
import { assert } from "@effect/vitest"
import { PickupType, type PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import type { Registry } from "../src/index.ts"

/** The declared types this home's days hold (Kliko's own answer, from the look-back on); empty when none. */
export const shownTypes = (
  entry: Pick<Registry.Entry, "uncarried">,
  pickups: ReadonlyArray<{ readonly date: PlainDate.PlainDate; readonly type: PickupType.PickupType }>
): ReadonlyArray<string> => {
  const declared = Arr.flatMap(entry.uncarried ?? [], (u) => u.types)
  return Arr.dedupe(Arr.filter(Arr.map(pickups, (p) => PickupType.key(p.type)), (key) => Arr.contains(declared, key)))
}

/** As `live.test.ts`'s `strict` asserts it for every municipality: no sampled home has a declared type. */
export const check = (tally: { readonly uncarriedShown: number }): void =>
  assert.strictEqual(tally.uncarriedShown, 0, "a type the registry says the calendar does not carry has days: the declaration (uncarried) is out of date")
