# @kliko/straatbeeld

An Effect-native SDK for [Straatbeeld Online](https://straatbeeld.online)'s waste calendar, and the `WasteCollector`s on it for `@kliko/core`. Straatbeeld is a public-space and waste platform that Solid Digital (`soliddigital.nl`) runs for Dutch municipalities. Each municipality gets its own hosts. Drimmelen's waste calendar runs on it: residents use [drimmelen.afvalkalender.straatbeeld.online](https://drimmelen.afvalkalender.straatbeeld.online) and the Drimmelen app.

**Drimmelen is left out for now: Kliko is still checking its calendar.** On 14 December 2026, Straatbeeld listed Drimmelen's days only through 30 December 2026. 2027 is published since (seen on 24 December 2026), and the admission run that day found a unit whose calendar differs from its house number's (see `VERIFICATION.md`). Until the unit fix is merged and two runs on fresh seeds pass, Kliko does not answer for Drimmelen. The nightly live check samples Drimmelen as if it were served; its publication watch now reads "due", because a home has pickups after January 2027.

```ts
import { Registry, Straatbeeld } from "@kliko/straatbeeld"

const program = Effect.gen(function*() {
  const drimmelen = (yield* Straatbeeld).deployment(Registry.entries[0])
  const address = yield* drimmelen.findAddresses(query) // query from Address.toQuery
  return yield* drimmelen.calendar({ addressId: address.id, from, to }) // Straatbeeld's entries: a day and a stream name
}).pipe(
  Effect.provide(Straatbeeld.layer),
  Effect.provide(Pdok.layerRegister()),
  Effect.provide(FetchHttpClient.layer)
)
```

The Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality a Straatbeeld entry serves. For now that is none.

## Collectors

| Collector (id) | Municipality | Calendar residents use | Status |
| --- | --- | --- | --- |
| Gemeente Drimmelen (`drimmelen`) | Drimmelen (1719) | [drimmelen.afvalkalender.straatbeeld.online](https://drimmelen.afvalkalender.straatbeeld.online), the Drimmelen app | left out: Kliko is still checking its calendar |

**Other deployments.** Certificate transparency logs list Straatbeeld hosts for three deployments: `drimmelen`, `geertruidenberg` and `demo`. Geertruidenberg runs Straatbeeld only for public-space reports. Its calendar endpoint answers 500, and its waste calendar comes from Opzet (`packages/opzet`), which Kliko already serves. The two platforms share no data: Straatbeeld is Geertruidenberg's reporting app, Opzet its calendar. The `demo` deployment has no API host.

## Transport

Each deployment has its own API host. The calendar page posts a form to its calendar endpoint:

| Endpoint | Body (JSON) | Answer |
| --- | --- | --- |
| `POST https://<deployment>.api.straatbeeld.online/v1/waste-calendar` | `postal_code` (`1234AB`), `house_number` (a string), `house_letter` (`null`, or one value for a unit, see below) | `200 { address, collections: { "2026": { "December": [{ date: { formatted: "2026-12-21", … }, data: [{ name: "rest", display_name, icon }] }] } }, first }`: the days from today for what was asked |
| | | `422 {"message":"Geen afval data gevonden, controleer uw postcode en huisnummer."}`: no calendar for the postcode |

The calendar page itself (an Angular app) posts to `https://api.straatbeeld.online/`, and its browser's `Origin` header picks the deployment. Without an `Origin` that host answers 404. The SDK uses the deployment's own host instead, which answers without one. It never sends an `Origin` and never imitates a browser.

**What the live API does** (observed in Drimmelen, December 2026):

- **Mostly one calendar per postcode, not always.** Any house number under a postcode it knows gets a calendar, including a number that does not exist (20 of 20 made-up numbers got the same days as a real one, 14 December). Other numbers in the same postcode got identical days (39 of 39), and units with their letter or addition got their bare number's days (12 of 12 on 14 December, 28 of 30 on 24 December). But on 24 December one unit with a letter got other days than its bare number, twice. In its postcode the bare number and its neighbours got one calendar, and the real letter, a made-up letter and a made-up number got another: a default for what Straatbeeld does not recognise, it seems (inferred). Which is the unit's is unknown.
- **`house_letter` can change the answer** (above). Drimmelen's own calendar page takes at most one letter and posts it in upper case. `address.house_letter` repeats whatever was sent.
- **Unknown postcodes get a 422** with the message above. A few real postcodes get it too (2 of 12 sampled in the units probe; none of 20 random addresses).
- **The calendar runs from today through the end of the active year.** On 14 December 2026 that was 30 December 2026. No `year` or date parameter changes it (seven variants tried). Past days are never listed. Straatbeeld's admin tool keeps calendar "datasets" per year and activates them, so 2027 appears once Drimmelen activates it.
- **Days are grouped by year and month name**, English or Dutch (the 2027 calendar arrived under Dutch names, `"Januari"`, seen on 24 December 2026), each with its date as `YYYY-MM-DD` and the streams collected that day by name (`gft`, `papier`, `pbd`, `rest`). The response also carries the address echoed back, Dutch day and month names, icons and a "first pickup" sentence. The SDK reads none of these.
- No key, cookie or login is needed. No rate limit is published or signalled.

**Addresses.** Because Straatbeeld answers for any number, its answer is no address check. The SDK first asks the national register (PDOK's `AddressRegister`, by postcode only) for the exact unit: the same number, letter and addition, none dropped or added. Then:

- anything the register does not list exactly is "not found", and Straatbeeld is asked nothing;
- a plain address the register lists is asked of Straatbeeld once, by postcode and number (`house_letter` empty). A 422 with the exact message above is "not found", never "no pickups";
- a unit with a letter or addition the register lists is asked twice: as its bare number, and with its letter in `house_letter` (upper case, without the addition, as the page posts it; for a unit with both, a decision without live evidence yet), or its addition when it has no letter (the page cannot express one; it is the only way to ask about the unit). The same days from both: the unit gets them. Other days, or a calendar from one and a 422 from the other: Kliko cannot tell which is right and shows neither, as unavailable (`unitUnclear`: "ask the municipality which days apply"), never "not found", never "no pickups" and never one of the two. Both 422: "not found". If either request fails, it is an outage like any other. The unit keeps its own address id, never its bare number's;
- each answer is kept in memory for 30 seconds (`Upstream.keepAnswers`), keyed by what was asked, letter included, so the calendar that follows the lookup asks nothing more: one request per question for a plain address, two for a unit;
- the street and town come from the register.

**A calendar with no day from today is not published.** Straatbeeld lists no past days, so the core's look-back cannot find a home's last published day. Between the end of the activated year and the next year's activation, an empty grid (or one with past days only) would otherwise read as "no pickups" for every home. The calendar answers it as `NotPublished`, which the collector reports as unavailable ("no day from today is published yet"), never "no pickups".

**The SDK fails closed.** Anything else is an upstream error, so an outage, a block page or a changed format is never read as "not found" or "no pickups". That covers another status, another 422, a redirect, a page that is not JSON, a non-empty list where the calendar goes, and a date that is not `YYYY-MM-DD`, not a real day, or disagrees with the year and month it is filed under.

**Safeguards.**

- **One host per deployment.** Each registry entry's `host` must match `https://<name>.api.straatbeeld.online` when the registry loads. No host or URL ever comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The address travels in the POST body, never the URL. The HTTP client's own tracing is off anyway. Errors keep no body, and decode errors name where a response broke without quoting it.
- **Honest user agent.** `kliko-straatbeeld/0.1.0 (+https://github.com/nkootstra/kliko)`, changeable with `STRAATBEELD_USER_AGENT`.
- **Bounded.** A timeout per attempt (`STRAATBEELD_REQUEST_TIMEOUT`, 10 seconds by default), retries for transient failures only, and a 512 KiB cap on the body.

## Terms and permission

Straatbeeld publishes no terms that allow or forbid reuse of the calendar. The owner decided on 14 December 2026 to use the API Straatbeeld's own calendar page and app use, publicly reachable without credentials. Kliko asks one request per question for a plain address and two for a unit (its bare number and the unit itself; the calendar reuses the lookup's answers), then keeps the answer in its encrypted cache, and credits Straatbeeld and the municipality on every answer. See `VERIFICATION.md`.

## Waste types

| Name | Straatbeeld's display name | Kliko |
| --- | --- | --- |
| `rest` | Restafval | `GREY` |
| `gft` | GFT | `GREEN` |
| `pbd` | Plastic afval (plastic, blik en drinkpakken: "PMD" on drimmelen.nl) | `PACKAGES` |
| `papier` | Papier | `PAPER` |

Any other name is `Unknown` under its own name ("check with your collector"), never a bin to put out. The live test fails on one it has not seen.

## Put-out rules

Drimmelen: "Zorg ervoor dat uw afval voor 7.00 uur aan de straat staat met de handvatten naar de straat gekeerd." ([drimmelen.nl/afval/afvalkalender](https://drimmelen.nl/afval/afvalkalender)). The rule names a deadline, not a start time, so every stream may go out the evening before (`EveningBefore`, no `earliest`), quoted as is.
