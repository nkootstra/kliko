/**
 * Every collector Kliko knows, from every provider platform. PDOK says which
 * municipality a postcode is in, and the `Calendar` asks only the collector
 * serving it, so adding a platform is one more entry here; the MCP tools
 * never learn which platform answered.
 */
import type { Collector } from "@kliko/core"
import * as Opzet from "@kliko/opzet"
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
  Ximmio.Ximmio | Opzet.Opzet
> = Effect.zipWith(Ximmio.collectors, Opzet.collectors, (ximmio, opzet) => Arr.appendAll(ximmio, opzet))

/** The live SDKs behind {@link all}. */
export const sdks: Layer.Layer<Ximmio.Ximmio | Opzet.Opzet, Config.ConfigError, HttpClient.HttpClient> = Layer.mergeAll(
  Ximmio.Ximmio.layer,
  Opzet.Opzet.layer
)
