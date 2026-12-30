/**
 * Wijdemeren joins Hilversum on 1 January. GAD serves both codes on main, so a former Wijdemeren home reaches GAD
 * whichever code PDOK gives the postcode (1696, 0402, or both while its documents move), whichever GAD gives the
 * address, with the postcode and address cached under 1696 in December. #158 (GAD drops 1696) fails this test where
 * PDOK or GAD says 1696, and the warm rows, which read the 1696 stored on 27 December: whichever merges second must
 * adapt it. Uses the fake postcode 0186ZZ.
 */
import { type Municipality, Testing } from "@kliko/core"
import { Deployment, Opzet, Testing as OpzetTesting } from "@kliko/opzet"
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { bestData, calendarWith, connect, darData, middelburgData, middelburgVlissingenData, opzetData, OWNER_TOKEN, prezeroData, register, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const gad = Deployment.deployments.find((d) => d.id === "gad")!
const hilversum = gad.served.find((m) => m.code === "0402")!
const wijdemeren = gad.served.find((m) => m.code === "1696")!
/** GAD with one former Wijdemeren home at `0186ZZ 1`, under the code GAD gives it. */
const gadData = (gemeenteId: number): OpzetTesting.FakeDeployment => ({
  host: gad.host,
  addresses: [{ bagid: "0000186000000001", postcode: "0186ZZ", huisnummer: 1, straat: "Teststraat", woonplaats: "Testdorp", gemeenteId }],
  streams: { "0000186000000001": [{ id: 2, title: "restafval", icon: "restafval" }] },
  calendar: { "0000186000000001": OpzetTesting.every("2026-12-03", 7, "2027-12-30").map((date) => ({ streamId: 2, date })) }
})

/** What a resident sees for the next 14 days and who collects, over `store`, PDOK giving `pdok` for 0186ZZ. */
const seen = (
  store: Layer.Layer<KeyValueStore.KeyValueStore>,
  address: Record<string, unknown>,
  pdok: ReadonlyArray<Municipality.Municipality> = [wijdemeren],
  gemeenteId = 1696
) =>
  Effect.gen(function*() {
    const calendar = calendarWith({
      store,
      opzet: Opzet.layerTest(opzetData, prezeroData, darData, middelburgVlissingenData, middelburgData, bestData, gadData(gemeenteId)),
      locator: Testing.layerLocator({
        ...register,
        "0186ZZ": pdok
      })
    })
    const client = yield* connect(yield* serve({ calendar }), { token: OWNER_TOKEN })
    const tools = yield* client.listTools()
    const call = (name: string, args: Record<string, unknown>) =>
      Effect.map(client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: args }), (r) => ({
        error: r.isError ?? false,
        content: r.structuredContent as Record<string, unknown> | undefined
      }))
    const upcoming = yield* call("get_upcoming_pickups", { ...address, days: 14 })
    const lookup = yield* call("lookup_address", address)
    return {
      error: upcoming.error,
      pickups: (upcoming.content?.["pickups"] as ReadonlyArray<{ readonly date: string }> | undefined)?.map((p) => p.date),
      notCovered: (upcoming.content?.["not_covered"] as ReadonlyArray<{ readonly from: string; readonly to: string }> | undefined)
        ?.map((g) => `${g.from}..${g.to}`),
      collector: (lookup.content?.["address"] as { readonly collector?: string | null } | undefined)?.collector
    }
  })

describe("Wijdemeren joins Hilversum, with the postcode and address cached under 1696 on 27 December", () => {
  it.effect("GAD answers whichever code PDOK and GAD give, warm or cold", () =>
    Effect.gen(function*() {
      const home = { postcode: "0186ZZ", house_number: 1 }
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-27T10:00:00Z")
      assert.deepStrictEqual(yield* seen(store, home), { error: false, pickups: ["2026-12-31", "2027-01-07"], notCovered: undefined, collector: "GAD" })
      // 00:01 on 1 January in Amsterdam.
      yield* at("2026-12-31T23:01:00Z")
      const expected = { error: false, pickups: ["2027-01-07", "2027-01-14"], notCovered: undefined, collector: "GAD" }
      for (const pdok of [[wijdemeren], [hilversum], [wijdemeren, hilversum], [hilversum, wijdemeren]]) {
        for (const gemeenteId of [1696, 402]) {
          const label = `PDOK ${pdok.map((m) => m.code).join("+")}, GAD ${gemeenteId}`
          assert.deepStrictEqual(yield* seen(store, home, pdok, gemeenteId), expected, `${label}, warm`)
          assert.deepStrictEqual(yield* seen(KeyValueStore.layerMemory, home, pdok, gemeenteId), expected, `${label}, cold`)
        }
      }
    }).pipe(Effect.scoped))
})
