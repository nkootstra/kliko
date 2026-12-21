/**
 * Every collector Kliko knows, from every provider platform. PDOK says which
 * municipality a postcode is in, and the `Calendar` asks only the collector
 * serving it, so adding a platform is one more entry here; the MCP tools
 * never learn which platform answered.
 */
import * as Afvalinfolijn from "@kliko/afvalinfolijn"
import * as Amsterdam from "@kliko/amsterdam"
import * as Burgerportaal from "@kliko/burgerportaal"
import * as Circulus from "@kliko/circulus"
import { Collector } from "@kliko/core"
import * as DeAfvalApp from "@kliko/deafvalapp"
import * as ICalendar from "@kliko/icalendar"
import * as Irado from "@kliko/irado"
import * as MijnAfvalhulp from "@kliko/mijnafvalhulp"
import * as MijnAfvalwijzer from "@kliko/mijnafvalwijzer"
import * as Montferland from "@kliko/montferland"
import * as Omrin from "@kliko/omrin"
import * as Opzet from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import * as Rd4 from "@kliko/rd4"
import * as Reinis from "@kliko/reinis"
import * as Rova from "@kliko/rova"
import * as Straatbeeld from "@kliko/straatbeeld"
import * as KlikoGroep from "@kliko/klikogroep"
import * as Ximmio from "@kliko/ximmio"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Order from "effect/Order"
import { PAUSED, type Provider } from "./Availability.ts"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"

type Sdks =
  | Ximmio.Ximmio
  | Opzet.Opzet
  | MijnAfvalwijzer.MijnAfvalwijzer
  | Rova.Rova
  | Circulus.Circulus
  | Amsterdam.Amsterdam
  | Rd4.Rd4
  | DeAfvalApp.DeAfvalApp
  | Afvalinfolijn.Afvalinfolijn
  | Irado.Irado
  | Reinis.Reinis
  | Burgerportaal.Burgerportaal
  | Omrin.Omrin
  | MijnAfvalhulp.MijnAfvalhulp
  | ICalendar.ICalendar
  | Montferland.Montferland
  | Straatbeeld.Straatbeeld
  | KlikoGroep.KlikoGroep

/**
 * Every collector of every platform, for `Calendar.layer`. Those of a
 * `disabled` platform are withdrawn (`Collector.withdraw`): their
 * municipalities are answered as not covered, and nothing is asked of them.
 * Withdrawn collectors come first, so a municipality another platform also
 * lists as left out is told why it is off now, not why it was once left out.
 */
export const enabled = (
  disabled: ReadonlyArray<Provider>
): Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Sdks> => {
  /** Each collector with whether its platform is switched off. */
  const tagged = (provider: Provider) => (collectors: ReadonlyArray<Collector.WasteCollector>) =>
    Arr.map(collectors, (collector) => ({ collector, off: Arr.contains(disabled, provider) }))
  return Effect.map(
    Effect.all([
      // Ximmio's list is never empty, which keeps the whole list non-empty for the Calendar.
      Effect.map(Ximmio.collectors, (collectors) =>
        Arr.map(collectors, (collector) => ({ collector, off: Arr.contains(disabled, "ximmio") }))),
      Effect.map(Opzet.collectors, tagged("opzet")),
      Effect.map(MijnAfvalwijzer.collectors, tagged("mijnafvalwijzer")),
      Effect.map(Rova.collectors, tagged("rova")),
      Effect.map(Circulus.collectors, tagged("circulus")),
      Effect.map(Amsterdam.collectors, tagged("amsterdam")),
      Effect.map(Rd4.collectors, tagged("rd4")),
      Effect.map(DeAfvalApp.collectors, tagged("deafvalapp")),
      Effect.map(Afvalinfolijn.collectors, tagged("afvalinfolijn")),
      Effect.map(Irado.collectors, tagged("irado")),
      Effect.map(Reinis.collectors, tagged("reinis")),
      Effect.map(Burgerportaal.collectors, tagged("burgerportaal")),
      Effect.map(Omrin.collectors, tagged("omrin")),
      Effect.map(MijnAfvalhulp.collectors, tagged("mijnafvalhulp")),
      Effect.map(ICalendar.collectors, tagged("icalendar")),
      Effect.map(Montferland.collectors, tagged("montferland")),
      Effect.map(Straatbeeld.collectors, tagged("straatbeeld")),
      Effect.map(KlikoGroep.collectors, tagged("klikogroep"))
    ]),
    ([ximmio, ...others]) =>
      Arr.map(
        Arr.sort(Arr.appendAll(ximmio, Arr.flatten(others)), Order.mapInput(Order.Boolean, (t: { readonly off: boolean }) => !t.off)),
        ({ collector, off }) => off ? Collector.withdraw(collector, PAUSED) : collector
      )
  )
}

/** Every collector of every platform, none switched off. */
export const all: Effect.Effect<Arr.NonEmptyReadonlyArray<Collector.WasteCollector>, never, Sdks> = enabled([])

/**
 * The live SDKs behind {@link all}. DeAfvalApp cannot tell a real address
 * from a made-up one, and MijnAfvalwijzer's Rotterdam calendar lists some
 * addresses only, so both SDKs check an address against PDOK's address
 * register, asked by postcode alone; so does Afvalhulp, only for an address
 * it does not list, to tell a real one (not listed) from one that does not
 * exist, and iCalendar for every address, since a municipality's calendar
 * file can't tell a real address from a made-up one either, Straatbeeld,
 * which keeps one calendar per postcode, and Kliko Groep, which keys its
 * calendar by house number and reads a letter or addition in an undocumented way, and Ximmio, only before
 * taking a unit whose letter and addition it writes in other fields than the register. BurgerPortaal
 * needs an API key (`BURGERPORTAAL_API_KEY`); without one its collectors are
 * withdrawn, so its municipalities are answered as not covered.
 */
/** PDOK's address register, built once and shared by the SDKs that check an address against it. */
const register = Pdok.layerRegister()

export const sdks: Layer.Layer<
  | Ximmio.Ximmio
  | Opzet.Opzet
  | MijnAfvalwijzer.MijnAfvalwijzer
  | Rova.Rova
  | Circulus.Circulus
  | Amsterdam.Amsterdam
  | Rd4.Rd4
  | DeAfvalApp.DeAfvalApp
  | Afvalinfolijn.Afvalinfolijn
  | Irado.Irado
  | Reinis.Reinis
  | Burgerportaal.Burgerportaal
  | Omrin.Omrin
  | MijnAfvalhulp.MijnAfvalhulp
  | ICalendar.ICalendar
  | Montferland.Montferland
  | Straatbeeld.Straatbeeld
  | KlikoGroep.KlikoGroep,
  Config.ConfigError,
  HttpClient.HttpClient
> = Layer.mergeAll(
  Ximmio.Ximmio.layer.pipe(Layer.provide(register)),
  Opzet.Opzet.layer,
  MijnAfvalwijzer.MijnAfvalwijzer.layer.pipe(Layer.provide(register)),
  Rova.Rova.layer,
  Circulus.Circulus.layer,
  Amsterdam.Amsterdam.layer,
  Rd4.Rd4.layer,
  DeAfvalApp.DeAfvalApp.layer.pipe(Layer.provide(register)),
  Afvalinfolijn.Afvalinfolijn.layer,
  Irado.Irado.layer,
  Reinis.Reinis.layer,
  Burgerportaal.Burgerportaal.layer,
  Omrin.Omrin.layer,
  MijnAfvalhulp.MijnAfvalhulp.layer.pipe(Layer.provide(register)),
  ICalendar.ICalendar.layer.pipe(Layer.provide(register)),
  Montferland.Montferland.layer,
  Straatbeeld.Straatbeeld.layer.pipe(Layer.provide(register)),
  KlikoGroep.KlikoGroep.layer.pipe(Layer.provide(register))
)
