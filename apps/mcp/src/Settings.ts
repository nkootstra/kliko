/**
 * Deployment settings, read through `Config` once when the Worker starts.
 *
 * | Variable                     | Required | Meaning                                              |
 * |------------------------------|----------|------------------------------------------------------|
 * | `KLIKO_CACHE_SECRET`         | yes      | Keys and encrypts the response cache (32+ chars)     |
 * | `KLIKO_AUTH_TOKEN`           | no       | The owner's bearer token; unset means no owner       |
 * | `KLIKO_DEFAULT_POSTCODE`     | no       | The owner's address, used when a tool gets none      |
 * | `KLIKO_DEFAULT_HOUSE_NUMBER` | no       | ″                                                    |
 * | `KLIKO_DEFAULT_HOUSE_LETTER` | no       | ″                                                    |
 *
 * The default address is only ever used for requests that carry the owner's
 * token. Anyone else must name an address, so a public server never reveals
 * where its owner lives.
 */
import { type Address, SealedStore } from "@kliko/core"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"

export interface Shape {
  readonly cacheSecret: Redacted.Redacted<SealedStore.CacheSecret>
  readonly authToken: Option.Option<Redacted.Redacted<string>>
  readonly defaultAddress: Option.Option<Address.AddressInput>
}

export class Settings extends Context.Service<Settings, Shape>()("@kliko/mcp/Settings") {}

/**
 * An optional setting. Blank counts as unset: CI passes an unset secret through as an
 * empty string (`${{ secrets.X }}`), and that must not switch a feature on.
 */
export const optionalString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((value) => Option.filter(Option.map(value, (s) => s.trim()), (s) => s.length > 0))
  )

export const config: Config.Config<Shape> = Config.all({
  cacheSecret: Config.schema(SealedStore.RedactedCacheSecret, "KLIKO_CACHE_SECRET"),
  authToken: optionalString("KLIKO_AUTH_TOKEN").pipe(Config.map(Option.map(Redacted.make))),
  postCode: optionalString("KLIKO_DEFAULT_POSTCODE"),
  houseNumber: optionalString("KLIKO_DEFAULT_HOUSE_NUMBER"),
  houseLetter: optionalString("KLIKO_DEFAULT_HOUSE_LETTER")
}).pipe(
  Config.map(({ authToken, cacheSecret, houseLetter, houseNumber, postCode }): Shape => ({
    cacheSecret,
    authToken,
    defaultAddress: Option.zipWith(postCode, houseNumber, (postCode, houseNumber): Address.AddressInput => ({
      postCode,
      houseNumber,
      ...Option.match(houseLetter, { onNone: () => ({}), onSome: (letter) => ({ houseLetter: letter }) })
    }))
  }))
)

export const layer: Layer.Layer<Settings, Config.ConfigError> = Layer.effect(
  Settings,
  Effect.gen(function*() {
    return Settings.of(yield* config)
  })
)

export const layerWith = (shape: Shape): Layer.Layer<Settings> => Layer.succeed(Settings, shape)
