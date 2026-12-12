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
 * A stream whose icon is in neither is `Unknown` with the stream's own title,
 * so it is shown as the collector names it, never forced into a bin type.
 * Left `Unknown` on purpose, though seen: streams that are not one household
 * bin (underground containers, two-compartment bins, the paper-and-packaging
 * "duobak"), bring-it-yourself services (Christmas trees, chemical waste,
 * scrap metal), and collections by local clubs.
 */
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import type * as Wire from "./Wire.ts"

/** Icon slug to the key of a known type. */
export const IconMapping = Schema.Record(Schema.String, PickupType.KnownPickupTypeKey)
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

const known = (mapping: IconMapping, icon: string): Option.Option<PickupType.PickupType> =>
  Option.map(Record.get(mapping, icon), PickupType.fromKey)

/** The type of a stream: its deployment's mapping, then the shared one, else `Unknown` with its title. */
export const fromStream = (stream: Wire.Stream, icons: IconMapping): PickupType.PickupType => {
  const icon = (stream.icon ?? "").trim().toLowerCase()
  return known(icons, icon).pipe(
    Option.orElse(() => known(sharedIcons, icon)),
    Option.getOrElse(() => PickupType.PickupType.cases.Unknown.make({ text: stream.title.trim() || icon || `stream ${stream.id}` }))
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
