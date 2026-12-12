# @kliko/pdok

Which municipality a Dutch postcode is in, from [PDOK](https://www.pdok.nl)'s Locatieserver (the government's address register, built on the BAG), as a `Locator` for [`@kliko/core`](../core). The `Calendar` uses it to send an address only to the collector that serves its municipality.

```ts
import { Calendar } from "@kliko/core"
import { Pdok } from "@kliko/pdok"

Calendar.layer(collectors).pipe(Layer.provide(Pdok.layer()), Layer.provide(FetchHttpClient.layer) /* … */)
```

- **Only the postcode is sent**, never the house number, as `fq=postcode:<postcode>` with `type:postcode`. It is a `Redacted` URL parameter, so it never appears in spans, logs or errors.
- An unknown postcode returns no municipality, which the `Calendar` reports as `AddressNotFound`.
- Network errors, timeouts, 5xx, 408 and 429 are retried twice, then reported as a transient `LocatorUnavailable` (the cache may then serve the last known answer). An unreadable answer is not retried.
- PDOK is free and needs no key. `Pdok.layer(options)` takes a different `baseUrl`, `userAgent`, `requestTimeout` or `retry`.
