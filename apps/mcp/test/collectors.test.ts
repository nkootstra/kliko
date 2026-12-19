/**
 * The Worker's SDK layer builds PDOK's address register once, however many
 * SDKs check an address against it: a layer is shared by reference, so each
 * `Pdok.layerRegister()` call would build a register of its own.
 */
import { assert, describe, it } from "@effect/vitest"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Tracer from "effect/Tracer"
import * as Collectors from "../src/Collectors.ts"

describe("Collectors.sdks", () => {
  it.effect("builds PDOK's address register once for every SDK that uses it", () =>
    Effect.gen(function*() {
      const native = yield* Effect.tracer
      const builds: Array<string> = []
      const recording = Tracer.make({
        span(options) {
          if (options.name === "Pdok.build") builds.push(options.name)
          return native.span(options)
        }
      })
      // Building the layer sends nothing upstream; a request would be a bug here.
      const offline = Layer.succeed(HttpClient.HttpClient, HttpClient.make(() => Effect.die(new Error("no request expected"))))
      yield* Effect.scoped(Layer.build(
        Collectors.sdks.pipe(
          Layer.provide(offline),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))
        )
      )).pipe(Effect.withTracer(recording))
      assert.strictEqual(builds.length, 1)
    }))
})
