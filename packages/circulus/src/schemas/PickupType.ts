/**
 * Circulus calendar streams, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * The calendar gives only a code per stream (`REST`, `GFT`), no name. Each
 * code was matched to Circulus's own name for it, the event title in the
 * official calendar export (`/afvalkalender.ics`) on the same days, across
 * all 13 municipalities (December 2026; the live test checks the match every
 * night). What a stream is was then read from Circulus's own pages:
 *
 * - `REST`, `GFT`, `PAP`, `PMD`: the containers (Restafval, GFT, Papier &
 *   karton, PMD), put out on the day.
 * - `KERST`: "Kerstboom wordt opgehaald", the Christmas-tree round.
 * - `BEST`: "BEST-tas wordt opgehaald", the bag for books, electronics, toys
 *   and textiles, put out at the road before 7.30 (www.circulus.nl/best-tas).
 *   Not a container Kliko has a word for, so it is shown under Circulus's name.
 *
 * Collections on request are `Unknown` with Circulus's name: Kliko says to
 * check with Circulus, never to put something out. `BESTAFR`, "BEST-tas op
 * afroep", comes only after the resident books it. `GFTAFR` and `RESTAFR`,
 * "GFT op maat" and "Restafval op maat", read as Circulus's "Inzamelen op
 * maat": at selected addresses in Bronckhorst's outlying area the green and
 * grey containers are emptied only after the resident registers them for a
 * round, up to two working days ahead (www.circulus.nl/bronckhorst/iom/). The
 * codes also appear in Apeldoorn and Lochem, where Circulus describes no such
 * scheme: the same reading there is an inference, and either way Kliko cannot
 * tell whether the resident registered. A code not listed here is `Unknown`
 * under its code.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/** A known type, or `KERBSIDE` for a collection at the road shown under Circulus's name. */
export const Rule = Schema.Union([PickupType.KnownPickupTypeKey, Schema.Literal("KERBSIDE")])
export type Rule = typeof Rule.Type

/** Circulus's own name for each code seen, from the calendar export's event titles. */
export const NAMES: Readonly<Record<string, string>> = {
  REST: "Restafval",
  GFT: "GFT",
  PAP: "Papier & karton",
  PMD: "PMD",
  KERST: "Kerstboom",
  BEST: "BEST-tas",
  BESTAFR: "BEST-tas op afroep",
  GFTAFR: "GFT op maat",
  RESTAFR: "Restafval op maat"
}

/** Code to rule, for every code whose meaning Circulus's own text settles. */
export const RULES: Readonly<Record<string, Rule>> = {
  REST: "GREY",
  GFT: "GREEN",
  PAP: "PAPER",
  PMD: "PACKAGES",
  KERST: "TREE",
  BEST: "KERBSIDE"
}

/** Circulus's name for a code, or the code itself. */
export const nameOf = (code: string): string => Option.getOrElse(Record.get(NAMES, code), () => code)

/** The type of a stream. A code no rule covers is `Unknown` under Circulus's name. */
export const fromCode = (code: string): PickupType.PickupType =>
  Option.match(Record.get(RULES, code), {
    onNone: () => PickupType.PickupType.cases.Unknown.make({ text: nameOf(code) }),
    onSome: (rule) => rule === "KERBSIDE" ? PickupType.otherKerbside(nameOf(code)) : PickupType.fromKey(rule)
  })

/** Schedules in `PickupType.Order`. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
