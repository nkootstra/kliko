import { assert, describe, it } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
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
        const exit = yield* Effect.exit(load({ KLIKO_CACHE_SECRET: SECRET, ...env }))
        assert.isTrue(Exit.isFailure(exit))
        if (Exit.isFailure(exit)) {
          const error = Cause.squash(exit.cause)
          assert.instanceOf(error, Config.ConfigError)
          assert.include(String(error), variable)
          // Every way the failure can be shown: the message, the logged cause, and the error serialized.
          const shown = [String(error), Cause.pretty(exit.cause), JSON.stringify(error)]
          for (const value of Object.values(env)) {
            for (const text of shown) if (value.trim().length > 1) assert.notInclude(text, value.trim())
          }
        }
      }))
  }

  // A half-set address says which set variable made the missing one required.
  const halfSet: ReadonlyArray<readonly [Record<string, string>, string]> = [
    [{ KLIKO_DEFAULT_POSTCODE: "0000ZZ" }, "KLIKO_DEFAULT_HOUSE_NUMBER is required when KLIKO_DEFAULT_POSTCODE is set"],
    [{ KLIKO_DEFAULT_POSTCODE: "0000ZZ", KLIKO_DEFAULT_HOUSE_NUMBER: " " }, "KLIKO_DEFAULT_HOUSE_NUMBER is required when KLIKO_DEFAULT_POSTCODE is set"],
    [{ KLIKO_DEFAULT_HOUSE_NUMBER: "1", KLIKO_DEFAULT_HOUSE_LETTER: "A" }, "KLIKO_DEFAULT_POSTCODE is required when KLIKO_DEFAULT_HOUSE_NUMBER is set"],
    [{ KLIKO_DEFAULT_HOUSE_LETTER: "A" }, "KLIKO_DEFAULT_POSTCODE and KLIKO_DEFAULT_HOUSE_NUMBER are required when KLIKO_DEFAULT_HOUSE_LETTER is set"]
  ]
  for (const [env, message] of halfSet) {
    it.effect(`says "${message}"`, () =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(load({ KLIKO_CACHE_SECRET: SECRET, ...env }))
        assert.include(String(error), message)
      }))
  }
})
