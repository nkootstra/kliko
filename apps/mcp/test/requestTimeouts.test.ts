/**
 * Every SDK's default request timeout, and PDOK's, lies within the bounds a
 * `<PREFIX>_REQUEST_TIMEOUT` setting must meet (`Upstream.RequestTimeout`, 1 to
 * 60 seconds): a default may never be one the setting would refuse.
 */
import { assert, describe, it } from "@effect/vitest"
import { AfvalinfolijnConfig } from "@kliko/afvalinfolijn"
import { AmsterdamConfig } from "@kliko/amsterdam"
import { BurgerportaalConfig } from "@kliko/burgerportaal"
import { CirculusConfig } from "@kliko/circulus"
import { Upstream } from "@kliko/core"
import { DeAfvalAppConfig } from "@kliko/deafvalapp"
import { ICalendarConfig } from "@kliko/icalendar"
import { IradoConfig } from "@kliko/irado"
import { MijnAfvalhulpConfig } from "@kliko/mijnafvalhulp"
import { MijnAfvalwijzerConfig } from "@kliko/mijnafvalwijzer"
import { MontferlandConfig } from "@kliko/montferland"
import { OmrinConfig } from "@kliko/omrin"
import { OpzetConfig } from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import { Rd4Config } from "@kliko/rd4"
import { ReinisConfig } from "@kliko/reinis"
import { RovaConfig } from "@kliko/rova"
import { StraatbeeldConfig } from "@kliko/straatbeeld"
import { KlikoGroepConfig } from "@kliko/klikogroep"
import { XimmioConfig } from "@kliko/ximmio"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { sdkPackages } from "./sdkPackages.ts"

const defaults: ReadonlyArray<readonly [string, Duration.Duration]> = [
  ["afvalinfolijn", AfvalinfolijnConfig.DEFAULT_REQUEST_TIMEOUT],
  ["amsterdam", AmsterdamConfig.DEFAULT_REQUEST_TIMEOUT],
  ["burgerportaal", BurgerportaalConfig.DEFAULT_REQUEST_TIMEOUT],
  ["circulus", CirculusConfig.DEFAULT_REQUEST_TIMEOUT],
  ["deafvalapp", DeAfvalAppConfig.DEFAULT_REQUEST_TIMEOUT],
  ["icalendar", ICalendarConfig.DEFAULT_REQUEST_TIMEOUT],
  ["irado", IradoConfig.DEFAULT_REQUEST_TIMEOUT],
  ["mijnafvalhulp", MijnAfvalhulpConfig.DEFAULT_REQUEST_TIMEOUT],
  ["mijnafvalwijzer", MijnAfvalwijzerConfig.DEFAULT_REQUEST_TIMEOUT],
  ["montferland", MontferlandConfig.DEFAULT_REQUEST_TIMEOUT],
  ["omrin", OmrinConfig.DEFAULT_REQUEST_TIMEOUT],
  ["opzet", OpzetConfig.DEFAULT_REQUEST_TIMEOUT],
  ["rd4", Rd4Config.DEFAULT_REQUEST_TIMEOUT],
  ["reinis", ReinisConfig.DEFAULT_REQUEST_TIMEOUT],
  ["rova", RovaConfig.DEFAULT_REQUEST_TIMEOUT],
  ["straatbeeld", StraatbeeldConfig.DEFAULT_REQUEST_TIMEOUT],
  ["klikogroep", KlikoGroepConfig.DEFAULT_REQUEST_TIMEOUT],
  ["ximmio", XimmioConfig.DEFAULT_REQUEST_TIMEOUT],
  // PDOK reads no setting (its options are code), but its timeout keeps to the same bounds.
  ["pdok", Pdok.defaults.requestTimeout]
]

describe("default request timeouts", () => {
  it.effect.each(defaults)("%s's default decodes under Upstream.RequestTimeout", ([, timeout]) =>
    Effect.gen(function*() {
      // Written as a setting would be, then read back the way clientConfig reads one.
      const text = yield* Schema.encodeEffect(Schema.DurationFromString)(timeout)
      const decoded = yield* Schema.decodeUnknownEffect(Upstream.RequestTimeout)(text)
      assert.isTrue(Duration.equals(decoded, timeout))
    }))
})

/** Builds one SDK's settings layer with one request timeout set: whether it built. */
const builder = <A, E>(layer: Layer.Layer<A, E>) => (name: string, value: string) =>
  Effect.exit(Effect.scoped(Layer.build(layer.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ [name]: value }))))))).pipe(
    Effect.map(Exit.isSuccess)
  )

/** Every SDK's settings layer, with the prefix of its settings. */
const settings = [
  ["AFVALINFOLIJN", builder(AfvalinfolijnConfig.layerConfig)],
  ["AMSTERDAM", builder(AmsterdamConfig.layerConfig)],
  ["BURGERPORTAAL", builder(BurgerportaalConfig.layerConfig)],
  ["CIRCULUS", builder(CirculusConfig.layerConfig)],
  ["DEAFVALAPP", builder(DeAfvalAppConfig.layerConfig)],
  ["ICALENDAR", builder(ICalendarConfig.layerConfig)],
  ["IRADO", builder(IradoConfig.layerConfig)],
  ["MIJNAFVALHULP", builder(MijnAfvalhulpConfig.layerConfig)],
  ["MIJNAFVALWIJZER", builder(MijnAfvalwijzerConfig.layerConfig)],
  ["MONTFERLAND", builder(MontferlandConfig.layerConfig)],
  ["OMRIN", builder(OmrinConfig.layerConfig)],
  ["OPZET", builder(OpzetConfig.layerConfig)],
  ["RD4", builder(Rd4Config.layerConfig)],
  ["REINIS", builder(ReinisConfig.layerConfig)],
  ["ROVA", builder(RovaConfig.layerConfig)],
  ["STRAATBEELD", builder(StraatbeeldConfig.layerConfig)],
  ["KLIKOGROEP", builder(KlikoGroepConfig.layerConfig)],
  ["XIMMIO", builder(XimmioConfig.layerConfig)]
] as const

describe("request timeout settings", () => {
  it("lists every SDK package, in both lists", () => {
    assert.deepStrictEqual(defaults.map(([name]) => name).filter((name) => name !== "pdok").sort(), sdkPackages())
    assert.deepStrictEqual(settings.map(([prefix]) => prefix.toLowerCase()).sort(), sdkPackages())
  })

  it.effect.each(settings)("%s_REQUEST_TIMEOUT outside 1 to 60 seconds fails the layer, and one inside is taken", ([prefix, make]) =>
    Effect.gen(function*() {
      const build = (value: string) => make(`${prefix}_REQUEST_TIMEOUT`, value)
      // The millisecond either side of each bound, and the bounds themselves.
      for (const refused of ["0 seconds", "999 millis", "60001 millis", "90 seconds", "Infinity"]) {
        assert.isFalse(yield* build(refused), `${prefix}_REQUEST_TIMEOUT=${refused} must be refused`)
      }
      for (const taken of ["1 second", "12 seconds", "60 seconds"]) {
        assert.isTrue(yield* build(taken), `${prefix}_REQUEST_TIMEOUT=${taken} must be taken`)
      }
    }))
})
