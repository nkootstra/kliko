/**
 * The Ximmio type mapping and the SDK's configuration. Address selection and
 * the calendar questions live in `@kliko/core` and are tested there.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address } from "@kliko/core"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import { Testing, TwenteMilieu, XimmioPickupType } from "../src/index.ts"
import addressOk from "./fixtures/fetch-address.ok.json" with { type: "json" }

describe("Ximmio pickup types", () => {
  it.effect.each([
    [0, "GREY", "Grey"],
    [1, "GREEN", "Green"],
    [2, "PAPER", "Paper"],
    [6, "TREE", "Tree"],
    [10, "PACKAGES", "Packages"],
    [99, "grey", "Grey"],
    [10, "SOMETHING", "Packages"]
  ] as const)("maps %s/%s to %s, by text first and code second", ([code, text, tag]) =>
    Effect.sync(() => {
      assert.strictEqual(XimmioPickupType.fromUpstream(code, text)._tag, tag)
    }))

  it.effect("keeps a type it does not know, by its text", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(XimmioPickupType.fromUpstream(4, "Textile "), { _tag: "Unknown", text: "TEXTILE" })
    }))
})

const fetchHome = Effect.gen(function*() {
  const sdk = yield* TwenteMilieu
  return yield* sdk.fetchAddress(yield* Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" })))
})

describe("configuration", () => {
  const capturing = () => {
    const seen: Array<string> = []
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        seen.push(`${url.toString()} ${request.headers["user-agent"]}`)
        return Testing.jsonResponse(request, 200, addressOk)
      })
    )
    return { seen, client }
  }

  it.effect("reads TWENTEMILIEU_* from the ConfigProvider", () =>
    Effect.gen(function*() {
      const { seen, client } = capturing()
      yield* fetchHome.pipe(
        Effect.provide(
          TwenteMilieu.layer.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  TWENTEMILIEU_BASE_URL: "https://example.test/api",
                  TWENTEMILIEU_USER_AGENT: "custom-agent/1"
                })
              )
            )
          )
        )
      )
      assert.deepStrictEqual(seen, ["https://example.test/api/FetchAdress custom-agent/1"])
    }))

  it.effect("falls back to the defaults when nothing is set", () =>
    Effect.gen(function*() {
      const { seen, client } = capturing()
      yield* fetchHome.pipe(
        Effect.provide(
          TwenteMilieu.layer.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))
          )
        )
      )
      assert.match(seen[0] ?? "", /^https:\/\/twentemilieuapi\.ximmio\.com\/api\/FetchAdress kliko-twentemilieu\//)
    }))

  it.effect("fails the layer on a malformed value instead of using the default", () =>
    Effect.gen(function*() {
      const { client } = capturing()
      const error = yield* Effect.flip(
        Effect.gen(function*() {
          yield* TwenteMilieu
        }).pipe(
          Effect.provide(
            TwenteMilieu.layer.pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
              Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ TWENTEMILIEU_COMPANY_CODE: "nope" })))
            )
          )
        )
      )
      assert.strictEqual(error._tag, "ConfigError")
    }))
})
