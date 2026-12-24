# @kliko/pdok

Which municipality a Dutch postcode is in, from [PDOK](https://www.pdok.nl)'s Locatieserver (the government's address register, built on the BAG), as a `Locator` for [`@kliko/core`](../core). The `Calendar` uses it to send an address only to the collector that serves its municipality.

```ts
import { Calendar } from "@kliko/core"
import { Pdok } from "@kliko/pdok"

Calendar.layer(collectors).pipe(Layer.provide(Pdok.layer()), Layer.provide(FetchHttpClient.layer) /* … */)
```

- **Only the postcode is sent**, never the house number, as `fq=postcode:<postcode>` with `type:postcode`. It is a `Redacted` URL parameter, so it never appears in spans, logs or errors.
- An unknown postcode returns no municipality, which the `Calendar` reports as `AddressNotFound`.
- Network errors, timeouts, 5xx, 408 and 429 are retried twice (a timeout once at most, `Upstream.budgeted`), never sooner than a `Retry-After` PDOK sends and not at all when it asks for more than 3 seconds (`Upstream.MAX_RETRY_AFTER`), then reported as a transient `LocatorUnavailable` (the cache may then serve the last known answer). An unreadable answer is not retried.
- **As the `AddressRegister`** (`Pdok.layerRegister()`), it lists every address under a postcode, for a collector that cannot check an address itself (DeAfvalApp). Again only the postcode is sent, redacted, with `type:adres`, in pages of 100 (PDOK's maximum). It reads only the pages PDOK's count needs (one for most postcodes), sorted by PDOK's `id` so pages neither overlap nor skip, three at a time, at most 5,000 addresses (50 pages), with six retries shared across a listing (at most 56 requests), and the whole listing within 20 seconds (`listingTimeout`). A postcode with more than 5,000 addresses is `LocatorUnavailable` that is not transient, with a fixed reason (`Pdok.TOO_MANY`: asking again will not help, check with your collector), never "not found". A listing past its deadline or its retries, or a register that changes while it is read (a page whose count differs from the first page's, or fewer addresses than the count), is a transient `LocatorUnavailable`. None is ever a short list. The house number, letter and addition are matched locally by `AddressRegister.exactMatch` in `@kliko/core`.
- PDOK is free and needs no key. `Pdok.layer(options)` takes a different `baseUrl`, `userAgent`, `requestTimeout` or `retry`.
- **For the live tests only**, `@kliko/pdok/testing` exports `LiveSample`: random addresses in a municipality, town or district (`randomAddress`, `randomAddresses`, `someAddress`), `samplesWanted` (`KLIKO_LIVE_SAMPLES`) and `report` (`KLIKO_LIVE_REPORT`). The draws are seeded: `KLIKO_LIVE_SEED` (a positive integer up to 4294967295; otherwise one is drawn at random and printed to stderr) with the area and the draw's index fix every home, so a night's sample can be repeated from its seed alone (`.github/live-check.md`). It lives in `testing/`, outside `src`, so it is not built into `dist` and the Worker cannot import it. A sampled address is returned, never logged; a failed draw carries only the upstream error's tag.
