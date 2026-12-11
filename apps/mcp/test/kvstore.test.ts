/** Cloudflare KV as an Effect KeyValueStore, over a fake binding that records every call. */
import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as HashMap from "effect/HashMap"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import { DEFAULT_EXPIRATION_SECONDS, fromKv } from "../src/KvStore.ts"

const fakeKv = Effect.gen(function*() {
  const entries = yield* Ref.make(HashMap.empty<string, string>())
  const ttls = yield* Ref.make<ReadonlyArray<number>>([])
  const client = {
    get: (key: string) => Effect.map(Ref.get(entries), (map) => Option.getOrNull(HashMap.get(map, key))),
    put: (key: string, value: string, options: { readonly expirationTtl: number }) =>
      Effect.andThen(Ref.update(ttls, (all) => [...all, options.expirationTtl]), Ref.update(entries, HashMap.set(key, value))),
    delete: (key: string) => Ref.update(entries, HashMap.remove(key))
  }
  return { client, ttls: Ref.get(ttls) }
})

describe("KvStore", () => {
  it.effect("round-trips a value, and a missing key is undefined", () =>
    Effect.gen(function*() {
      const { client } = yield* fakeKv
      const store = fromKv(client)
      assert.isUndefined(yield* store.get("k"))
      yield* store.set("k", "sealed-value")
      assert.strictEqual(yield* store.get("k"), "sealed-value")
      yield* store.remove("k")
      assert.isUndefined(yield* store.get("k"))
    }))

  it.effect("expires every write, so the namespace cannot grow forever", () =>
    Effect.gen(function*() {
      const { client, ttls } = yield* fakeKv
      yield* fromKv(client).set("a", "1")
      yield* fromKv(client, { expirationSeconds: 60 }).set("b", "2")
      assert.deepStrictEqual(yield* ttls, [DEFAULT_EXPIRATION_SECONDS, 60])
      assert.isTrue(DEFAULT_EXPIRATION_SECONDS > 37 * 24 * 60 * 60, "outlives 30 days fresh + 7 days stale")
    }))

  it.effect("turns a KV failure into a KeyValueStoreError naming the operation", () =>
    Effect.gen(function*() {
      const down = Effect.fail("binding unavailable")
      const store = fromKv({ get: () => down, put: () => down, delete: () => down })
      const error = yield* Effect.flip(store.get("k"))
      assert.strictEqual(error._tag, "KeyValueStoreError")
      assert.strictEqual(error.method, "get")
      assert.strictEqual((yield* Effect.flip(store.set("k", "v"))).method, "set")
    }))
})
