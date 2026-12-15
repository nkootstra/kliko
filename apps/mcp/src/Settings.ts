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
 * where its owner lives. It is checked here, so a malformed or half-set one
 * fails the deploy instead of every owner call that leaves the address out.
 */
import { type Address, HouseLetter, HouseNumber, PostCode, SealedStore } from "@kliko/core"
import * as Config from "effect/Config"
import { SourceError } from "effect/ConfigProvider"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"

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

/**
 * The owner's default address: unset when all three variables are blank, otherwise a postcode and a house number
 * (and a letter, if set), each decoded as a tool's address is. A postcode without a number, a number or a letter
 * without a postcode, or a value that is not one fails, naming the variable, never its value.
 */
/** Which variable a half-set address lacks, and which set one made it required. Names only, never a value. */
const halfSet = (postCode: Option.Option<string>, houseNumber: Option.Option<string>): string =>
  Option.isSome(postCode)
    ? "KLIKO_DEFAULT_HOUSE_NUMBER is required when KLIKO_DEFAULT_POSTCODE is set"
    : Option.isSome(houseNumber)
    ? "KLIKO_DEFAULT_POSTCODE is required when KLIKO_DEFAULT_HOUSE_NUMBER is set"
    : "KLIKO_DEFAULT_POSTCODE and KLIKO_DEFAULT_HOUSE_NUMBER are required when KLIKO_DEFAULT_HOUSE_LETTER is set"

export const defaultAddress: Config.Config<Option.Option<Address.AddressInput>> = Config.all({
  postCode: optionalString("KLIKO_DEFAULT_POSTCODE"),
  houseNumber: optionalString("KLIKO_DEFAULT_HOUSE_NUMBER"),
  houseLetter: optionalString("KLIKO_DEFAULT_HOUSE_LETTER")
}).pipe(
  Config.flatMap(({ houseLetter, houseNumber, postCode }) =>
    Option.isNone(postCode) && Option.isNone(houseNumber) && Option.isNone(houseLetter)
      ? Config.succeed(Option.none<Address.AddressInput>())
      : Option.isNone(postCode) || Option.isNone(houseNumber)
      ? Config.fail(new SourceError({ message: halfSet(postCode, houseNumber) }))
      : Config.all({
        postCode: Config.schema(PostCode, "KLIKO_DEFAULT_POSTCODE"),
        houseNumber: Config.schema(Schema.Trim.pipe(Schema.decodeTo(HouseNumber)), "KLIKO_DEFAULT_HOUSE_NUMBER"),
        houseLetter: Option.isSome(houseLetter)
          ? Config.map(Config.schema(HouseLetter, "KLIKO_DEFAULT_HOUSE_LETTER"), Option.some)
          : Config.succeed(Option.none<HouseLetter>())
      }).pipe(
        Config.map(({ houseLetter, houseNumber, postCode }) =>
          Option.some<Address.AddressInput>({
            postCode,
            houseNumber,
            ...Option.match(houseLetter, { onNone: () => ({}), onSome: (letter) => ({ houseLetter: letter }) })
          })
        )
      )
  )
)

export const config: Config.Config<Shape> = Config.all({
  cacheSecret: Config.schema(SealedStore.RedactedCacheSecret, "KLIKO_CACHE_SECRET"),
  authToken: optionalString("KLIKO_AUTH_TOKEN").pipe(Config.map(Option.map(Redacted.make))),
  defaultAddress
})

export const layer: Layer.Layer<Settings, Config.ConfigError> = Layer.effect(
  Settings,
  Effect.gen(function*() {
    return Settings.of(yield* config)
  })
)

export const layerWith = (shape: Shape): Layer.Layer<Settings> => Layer.succeed(Settings, shape)
