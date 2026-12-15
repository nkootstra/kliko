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
import { IradoConfig } from "@kliko/irado"
import { MijnAfvalwijzerConfig } from "@kliko/mijnafvalwijzer"
import { OpzetConfig } from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import { Rd4Config } from "@kliko/rd4"
import { ReinisConfig } from "@kliko/reinis"
import { RovaConfig } from "@kliko/rova"
import { XimmioConfig } from "@kliko/ximmio"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

const defaults: ReadonlyArray<readonly [string, Duration.Duration]> = [
  ["afvalinfolijn", AfvalinfolijnConfig.DEFAULT_REQUEST_TIMEOUT],
  ["amsterdam", AmsterdamConfig.DEFAULT_REQUEST_TIMEOUT],
  ["burgerportaal", BurgerportaalConfig.DEFAULT_REQUEST_TIMEOUT],
  ["circulus", CirculusConfig.DEFAULT_REQUEST_TIMEOUT],
  ["deafvalapp", DeAfvalAppConfig.DEFAULT_REQUEST_TIMEOUT],
  ["irado", IradoConfig.DEFAULT_REQUEST_TIMEOUT],
  ["mijnafvalwijzer", MijnAfvalwijzerConfig.DEFAULT_REQUEST_TIMEOUT],
  ["opzet", OpzetConfig.DEFAULT_REQUEST_TIMEOUT],
  ["rd4", Rd4Config.DEFAULT_REQUEST_TIMEOUT],
  ["reinis", ReinisConfig.DEFAULT_REQUEST_TIMEOUT],
  ["rova", RovaConfig.DEFAULT_REQUEST_TIMEOUT],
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
