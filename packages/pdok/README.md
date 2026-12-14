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
- **As the `AddressRegister`** (`Pdok.layerRegister()`), it lists every address under a postcode, for a collector that cannot check an address itself (DeAfvalApp). Again only the postcode is sent, redacted, with `type:adres`, in pages of 100 (PDOK's maximum). A postcode with more than 1,000 addresses, or a register that changes while it is read (a page shorter than PDOK's count), is `LocatorUnavailable`, never a short list. The house number, letter and addition are matched locally by `AddressRegister.exactMatch` in `@kliko/core`.
- PDOK is free and needs no key. `Pdok.layer(options)` takes a different `baseUrl`, `userAgent`, `requestTimeout` or `retry`.
- **For the live tests only**, `@kliko/pdok/testing` exports `LiveSample`: random addresses in a municipality, town or district (`randomAddress`, `randomAddresses`, `someAddress`), `samplesWanted` (`KLIKO_LIVE_SAMPLES`) and `report` (`KLIKO_LIVE_REPORT`). It lives in `testing/`, outside `src`, so it is not built into `dist` and the Worker cannot import it. A sampled address is returned, never logged; a failed draw carries only the upstream error's tag.
