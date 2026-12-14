/**
 * Afvalinfolijn's request budget, the owner's condition: a cold lookup makes
 * 3 POSTs to api.afvalinfolijn.nl (find address, stream names, days); repeats
 * are served from the encrypted cache.
 */
import { assert, describe, it } from "@effect/vitest"
import { Afvalinfolijn, Testing as AfvalinfolijnTesting } from "@kliko/afvalinfolijn"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { TestClock } from "effect/testing"
import { afvalinfolijnHomes, calendarWith, connect, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** Afvalinfolijn's SDK over an HttpClient that counts every request it is sent. */
const counted = (requests: Ref.Ref<number>) =>
  Afvalinfolijn.layerWith({}).pipe(
    Layer.provide(Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request, url) =>
        Effect.andThen(Ref.update(requests, (n) => n + 1), AfvalinfolijnTesting.respond(afvalinfolijnHomes)(request, url)))
    ))
  )

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

describe("Afvalinfolijn's requests per lookup", () => {
  it.effect("a cold lookup makes 3 POSTs (address, streams, days); asking again makes none", () =>
    Effect.gen(function*() {
      yield* at("2027-01-12T18:00:00Z")
      const requests = yield* Ref.make(0)
      const client = yield* connect(yield* serve({ calendar: calendarWith({ afvalinfolijn: counted(requests) }) }))
      const home = { postcode: "0015ZZ", house_number: 1 }
      const cold = yield* call(client, "get_upcoming_pickups", home)
      assert.isNotTrue(cold.isError)
      assert.strictEqual(yield* Ref.get(requests), 3, "cold")
      yield* call(client, "get_upcoming_pickups", home)
      yield* call(client, "get_bins_to_put_out", home)
      yield* call(client, "lookup_address", home)
      assert.strictEqual(yield* Ref.get(requests), 3, "warm: from the cache")
    }).pipe(Effect.scoped))
})
