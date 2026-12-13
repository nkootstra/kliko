/**
 * Every collector Kliko knows, from every provider platform. PDOK says which
 * municipality a postcode is in, and the `Calendar` asks only the collector
 * serving it, so adding a platform is one more entry here; the MCP tools
 * never learn which platform answered.
 */
import * as Amsterdam from "@kliko/amsterdam"
import * as Circulus from "@kliko/circulus"
import type { Collector } from "@kliko/core"
import * as DeAfvalApp from "@kliko/deafvalapp"
import * as MijnAfvalwijzer from "@kliko/mijnafvalwijzer"
import * as Opzet from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import * as Rd4 from "@kliko/rd4"
import * as Rova from "@kliko/rova"
import * as Ximmio from "@kliko/ximmio"
import * as Arr from "effect/Array"
import type * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"

/** Every collector of every platform, for `Calendar.layer`. */
export const all: Effect.Effect<
  Arr.NonEmptyReadonlyArray<Collector.WasteCollector>,
  never,
  | Ximmio.Ximmio
  | Opzet.Opzet
  | MijnAfvalwijzer.MijnAfvalwijzer
  | Rova.Rova
  | Circulus.Circulus
  | Amsterdam.Amsterdam
  | Rd4.Rd4
  | DeAfvalApp.DeAfvalApp
> = Effect.map(
  Effect.all([
    Ximmio.collectors,
    Opzet.collectors,
    MijnAfvalwijzer.collectors,
    Rova.collectors,
    Circulus.collectors,
    Amsterdam.collectors,
    Rd4.collectors,
    DeAfvalApp.collectors
  ]),
  ([ximmio, opzet, mijnafvalwijzer, rova, circulus, amsterdam, rd4, deafvalapp]) =>
    Arr.appendAll(ximmio, [...opzet, ...mijnafvalwijzer, ...rova, ...circulus, ...amsterdam, ...rd4, ...deafvalapp])
)

/**
 * The live SDKs behind {@link all}. DeAfvalApp cannot tell a real address
 * from a made-up one, so its SDK checks each address against PDOK's address
 * register, asked by postcode alone.
 */
export const sdks: Layer.Layer<
  | Ximmio.Ximmio
  | Opzet.Opzet
  | MijnAfvalwijzer.MijnAfvalwijzer
  | Rova.Rova
  | Circulus.Circulus
  | Amsterdam.Amsterdam
  | Rd4.Rd4
  | DeAfvalApp.DeAfvalApp,
  Config.ConfigError,
  HttpClient.HttpClient
> = Layer.mergeAll(
  Ximmio.Ximmio.layer,
  Opzet.Opzet.layer,
  MijnAfvalwijzer.MijnAfvalwijzer.layer,
  Rova.Rova.layer,
  Circulus.Circulus.layer,
  Amsterdam.Amsterdam.layer,
  Rd4.Rd4.layer,
  DeAfvalApp.DeAfvalApp.layer.pipe(Layer.provide(Pdok.layerRegister()))
)
