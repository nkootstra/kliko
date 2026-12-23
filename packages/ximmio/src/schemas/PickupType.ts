/**
 * Ximmio's pickup types, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * Every `_pickupTypeText` / `_pickupType` pair the live API returned for the
 * served municipalities (December 2026), and what it means there:
 *
 * | Ximmio              | Code | Kliko               | Seen at                        |
 * |---------------------|------|---------------------|--------------------------------|
 * | GREY                | 0    | Grey                | all but Almere                 |
 * | GREEN               | 1    | Green               | all                            |
 * | PAPER               | 2    | Paper               | all                            |
 * | TEXTILE             | 4    | Textile             | Blink                          |
 * | TREE                | 6    | Tree                | Twente Milieu, Meerlanden, Blink |
 * | PACKAGES            | 10   | Packages            | most                           |
 * | BRANCHES            | 29   | Branches            | Meerlanden, Blink              |
 * | BULKYRESTWASTE      | 36   | ResidualAndPackages | Almere (its rest+pmd bin)      |
 * | MOBILETRANSFERPOINT | 51   | MobileDropOff       | Blink                          |
 * | PACKAGESBAG         | 56   | Packages            | Venlo, Twente Milieu (PMD bags)|
 * | PLASTIC             |      | Packages            | Area Reiniging (its own page labels it PMD) |
 *
 * Almere is the only tenant that sends BULKYRESTWASTE and it has no GREY:
 * Almere collects residual waste and packaging in one container, so the
 * name is misleading and this maps it to what residents put in it.
 *
 * Anything else decodes to `Unknown` with its raw text instead of failing.
 */
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"

const byText: ReadonlyArray<readonly [text: string, type: PickupType.PickupType]> = [
  ["GREY", PickupType.Grey],
  ["GREEN", PickupType.Green],
  ["PAPER", PickupType.Paper],
  ["TEXTILE", PickupType.Textile],
  ["TREE", PickupType.Tree],
  ["PACKAGES", PickupType.Packages],
  ["BRANCHES", PickupType.Branches],
  ["BULKYRESTWASTE", PickupType.ResidualAndPackages],
  ["MOBILETRANSFERPOINT", PickupType.MobileDropOff],
  ["PACKAGESBAG", PickupType.Packages],
  ["PLASTIC", PickupType.Packages]
]

const byCode: ReadonlyArray<readonly [code: number, type: PickupType.PickupType]> = [
  [0, PickupType.Grey],
  [1, PickupType.Green],
  [2, PickupType.Paper],
  [4, PickupType.Textile],
  [6, PickupType.Tree],
  [10, PickupType.Packages],
  [29, PickupType.Branches],
  [36, PickupType.ResidualAndPackages],
  [51, PickupType.MobileDropOff],
  [56, PickupType.Packages]
]

/**
 * Maps the upstream `(_pickupType, _pickupTypeText)` pair. The text is the
 * primary key (it is what other Ximmio clients key on); the number is a
 * fallback for a known code with unexpected text.
 */
export const fromUpstream = (code: number, text: string): PickupType.PickupType => {
  const normalized = text.trim().toUpperCase()
  return Arr.findFirst(byText, ([known]) => known === normalized).pipe(
    Option.orElse(() => Arr.findFirst(byCode, ([known]) => known === code)),
    Option.map(([, type]) => type),
    Option.getOrElse(() => PickupType.PickupType.cases.Unknown.make({ text: normalized }))
  )
}
