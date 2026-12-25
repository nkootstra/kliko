/**
 * Gastel's paper container, through the real Opzet SDK and Calendar over the in-memory Cranendonck host: a resident
 * is told to bring paper to it, never to put paper out on its days; the door rounds stay paper put out at the door.
 * (`get_bins_to_put_out` keeps every drop-off out of what goes out: `apps/mcp/test/server.test.ts`, "never tells a
 * resident to put out a mobile drop-off truck".) Only 0000ZZ, Teststraat, Testdorp; "now" from TestClock.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, PickupType, PlainDate, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { collectorsFor, Deployment, Opzet, Testing } from "../src/index.ts"
import { firstServed } from "./helpers.ts"

const cranendonck = Arr.findFirst(Deployment.deployments, (d) => d.id === "cranendonck").pipe(Option.getOrThrow)
const municipality = firstServed(cranendonck)

const data: Testing.FakeDeployment = {
  ...Testing.defaultData,
  host: cranendonck.host,
  addresses: Arr.map(Testing.defaultData.addresses, (a) => ({ ...a, gemeenteId: Number(municipality.code) })),
  streams: {
    "0000010000000001": [
      { id: 1, title: "Papier door Ouderraad O.B.S. 't Lange (Container) van vr 08.00 uur tot zaterdag 13.30 uur", icon: "doos-karton-papier" },
      { id: 2, title: "Papier door Stichting Willie Zurrik om 18.00 uur", icon: "doos-karton-papier-1800" }
    ]
  },
  calendar: { "0000010000000001": [{ streamId: 1, date: "2027-01-08" }, { streamId: 2, date: "2027-01-13" }] }
}

const layer = Calendar.layer(collectorsFor([cranendonck])).pipe(
  Layer.provide(Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data))))),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [municipality] }))
)

describe("Cranendonck's paper through the calendar", () => {
  it.effect("the container's day is a drop-off, never paper to put out; a door round's day is paper at the door", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-25T09:00:00Z")))
      const calendar = yield* Calendar.Calendar
      const at = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" })
      const pickups = yield* calendar.pickups(at, { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-01-31") })
      assert.deepStrictEqual(
        Arr.map(pickups, (p) => `${p.date} ${PickupType.key(p.type)} ${PickupType.isKerbside(p.type) ? "put out" : "not put out"}`),
        ["2027-01-08 MOBILE_DROP_OFF not put out", "2027-01-13 PAPER put out"]
      )
    }).pipe(Effect.provide(layer)))
})
