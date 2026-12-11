# @kliko/core

The provider-neutral part of Kliko: what an address, a pickup type and a pickup day are, what a waste collector must answer, the `Calendar` that answers people's questions over any number of collectors, and the encrypted cache in front of them. Its only dependency is `effect` (a peer dependency). Provider SDKs such as [`@kliko/twentemilieu`](../twentemilieu) depend on it, not the other way round.

## The model

| Module | What it holds |
|---|---|
| `PostCode`, `HouseNumber`, `HouseLetter`, `HouseNumberAddition` | Branded, normalizing schemas: `" 1234 ab "` decodes to `1234AB` |
| `Address` | `AddressInput` (what a person types), `AddressQuery` (validated), `Address` (what a collector knows), `toQuery`, `format` |
| `PlainDate` | A `YYYY-MM-DD` calendar day with no time and no zone, its `Order`, day arithmetic, and `today()` in `Europe/Amsterdam` from Effect's `Clock` |
| `PickupType` | `Grey`, `Green`, `Paper`, `Tree`, `Packages` or `Unknown { text }`, with Dutch and English labels |
| `PickupSchedule` | `{ type, dates }` as a collector returns it; `Pickup` and `UpcomingPickup` as the `Calendar` returns them |
| `errors` | `InvalidParameters`, `AddressNotFound`, `AmbiguousAddress`, `CollectorUnavailable` |

## Collectors

A collector is anything that implements `Collector.WasteCollector`:

```ts
interface WasteCollector {
  readonly id: string    // stable: part of every cache key
  readonly name: string  // shown to people, e.g. "Twente Milieu"
  readonly findAddresses: (query: AddressQuery) =>
    Effect<NonEmptyReadonlyArray<Address>, AddressNotFound | CollectorUnavailable>
  readonly schedules: (query: { addressId; from; to }) =>
    Effect<ReadonlyArray<PickupSchedule>, CollectorUnavailable>
}
```

- `findAddresses` returns every address the provider has for the query, including every unit behind a house letter. The `Calendar` picks the one the person means.
- A provider maps its own failures to `CollectorUnavailable`. It sets `transient` when asking again later may help (timeouts, 5xx), which is what lets the cache serve stale data. `detail` is for logs, and must never contain an address or a response body.

### Adding a provider

1. Write an SDK package (see `packages/twentemilieu` for the shape). It depends on `effect` and `@kliko/core`, and exports a `collector: Effect<WasteCollector, never, YourService>`.
2. Map its pickup types onto `PickupType`. `PickupType.fromText` covers the usual names; anything else becomes `Unknown` with its text.
3. Test it against `Testing.makeFake` behaviour: the adapter tests in `packages/twentemilieu/test/http.test.ts` show what to check.
4. Pass it to `Calendar.layer` in `apps/mcp/src/worker.ts`, next to Twente Milieu.

## The Calendar

```ts
const calendar = yield* Calendar.Calendar
const home = yield* calendar.resolve({ postCode: "0000 zz", houseNumber: 1 })
yield* calendar.upcoming(home, { days: 14 })          // from today, with daysFromToday
yield* calendar.on(home, PlainDate.PlainDate.make("2027-01-02"))
yield* calendar.next(home, PickupType.Grey)           // Option
yield* calendar.pickups(home, { from, to })           // any range up to 366 days
```

`Calendar.layer(first, ...rest)` asks the collectors in that order:

- The first collector that knows the address serves it. Later collectors aren't asked.
- A collector that is down doesn't stop the search.
- If nobody knows the address and one was down, the answer is `CollectorUnavailable`, not `AddressNotFound`: the collector that was down may serve it.
- `resolve` picks the exact unit (`12A-2`), or fails with `AmbiguousAddress` and the candidates.

## Caching

`ResponseCache.layer({ secret })` wraps every collector in a cache over any Effect `KeyValueStore` (Cloudflare KV, Redis, memory). `ResponseCache.layerNone` turns caching off.

```ts
import { Calendar, ResponseCache } from "@kliko/core"
import * as TwenteMilieu from "@kliko/twentemilieu"

const Live = Calendar.layer(TwenteMilieu.collector).pipe(
  Layer.provide(TwenteMilieu.TwenteMilieu.layer),
  Layer.provide(ResponseCache.layer({ secret })),  // a Redacted<CacheSecret>, 32+ characters
  Layer.provide(myKeyValueStore),
  Layer.provide(FetchHttpClient.layer)
)
```

- **Addresses:** one entry per collector, postcode, number and letter, holding every unit, so unit selection still happens per question. Fresh for 30 days. A "not found" is fresh for 1 hour.
- **Schedules:** one entry per collector and address, covering the first of this month through 430 days ahead. Every range inside it, and so every question, is answered from that one entry. Fresh for 12 hours. Ranges outside the window go to the collector uncached.
- **Outages:** when a collector fails with a transient `CollectorUnavailable`, an expired entry is served for up to 7 more days. Answers like "not found", and failures that aren't transient, are never covered up.
- **Privacy:** nothing readable is stored. Keys are `kliko:v2:` plus `HMAC-SHA256(secret, …)`, so a key doesn't reveal a postcode. A plain hash would not be enough, because there are only a few million postcode and number pairs to try. Values are AES-256-GCM encrypted, with the stored key as associated data, so an entry copied to another key doesn't open. Rotating the secret turns every entry into a miss.
- **Failures:** the cache never fails a question. Store errors and unreadable entries count as misses.

These lifetimes are assumptions, not provider guarantees: collectors publish a year at a time and announce holiday shifts weeks ahead. All of them can be changed through the layer options.

The secret is a `SealedStore.CacheSecret`. Read it with `Config.schema(SealedStore.RedactedCacheSecret, "KLIKO_CACHE_SECRET")`, so a short secret fails at startup, and the error never repeats it.

## Testing

`Testing.makeFake()` is an in-memory collector over the sample data (postcode `0000ZZ`, which no real address has). It counts calls and can be switched into an outage with `setDown(true)`. The core tests use it for the `Calendar`, the cache and routing, and `effect/Arbitrary` for the laws that must hold for every input (`test/properties.test.ts`).
