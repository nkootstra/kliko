/**
 * An SDK's address id as a Schema codec: named parts joined by `:`, each
 * matching its own pattern, such as `0000ZZ:1:A2` for postcode, number and
 * suffix. An SDK builds its ids with {@link AddressKey.encode} and accepts
 * only ids that {@link AddressKey.decode} reads back: anything else (another
 * SDK's id, a part outside its pattern, a part too many or too few) is
 * `InvalidParameters`, never a request upstream. An empty part is a part
 * (`0000ZZ:1:` has no suffix), and every id the SDK built reads back to the
 * same parts and encodes to the same id.
 *
 * Parsing is `Schema.TemplateLiteralParser` over the parts and their `:`
 * separators; no part's pattern may match a `:`.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { AddressId } from "./Address.ts"
import { InvalidParameters } from "./errors.ts"

/** The key an id names: each part's name and its text. */
export type Key<Name extends string> = { readonly [K in Name]: string }

export interface AddressKey<Name extends string> {
  /** The id of a key. The key must hold parts the SDK read or built, each within its pattern. */
  readonly encode: (key: Key<Name>) => AddressId
  /** The key an id names, or `InvalidParameters` with `invalid` for anything the SDK did not build. */
  readonly decode: (id: string) => Effect.Effect<Key<Name>, InvalidParameters>
  /** {@link decode} as an option, for checks that need no error. */
  readonly read: (id: string) => Option.Option<Key<Name>>
}

const part = (pattern: RegExp): Schema.String => Schema.String.check(Schema.isPattern(new RegExp(`^(?:${pattern.source})$`)))

/**
 * The codec for ids made of the parts `names`, in that order, each matching
 * its pattern in `patterns` whole. `invalid` is the message of the
 * `InvalidParameters` an id that is not one fails with; it never quotes the
 * id, which holds an address.
 */
export const make = <const Name extends string>(
  names: readonly [Name, ...ReadonlyArray<Name>],
  patterns: { readonly [K in Name]: RegExp },
  invalid: string
): AddressKey<Name> => {
  const parser = Schema.TemplateLiteralParser(
    Arr.flatMap(names, (name, i) => i === 0 ? [part(patterns[name])] : [":", part(patterns[name])])
  )
  const key = Schema.Record(Schema.Literals(names), Schema.String)
  const split = Schema.decodeUnknownOption(parser)
  const toKey = Schema.decodeUnknownOption(key)
  const read = (id: string): Option.Option<Key<Name>> =>
    Option.flatMap(split(id), (matched) =>
      // The parser yields each part and each separator in order: the parts are at the even places.
      toKey(Record.fromEntries(Arr.map(names, (name, i) => [name, matched[i * 2]]))))
  return {
    encode: (k) => AddressId.make(Arr.map(names, (name) => k[name]).join(":")),
    decode: (id) =>
      Option.match(read(id), {
        onNone: () => Effect.fail(new InvalidParameters({ message: invalid })),
        onSome: Effect.succeed
      }),
    read
  }
}
