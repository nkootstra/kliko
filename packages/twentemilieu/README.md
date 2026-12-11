# @kliko/twentemilieu

An Effect-native SDK for the [Twente Milieu](https://www.twentemilieu.nl) waste collection API, which is run by Ximmio. Inputs are validated, outputs are decoded, failures are typed and transient errors are retried. It runs on Cloudflare Workers, Node and Bun. Its peer dependencies are `effect` and [`@kliko/core`](../core), which holds the provider-neutral model: addresses, pickup types, `PlainDate` and the `Calendar`.

The SDK does two things:

- `TwenteMilieu` is the raw API: Ximmio's two endpoints, every upstream failure typed.
- `collector` is the same API as a `WasteCollector`, which is what `@kliko/core`'s `Calendar` asks. That is how you ask questions such as "what is collected in the next two weeks".

```ts
import { Calendar, PickupType, ResponseCache } from "@kliko/core"
import { collector, TwenteMilieu } from "@kliko/twentemilieu"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"

const program = Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const home = yield* calendar.resolve({ postCode: "0000 zz", houseNumber: 1 })
  const pickups = yield* calendar.upcoming(home, { days: 14 })
  for (const pickup of pickups) {
    yield* Effect.log(`${pickup.date} (+${pickup.daysFromToday}): ${PickupType.label(pickup.type).en}`)
  }
}).pipe(
  Effect.catchTag("AddressNotFound", (error) => Effect.logWarning(error.message)),
  Effect.catchTag("AmbiguousAddress", (error) => Effect.logWarning(`Which one? ${error.candidates.join(", ")}`)),
  Effect.catchTag("CollectorUnavailable", (error) => Effect.logWarning(`${error.collector} is not answering`))
)

const Live = Calendar.layer(collector).pipe(
  Layer.provide(TwenteMilieu.layer),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(FetchHttpClient.layer)
)

program.pipe(Effect.provide(Live), Effect.runPromise)
```

## Operations

The raw operations mirror the two upstream endpoints:

| Method | Upstream | Fails with |
|---|---|---|
| `fetchAddress(query)` | `POST /FetchAdress` (the typo is upstream's) | `AddressNotFound`, upstream errors |
| `getCalendar({ addressId, from, to })` | `POST /GetCalendar` | `InvalidParameters`, upstream errors |

"Upstream errors" are `UpstreamRejected`, `UpstreamHttpError`, `UpstreamDecodeError` and `TransportError`. Each method's type lists exactly the errors it can fail with.

`collector` turns every upstream error into `CollectorUnavailable` from `@kliko/core`. It keeps whether asking again may help (`transient`), and a short `detail` such as `fetchAddress: HTTP 503`, which never contains the address or the response body.

## Dates

Pickup days are `PlainDate`s: branded `YYYY-MM-DD` strings with no time and no zone, so they can't be mistaken for an instant. "Today" is read from Effect's `Clock` in `Europe/Amsterdam`, which means `TestClock` controls it in tests. `PlainDate.atLocalTime(date, { hours, minutes })` gives you the instant, DST included.

## What the live API does

These are notes from live calls made in December 2026.

- **Failures look like successes at the HTTP level.** Every failure is HTTP 200 with `status: false`, `dataList: null` and no description. The SDK raises `UpstreamRejected` with the `messageCode` and its own reading of the code:
  - 102: missing parameter
  - 103: invalid date
  - 163: malformed body
  - 164: unknown company code
- **`messageCode` is 107 on success and on "not found" alike**, and `total` is always 0. An empty `dataList` from `FetchAdress` becomes `AddressNotFound`.
- **Postcodes must be compact.** A postcode with a space is "not found", so the SDK normalizes `1234 ab` to `1234AB` before sending it.
- **The house letter is a prefix filter.** Asking for house number 12 returns the house and every unit (`12A-1`, `12B-3`, …). `Calendar.resolve` in `@kliko/core` picks the exact match. If several units match and none exactly, it fails with `AmbiguousAddress` and lists them.
- **An unknown address id gets an empty calendar**, not an error.
- **Pickup types seen:** `GREY` (0), `GREEN` (1), `PAPER` (2), `TREE` (6) and `PACKAGES` (10). Types are mapped by their text first and their code second (`XimmioPickupType`). Any other type decodes to `PickupType.Unknown` with its text, instead of failing.

## Layers

- `TwenteMilieu.layer` needs an `HttpClient`. It reads `TWENTEMILIEU_BASE_URL`, `TWENTEMILIEU_COMPANY_CODE`, `TWENTEMILIEU_USER_AGENT` and `TWENTEMILIEU_REQUEST_TIMEOUT` through `Config`, falling back to defaults.
- `TwenteMilieu.layerWith(options)` takes fixed options instead.
- `TwenteMilieu.layerTest(data?)` runs the real SDK against an in-memory Ximmio (`Testing.ts`). The default data uses the postcode `0000ZZ`, which no real address has.
- `Retry.layer(policy)`, provided under the SDK layer, replaces the retry policy. The default is three jittered retries, starting at 250 ms. Only transient failures are retried: network errors, timeouts, 5xx, 408 and 429.

## Caching

Caching lives in `@kliko/core`, so it works the same for every collector: provide `ResponseCache.layer({ secret })` instead of `ResponseCache.layerNone`, over any `KeyValueStore`. See the [core README](../core/README.md) for lifetimes, outage handling and how entries are sealed.

`companyCode` and `baseUrl` are configurable, so the SDK should also work for other municipalities that use Ximmio. That hasn't been tested.
