/**
 * A cold isolate answers `initialize` and `tools/list` without making the
 * Europe/Amsterdam zone: its `Intl.DateTimeFormat` is a noticeable part of a
 * cold start, and neither request reads a date. Built from the Worker's own
 * wiring (`Answers.layer` and the live SDKs), with an in-memory KV and a fetch
 * that refuses every request. Vitest runs each file in a fresh worker, so no
 * other test has made the zone first; the last step proves the spy sees it.
 */
import { assert, describe, it, vi } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpEffect from "effect/http/HttpEffect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Answers from "../src/Answers.ts"
import { GuestLimiter, makeHttpEffect } from "../src/Server.ts"
import * as Settings from "../src/Settings.ts"
import { settings } from "./harness.ts"

const rpc = (method: string, params: unknown) =>
  new Request("http://kliko.test/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  })

describe("cold start", () => {
  it.effect("initialize and tools/list make no Europe/Amsterdam zone", () =>
    Effect.gen(function*() {
      const spy = vi.spyOn(Intl, "DateTimeFormat")
      const amsterdamZones = () =>
        spy.mock.calls.filter(([, options]) => options?.timeZone === PlainDate.AMSTERDAM).length
      const guest = settings({ authToken: Option.none(), defaultAddress: Option.none() })
      const answers = Answers.layer({ disabled: [], cacheSecret: guest.cacheSecret, defer: (write) => write }).pipe(
        Layer.provide(KeyValueStore.layerMemory),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, () => Promise.reject(new Error("no network in this test"))))
      )
      const app = yield* makeHttpEffect.pipe(
        Effect.provide(Layer.mergeAll(answers, Settings.layerWith(guest), GuestLimiter.unlimited))
      )
      const handle = HttpEffect.toWebHandler(app)
      const ask = (request: Request) => Effect.promise(() => handle(request).then((r) => r.text()))

      const init = yield* ask(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } }))
      assert.include(init, "protocolVersion")
      const tools = yield* ask(rpc("tools/list", {}))
      assert.include(tools, "get_next_pickup")
      assert.strictEqual(amsterdamZones(), 0)

      // The spy does see the zone being made, the first time a date is read.
      yield* PlainDate.today()
      assert.strictEqual(amsterdamZones(), 1)
      spy.mockRestore()
    }).pipe(Effect.scoped))
})
