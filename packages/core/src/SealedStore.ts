/**
 * A view of a `KeyValueStore` that hides what it stores from anyone who can
 * read the store itself (a KV dashboard, a leaked API token).
 *
 * - Keys are `HMAC-SHA256(secret, key)` in hex, so a stored key does not
 *   reveal the postcode and house number it stands for. A plain hash would
 *   not do: there are only a few million postcode/number pairs to try.
 * - Values are AES-256-GCM encrypted with a random nonce, and the stored key
 *   is authenticated with them, so an entry cannot be moved to another key.
 *
 * Both keys are derived from one secret (at least 32 characters), so
 * rotating the secret orphans every entry; they then expire as misses.
 */
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { Aead, type CryptoError, Mac, SecureRandom } from "effect/crypto"
import { Base64Url, Hex } from "effect/encoding"
import { KeyValueStore, type KeyValueStoreError } from "effect/persistence/KeyValueStore"

/**
 * A failing platform crypto (`CryptoError`) is a failure, not a defect: the
 * cache treats it like a store that is down, so it never fails a request.
 */
export interface SealedStore {
  /** The decrypted value, or `undefined` when missing or not decryptable with this secret. */
  readonly get: (key: string) => Effect.Effect<string | undefined, KeyValueStoreError | CryptoError.CryptoError>
  readonly set: (key: string, value: string) => Effect.Effect<void, KeyValueStoreError | CryptoError.CryptoError>
}

export const MIN_SECRET_LENGTH = 32

/** The root secret: at least {@link MIN_SECRET_LENGTH} characters. Decode it, e.g. from `Config`. */
export const CacheSecret = Schema.String.check(
  Schema.isMinLength(MIN_SECRET_LENGTH, { expected: `a secret of at least ${MIN_SECRET_LENGTH} characters` })
).pipe(Schema.brand("CacheSecret"))
export type CacheSecret = typeof CacheSecret.Type

/** A redacted {@link CacheSecret}, decoded from plain text: use with `Config.schema`. */
export const RedactedCacheSecret = Schema.RedactedFromValue(CacheSecret, { label: "CacheSecret", disallowEncode: true })

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const NONCE_BYTES = 12

/** A {@link CacheSecret} is checked when decoded, so a short one never gets here. */
export const make = Effect.fn("SealedStore.make")(
  function*(options: { readonly secret: Redacted.Redacted<CacheSecret>; readonly prefix: string }) {
    const store = yield* KeyValueStore
    const mac = yield* Mac.Mac
    const aead = yield* Aead.Aead
    const random = yield* SecureRandom.SecureRandom

    const root = yield* Mac.key(Mac.hmacSha256, encoder.encode(Redacted.value(options.secret)))
    // Separate keys for naming and for encryption, derived from the one secret.
    const namingKey = yield* Mac.key(Mac.hmacSha256, yield* mac.sign(root, encoder.encode("kliko:cache:naming:v1")))
    const sealingKey = yield* Aead.key(Aead.aes256Gcm, yield* mac.sign(root, encoder.encode("kliko:cache:sealing:v1")))

    const storedKey = (key: string) =>
      mac.sign(namingKey, encoder.encode(key)).pipe(Effect.map((tag) => `${options.prefix}${Hex.encode(tag)}`))

    const set = (key: string, value: string) =>
      Effect.gen(function*() {
        const name = yield* storedKey(key)
        const nonce = yield* random.randomBytes(NONCE_BYTES)
        const sealed = yield* aead.encrypt(sealingKey, encoder.encode(value), { nonce, aad: encoder.encode(name) })
        yield* store.set(name, `${Base64Url.encode(nonce)}.${Base64Url.encode(sealed)}`)
      })

    const open = (name: string, raw: string): Effect.Effect<string | undefined> => {
      const [nonceText, sealedText, extra] = raw.split(".")
      if (nonceText === undefined || sealedText === undefined || extra !== undefined) return Effect.undefined
      const nonce = Base64Url.decode(nonceText)
      const sealed = Base64Url.decode(sealedText)
      if (Result.isFailure(nonce) || Result.isFailure(sealed) || nonce.success.length !== NONCE_BYTES) {
        return Effect.undefined
      }
      return aead.decrypt(sealingKey, sealed.success, { nonce: nonce.success, aad: encoder.encode(name) }).pipe(
        Effect.map((plain): string | undefined => decoder.decode(plain)),
        Effect.orElseSucceed(() => undefined)
      )
    }

    const get = (key: string) =>
      Effect.gen(function*() {
        const name = yield* storedKey(key)
        const raw = yield* store.get(name)
        return raw === undefined ? undefined : yield* open(name, raw)
      })

    const sealedStore: SealedStore = { get, set }
    return sealedStore
  },
  Effect.catchTag("CryptoError", (error) => Effect.die(error))
)
