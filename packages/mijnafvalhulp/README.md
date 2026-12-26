# @kliko/mijnafvalhulp

An Effect-native SDK for Afvalhulp's public waste calendar (`mijn.afvalhulp.nl`), and its `WasteCollector`s for [`@kliko/core`](../core).

Afvalhulp is a waste app and site built by Fruitcake B.V. for OMS and SSI Schäfer Plastics Benelux B.V. ("De informatie in de app wordt verzameld en beheerd door OMS", `mijn.afvalhulp.nl/gemeenten`). Its calendar is the municipality's own data: "De getoonde informatie is ingevoerd door uw gemeente via ons afvalbeheersysteem" (its privacy policy). It is not an aggregator of another provider Kliko reads.

```ts
import { Calendar, ResponseCache } from "@kliko/core"
import * as MijnAfvalhulp from "@kliko/mijnafvalhulp"
import { Pdok } from "@kliko/pdok"
import { Layer } from "effect"
import { FetchHttpClient } from "effect/http"

const Live = Calendar.layer(MijnAfvalhulp.collectors).pipe(
  Layer.provide(MijnAfvalhulp.MijnAfvalhulp.layer.pipe(Layer.provide(Pdok.layerRegister()))),
  Layer.provide(Pdok.layer()),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(FetchHttpClient.layer)
)
```

## Collectors

One per registry entry (`src/Registry.ts`), each a municipality as residents know it:

- `terneuzen`: **Gemeente Terneuzen** (0715). Afvalhulp lists only Terneuzen as a participating municipality (`/gemeenten`, December 2026), and Terneuzen "gebruikt enkel de app Afvalhulp" (`www.terneuzen.nl/direct-regelen/de-afvalapp-afvalhulp/`), sending residents without a smartphone to `mijn.afvalhulp.nl`. Opzet's ZRD deployment knows Terneuzen's addresses but has no calendar for them.

Every answer credits Afvalhulp, OMS and SSI Schäfer, and the municipality (`attribution`).

## Terms and permission

Afvalhulp publishes no terms of use, API terms or licence: its site has a privacy policy and the list of participating municipalities, nothing more. `robots.txt` allows everything (`User-agent: *`, `Disallow:` empty). Its disclaimer says "Afvalhulp is geen officiële overheidsapp" and "Aan de informatie in Afvalhulp kunnen geen rechten worden ontleend". Terneuzen's copyright clause covers `terneuzen.nl` only. No terms grant reuse either, so using the site is **the owner's decision (14 December 2026)**; see `VERIFICATION.md`.

Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent. It never asks for anything else the session offers (reports, requests, notifications).

## Transport

Afvalhulp is a Laravel and Livewire site. The SDK does what a resident's browser does, in one session per lookup:

1. `GET /postcode`: the address form. It sets the session cookie (`afvalhulp_session`) and carries the form's CSRF token (`_token`).
2. `POST /postcode` with `_token`, `postcode`, `housenumber` and `addition`: Afvalhulp answers `302`. To the host's root (`https://mijn.afvalhulp.nl`) when it accepted the address; back to `/postcode` when it refused it. The SDK never follows the redirect: it only compares `Location` with those two. Anything else is an error.
3. After a refusal, `GET /postcode` again: the form names the reason in one of two texts.
4. After acceptance, `GET /pickup-schedule`: the calendar page.

Every request goes to the fixed host through `Upstream.guard` (no redirects followed, no client spans), under the session's own cookie jar (a `Ref` per session, never shared, stored or logged), with a timeout per attempt and the shared retry policy. Pages are read with a 1 MiB cap (the calendar page is about 100 KB).

`findAddresses` runs these steps in a session of its own: three requests, accepted or refused. The calendar page it read already holds the address's days, so it keeps them, decoded, for 30 seconds in memory (`src/operations/answers.ts`, `Upstream.keepAnswers`), and `schedules` reads those. An uncached question (a lookup, then the calendar) costs three Afvalhulp requests instead of six. Without a kept calendar (none in the last 30 seconds, a refusal, or a page whose snapshot does not read), `schedules` runs the steps in a session of its own, then keeps those days for 30 seconds the same way, so the next calendar read for that address within 30 seconds reads them too. Only the municipality and the listed collections are kept, under the postcode, number and suffix, at most 32 addresses at once: no cookie, token, page, heading or calendar file URL; nothing in KV; never logged. A lookup never reads a kept calendar, and first drops the one an earlier lookup kept for the address, so a lookup that fails or whose page does not read leaves none behind.

The calendar page also links the address's calendar file (`/api/v1/ical/<uuid>/calendar.ics`). That URL opens the file without a session: it is a capability. The SDK never reads, keeps or logs it.

## Addresses

The form has one "Toevoeging" field: the SDK sends the letter and addition together, in capitals (`A`, `2`, `A2`). Only Afvalhulp's own two refusal texts are answers:

- "We kunnen dit adres niet vinden. …" is not found (`AddressNotFound`);
- "Afvalhulp is nog niet beschikbaar voor deze postcode. …" is `PostcodeNotServed`, which the collector answers as not found.

Afvalhulp's address list is not the national one, so the collector checks every miss (either refusal, or another municipality on the page) against the national register (`AddressRegister`, PDOK, postcode only), and only a miss: the exact unit the register places in Terneuzen is `NotListed`, with the registry's reasons (`unlisted`), never "not found"; one the register lacks or places elsewhere stays "not found"; a register outage is unavailable. Afvalhulp refused every address for an evening on 14 December 2026, in its ordinary words: one refusal looks like the next. `NotListed` is never cached, and the nightly check fails when more than half of the sampled plain addresses are refused (`test/outage.ts`; see `VERIFICATION.md`).

Any other refusal is an error. Then the calendar page must name the address asked for: `De onderstaande data heeft betrekking op het adres <b>Teststraat 1-A, 0000ZZ, Testdorp</b>`. Number and postcode must match, or the session did not hold (an error, never another home's calendar). Afvalhulp's address list is not the national one: it can accept a letter or addition and name the bare number. A page that names the number without the letter or addition asked for, or with another, is "not found": the SDK never drops a letter or addition and never shows the bare number's days for a unit. The page title (`Ledigingsschema – Gemeente Terneuzen – Afvalhulp`) names the municipality, which the collector checks against its registry entry (`tenant`).

The address id is `postcode:number:suffix` (`0000ZZ:1:A2`), built by the SDK. Never log it. Because Afvalhulp has one field for the letter and addition, letter `A` with addition `2` and addition `A2` alone share one id, and one answer.

## Calendar

The page's Livewire component `user.pickup-schedule` carries every published day in its `wire:snapshot` attribute, by year, month and day, each day with the products collected; every PHP array is written `[value, {"s": "arr"}]` (`src/schemas/Wire.ts`). The SDK reads it strictly: exactly one such snapshot, every key a year, a month number or a date under its own year and month, every product named. Anything else is an error, never fewer days. A key that does not fit is an error too (a refined `Schema.Record` key would skip it silently, so keys are checked by hand).

Afvalhulp publishes whole years (December 2026: January 2026 through December 2027). The page's snapshot ends where its last year ends; the SDK shows exactly the listed days and never extends them, so the calendar is known through the last listed day. (The calendar file the page links runs a few days further, into the next January; the SDK never reads it.) An address without kerbside collections has an empty list (`[[], {"s": "arr"}]`) and the page shows "(geen ophaaldagen)" for every month: no pickups, not an error.

## Waste types

Each entry has its own product table. Terneuzen (`products`):

| Product | Type | Why |
| --- | --- | --- |
| `GFT` | `GREEN` | The green container. |
| `Papier` | `PAPER` | Paper. |
| `PMD+` | `GREY_PACKAGES` | The grey container: residual waste with PMD in it. "In uw grijze bak hoort PMD+. […] De + staat voor restafval." (Afvalhulp's Scheidingsinformatie for Terneuzen); "Nu worden PMD en restafval na inzameling nog van elkaar gescheiden" (Terneuzen, "Minder restafval, meer hergebruik", 3 December 2026; PMD collected apart from 2028). |

Terneuzen lists no separate residual-waste stream; that text explains why. A product a table does not list is `Unknown` under its name: "check with your collector", never a bin.

## Put-out rules

Terneuzen publishes none. Its app notifies residents at 20.00 the evening before, which is a notification, not a rule. So no rule is recorded, and Kliko says the collector states no time.

## What the live site does

Observed December 2026, with Kliko's own user agent (a plain one works; the site sits behind Cloudflare):

- The form's token and the session cookie come with `GET /postcode`; a `POST` without them would be Laravel's `419`.
- The `POST` answers `302` with a small HTML body; accepted goes to the host's root, refused to `/postcode`.
- `/pickup-schedule` works right after the `POST`, without visiting the dashboard.
- A made-up addition on a real address is refused. Some units are refused while their bare number is accepted, and some numbers BAG does not list are accepted.
- The calendar file holds the same days as the snapshot, as `SUMMARY:<product> ophaal` with `DTSTART` in UTC. The live test's oracle reads it.

## Testing

- `test/client.test.ts`: what a person sees, over the in-memory site and register (`Testing.ts`; `MijnAfvalhulp.layerTest`), including a real address Afvalhulp does not list.
- `test/http.test.ts`: the wire: host, cookie jar per lookup, token, redirects, refusals, strict snapshot, size cap, retries, and errors without the address.
- `test/rules.test.ts`, `test/properties.test.ts`: the pure rules and their laws.
- `test/outage.test.ts`: the nightly outage alarm (`test/outage.ts`).
- `test/live.test.ts`: skipped unless `KLIKO_LIVE=1`. Random PDOK addresses per served municipality (and a pass over units only), each compared with its own calendar file, found and read in the test's own session with its own code. Counts only. Every request waits a second first.

## Layers

- `MijnAfvalhulp.layer`: live, options from `MIJNAFVALHULP_USER_AGENT` and `MIJNAFVALHULP_REQUEST_TIMEOUT`; needs an `AddressRegister` (the Worker gives it PDOK's, `Pdok.layerRegister()`).
- `MijnAfvalhulp.layerWith(options)`: live with fixed options.
- `MijnAfvalhulp.layerTest(homes?, registerOnly?)`: the real SDK over the in-memory site, and a register listing the homes and `registerOnly` (real addresses Afvalhulp does not list).
