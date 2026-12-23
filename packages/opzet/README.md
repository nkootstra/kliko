# @kliko/opzet

An Effect-native SDK for the Opzet waste calendar API. Opzet builds the web calendars of many Dutch collectors and municipalities (HVC, Dar, Cyclus, Den Haag, Saver and others), and each runs its own copy on its own host: a *deployment*. Inputs are validated, outputs are decoded, failures are typed and transient errors are retried. It runs on Cloudflare Workers, Node and Bun. Its peer dependencies are `effect` and [`@kliko/core`](../core), which holds the provider-neutral model and the `Calendar`.

The SDK does two things:

- `Opzet` is the raw API: the address and calendar endpoints of any deployment in the registry (`sdk.forDeployment(deployment)`), every upstream failure typed.
- `collectors` is one `WasteCollector` per deployment in the registry (`Deployment.ts`), with the municipalities it serves, which is what `@kliko/core`'s `Calendar` asks.

```ts
import { Calendar, ResponseCache } from "@kliko/core"
import { collectors, Opzet } from "@kliko/opzet"
import { Pdok } from "@kliko/pdok"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"

const Live = Calendar.layer(collectors).pipe(
  Layer.provide(Opzet.layer),
  Layer.provide(Pdok.layer()),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(FetchHttpClient.layer)
)

const program = Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
  return yield* calendar.upcoming(home, { days: 14 })
})
```

Kliko's Worker combines these collectors with Ximmio's in `apps/mcp/src/Collectors.ts`; the tools never know which platform answered.

## Operations

| Method | Upstream | Fails with |
|---|---|---|
| `findAddresses(query)` | `GET /adressen/{postcode}:{number}` | `AddressNotFound`, upstream errors |
| `schedules({ addressId, from, to })` | `GET /rest/adressen/{id}/afvalstromen` and `GET /rest/adressen/{id}/kalender/{year}` for each year the range touches | `InvalidParameters`, upstream errors |

"Upstream errors" are `UpstreamHttpError`, `UpstreamDecodeError` and `TransportError`. Each collector turns them into `CollectorUnavailable` from `@kliko/core`, with `transient` set when asking again may help and a short `detail` such as `kalender: HTTP 503`, which never contains the address, the upstream id or the response body. An outage is never reported as "not found" or as "no pickups".

`schedules` bridges Opzet's per-year calendars to any date range: it asks for every year the range touches (so a December–January range asks for two), joins each entry to its stream, keeps only dates in the range, merges streams of one waste type, removes duplicates and sorts.

## Deployments

`Deployment.ts` is the registry: per deployment its id (part of cache keys, never changed), name, host, website, the municipalities it serves (CBS codes) and the ones it leaves out with the reason, per-deployment stream overrides, the day it was verified and its sources. It is an allowlist: a municipality is listed only after it passed the check in [`VERIFICATION.md`](VERIFICATION.md). A deployment whose collector has not published next year yet stays registered with nothing served, so its municipalities get a clear "not covered" with the reason.

The host comes only from this registry. A tool caller can never choose one, the SDK refuses redirects (`redirect: "manual"`), and a host must be a bare `https://` origin.

To add a deployment or municipality: probe the host with the test postcode `0000ZZ`, prove it with the live test (`KLIKO_LIVE=1 bunx vitest run packages/opzet/test/live.test.ts`), record the counts in `VERIFICATION.md`, add the entry, and run `bun run coverage` to update the root README.

## Waste types

Opzet streams have a deployment-specific numeric `id` and a free-text `title`, so neither identifies the waste type. The `icon` mostly does, and `schemas/PickupType.ts` maps known icons (lower-cased) to Kliko's `PickupType`. A deployment can override an icon: Voorschoten uses the packaging icon for its residual waste, which goes in one bin there, so it maps to `GREY`. A rule can also be `KERBSIDE` (put out at the door, under the stream's own title: Spaarnelanden's duobak, ZRD's two-compartment bins, PreZero's citybin return) or `SKIP` (not a collection: Geertruidenberg's repair café). Where a deployment gives each local club its own icon, a rule can match the start of the title instead (`titles`: Ôffalkalinder's "Oud papier huis aan huis …" and "Oud papier brengcontainer …", Cranendonck's "Papier door …"). A rule on a whole title marked `overIcons` wins over every icon, for a stream whose shared icon means something else there: ZRD's "PMD+" (Noord-Beveland's residual bin with PMD in it, under the PMD icon) is `GREY_PACKAGES`. Every rule was decided from the stream's own description (its `content`); Spaarnelanden's duobak has none, and its title names the bin. An icon nobody mapped becomes `Unknown` with the stream's own title: shown as "check with your collector", never as a bin. The live test fails on any unmapped dated stream except the known ones in its `KNOWN_UNMAPPED`, per deployment (Peel en Maas's "Oud ijzer", whose text doesn't say whether clubs collect it at the door; Alphen aan den Rijn's "Restafval" under the underground-container icon, whose text also covers a bin put out).

## What the live API does

These are notes from live calls made in December 2026, across all 30 deployments.

- **No envelope.** Every reply is a bare JSON array. An unknown address is `[]`, not an error. No authentication; responses set session cookies, which the SDK ignores.
- **Address lookup returns every unit at the number.** `GET /adressen/0000ZZ:1` returns the house and every letter and addition. The SDK keeps the ones that match exactly (postcode and number always; letter and addition when asked), and `Calendar.resolve` in `@kliko/core` picks the one meant or reports the candidates. It never falls back to the first result.
- **Each address carries its municipality.** `gemeenteId` is the CBS code as a number (405 for Hoorn). It matched PDOK for every address sampled. The SDK drops addresses a deployment does not serve, so an address in a left-out municipality is not answered by a neighbour's calendar.
- **The address id (`bagid`) is a string of 16 digits with leading zeros.** The SDK treats it as opaque.
- **Calendars are per year.** `GET /rest/adressen/{id}/kalender/2027` returns `[{ afvalstroom_id, ophaaldatum }]`. Year calendars overlap neighbouring years by about a week; past dates in the current year may be trimmed. Purmerend and Middelburg ignore the year and return everything (the SDK keeps each entry's own date). An unpublished year is `[]`.
- **Spaarnelanden sometimes returns an incomplete year.** A reply can leave out the year's own days and keep only those it repeats from the years around it. Kliko reads the current or coming year again, at most twice, if its reply has no day in that year while the address has any other day or an upcoming next date, or if an upcoming stream date in the requested range is missing from all calendars. A next date still missing from that stream's calendar makes the answer unavailable. See [the December comparison](VERIFICATION.md#spaarnelanden-dropped-days-on-23-december-2026).
- **Observed and handled anyway:** no duplicates within a year and no entries pointing to an unknown stream. The SDK still removes duplicates, labels an unknown stream `stream N`, and skips (and logs) a malformed date instead of failing the whole calendar.
- **Some collectors publish a quarter at a time.** In December 2026, Dar and Saver had published only through March 2027; `knownUntil` reports it, and later quarters reach Kliko through the cache's 12-hour refresh.
- **Addresses without kerbside pickups** get no calendar entries. In some municipalities that is close to half of the addresses sampled.
- **Some deployments list municipalities they no longer serve, or not yet.** ZRD knows addresses in Middelburg, Vlissingen and Schouwen-Duiveland that have no calendars there; PreZero knows Overbetuwe, which Dar collects. `VERIFICATION.md` lists every such case.
- **`GET /rest/gemeentesettings/{CBS code}` says which municipalities a deployment is set up for**, with no address involved: JSON such as `{"id":"0202","name":"Arnhem","kalender":true,"services":{…}}`, or an empty `200` for one it is not. It is configuration, not proof of service: PreZero's host still lists 14 municipalities, of which only Arnhem and Teylingen have addresses with calendars (see `VERIFICATION.md`). Kliko uses it only for research, never for routing.
- **Calendars can run past a contract.** PreZero lists Arnhem pickups into January 2028, but ROVA collects in Arnhem from 1 July 2027. A deployment's `handovers` names such a municipality and the collector's last day there; the core `Calendar` never shows later pickups (see `packages/core/README.md`). The test in `apps/mcp/test/coverage.test.ts` requires a handover for every municipality ROVA's registry announces while another collector serves it.

## Layers

- `Opzet.layer` needs an `HttpClient`. It reads `OPZET_USER_AGENT` and `OPZET_REQUEST_TIMEOUT` through `Config`, falling back to a generic user agent and 10 seconds.
- `Opzet.layerWith(options)` takes fixed options instead.
- `Opzet.layerTest(...data)` runs the real SDK against an in-memory Opzet (`Testing.ts`). The default is an HVC deployment with addresses at the postcode `0000ZZ`, which no real address has, and a calendar from December 2026 to December 2027.
- `Retry.layer(policy)`, provided under the SDK layer, replaces the retry policy. The default is three jittered retries starting at 250 ms, for network errors, timeouts, 5xx, 408 and 429; `Upstream.send` retries a timeout once at most (`Upstream.budgeted`). A `Retry-After` up to 3 seconds is honoured; a longer one is not retried.
