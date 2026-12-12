/**
 * MijnAfvalwijzer calendar entries, mapped onto Kliko's provider-neutral
 * `PickupType`.
 *
 * An entry has a code (`restafval`, `takken`) and the collector's label. The
 * code alone is not enough: `takken` is "Takken" (branches) in one
 * municipality and "Mobiel Scheidingsstation" (a drop-off truck) or
 * "KCA Wagen" (a chemical-waste truck) in others; `keukenafval` is kitchen
 * waste or "VET-goed" (fats and small appliances); `reinigencontainers` is
 * "Bladafval" (leaves). So the rules are, in order:
 *
 * 1. the municipality's own rules in the registry (`types`), by `code|label`;
 * 2. the shared rules for a code and label seen in the live calendars;
 * 3. the few codes that are never a collection (`SKIP`);
 * 4. otherwise `Unknown` with the collector's label, so it is shown as the
 *    collector names it and never forced into a bin. "KCA Wagen" (a
 *    chemical-waste truck) and "Grofvuil" stay Unknown on purpose.
 *
 * A rule can also say `SKIP`: the entry is not a collection at the address
 * (a recycling centre that is closed, a chemical-waste depot, a day to bring
 * garden waste somewhere), and the calendar leaves it out. Labels compare
 * lower-cased with spaces collapsed. Every shared rule was checked against
 * the labels residents see (December 2026, ~40 municipalities).
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

/**
 * A known type; `KERBSIDE` for a collection at the door Kliko has no word for, shown under the
 * collector's label; or `SKIP` for an entry that is not a collection at the address.
 */
export const Rule = Schema.Union([PickupType.KnownPickupTypeKey, Schema.Literal("KERBSIDE"), Schema.Literal("SKIP")])
export type Rule = typeof Rule.Type

/** `code|label` (label lower-cased, spaces collapsed), or a bare code in `sharedCodes`, to a rule. */
export const Rules = Schema.Record(Schema.String, Rule)
export type Rules = typeof Rules.Type

/** Lower-cased with runs of whitespace as one space, for comparing labels. */
export const normalizeLabel = (label: string): string => label.replace(/\s+/g, " ").trim().toLowerCase()

/**
 * Codes that are never a collection at the address, whatever the label: a
 * chemical-waste depot, a recycling centre that is closed.
 */
export const sharedCodes: Rules = {
  "kcalocatie": "SKIP",
  "milieustraat_gesloten": "SKIP"
}

const pairs = (code: string, rule: Rule, labels: ReadonlyArray<string>): Rules =>
  Record.fromEntries(labels.map((label) => [`${code}|${normalizeLabel(label)}`, rule] as const))

/**
 * Code-and-label pairs, each seen in a live calendar and checked by hand.
 * A code is never enough on its own: `takken` is branches in one
 * municipality and a drop-off truck in another.
 */
export const sharedLabels: Rules = {
  ...pairs("restafval", "GREY", ["Restafval"]),
  ...pairs("gft", "GREEN", [
    "GFT",
    "GFT-E",
    "GFT-afval",
    "GFT en etensresten",
    "Groente, Fruit en Tuinafval",
    "Groente-, fruit- en tuinafval",
    "Groente-, fruit-, tuinafval en etensresten",
    "Groente, Fruit en Tuinafval en Etensresten",
    "Groente, Fruit,Tuinafval + Etensresten",
    "Groente-, Fruit- en Tuinafval en Etensresten",
    "Groente-, Fruit-, Tuinafval + Etensresten",
    "Groente-, fruit- en etensresten + tuinafval",
    "Groente-, fruit- en tuinafval + etensresten"
  ]),
  ...pairs("papier", "PAPER", ["Papier", "Papier en karton", "Oud papier en karton", "Oud papier & karton"]),
  ...pairs("pmd", "PACKAGES", [
    "PMD",
    "Plastic, Metalen en Drankkartons",
    "Plastic, metalen en drankkartons",
    "Plastic verpakkingen, Metalen verpakkingen en Drankkartons",
    "Plastic, Metaal en Drankkartons",
    "Plastic verpakkingen, Blik en Drinkpakken",
    "Plastic verpakkingen, Metalen verpakkingen en Drinkpakken",
    "Plastic verpakkingsafval, Blik en Drinkpakken",
    "Plastic, Blik en Drinkpakken",
    "Plastic, Metaal en Drankpakken",
    "Plastic, Metaal en Drinkpakken",
    "Plastic, Metalen en Drankenkartons",
    "Plastic, Metalen en Drankkartons (PMD)",
    "Plastic-, metalen- en drinkpakken"
  ]),
  ...pairs("pd", "PACKAGES", ["Plastic, Metalen en Drankkartons"]),
  ...pairs("plastic", "PACKAGES", [
    "Plastic en metalen verpakkingen, drankkartons",
    "Plastic Metaal Drinkpakken",
    "Plastic, Metalen en Drankkartons",
    "PMD Zak"
  ]),
  ...pairs("gkbp", "PACKAGES", ["Plastic, Metaal (blik) en Drankkarton"]),
  ...pairs("kerstbomen", "TREE", ["Kerstbomen", "Kerstboom"]),
  ...pairs("takken", "BRANCHES", ["Takken", "Snoeihout en takken"]),
  ...pairs("takken", "MOBILE_DROP_OFF", ["Mobiel Scheidingsstation", "KCA Wagen"]),
  ...pairs("milieubus", "MOBILE_DROP_OFF", ["Milieuboer"]),
  ...pairs("textiel", "TEXTILE", ["Textiel"]),
  // a day to bring garden waste to a site, not a collection at the address
  ...pairs("tuinafval", "SKIP", ["Tuinafval / brengen", "compostdag"])
}

/** The rule for an entry, if any: the municipality's first, then the shared ones. */
export const ruleFor = (entry: { readonly code: string; readonly label: string }, own: Rules): Option.Option<Rule> => {
  const pair = `${entry.code}|${normalizeLabel(entry.label)}`
  return Option.firstSomeOf([Record.get(own, pair), Record.get(sharedLabels, pair), Record.get(sharedCodes, entry.code)])
}

/**
 * The type of an entry, or `None` when it is not a collection at the address.
 * An entry no rule covers is `Unknown` with the collector's label (or the code,
 * if the label is blank).
 */
export const fromEntry = (
  entry: { readonly code: string; readonly label: string },
  own: Rules
): Option.Option<PickupType.PickupType> =>
  Option.match(ruleFor(entry, own), {
    onNone: () =>
      Option.some(PickupType.PickupType.cases.Unknown.make({ text: entry.label.trim() || entry.code })),
    onSome: (rule) =>
      rule === "SKIP"
        ? Option.none()
        : rule === "KERBSIDE"
        ? Option.some(PickupType.otherKerbside(entry.label.trim() || entry.code))
        : Option.some(PickupType.fromKey(rule))
  })

/** Schedules in `PickupType.Order`: known types in a fixed order, then unknown ones by name. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
