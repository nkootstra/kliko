/**
 * Opzet waste streams, mapped onto Kliko's provider-neutral `PickupType`.
 *
 * A stream's numeric `id` means nothing across deployments (HVC's 6 is
 * packaging, elsewhere it is something else), so streams are identified by
 * their `icon`: a slug the deployment picks from Opzet's icon set. The shared
 * table below holds icons whose meaning was checked against the live
 * calendars of every deployment that uses them; a deployment that uses an
 * icon differently, or one of its own, says so in its registry entry
 * (`icons`), which wins.
 *
 * Besides a known type, a registry entry can say `KERBSIDE`: put out at the
 * door, under the stream's own title, for a bin Kliko has no word for (a
 * two-compartment bin, an old bin taken back); or `SKIP`: not a collection at
 * all (a repair café), so it is left out. Each is decided from the stream's own
 * description, never from its title alone.
 *
 * A stream whose icon is in neither table is `Unknown` with the stream's own
 * title: shown as the collector names it, never as a bin to put out, and the
 * live check fails until a rule covers it.
 */
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import type * as Wire from "./Wire.ts"

/** What an icon means: a known type, a kerbside collection under its own title, or not a collection. */
export const IconRule = Schema.Union([PickupType.KnownPickupTypeKey, Schema.Literal("KERBSIDE"), Schema.Literal("SKIP")])
export type IconRule = typeof IconRule.Type

/**
 * A rule by the start of a stream's title (case ignored), for a deployment
 * that gives each local club its own icon but names their streams the same
 * way ("Oud papier huis aan huis inzameling <club>"). Icons win.
 */
export const PrefixRule = Schema.Struct({ startsWith: Schema.NonEmptyString, rule: IconRule })

/**
 * A rule by a stream's whole title (case and outer spaces ignored) that wins
 * over every icon: for a stream whose shared icon means something else there
 * (ZRD's "PMD+", residual waste with PMD in it, under the PMD icon). Exact, so
 * a longer title that starts the same ("PMD+ en GFT+E") keeps its icon's rule.
 */
export const OverIconsRule = Schema.Struct({ equals: Schema.NonEmptyString, rule: IconRule, overIcons: Schema.Literal(true) })

export const TitleRule = Schema.Union([PrefixRule, OverIconsRule])
export type TitleRule = typeof TitleRule.Type

/** Icon slug to its rule. */
export const IconMapping = Schema.Record(Schema.String, IconRule)
export type IconMapping = typeof IconMapping.Type

/**
 * Icons with one meaning wherever they were seen in a live calendar
 * (December 2026, every deployment in the registry), lower-cased. Each was
 * checked against the stream titles the deployments show residents.
 */
export const sharedIcons: IconMapping = {
  // residual waste
  "restafval": "GREY",
  "rest": "GREY",
  "kliko-grijs-rest": "GREY",
  "zak-grijs-rest": "GREY",
  "kliko-grijs-zak-grijs-rest": "GREY",
  "kliko zak rest": "GREY",
  "rest2-line": "GREY",
  "mini-container": "GREY",
  "gpem-rest": "GREY",
  "saver-rest-kliko": "GREY",
  // Saver's residual bin since 23 December 2026, in place of the icon above.
  "saver-restafval-afvalcontainer": "GREY",
  "suez-container": "GREY",
  // residual waste and packaging in one bin
  "gad-rest-pmd": "GREY_PACKAGES",
  // garden and food waste
  "gft": "GREEN",
  "appel-gft": "GREEN",
  "bladeren-appel-gft": "GREEN",
  "kliko-groen-gft": "GREEN",
  "kliko-groen-gft-tekst": "GREEN",
  "gft-line": "GREEN",
  "appel en blad": "GREEN",
  "gpem-gft": "GREEN",
  "gad-appel-gft": "GREEN",
  "saver-appel-en-blad": "GREEN",
  "suez-gft": "GREEN",
  "groente-fruit-tuinafval-etensresten": "GREEN",
  "geertruidenberg-container-gft": "GREEN",
  // paper
  "papier-en-karton": "PAPER",
  "doos-karton-papier": "PAPER",
  "papier": "PAPER",
  "papier-avond": "PAPER",
  "papieren-doos": "PAPER",
  "karton": "PAPER",
  "kliko-blauw-papier": "PAPER",
  "gpem-papier": "PAPER",
  "gad-papier-karton": "PAPER",
  "saver-papier": "PAPER",
  "suez-papier-en-karton-avond": "PAPER",
  "suez-papier-en-karton-dag": "PAPER",
  "geertruidenberg-container-papier": "PAPER",
  // packaging: plastic, metal and drink cartons
  "plastic-blik-drinkpak": "PACKAGES",
  "plastic-pak-blik": "PACKAGES",
  "pmd": "PACKAGES",
  "plastic": "PACKAGES",
  "pet pak blik": "PACKAGES",
  "petfles-blik-drankpak_pmd": "PACKAGES",
  "plastic-blik-drankkartons": "PACKAGES",
  "plastic_blik_drank": "PACKAGES",
  "pmd-logo-plastic-blik-drank": "PACKAGES",
  "plastic-hero-logo-blik-metaal-melkpak-drankpak-pmd": "PACKAGES",
  "zak-geel-blik-drank": "PACKAGES",
  "kliko-grijs-geel-pmd": "PACKAGES",
  "kliko-grijs-oranje-pmd": "PACKAGES",
  "gpem-pmd": "PACKAGES",
  "saver-blik-drank-plastic": "PACKAGES",
  "saver-petfles-blik-drankpak-pmd": "PACKAGES",
  "suez-pbd": "PACKAGES",
  "geertruidenberg-container-pmd": "PACKAGES",
  // Christmas trees collected at the door (not "bring it yourself", e.g. gpem-kerstboom)
  "kerstboom": "TREE",
  "kerstbomen": "TREE",
  "kerstboom-zonder-kruis": "TREE",
  "kersboom zonder kruis": "TREE",
  "gad-kerstboom": "TREE",
  "suez-kerstbomen": "TREE",
  // textiles collected at the door
  "textiel": "TEXTILE",
  "gpem-textiel": "TEXTILE",
  // coarse garden waste and branches
  "snoeiafval": "BRANCHES",
  "tak-snoeiafval": "BRANCHES",
  // a truck that parks nearby: bring your waste to it
  "recyclewagen-line": "MOBILE_DROP_OFF",
  "saver-mobiele-milieustraat": "MOBILE_DROP_OFF",
  "geertruidenberg-mobiele-milieustraat": "MOBILE_DROP_OFF"
}

const isKnownKey = Schema.is(PickupType.KnownPickupTypeKey)

const nameOf = (stream: Wire.Stream, icon: string): string => stream.title.trim() || icon || `stream ${stream.id}`

/**
 * The type of a stream: its deployment's whole-title `overIcons` rule, its icon
 * rule, the shared icon rule, its other title rules, else `Unknown` with its
 * title. `None` for a stream that is not a collection.
 */
export const fromStream = (
  stream: Wire.Stream,
  icons: IconMapping,
  titles: ReadonlyArray<TitleRule> = []
): Option.Option<PickupType.PickupType> => {
  const icon = (stream.icon ?? "").trim().toLowerCase()
  const title = stream.title.trim().toLowerCase()
  const overIcons = Arr.findFirst(titles, (t) => "equals" in t && title === t.equals.trim().toLowerCase())
  const byPrefix = Arr.findFirst(titles, (t) => "startsWith" in t && title.startsWith(t.startsWith.toLowerCase()))
  return Option.map(overIcons, (t) => t.rule).pipe(
    Option.orElse(() => Record.get(icons, icon)),
    Option.orElse(() => Record.get(sharedIcons, icon)),
    Option.orElse(() => Option.map(byPrefix, (t) => t.rule)),
    Option.match({
      onNone: () => Option.some(PickupType.PickupType.cases.Unknown.make({ text: nameOf(stream, icon) })),
      onSome: (rule) =>
        isKnownKey(rule)
          ? Option.some(PickupType.fromKey(rule))
          : rule === "KERBSIDE"
          ? Option.some(PickupType.otherKerbside(nameOf(stream, icon)))
          : Option.none()
    })
  )
}

/** A calendar entry whose stream the address's stream list lacks: kept, never guessed. */
export const missingStream = (id: number): PickupType.PickupType =>
  PickupType.PickupType.cases.Unknown.make({ text: `stream ${id}` })

/** Schedules in a stable order, by type key. */
export const ScheduleOrder: Order.Order<{ readonly type: PickupType.PickupType }> = Order.mapInput(
  PickupType.Order,
  (schedule) => schedule.type
)
