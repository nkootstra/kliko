# @kliko/rd4

An Effect-native SDK for [Rd4](https://www.rd4.nl)'s public waste calendar API, and the `WasteCollector`s on it for `@kliko/core`. Reinigingsdiensten Rd4 is the joint waste service of ten South Limburg municipalities. The same platform carries the calendar of the MilieuApp Geul en Maas, for Maastricht, Meerssen and Valkenburg aan de Geul.

```ts
import { Rd4 } from "@kliko/rd4"

const program = Effect.gen(function*() {
  const rd4 = yield* Rd4
  const address = yield* rd4.findAddresses(query) // query from Address.toQuery
  return yield* rd4.calendar({ addressId: address.id, from, to }) // Rd4's entries: a day and a code
}).pipe(Effect.provide(Rd4.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality one of the three collectors serves.

## Collectors

| Collector (id) | Municipalities | Calendar residents use |
| --- | --- | --- |
| Rd4 (`rd4`) | Beekdaelen, Brunssum, Eijsden-Margraten, Gulpen-Wittem, Heerlen, Kerkrade, Landgraaf, Simpelveld, Vaals, Voerendaal | [rd4.nl/afvalkalender](https://www.rd4.nl/afvalkalender), the Rd4-app |
| Gemeente Maastricht (`maastricht`) | Maastricht | [mijnafval.maastricht.nl](https://mijnafval.maastricht.nl/kalender), the MilieuApp |
| Geul en Maas (`geulenmaas`) | Meerssen, Valkenburg aan de Geul | [app.geulenmaas.nl](https://app.geulenmaas.nl/kalender), the MilieuApp Geul en Maas |

Rd4's API answers for all thirteen alike and names no municipality. The split into three follows two things: the name residents know, and Maastricht's put-out times, which differ from the others' (see "Put-out rules").

## Transport

Rd4's own calendar page (`mijn.rd4.nl/kalender`, a Nuxt app) and the Geul en Maas one (`mijnafval.maastricht.nl/kalender`, the same app) read a JSON API at `https://data.rd4.nl/api/v1`. The calendar needs no key, cookie or login. The site sends an `Authorization` header only for a signed-in resident, and the SDK never sends one. reCAPTCHA appears only on the site's forms and login, never on the calendar. The SDK uses one endpoint:

| Endpoint | Parameters | Answer |
| --- | --- | --- |
| `GET /waste-calendar` | `postal_code` (`1234 AB`), `house_number`, `house_number_extension` (letter and addition together, only when there is one), `year` | `200 { success: true, data: { items: [[{ date, month, type }]], info_text } }`: one calendar year |
| | | `422 { success: false, code: 0, message: "We kunnen geen adres vinden voor de ingevulde gegevens." }`: no such address |
| | | `422 { success: false, code: 0, message: "Er is geen kalender gevonden voor dit jaartal." }`: the year is not published |
| | | `422 { …, message: "Ongeldige validatie.", data: { errors } }`: a malformed parameter |

All three refusals share status 422 and `code: 0`; only the message tells them apart. The SDK knows the first two by their wording. Anything else, including a validation failure or a new message, is an upstream error. So an outage or a changed API is never read as "not found" or "not published".

The site also calls `/waste-calendar/types` (the codes an address has). The SDK doesn't need it. Nothing else is used: no account, waste card ("milieupas"), disposal history, Diftar charges, appointment booking or container registration. Rd4's app says the calendar needs only a postcode and house number, and the pass number unlocks the rest; Kliko never asks for one.

**What was evaluated.**

- **The historical JSON endpoint** `app.rd4.nl/nsi/api/v1/wastecalendars` and the HTML page `rd4info.nl/NSI/Burger/Aspx/afvalkalender_public_text.aspx`: earlier integrations used them. Rd4's site no longer calls either, so neither is used.
- **Exports:** the calendar site offers no iCalendar feed, PDF or download in its code.
- **The current API:** the one Rd4's own site calls today, and the one the [mampfes Home Assistant integration](https://github.com/mampfes/hacs_waste_collection_schedule) (MIT, last changed July 2026) reads. No code was copied; the contract here was observed directly in December 2026.

**Terms and permission.**

- **No restrictions published:** Rd4 publishes no terms of use, API terms or licence. Its proclaimer covers responsibility for content and links only, and its privacy statement says nothing about calendar data. Rd4 is a public body (a gemeenschappelijke regeling), which by itself grants no reuse right.
- **`robots.txt`:** `data.rd4.nl/robots.txt` disallows every path to every agent. Rd4's main site (`rd4.nl`) disallows only its admin pages.
- **The owner's decision (13 December 2026):** treat that file as a rule for crawlers, not an access control, and use the API as Rd4's own site does. Kliko never crawls. It asks only about the address a person asked about, behind its encrypted cache, with its own user agent, under Rd4's limit of 60 requests a minute.
- **Credit:** every answer carries a source line naming Rd4 (or the MilieuApp), saying Kliko reads it and is not affiliated. No licence is claimed.
- **If Rd4 objects:** remove the collectors, or pause them at once with `KLIKO_DISABLED_PROVIDERS=rd4`.
- **Evaluated again (14 December 2026): stays on.** Unlike DeAfvalApp, Rd4 publishes no terms forbidding reuse; the only signal is a `robots.txt` aimed at crawlers, and Kliko does not crawl. The owner's decision above stands; the switch is there if that changes.

**Safeguards.**

- **One host.** Every request goes to `https://data.rd4.nl/api/v1` (`Config.HOST`, `Config.BASE_PATH`). No host or URL ever comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The query string is the address, so the HTTP client's own tracing is off for these requests. Errors keep no body, and decode errors name where a response broke without quoting it.
- **Timeouts and retries.** 10 s per attempt. Network errors, timeouts, 408, 429 and 5xx get up to 3 retries with jittered backoff from 250 ms; a timeout is retried once at most (`Upstream.budgeted`). `Retry-After` is honoured up to 3 s and never waited out longer. A 403, a 4xx or an unknown 422 is never retried.
- **Fails closed.** An outage, an unexpected status or an unreadable response is `CollectorUnavailable`, never "not found" and never "no pickups".

## Addresses

Rd4 has no separate address lookup: the calendar endpoint is the check. It takes the house letter and addition together in one `house_number_extension` (`A`, `2`, `A2`; any case, no dash). The SDK sends exactly what the person typed and never drops a letter or addition to find a calendar. Rd4 refuses a number, letter or addition it does not know, so a found address is real.

The answer names no address: no street, town or municipality. So the address Kliko returns has a blank street and town (`Address.format` writes `12A, 0000ZZ`), never one made up. The municipality is the one PDOK gave the `Calendar`. Leaving out a real letter usually gets "not found"; Rd4 answers only when the bare number is a separate address. Rd4 can't list the units of a building, so a person who leaves out the letter gets "not found" rather than a list to choose from.

To look an address up, the SDK asks for the current year's calendar. Rd4 publishes each year before it starts, so "no calendar for this year" for the current year is treated as an unreadable answer, never as "not found". The calendar that follows asks for that year too, so the answer is kept for 30 seconds in the Worker's memory (`operations/years.ts`, never in a store, never logged; a failure is never kept) and read instead of asking Rd4 again: a cold lookup and a year of days cost two requests, not three.

The address id Kliko keeps is `postcode:number:extension` (`0000ZZ:1:A2`). It is an address: never log it.

## Calendar

- **A year at a time.** The SDK asks for every year a range touches and keeps each day and code once.
- **Publication.** Rd4 publishes a whole year at once. In December 2026 every sampled address had all of 2027, and 2028 was refused as "not published". A year not yet published reads as no days, and the SDK reports exactly the days Rd4 lists, never extending a pattern. `calendar_known_until` in the core is the last listed pickup.
- **No fixed rhythm.** GFT goes from every two weeks to every four in December, January and February (Rd4's winter rule, for 40, 140 and 240 litre containers; 20 litre buckets keep their rhythm). The dates show it, and Kliko takes them as they are.
- **Empty is a real answer.** A 200 with no entries is an address without pickups at the door (shared or underground containers). An address Rd4 no longer knows gets "no such address", which the SDK reports as unavailable, never as "no pickups".
- **Days.** `date` is a plain `YYYY-MM-DD`; anything else fails to decode.

## Waste types

`schemas/PickupType.ts` maps each code seen in the live calendars (December 2026, all thirteen municipalities):

| Code | What it is (the collector's own description) | Kliko |
| --- | --- | --- |
| `residual_waste` | Restafval: minicontainer, or a blue bag where there is no room for one | `GREY` |
| `gft` | GFT: minicontainer, or a 20 litre bucket | `GREEN` |
| `paper` | Oud papier en karton: minicontainer, or boxes and bundles | `PAPER` |
| `pmd` | PMD-zak: a bag at the front door | `PACKAGES` |
| `christmas_trees` | Kerstboominzameling huis-aan-huis | `TREE` |
| `textile` | Textile in a grey bag, at the door four times a year (Maastricht, Valkenburg) | `TEXTILE` |
| `best_bag` | The BEST-tas: books, small appliances, toys, textiles and small second-hand goods, collected at the door | Kerbside, shown as "BEST-tas" (never `TEXTILE`) |
| `pruning_waste` | Snoeiafval: collected on these days only for residents who booked at least two working days before ("alléén op afspraak") | Left out: never a collection to put out |

Any other code is shown under the code itself as "check with your collector", never as a bin to put out. The nightly live check fails on a new one.

## Put-out rules

A collector's rule is attached to a code only where that code means one way of putting waste out. Otherwise the waste goes out the evening before, and every rule Rd4 and the municipalities publish allows that.

| Collector | Code | From | The collector's text, quoted |
| --- | --- | --- | --- |
| Rd4 | `best_bag` | evening before | "Zet de BEST-tas uiterlijk om 08.00 uur buiten, in de buurt van je voordeur. De avond ervoor aanbieden mag ook." |
| Rd4 | `pmd` | evening before | "Zet de PMD-zak uiterlijk om 8.00 uur duidelijk zichtbaar aan de openbare weg, …" |
| Rd4 | `christmas_trees` | evening before | "Leg de kerstboom op de inzameldag uiterlijk om 7.00 uur zichtbaar aan de openbare weg. …" |
| Gemeente Maastricht | `residual_waste`, `gft` | same day | Both rules: city centre on the day between 17.00 and 19.00, other neighbourhoods from 19.00 the evening before |
| Gemeente Maastricht | `pmd`, `paper`, `textile` | evening before | "De avond vóór de ophaaldag vanaf 19.00 uur tot 06.00 uur op de ophaaldag." |

Rd4's `residual_waste`, `gft` and `paper` get no quoted rule. A container, a bucket, a blue bag or bundles each have their own deadline (07.00 or 08.00, and 17.00 or 18.00 for an evening paper round), and the code doesn't say which applies. Geul en Maas publishes no times for Meerssen and Valkenburg.

Maastricht's city centre puts residual waste and GFT out on the day itself, while the rest of the city may put them out the evening before. Rd4's API doesn't say which neighbourhood an address is in. So these two are `SameDay`, never "tonight", with both rules quoted (the owner's decision, 13 December 2026). A resident outside the centre is told "tomorrow", with the text saying they may put it out from 19.00 the evening before.

The rules are static, from the pages listed in each registry entry's `sources`. Rd4's app, site and municipal pages announce changes. Check the sources when the live check flags a new code, and once a year when the next calendar is published.

## Testing

`Rd4.layerTest()` runs the real SDK against `Testing.ts`, an in-memory `data.rd4.nl` that answers as the live API does. The live test (`KLIKO_LIVE=1`) samples random PDOK addresses in every served municipality, and in Beekdaelen's three former municipalities. It compares each home's days and streams with Rd4's raw answer, read without the SDK, and paces itself under Rd4's rate limit. See `VERIFICATION.md`.
