/**
 * Effect's `KeyValueStore` over a Cloudflare KV namespace, for the SDK's
 * response cache. Written against a minimal client shape so it is testable
 * without workerd.
 *
 * KV has no "clear" or cheap "size"; the cache never uses them, so they fail.
 * Every write expires after `expirationTtl`: the SDK cache decides freshness
 * itself, this only stops the namespace growing forever.
 */
import * as Effect from "effect/Effect"
import { KeyValueStoreError, make, type KeyValueStore } from "effect/persistence/KeyValueStore"

export interface KvClient<E> {
  readonly get: (key: string) => Effect.Effect<string | null, E>
  readonly put: (key: string, value: string, options: { readonly expirationTtl: number }) => Effect.Effect<void, E>
  readonly delete: (key: string) => Effect.Effect<void, E>
}

/** 40 days: longer than the longest cache window (addresses: 30 days fresh + 7 days stale). */
export const DEFAULT_EXPIRATION_SECONDS = 40 * 24 * 60 * 60

const decoder = new TextDecoder()
const encoder = new TextEncoder()

export const fromKv = <E>(kv: KvClient<E>, options: { readonly expirationSeconds?: number } = {}): KeyValueStore => {
  const expirationTtl = options.expirationSeconds ?? DEFAULT_EXPIRATION_SECONDS
  const fail = (method: string, key?: string) => (cause: unknown) =>
    new KeyValueStoreError({ method, message: `KV ${method} failed`, cause, ...(key === undefined ? {} : { key }) })
  const unsupported = (method: string) =>
    Effect.fail(new KeyValueStoreError({ method, message: `KV does not support ${method}` }))

  const get = (key: string) =>
    kv.get(key).pipe(Effect.map((value) => value ?? undefined), Effect.mapError(fail("get", key)))

  return make({
    get,
    getUint8Array: (key) => get(key).pipe(Effect.map((value) => (value === undefined ? undefined : encoder.encode(value)))),
    set: (key, value) =>
      kv.put(key, typeof value === "string" ? value : decoder.decode(value), { expirationTtl }).pipe(
        Effect.mapError(fail("set", key))
      ),
    remove: (key) => kv.delete(key).pipe(Effect.mapError(fail("remove", key))),
    clear: unsupported("clear"),
    size: unsupported("size"),
    keys: unsupported("keys")
  })
}
