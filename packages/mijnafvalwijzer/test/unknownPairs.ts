/**
 * Kliko's side of the live test's comparisons, kept apart from the oracle (`oracle.ts`), which shares nothing with
 * the SDK: the pairs the SDK leaves unmapped, and the bins Kliko shows by day.
 */
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { MawPickupType, Page, type Registry } from "../src/index.ts"

/**
 * The `code|label` pairs on an address's page that no rule covers. The id is
 * the page path; the page is read again here (test only) because the
 * calendar keeps the label, not the code.
 */
export const unknownPairs = (entry: Registry.Entry, html: string) =>
  Schema.decodeEffect(Page.PageFromHtml)(html).pipe(
    Effect.map((page) =>
      Arr.dedupe(Arr.flatMap(page.entries, (e) =>
        Option.match(MawPickupType.fromEntry(e, entry.types), {
          onNone: () => [],
          onSome: (type) => PickupType.PickupType.guards.Unknown(type) ? [`${e.code}|${e.label}`] : []
        })))
    ),
    Effect.orElseSucceed((): ReadonlyArray<string> => [])
  )

/**
 * Kliko's days as `date|key`, for every pickup it shows under a bin of its own: "check with your collector"
 * (`Unknown`) and kinds named by the collector's word (`OtherKerbside`) are left out, as the oracle leaves out
 * what it cannot read.
 */
export const typedDays = (pickups: ReadonlyArray<{ readonly date: string; readonly type: PickupType.PickupType }>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.flatMap(pickups, (p) =>
    PickupType.PickupType.guards.Unknown(p.type) || PickupType.PickupType.guards.OtherKerbside(p.type)
      ? []
      : [`${p.date}|${PickupType.key(p.type)}`]))
