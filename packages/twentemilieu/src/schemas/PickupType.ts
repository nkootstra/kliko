/**
 * Ximmio's pickup types, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * The live API returned these `_pickupTypeText` / `_pickupType` pairs across
 * the service area (December 2026): GREY/0, GREEN/1, PAPER/2, TREE/6 and
 * PACKAGES/10. The gaps in the numbering mean Ximmio has more types, so
 * anything else decodes to `Unknown` with its raw text instead of failing.
 */
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"

const byCode: ReadonlyArray<readonly [code: number, type: PickupType.PickupType]> = [
  [0, PickupType.Grey],
  [1, PickupType.Green],
  [2, PickupType.Paper],
  [6, PickupType.Tree],
  [10, PickupType.Packages]
]

/**
 * Maps the upstream `(_pickupType, _pickupTypeText)` pair. The text is the
 * primary key (it is what other Ximmio clients key on); the number is a
 * fallback for a known code with unexpected text.
 */
export const fromUpstream = (code: number, text: string): PickupType.PickupType => {
  const byText = PickupType.fromText(text)
  return PickupType.PickupType.guards.Unknown(byText)
    ? Arr.findFirst(byCode, ([known]) => known === code).pipe(
      Option.map(([, type]) => type),
      Option.getOrElse(() => byText)
    )
    : byText
}
