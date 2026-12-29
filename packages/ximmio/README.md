# @kliko/ximmio

An Effect-native SDK for the Ximmio waste collection API. Ximmio runs one API for many Dutch collectors (Twente Milieu, Meerlanden, Blink, Avalex, Avri and others); each is a *tenant*, a company code on one of Ximmio's hosts. Inputs are validated, outputs are decoded, failures are typed and transient errors are retried. It runs on Cloudflare Workers, Node and Bun. Its peer dependencies are `effect` and [`@kliko/core`](../core), which holds the provider-neutral model: addresses, pickup types, `PlainDate` and the `Calendar`.

The SDK does two things:

- `Ximmio` is the raw API: Ximmio's two endpoints for any tenant (`sdk.forTenant(tenant)`), every upstream failure typed.
- `collectors` is one `WasteCollector` per tenant in the registry (`Tenant.ts`), with the municipalities it serves, which is what `@kliko/core`'s `Calendar` asks. That is how you ask questions such as "what is collected in the next two weeks".

```ts
import { Calendar, PickupType, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import { collectors, Ximmio } from "@kliko/ximmio"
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
  Effect.catchTag("NotCovered", (error) => Effect.logWarning(error.message)),
  Effect.catchTag("CollectorUnavailable", (error) => Effect.logWarning(`${error.collector} is not answering`))
)

const Live = Calendar.layer(collectors).pipe(
  Layer.provide(Ximmio.layer.pipe(Layer.provide(Pdok.layerRegister()))),
  Layer.provide(Pdok.layer()), // which municipality a postcode is in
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

Each collector turns every upstream error into `CollectorUnavailable` from `@kliko/core`. It keeps whether asking again may help (`transient`), and a short `detail` such as `fetchAddress: HTTP 503`, which never contains the address or the response body.

## Dates

Pickup days are `PlainDate`s: branded `YYYY-MM-DD` strings with no time and no zone, so they can't be mistaken for an instant. "Today" is read from Effect's `Clock` in `Europe/Amsterdam`, which means `TestClock` controls it in tests. `PlainDate.atLocalTime(date, { hours, minutes })` gives you the instant, DST included.

## Tenants

`Tenant.ts` is the registry: per tenant its id (part of cache keys, never changed), name, company code, host, website, the municipalities it serves and the ones it leaves out with the reason, the day it was verified and the public pages that show the code. Where the collector's terms ask for a credit (`attribution`, Avri), every answer carries it as its source line. Where it publishes when to put a bin out (`putOut`, keyed by Kliko's known type keys, so a mistyped key fails when the registry loads; quoted from its own pages), each pickup of that type carries the rule. It is an allowlist: a municipality is listed only after it passed the check in [`VERIFICATION.md`](VERIFICATION.md).

`leftOut` names types a tenant's calendar for one year leaves out for some homes in one served municipality, though the municipality does not say their collection ends: Oudewater's GREEN, GREY and PACKAGES in 2027, on the tenant it shares with Woerden (the owner's decision of 24 December 2026, for Oudewater only; see `VERIFICATION.md`, "Oudewater's bins in 2027"). When the `Calendar` asks about a home it found in that municipality, for a range that touches the year, the SDK asks Ximmio for the whole year and returns the range's own days. If the year has a day of a household bin (`GREY`, `GREEN`, `PAPER`, `PACKAGES`, `GREY_PACKAGES`) and none of a listed type or of a bin that holds it (`GREY_PACKAGES` holds `GREY` and `PACKAGES`; PMD bags read as `PACKAGES`), the type comes back as a collection without further days (`no_further_days`): "check with the collector or the municipality", never silence. The rule needs only that year, so it holds after Ximmio drops the year before, and it stops for a home as soon as Ximmio dates the type there. The same tenant's other municipalities, and every other tenant, are asked and answered as before. Every entry is decoded with Schema when the module loads, and the tests check that no company code or municipality appears twice.

To add a tenant or municipality: find the company code in the collector's own web calendar (it embeds `modules.ximmio.com?companyCode=…`), prove it with the live test, add the entry, and run `bun run coverage` to update the root README.

## What the live API does

These are notes from live calls made in December 2026.

- **Two hosts.** `wasteapi.ximmio.com` (alias `twentemilieuapi.ximmio.com`) and `wasteprod2api.ximmio.com` (alias `wasteapi2.ximmio.com`). A tenant answers only on its own host; elsewhere its code is "unknown" (164).
- **Code 164 has three meanings.** The company code is on another host or gone (BAR, Meppel and Reinis moved); Ximmio has an outage (below); or, at Area Reiniging and ACV, the tenant does not know the *address*. Those two answer 164 to `FetchAdress` for any address they do not have, `0000ZZ` included, and 107 for one they do. **So never judge a tenant by `0000ZZ` alone**: until 23 December 2026 that made both look refused (see `VERIFICATION.md`).
  - A tenant that does this has `refusesUnknown` in the registry. Its 164 is `AddressNotFound` only after three refusals in a row, half a second apart, with Ximmio recognising the tenant between each: it then answers the calendar of an address id that does not exist with an empty list. If one of those checks is refused, the 164 stays an outage. An unknown address costs 5 requests, and one with a letter or addition 10. An outage that refuses only address lookups while that calendar keeps answering would read as "not found" for every address not in the cache, for as long as it lasts and up to an hour after. None has been seen, and nothing rules it out.
  - ACV refuses that calendar as well (`addressAndCalendar`), with an empty list; a company code that does not exist gets 127 and no list. So ACV counts as recognised on a 164 with a list. What Ximmio sends for ACV *during an outage* has not been seen: if it is a 164 with an empty list, an address is called "not found" until the outage ends.
- **ACV ignores `houseLetter`**: it returns every unit at the number whatever letter is sent. The unit is picked locally, so a wrong letter is `AddressNotFound`.
- **Rows without an address id.** Area lists units with an empty `UniqueId` (holiday parks, hundreds at one number). They have no calendar, so the SDK leaves them out, at every tenant. In a reply with such rows only the unit with exactly the letter and addition asked for counts, so neither a bare number nor another spelling ever becomes someone else's unit.
- **Area Reiniging's terms: `PERMISSION_REQUIRED`, proceeding is the owner's decision (20 December 2026).** Area's [disclaimer](https://www.area-afval.nl/disclaimer) forbids reusing the site's materials without its express written permission, and Area has not given it. The owner decided to proceed as the Home Assistant integrations do, as with Omrin and DeAfvalApp; the collector comes out if Area objects.
- **Failures look like successes at the HTTP level.** Every failure is HTTP 200 with `status: false`, `dataList: null` (an empty list in ACV's refused calendars) and no description. The SDK raises `UpstreamRejected` with the `messageCode` and its own reading of the code:
  - 102: missing parameter
  - 103: invalid date
  - 163: malformed body
  - 164: unknown company code. For a tenant in the registry, Ximmio has sent this for hours on and off, from one call to the next, while the code stayed on the tenant's own site. So the SDK treats it as an outage (the owner's decision, 19 December 2026): it is retried like an HTTP 503 and reported as transient (reason `upstreamError`), so the cache may serve its stale answer. A retired code still shows up, because the nightly live test fails on it. The other codes are answers. See `VERIFICATION.md`.
- **`messageCode` is 107 on success and on "not found" alike**, and `total` is always 0. An empty `dataList` from `FetchAdress` becomes `AddressNotFound`.
- **Postcodes must be compact.** A postcode with a space is "not found", so the SDK normalizes `1234 ab` to `1234AB` before sending it.
- **The house letter is a prefix filter (except at ACV, which ignores it).** Asking for house number 12 returns the house and every unit (`12A-1`, `12B-3`, …). `Calendar.resolve` in `@kliko/core` picks the exact match. If several units match and none exactly, it fails with `AmbiguousAddress` and lists them.
- **Some units are written in other fields than the address register.** A letter can sit in the addition field (letter `A` in the register, addition `A` at Ximmio), and an addition can be split into a letter and digits (addition `A1` in the register, letter `A` and addition `1` at Ximmio). When Ximmio's rows hold no unit the query names and the query has a letter or addition, the SDK asks for every unit at the number and takes the one row whose letter and addition, joined (letters and digits only, any case), equal the query's. It takes none when several rows read the same, or when PDOK's address register (asked by postcode only) lists another unit at that number that reads the same under another split, which could be the home Ximmio means. A register outage is an outage. The row is answered under the query's own letter and addition.
- **One address under two ids** (not seen live: 0 of 523 listed homes in the count of 24 December 2026, see `VERIFICATION.md`). When Ximmio lists exactly the postcode, number, letter and addition asked for (none asked: the bare number) under two different address ids, the two may have different calendars and nothing says which is the home's. The answer is unreadable (`CollectorUnavailable`, lasting), never the first row's days. The same id listed twice is one address.
- **An unknown address id gets an empty calendar**, not an error.
- **An address without kerbside pickups gets an empty calendar**, for every year. These are mostly flats that use shared containers.
- **Pickup types seen:** `GREY` (0), `GREEN` (1), `PAPER` (2), `TEXTILE` (4), `TREE` (6), `PACKAGES` (10), `BRANCHES` (29), `BULKYRESTWASTE` (36, Almere's rest+pmd bin), `MOBILETRANSFERPOINT` (51, a mobile drop-off truck) and `PACKAGESBAG` (56). `schemas/PickupType.ts` maps them, by text first and code second. Any other type decodes to `PickupType.Unknown` with its text, instead of failing.

## Layers

- `Ximmio.layer` needs an `HttpClient` and an `AddressRegister`. It reads `XIMMIO_USER_AGENT` and `XIMMIO_REQUEST_TIMEOUT` through `Config`, falling back to defaults.
- `Ximmio.layerWith(options)` takes fixed options instead.
- `Ximmio.layerTest(...data)` runs the real SDK against an in-memory Ximmio (`Testing.ts`) holding these tenants. The default is Twente Milieu with the postcode `0000ZZ`, which no real address has.
- `Retry.layer(policy)`, provided under the SDK layer, replaces the retry policy. Every call goes through `Upstream.send`, as in every other SDK. The default is three jittered retries, starting at 250 ms, never sooner than the `Retry-After` Ximmio sent; a timed-out attempt is retried once at most (`Upstream.budgeted`). Only transient failures are retried: network errors, timeouts, 5xx, 408 and 429; and not when `Retry-After` asks for more than 3 seconds (`Upstream.MAX_RETRY_AFTER`), which fails at once as transient. A `status: false` reply is never retried, except code 164 (and not that one at a tenant with `refusesUnknown`, which asks again itself; see above).

## Caching

Caching lives in `@kliko/core`, so it works the same for every collector: provide `ResponseCache.layer({ secret })` instead of `ResponseCache.layerNone`, over any `KeyValueStore`. See the [core README](../core/README.md) for lifetimes, outage handling and how entries are sealed. Every Ximmio collector sets `emptyScheduleFresh` to five minutes (`EMPTY_SCHEDULE_FRESH`): an empty calendar can be an outage that looks like a success, so the cache believes it only briefly and never serves it stale (see [`VERIFICATION.md`](VERIFICATION.md)).
