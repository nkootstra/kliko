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

  it.effect("normalizes the default address the way a tool's address is read", () =>
    Effect.gen(function*() {
      const settings = yield* load({
        KLIKO_CACHE_SECRET: SECRET,
        KLIKO_DEFAULT_POSTCODE: "0000 zz",
        KLIKO_DEFAULT_HOUSE_NUMBER: " 12 ",
        KLIKO_DEFAULT_HOUSE_LETTER: "a"
      })
      assert.deepStrictEqual(settings.defaultAddress, Option.some({ postCode: "0000ZZ", houseNumber: "12", houseLetter: "A" }))
    }))

  // Each would otherwise surface only when the owner leaves the address out, as an error about input they never gave.
  const broken: ReadonlyArray<readonly [string, Record<string, string>, string]> = [
    ["a malformed postcode", { KLIKO_DEFAULT_POSTCODE: "98ZZ", KLIKO_DEFAULT_HOUSE_NUMBER: "7" }, "KLIKO_DEFAULT_POSTCODE"],
    ["a malformed house number", { KLIKO_DEFAULT_POSTCODE: "0000ZZ", KLIKO_DEFAULT_HOUSE_NUMBER: "1a" }, "KLIKO_DEFAULT_HOUSE_NUMBER"],
    ["a malformed house letter", { KLIKO_DEFAULT_POSTCODE: "0000ZZ", KLIKO_DEFAULT_HOUSE_NUMBER: "1", KLIKO_DEFAULT_HOUSE_LETTER: "AB" }, "KLIKO_DEFAULT_HOUSE_LETTER"],
    ["a postcode without a house number", { KLIKO_DEFAULT_POSTCODE: "0000ZZ" }, "KLIKO_DEFAULT_HOUSE_NUMBER"],
    ["a blank house number with a postcode", { KLIKO_DEFAULT_POSTCODE: "0000ZZ", KLIKO_DEFAULT_HOUSE_NUMBER: " " }, "KLIKO_DEFAULT_HOUSE_NUMBER"],
    ["a house number without a postcode", { KLIKO_DEFAULT_HOUSE_NUMBER: "1" }, "KLIKO_DEFAULT_POSTCODE"],
    ["a house letter alone", { KLIKO_DEFAULT_HOUSE_LETTER: "A" }, "KLIKO_DEFAULT_POSTCODE"]
  ]
  for (const [name, env, variable] of broken) {
    it.effect(`fails at startup on ${name}, naming the variable and never its value`, () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(load({ KLIKO_CACHE_SECRET: SECRET, ...env }))
        assert.strictEqual(error._tag, "ConfigError")
        assert.include(error.message, variable)
        for (const value of Object.values(env)) {
          if (value.trim().length > 1) assert.notInclude(error.message, value.trim())
        }
      }))
  }
})
