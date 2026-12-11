/**
 * Contract test against the real API: the canary for upstream drift.
 *
 * Skipped unless `KLIKO_LIVE=1`. The address comes from the environment
 * (`KLIKO_LIVE_POSTCODE`, `KLIKO_LIVE_HOUSE_NUMBER`, optional
 * `KLIKO_LIVE_HOUSE_LETTER`) so no real address is ever committed.
 *
 *   KLIKO_LIVE=1 KLIKO_LIVE_POSTCODE=... KLIKO_LIVE_HOUSE_NUMBER=... bun run test
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, Calendar, PickupType, PlainDate, ResponseCache } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"
import { collector, TwenteMilieu } from "../src/index.ts"

const live = TwenteMilieu.layer.pipe(Layer.provide(FetchHttpClient.layer))
const calendar = Calendar.layer(collector).pipe(Layer.provide(ResponseCache.layerNone), Layer.provideMerge(live))

describe.skipIf(process.env["KLIKO_LIVE"] !== "1")("live Twente Milieu API", () => {
  it.live("resolves the configured address and decodes a year of pickups", () =>
    Effect.gen(function*() {
      const postCode = yield* Config.String("KLIKO_LIVE_POSTCODE")
      const houseNumber = yield* Config.String("KLIKO_LIVE_HOUSE_NUMBER")
      const houseLetter = yield* Config.String("KLIKO_LIVE_HOUSE_LETTER").pipe(Config.withDefault(""))
      const cal = yield* Calendar.Calendar

      const at = yield* cal.resolve({ postCode, houseNumber, houseLetter })
      assert.strictEqual(at.collector.id, "twentemilieu")

      const today = yield* PlainDate.today()
      const pickups = yield* cal.pickups(at, { from: today, to: PlainDate.addDays(today, 365) })
      assert.isTrue(pickups.length > 0, "a year ahead has pickups")

      const kinds = Arr.dedupe(Arr.map(pickups, (p) => PickupType.key(p.type)))
      const unknown = Arr.filter(Arr.map(pickups, (p) => p.type), (type) => type._tag === "Unknown").map(PickupType.key)
      yield* Effect.log("live pickup types", { kinds, unknown, count: pickups.length })
      assert.isTrue(pickups.some((p) => p.type._tag !== "Unknown"), "at least one known type")
    }).pipe(Effect.provide(calendar)), 30_000)

  it.live("still answers an unknown address with an empty dataList", () =>
    Effect.gen(function*() {
      const sdk = yield* TwenteMilieu
      // 0000ZZ cannot exist: Dutch postcodes start at 1000.
      const query = yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }))
      const error = yield* Effect.flip(sdk.fetchAddress(query))
      assert.strictEqual(error._tag, "AddressNotFound")
    }).pipe(Effect.provide(live)), 30_000)
})
