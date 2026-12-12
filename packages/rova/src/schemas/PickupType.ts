/**
 * ROVA calendar entries, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * An entry has a code (`GFT`, `PMDZAK`) and ROVA's name for it. A code is
 * mapped only together with the name it was seen with in the live calendars
 * (December 2026, all 22 municipalities), so a code reused for something else
 * is never forced into a bin. Everything else is `Unknown` with ROVA's name,
 * shown as ROVA names it.
 *
 * The one rule that goes by name alone is the GRIP-wagen (the "Grondstoffen
 * Inleverpunt"), a truck that parks nearby for residents to bring small
 * electrical appliances, chemical waste and the like. ROVA shows its stops in
 * the address calendar from 1 January 2027, under a code not yet seen. Read as
 * an unknown type it would count as a bin to put out, so any entry whose code
 * or name says GRIP is a `MOBILE_DROP_OFF`: never a bin at the curb.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import type { WasteType } from "./Wire.ts"

/** Lower-cased with runs of whitespace as one space, for comparing names. */
export const normalizeTitle = (title: string): string => title.replace(/\s+/g, " ").trim().toLowerCase()

const pair = (code: string, title: string) => `${code}|${normalizeTitle(title)}`

/** `code|name` to a known type, for every pair seen in the live calendars. */
export const known: Readonly<Record<string, PickupType.KnownPickupTypeKey>> = {
  [pair("RST", "Restafval")]: "GREY",
  [pair("GFT", "Gft")]: "GREEN",
  [pair("GFT-EM", "Gft in emmers")]: "GREEN",
  [pair("PMD", "Pmd")]: "PACKAGES",
  [pair("PMDZAK", "Pmd in zakken")]: "PACKAGES",
  [pair("PAP", "Oud papier en karton")]: "PAPER",
  [pair("LOSPAP", "Los papier")]: "PAPER"
}

/** A word starting with GRIP (`GRIP`, `GRIPWAGEN`, `GRIP-wagen`), not one that merely contains it ("begrip"). */
const GRIP = /(^|[^a-z])grip/i

/** The GRIP-wagen, by code or name. */
export const isGrip = (wasteType: WasteType): boolean => GRIP.test(wasteType.code) || GRIP.test(wasteType.title)

/** The type of an entry. An entry no rule covers is `Unknown` with ROVA's name (or the code, if the name is blank). */
export const fromWasteType = (wasteType: WasteType): PickupType.PickupType =>
  isGrip(wasteType)
    ? PickupType.MobileDropOff
    : Option.match(Record.get(known, pair(wasteType.code, wasteType.title)), {
      onSome: PickupType.fromKey,
      onNone: () => PickupType.PickupType.cases.Unknown.make({ text: wasteType.title.trim() || wasteType.code })
    })

/** Schedules in `PickupType.Order`: known types in a fixed order, then unknown ones by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
