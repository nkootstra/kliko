/**
 * Every provider SDK as a row the conformance tests run for real: its own layer over its in-memory upstream, with
 * retries off, and the register it reads where it reads one. Each test passes `http`, which wraps the SDK's fake
 * client to watch or change its answers. `upstreamConformance` holds the shared safeguards across these rows,
 * `errorConformance` the failures each SDK answers with.
 */
import * as Afvalinfolijn from "@kliko/afvalinfolijn"
import * as Amsterdam from "@kliko/amsterdam"
import * as Burgerportaal from "@kliko/burgerportaal"
import * as Circulus from "@kliko/circulus"
import { type Collector, Testing as CoreTesting, Upstream } from "@kliko/core"
import * as DeAfvalApp from "@kliko/deafvalapp"
import * as ICalendar from "@kliko/icalendar"
import * as Irado from "@kliko/irado"
import * as KlikoGroep from "@kliko/klikogroep"
import * as MijnAfvalhulp from "@kliko/mijnafvalhulp"
import * as MijnAfvalwijzer from "@kliko/mijnafvalwijzer"
import * as Montferland from "@kliko/montferland"
import * as Omrin from "@kliko/omrin"
import * as Opzet from "@kliko/opzet"
import * as Rd4 from "@kliko/rd4"
import * as Reinis from "@kliko/reinis"
import * as Rova from "@kliko/rova"
import * as Straatbeeld from "@kliko/straatbeeld"
import * as Ximmio from "@kliko/ximmio"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { MAX_ICS_BYTES } from "../../../packages/icalendar/src/operations/request.ts"
import { MAX_BODY_BYTES as KLIKOGROEP_MAX_BYTES } from "../../../packages/klikogroep/src/operations/request.ts"
import { MAX_PAGE_BYTES as AFVALHULP_MAX_BYTES } from "../../../packages/mijnafvalhulp/src/operations/session.ts"
import { MAX_PAGE_BYTES as MONTFERLAND_PAGE_BYTES, MAX_PDF_BYTES } from "../../../packages/montferland/src/operations/session.ts"
import { MAX_BODY_BYTES as STRAATBEELD_MAX_BYTES } from "../../../packages/straatbeeld/src/operations/request.ts"
import { montferlandServing, servingUtrecht } from "./workerd/serving.ts"

export const isPdf = (contentType: string) => contentType.startsWith("application/pdf")

/** What a test puts between an SDK and its fake upstream: the client the SDK gets, built around the fake's. */
export type Http = (fake: HttpClient.HttpClient) => HttpClient.HttpClient

const client = (fake: HttpClient.HttpClient, http: Http) => Layer.succeed(HttpClient.HttpClient, http(fake))

export interface Platform {
  /** The package's directory under `packages/`. */
  readonly pkg: string
  readonly name: string
  /** Whether the SDK's client keeps its own span (its URLs hold no address). */
  readonly keepsSpan?: true
  /** The most the SDK may read of a body of this content type. */
  readonly cap: (contentType: string) => number
  /**
   * The debug annotations, by key, that list upstream waste-type labels the SDK could not map, logged on purpose
   * so they can be mapped, with the fixed reasons a label may carry. A marker is allowed there only as a whole
   * label; the line is still checked for an address or a URL.
   */
  readonly wasteLabels?: Readonly<Record<string, ReadonlyArray<string>>>
  readonly collectors: (http: Http) => Effect.Effect<ReadonlyArray<Collector.WasteCollector>>
}

const defaultCap = () => Upstream.DEFAULT_MAX_BYTES

/** A row: the SDK's own layer over the wrapped fake, its retries off, and the register it reads where it reads one. */
const platform = <S>(
  pkg: string,
  name: string,
  collectors: Effect.Effect<ReadonlyArray<Collector.WasteCollector>, never, S>,
  layer: (http: Http) => Layer.Layer<S>,
  options: {
    readonly keepsSpan?: true
    readonly cap?: (contentType: string) => number
    readonly wasteLabels?: Readonly<Record<string, ReadonlyArray<string>>>
  } = {}
): Platform => ({
  pkg,
  name,
  ...(options.keepsSpan === undefined ? {} : { keepsSpan: options.keepsSpan }),
  ...(options.wasteLabels === undefined ? {} : { wasteLabels: options.wasteLabels }),
  cap: options.cap ?? defaultCap,
  collectors: (http) => Effect.provide(collectors, layer(http))
})

export const platforms: ReadonlyArray<Platform> = [
  platform(
    "ximmio",
    "Ximmio",
    Ximmio.collectors,
    (http) =>
      Ximmio.Ximmio.layerWith({}).pipe(
        Layer.provide(client(Ximmio.Testing.fakeHttpClient(), http)),
        Layer.provide(CoreTesting.layerRegister({})),
        Layer.provide(Ximmio.Retry.layer(Ximmio.Retry.noRetries))
      ),
    { keepsSpan: true }
  ),
  platform(
    "opzet",
    "Opzet",
    Opzet.collectors,
    (http) => Opzet.Opzet.layerWith({}).pipe(Layer.provide(client(Opzet.Testing.fakeHttpClient(), http)), Layer.provide(Opzet.Retry.layer(Opzet.Retry.noRetries))),
    // The key of each stream with an unmapped icon (`Client.ts`).
    { wasteLabels: { streams: [] } }
  ),
  platform(
    "mijnafvalwijzer",
    "MijnAfvalwijzer",
    MijnAfvalwijzer.collectors,
    (http) =>
      MijnAfvalwijzer.MijnAfvalwijzer.layerWith({}).pipe(
        Layer.provide(client(MijnAfvalwijzer.Testing.fakeHttpClient(), http)),
        Layer.provide(CoreTesting.layerRegister({})),
        Layer.provide(MijnAfvalwijzer.Retry.layer(MijnAfvalwijzer.Retry.noRetries))
      ),
    { cap: () => MijnAfvalwijzer.MijnAfvalwijzerConfig.DEFAULT_MAX_BYTES }
  ),
  platform("rova", "ROVA", Rova.collectors, (http) =>
    Rova.Rova.layerWith({}).pipe(Layer.provide(client(Rova.Testing.fakeHttpClient(), http)), Layer.provide(Rova.Retry.layer(Rova.Retry.noRetries)))),
  platform("circulus", "Circulus", Circulus.collectors, (http) =>
    Circulus.Circulus.layerWith({}).pipe(
      Layer.provide(client(Circulus.Testing.fakeHttpClient(), http)),
      Layer.provide(Circulus.Retry.layer(Circulus.Retry.noRetries))
    )),
  platform(
    "amsterdam",
    "Amsterdam",
    Amsterdam.collectors,
    (http) =>
      Amsterdam.Amsterdam.layerWith({}).pipe(
        Layer.provide(client(Amsterdam.Testing.fakeHttpClient(), http)),
        Layer.provide(Amsterdam.Retry.layer(Amsterdam.Retry.noRetries))
      ),
    // `fraction: reason` for each unresolved row (`schemas/Rule.ts`, `RowReason`).
    {
      wasteLabels: {
        reasons: [
          "fraction and route type",
          "dated notice",
          "notice",
          "weekday",
          "put-out time",
          "nth weekday with several days",
          "4-weekly without a start date",
          "4-weekly start date on another weekday",
          "date list for no current year",
          "date list for next year",
          "interval",
          "frequency"
        ]
      }
    }
  ),
  platform("rd4", "Rd4", Rd4.collectors, (http) =>
    Rd4.Rd4.layerWith({}).pipe(Layer.provide(client(Rd4.Testing.fakeHttpClient(), http)), Layer.provide(Rd4.Retry.layer(Rd4.Retry.noRetries)))),
  platform(
    "deafvalapp",
    "DeAfvalApp",
    DeAfvalApp.collectors,
    (http) =>
      DeAfvalApp.DeAfvalApp.layerWith({}).pipe(
        Layer.provide(client(DeAfvalApp.Testing.fakeHttpClient(), http)),
        Layer.provide(DeAfvalApp.Testing.fakeRegister()),
        Layer.provide(DeAfvalApp.Retry.layer(DeAfvalApp.Retry.noRetries))
      ),
    { cap: () => DeAfvalApp.Wire.MAX_BODY_LENGTH }
  ),
  platform(
    "afvalinfolijn",
    "Afvalinfolijn",
    Afvalinfolijn.collectors,
    (http) =>
      Afvalinfolijn.Afvalinfolijn.layerWith({}).pipe(
        Layer.provide(client(Afvalinfolijn.Testing.fakeHttpClient(), http)),
        Layer.provide(Afvalinfolijn.Retry.layer(Afvalinfolijn.Retry.noRetries))
      ),
    // The key of each stream with an unmapped name (`Client.ts`).
    { wasteLabels: { streams: [] } }
  ),
  platform("irado", "Irado", Irado.collectors, (http) =>
    Irado.Irado.layerWith({}).pipe(Layer.provide(client(Irado.Testing.fakeHttpClient(), http)), Layer.provide(Irado.Retry.layer(Irado.Retry.noRetries)))),
  platform("reinis", "Reinis", Reinis.collectors, (http) =>
    Reinis.Reinis.layerWith({}).pipe(Layer.provide(client(Reinis.Testing.fakeHttpClient(), http)), Layer.provide(Reinis.Retry.layer(Reinis.Retry.noRetries)))),
  platform("burgerportaal", "BurgerPortaal", Burgerportaal.collectorsOf(servingUtrecht), (http) =>
    Burgerportaal.Burgerportaal.layerWith({ apiKey: Option.some(Redacted.make(Burgerportaal.Testing.FAKE_API_KEY)) }).pipe(
      Layer.provide(client(Burgerportaal.Testing.fakeHttpClient(), http)),
      Layer.provide(Burgerportaal.Retry.layer(Burgerportaal.Retry.noRetries))
    )),
  platform("omrin", "Omrin", Omrin.collectors, (http) =>
    Omrin.Omrin.layerWith({}).pipe(Layer.provide(client(Omrin.Testing.fakeHttpClient(), http)), Layer.provide(Omrin.Retry.layer(Omrin.Retry.noRetries)))),
  platform(
    "mijnafvalhulp",
    "Afvalhulp",
    MijnAfvalhulp.collectors,
    (http) =>
      MijnAfvalhulp.MijnAfvalhulp.layerWith({}).pipe(
        Layer.provide(client(MijnAfvalhulp.Testing.fakeHttpClient(), http)),
        Layer.provide(MijnAfvalhulp.Testing.fakeRegister()),
        Layer.provide(MijnAfvalhulp.Retry.layer(MijnAfvalhulp.Retry.noRetries))
      ),
    { cap: () => AFVALHULP_MAX_BYTES }
  ),
  platform(
    "icalendar",
    "iCalendar",
    ICalendar.collectors,
    (http) =>
      ICalendar.ICalendar.layerWith({}).pipe(
        Layer.provide(client(ICalendar.Testing.fakeHttpClient(), http)),
        Layer.provide(ICalendar.Testing.fakeRegister()),
        Layer.provide(ICalendar.Retry.layer(ICalendar.Retry.noRetries))
      ),
    { cap: (contentType) => contentType.startsWith("text/calendar") ? MAX_ICS_BYTES : ICalendar.Page.MAX_PAGE_BYTES }
  ),
  platform(
    "montferland",
    "Montferland",
    montferlandServing,
    (http) =>
      Montferland.Montferland.layerWith({}).pipe(
        Layer.provide(client(Montferland.Testing.fakeHttpClient(), http)),
        Layer.provide(Montferland.Retry.layer(Montferland.Retry.noRetries))
      ),
    { cap: (contentType) => isPdf(contentType) ? MAX_PDF_BYTES : MONTFERLAND_PAGE_BYTES }
  ),
  platform(
    "straatbeeld",
    "Straatbeeld",
    Straatbeeld.collectors,
    (http) =>
      Straatbeeld.Straatbeeld.layerWith({}).pipe(
        Layer.provide(client(Straatbeeld.Testing.fakeHttpClient(), http)),
        Layer.provide(Straatbeeld.Testing.fakeRegister()),
        Layer.provide(Straatbeeld.Retry.layer(Straatbeeld.Retry.noRetries))
      ),
    { cap: () => STRAATBEELD_MAX_BYTES }
  ),
  platform(
    "klikogroep",
    "Kliko Groep",
    KlikoGroep.collectors,
    (http) =>
      KlikoGroep.KlikoGroep.layerWith({}).pipe(
        Layer.provide(client(KlikoGroep.Testing.fakeHttpClient(), http)),
        Layer.provide(KlikoGroep.Testing.fakeRegister()),
        Layer.provide(KlikoGroep.Retry.layer(KlikoGroep.Retry.noRetries))
      ),
    { cap: () => KLIKOGROEP_MAX_BYTES }
  )
]
