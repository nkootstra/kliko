import { assert, describe, it } from "@effect/vitest"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Settings from "../src/Settings.ts"

const load = (env: Record<string, string>) =>
  Settings.config.parse(ConfigProvider.fromEnv({ env }))

const SECRET = "0123456789abcdef0123456789abcdef"

describe("Settings", () => {
  it.effect("treats blank optional secrets as unset, the way CI passes them", () =>
    Effect.gen(function*() {
      const settings = yield* load({
        KLIKO_CACHE_SECRET: SECRET,
        KLIKO_AUTH_TOKEN: "",
        KLIKO_DEFAULT_POSTCODE: " ",
        KLIKO_DEFAULT_HOUSE_NUMBER: "",
        KLIKO_DEFAULT_HOUSE_LETTER: ""
      })
      assert.isTrue(Option.isNone(settings.authToken))
      assert.isTrue(Option.isNone(settings.defaultAddress))
    }))

  it.effect("reads the owner token and default address when set", () =>
    Effect.gen(function*() {
      const settings = yield* load({
        KLIKO_CACHE_SECRET: SECRET,
        KLIKO_AUTH_TOKEN: " owner-token ",
        KLIKO_DEFAULT_POSTCODE: "0000ZZ",
        KLIKO_DEFAULT_HOUSE_NUMBER: "1",
        KLIKO_DEFAULT_HOUSE_LETTER: ""
      })
      assert.strictEqual(Option.map(settings.authToken, Redacted.value).pipe(Option.getOrNull), "owner-token")
      assert.deepStrictEqual(settings.defaultAddress, Option.some({ postCode: "0000ZZ", houseNumber: "1" }))
    }))

  it.effect("requires the cache secret", () =>
    Effect.gen(function*() {
      const result = yield* Effect.result(load({}))
      assert.isTrue(result._tag === "Failure")
    }))

  it.effect("rejects a short cache secret at startup without echoing it", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(load({ KLIKO_CACHE_SECRET: "too-short-secret-value" }))
      assert.strictEqual(error._tag, "ConfigError")
      assert.notInclude(String(error), "too-short-secret-value")
      assert.notInclude(error.message, "too-short-secret-value")
    }))
})
