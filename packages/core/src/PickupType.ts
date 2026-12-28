/**
 * What gets collected, in provider-neutral terms. The known kinds cover what
 * the supported collectors schedule; anything else a provider reports is
 * `Unknown` with the provider's own text, so a new kind never fails a request.
 *
 * Providers map their own codes onto these (see `fromUpstream` in
 * `@kliko/ximmio`).
 */
import * as Ord from "effect/Order"
import * as Schema from "effect/Schema"

export const PickupType = Schema.TaggedUnion({
  Grey: {},
  Green: {},
  Paper: {},
  Tree: {},
  Packages: {},
  /** One bin for residual waste and packaging together (Almere's rest+pmd). */
  ResidualAndPackages: {},
  Branches: {},
  Textile: {},
  /** Not a bin: a truck that parks nearby on this day, where you bring waste yourself. */
  MobileDropOff: {},
  /**
   * Collected at the door under the collector's own name, for a kind Kliko has
   * no word for (a two-compartment bin, an old bin taken back). Only a registry
   * declares one, from the collector's own description; it is never guessed.
   */
  OtherKerbside: { text: Schema.String },
  /** Not mapped: Kliko doesn't know whether it is put out or brought in. */
  Unknown: { text: Schema.String }
})
export type PickupType = typeof PickupType.Type

/** Stable keys for the known types, as the API spells them. */
export const KnownPickupTypeKey = Schema.Literals([
  "GREY",
  "GREEN",
  "PAPER",
  "TREE",
  "PACKAGES",
  "GREY_PACKAGES",
  "BRANCHES",
  "TEXTILE",
  "MOBILE_DROP_OFF"
])
export type KnownPickupTypeKey = typeof KnownPickupTypeKey.Type

export const Grey: PickupType = PickupType.cases.Grey.make({})
export const Green: PickupType = PickupType.cases.Green.make({})
export const Paper: PickupType = PickupType.cases.Paper.make({})
export const Tree: PickupType = PickupType.cases.Tree.make({})
export const Packages: PickupType = PickupType.cases.Packages.make({})
export const ResidualAndPackages: PickupType = PickupType.cases.ResidualAndPackages.make({})
export const Branches: PickupType = PickupType.cases.Branches.make({})
export const Textile: PickupType = PickupType.cases.Textile.make({})
export const MobileDropOff: PickupType = PickupType.cases.MobileDropOff.make({})

const byText: Record<KnownPickupTypeKey, PickupType> = {
  GREY: Grey,
  GREEN: Green,
  PAPER: Paper,
  TREE: Tree,
  PACKAGES: Packages,
  GREY_PACKAGES: ResidualAndPackages,
  BRANCHES: Branches,
  TEXTILE: Textile,
  MOBILE_DROP_OFF: MobileDropOff
}

const isKnownKey = Schema.is(KnownPickupTypeKey)

/** A key as text, known or not: `GREY` is Grey, anything else is `Unknown`. */
export const fromText = (text: string): PickupType => {
  const normalized = text.trim().toUpperCase()
  return isKnownKey(normalized) ? byText[normalized] : PickupType.cases.Unknown.make({ text: normalized })
}

/** A kerbside collection under the collector's own name (see `OtherKerbside`). */
export const otherKerbside = (text: string): PickupType => PickupType.cases.OtherKerbside.make({ text })

/** The known type for a key. */
export const fromKey = (key: KnownPickupTypeKey): PickupType => byText[key]

/** The key the API uses: `GREY`, …, or the raw text of an unknown type. */
export const key = (type: PickupType): string => label(type).key

export interface PickupTypeLabel {
  readonly key: string
  /** What it is, in English: the default for answers. */
  readonly en: string
  /**
   * The short Dutch term collectors use (Restafval, Gft, Papier, Verpakkingen,
   * Kerstboom). An agent quotes it as is, instead of translating English back
   * into Dutch. `null` for an unknown type: its raw code is not Dutch.
   */
  readonly nl: string | null
}

/**
 * Names in English and Dutch. Exhaustive over {@link PickupType}: adding a
 * case fails to compile until it has a label.
 */
export const label = (type: PickupType): PickupTypeLabel =>
  PickupType.match(type, {
    Grey: () => ({ key: "GREY", en: "residual waste (grey bin)", nl: "restafval" }),
    Green: () => ({ key: "GREEN", en: "garden and food waste (green bin)", nl: "gft" }),
    Paper: () => ({ key: "PAPER", en: "paper and cardboard", nl: "papier" }),
    Tree: () => ({ key: "TREE", en: "Christmas trees", nl: "kerstboom" }),
    Packages: () => ({ key: "PACKAGES", en: "packaging (plastic, metal and drink cartons)", nl: "verpakkingen" }),
    ResidualAndPackages: () => ({
      key: "GREY_PACKAGES",
      en: "residual waste and packaging together (one bin)",
      nl: "restafval en pmd"
    }),
    Branches: () => ({ key: "BRANCHES", en: "pruned branches", nl: "snoeiafval" }),
    Textile: () => ({ key: "TEXTILE", en: "textiles and clothing", nl: "textiel" }),
    MobileDropOff: () => ({
      key: "MOBILE_DROP_OFF",
      en: "mobile drop-off point nearby: bring your waste to the truck, nothing is picked up at the door",
      nl: "mobiel inzamelpunt"
    }),
    OtherKerbside: ({ text }) => ({ key: text, en: `${text}: collected at the door, put it out like a bin`, nl: text }),
    Unknown: ({ text }) => ({
      key: text,
      en: `another collection the collector calls ${text}: Kliko doesn't know whether to put it out or bring it in`,
      nl: null
    })
  })

/**
 * Whether the type is a kerbside collection: something you put out at the
 * door. A mobile drop-off point is not; you take your waste to it. Neither is
 * an unmapped type: Kliko doesn't know, so it never says to put one out.
 */
export const isKerbside = (type: PickupType): boolean =>
  !PickupType.guards.MobileDropOff(type) && !PickupType.guards.Unknown(type)

/** Unmapped: neither a bin nor a drop-off as far as Kliko knows, so never "put it out". */
export const isUnverified = (type: PickupType): boolean => PickupType.guards.Unknown(type)

/** Whether two types are the same kind (unknown types compare by text). */
export const equals = (a: PickupType, b: PickupType): boolean => key(a) === key(b)

/**
 * Whether a pickup answers a question about `asked`. One bin for residual waste and packaging answers for each of
 * them, so "when does the grey bin go?" is not "never" where the two share a bin. Not the other way round: a grey bin
 * alone is no combined one.
 */
export const answers = (pickup: PickupType, asked: PickupType): boolean =>
  equals(pickup, asked) ||
  (PickupType.guards.ResidualAndPackages(pickup) && (PickupType.guards.Grey(asked) || PickupType.guards.Packages(asked)))

/** Orders types by key, so pickups on the same day list in a stable order. */
export const Order: Ord.Order<PickupType> = Ord.mapInput(Ord.String, key)

/** Schedules (anything with a `type`) in `Order`, the order every SDK returns them in. */
export const ScheduleOrder: Ord.Order<{ readonly type: PickupType }> = Ord.mapInput(Order, (schedule) => schedule.type)
