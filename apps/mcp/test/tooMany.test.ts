/**
 * A home whose postcode holds more addresses than Kliko reads from PDOK
 * (`Pdok.TOO_MANY`), over MCP: a limit of Kliko's, said as one, never "not
 * found", never "try again", never the collector's fault, and never an older
 * answer served from the cache in its place.
 */
import { assert, describe, it } from "@effect/vitest"
import { AddressRegister, LocatorUnavailable, Testing } from "@kliko/core"
import { DeAfvalApp, Testing as DeAfvalAppTesting } from "@kliko/deafvalapp"
import { Pdok } from "@kliko/pdok"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { calendarWith, connect, deafvalappHomes, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/** DeAfvalApp over its in-memory service, checking addresses against `register`. */
const deafvalappWith = (register: AddressRegister.Interface) =>
  DeAfvalApp.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, DeAfvalAppTesting.fakeHttpClient(deafvalappHomes))),
    Layer.provide(Layer.succeed(AddressRegister.AddressRegister, register)),
    Layer.orDie
  )

const listing: AddressRegister.Interface = { name: "PDOK", addresses: () => Effect.succeed(Testing.testAddresses) }
const tooMany: AddressRegister.Interface = {
  name: "PDOK",
  addresses: () => Effect.fail(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "tooManyAddresses", detail: Pdok.TOO_MANY }))
}

const blink = { postcode: "0012ZZ", house_number: 1 }

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

describe("a postcode with more addresses than Kliko reads", () => {
  it.effect("is said as Kliko's limit, never not found, never try again, and never answered from an older cache entry", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z")
      const store = yield* Layer.build(KeyValueStore.layerMemory)
      const shared = Layer.succeedContext(store)
      // Answered once while the register still listed the postcode, and cached.
      const before = yield* connect(yield* serve({ calendar: calendarWith({ deafvalapp: deafvalappWith(listing), store: shared }) }))
      assert.isFalse((yield* call(before, "lookup_address", blink)).isError ?? false)
      // A month on, past the address's fresh window but inside its stale one, the register refuses.
      yield* at("2027-02-12T18:00:00Z")
      const after = yield* connect(yield* serve({ calendar: calendarWith({ deafvalapp: deafvalappWith(tooMany), store: shared }) }))
      for (const tool of ["lookup_address", "get_next_pickup"]) {
        const result = yield* call(after, tool, blink)
        assert.isTrue(result.isError ?? false, `${tool}: not the older answer`)
        const text = JSON.stringify(result.content)
        assert.include(text, "lists more addresses under this postcode than Kliko reads", tool)
        assert.include(text, "Trying again will not help", tool)
        assert.include(text, "https://github.com/nkootstra/kliko/issues", tool)
        assert.include(text, "never the postcode or house number", tool)
        for (const wrong of ["not found", "few minutes", "does not understand", "not answering"]) {
          assert.notInclude(text.toLowerCase(), wrong, `${tool}: ${wrong}`)
        }
      }
    }).pipe(Effect.scoped))
})
