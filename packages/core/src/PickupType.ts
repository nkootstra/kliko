/**
 * What gets collected, in provider-neutral terms. The five known kinds cover
 * Dutch household collection; anything else a provider reports is `Unknown`
 * with the provider's own text, so a new kind never fails a request.
 *
 * Providers map their own codes onto these (see `fromUpstream` in
 * `@kliko/twentemilieu`).
 */
import * as Ord from "effect/Order"
import * as Schema from "effect/Schema"

export const PickupType = Schema.TaggedUnion({
  Grey: {},
  Green: {},
  Paper: {},
  Tree: {},
  Packages: {},
  Unknown: { text: Schema.String }
})
export type PickupType = typeof PickupType.Type

/** Stable keys for the known types, as the API spells them. */
export const KnownPickupTypeKey = Schema.Literals(["GREY", "GREEN", "PAPER", "TREE", "PACKAGES"])
export type KnownPickupTypeKey = typeof KnownPickupTypeKey.Type

export const Grey: PickupType = PickupType.cases.Grey.make({})
export const Green: PickupType = PickupType.cases.Green.make({})
export const Paper: PickupType = PickupType.cases.Paper.make({})
export const Tree: PickupType = PickupType.cases.Tree.make({})
export const Packages: PickupType = PickupType.cases.Packages.make({})

const byText: Record<KnownPickupTypeKey, PickupType> = {
  GREY: Grey,
  GREEN: Green,
  PAPER: Paper,
  TREE: Tree,
  PACKAGES: Packages
}

const isKnownKey = Schema.is(KnownPickupTypeKey)

/** A key as text, known or not: `GREY` is Grey, anything else is `Unknown`. */
export const fromText = (text: string): PickupType => {
  const normalized = text.trim().toUpperCase()
  return isKnownKey(normalized) ? byText[normalized] : PickupType.cases.Unknown.make({ text: normalized })
}

/** The known type for a key. */
export const fromKey = (key: KnownPickupTypeKey): PickupType => byText[key]

/** The key the API uses: `GREY`, …, or the raw text of an unknown type. */
export const key = (type: PickupType): string =>
  PickupType.match(type, {
    Grey: () => "GREY",
    Green: () => "GREEN",
    Paper: () => "PAPER",
    Tree: () => "TREE",
    Packages: () => "PACKAGES",
    Unknown: ({ text }) => text
  })

export interface PickupTypeLabel {
  readonly key: string
  /** What it is, in English: the default for answers. */
  readonly en: string
  /**
   * The short Dutch term the collector uses (Twente Milieu's app: Restafval,
   * Gft, Papier, Verpakkingen, Kerstboom). An agent quotes it as is, instead
   * of translating English back into Dutch.
   */
  readonly nl: string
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
    Unknown: ({ text }) => ({ key: text, nl: text.toLowerCase(), en: text.toLowerCase() })
  })

/** Whether two types are the same kind (unknown types compare by text). */
export const equals = (a: PickupType, b: PickupType): boolean => key(a) === key(b)

/** Orders types by key, so pickups on the same day list in a stable order. */
export const Order: Ord.Order<PickupType> = Ord.mapInput(Ord.String, key)
