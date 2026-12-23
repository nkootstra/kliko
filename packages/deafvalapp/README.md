# @kliko/deafvalapp

An Effect-native SDK for [DeAfvalApp](https://www.deafvalapp.nl)'s calendar data service, and the `WasteCollector`s on it for `@kliko/core`. DeAfvalApp is a waste calendar app and site that Certus.biz runs for Dutch municipalities: today Helmond, Land van Cuijk with Boekel, and Maashorst.

```ts
import { DeAfvalApp } from "@kliko/deafvalapp"
import { Pdok } from "@kliko/pdok"

const program = Effect.gen(function*() {
  const app = yield* DeAfvalApp
  const address = yield* app.findAddresses(query) // query from Address.toQuery; checked against the national register
  return yield* app.calendar({ addressId: address.id, from, to }) // DeAfvalApp's entries: a day and a code
}).pipe(
  Effect.provide(DeAfvalApp.layer.pipe(Layer.provide(Pdok.layerRegister()))),
  Effect.provide(FetchHttpClient.layer)
)
```

In Kliko the Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality one of the collectors serves.

## Collectors

| Collector (id) | Municipalities | Calendar residents use |
| --- | --- | --- |
| Blink (`helmond`) | Helmond | DeAfvalApp, which [helmond.nl](https://www.helmond.nl/afvalapp) points to |
| Gemeente Land van Cuijk (`landvancuijk`) | Land van Cuijk | DeAfvalApp, which [gemeentelandvancuijk.nl](https://www.gemeentelandvancuijk.nl/deafvalapp) points to |
| Gemeente Boekel (`boekel`) | Boekel | DeAfvalApp, listed with Land van Cuijk |
| Gemeente Maashorst (`maashorst`) | Maashorst | [DeAfvalApp](https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/) |

DeAfvalApp is the software; the collectors are as residents know them. Blink collects in Helmond for the municipality, and Land van Cuijk's and Boekel's waste services work together (one phone number, shared recycling centres), so DeAfvalApp lists the two as one. Boekel has its own entry because it publishes no put-out times of its own. Each entry has its own code table, because the codes are each deployment's own.

## Terms and permission

DeAfvalApp publishes a disclaimer (`/calendar/kalender_disclaimer.jsp`) that forbids taking over, publishing or copying information stored on the site without AfvalApp's written permission (quoted in full in `VERIFICATION.md`). Kliko has no such permission. **Proceeding is the owner's decision (13 December 2026), recorded as `PERMISSION_REQUIRED`.** If Certus objects, the collectors come out.

What Kliko does to keep the use narrow:

- **One address at a time.** Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent. It never crawls, lists or stores calendars in bulk.
- **Credit.** Every answer carries a source line naming DeAfvalApp, Certus.biz and the collector, saying Kliko reads it and is not affiliated. No licence is claimed.
- **Nothing private.** No account, waste card, disposal history, diftar charges, container application, appointment, payment or push registration.
- **No robots rule or access control is bypassed.** There is no `robots.txt` on `www.deafvalapp.nl`, `dataservice.deafvalapp.nl` or `deafvalapp.nl`. The data service needs no key, cookie or login.

## Transport

DeAfvalApp's apps read a data service at `https://dataservice.deafvalapp.nl/dataservice/DataServiceServlet`. The SDK uses one call:

| Request | Answer |
| --- | --- |
| `GET ?service=OPHAALSCHEMA&land=NL&postcode=1234AB&straatId=0&huisnr=N&huisnrtoev=EXT` (`huisnrtoev`: letter and addition together, empty when there is none) | `200`, plain text, no content type: one line per stream (in Helmond, per stream and year), `CODE;dd-mm-yyyy;dd-mm-yyyy;…;` |
| the same, for an address the service does not know | `200` with an empty body |

`schemas/Wire.ts` reads the text strictly. A line that is not a code and its days, or a day that is not a real date, fails the whole answer. So a changed format is an upstream error, never fewer days. Any status other than 200 is an upstream error too, including a redirect, which is never followed.

**What was evaluated.**

- **The website's calendar file:** `www.deafvalapp.nl/calendar/afvalkalender.ics`, after opening a session (`kalender_sessie.jsp`, which sets the address in plaintext cookies). It lists days only from today, needs a session per address, and the session accepts nearly any house number for a supported postcode (once in four runs it refused an address the register lists; none of 76 more). It is the live test's oracle, not the SDK's source.
- **The street list** (`kalender_straten.jsp`): only for Belgian addresses, which DeAfvalApp no longer serves.
- **No address check anywhere.** Neither the data service nor the site can tell a real house number from a made-up one (see "Addresses").

**Safeguards.**

- **One host.** Every request goes to `https://dataservice.deafvalapp.nl` (`Config.HOST`, `Config.SERVLET_PATH`). No host or URL ever comes from a caller or a response.
- **No address in traces or logs.** The query string is the address, so the HTTP client's own tracing is off for these requests. Errors keep no body, and decode errors name the line number where a response broke, never its text.
- **Timeouts and retries.** 10 s per attempt. Network errors, timeouts, 408, 429 and 5xx get up to 3 retries with jittered backoff from 250 ms; a timeout is retried once at most (`Upstream.budgeted`). `Retry-After` is honoured up to 3 s and never waited out longer. A 4xx or an unreadable answer is never retried.
- **Fails closed.** An outage, an unexpected status or an unreadable response is `CollectorUnavailable`, never "not found" and never "no pickups".

## Addresses

DeAfvalApp can't tell a real address from a mistyped one:

- The data service answers an unknown house number with an empty body, the same as a real home without kerbside pickups.
- In the survey, a made-up addition on a real number got the main number's calendar for 4 of 11 addresses.

So the SDK doesn't ask DeAfvalApp whether an address exists. It asks the national address register (the BAG, through `@kliko/core`'s `AddressRegister`; in Kliko, PDOK) for every address under the postcode, sending the postcode alone, never the house number. It accepts exactly the unit asked for: the same number, letter and addition, none dropped or added. An address the register does not list is "not found". This was the owner's decision (13 December 2026).

DeAfvalApp joins the letter and addition in `huisnrtoev`. If two units at the same postcode and number give the same value, Kliko returns “not found” for both before contacting DeAfvalApp. The offline test uses a letter `A` with addition `2` and an addition `A2`. Both would request the same calendar.

**Units DeAfvalApp doesn't know.** Many units with a letter or addition have no calendar in DeAfvalApp under any spelling. In December 2026, 17 of 46 sampled units had no days while their bare number had days, and DeAfvalApp's own website showed nothing for them either. A spaced spelling (`" A"`, `"A 1"`) is no way round it: the service answers any spaced string, even a made-up one, with the same unrelated calendar. Kliko can't tell a unit without pickups from one DeAfvalApp doesn't know. So for a listed unit with a letter or addition, the lookup asks DeAfvalApp once (twice if the unit is empty), and a unit with no days from today on, while its bare number has some, is "not found". Past days don't count: an answer keeps the whole current year, so a unit that once had a calendar would otherwise pass. Kliko never answers it with "no pickups" or the bare number's days, and the person can ask for the bare number themselves (the owner's decision, 13 December 2026). A unit with any day ahead is found, even when that is only the Christmas tree round (in Helmond, many units list only `KERSTBOOM`, sometimes with `PMD`, and no bins of their own). An address without a letter or addition is never checked with DeAfvalApp. The calendar that follows a unit's lookup reads the lookup's answer for that unit, kept for 30 seconds in the Worker's memory (`operations/answers.ts`, never in a store, never logged; a failure is never kept), instead of asking DeAfvalApp again: a cold question about a unit costs one request (two when the unit has no days ahead), not two (three).

The register also gives the street and town, so the address Kliko returns is complete. The address id is `postcode:number:letter:addition` (`0000ZZ:4:A:2`). It is an address: never log it.

## Calendar

- **One request per address.** The service answers with the current calendar year, past days included, and the next year once the municipality has published it.
- **Publication.** By 22 December 2026 all four municipalities had published 2027. In Maashorst the export calls `SNOEIAFVAL` “Emmer” (kitchen caddy). Repair Café and compost events have no pickup at home.
- **No fixed rhythm.** Helmond collects residual waste every four weeks instead of two in its 2027 pilot (Dierdonk and part of Mierlo-Hout). The dates show it, and Kliko takes them as they are.
- **The end of a year.** An answer runs a little into the next year, unevenly. In December 2026, Helmond listed every stream through January 2028, while Land van Cuijk and Boekel listed only GFT+E and PMD in the first week of 2028. The SDK shows days only through 31 December of the last year with December days, so `calendar_known_until` never claims days for streams with none listed yet.
- **Empty is a real answer for a listed address.** The register says the address exists, and a unit's emptiness was checked at lookup (see "Addresses"), so an empty answer is a home without pickups at the door (shared or underground containers). In January (Amsterdam) the SDK's collectors declare `emptyInJanuary`, so the Calendar answers such an address "Kliko does not know, check with your collector" (`empty_in_january`) instead, since this year may not be published yet (the owner's decision of 23 December 2026).

## Waste types

`schemas/PickupType.ts` maps codes per registry entry (`codes`), each from the stream's name in DeAfvalApp's calendar file (December 2026):

| Collector | Code | Name in DeAfvalApp | Kliko |
| --- | --- | --- | --- |
| Blink (Helmond) | `REST` | Rest | `GREY` |
| | `GFT` | GFT | `GREEN` |
| | `PMD` | PMD: Plastic en Metalen verpakkingen (blik) en Drankenkartons | `PACKAGES` |
| | `PAPIER` | Papier | `PAPER` |
| | `KERSTBOOM` | Kerstboom | `TREE` |
| Land van Cuijk, Boekel | `ZAK_BLAUW` | Restafval | `GREY` |
| | `GFT` | GFT+E: Groente- fruit- en tuinafval en Etensresten | `GREEN` |
| | `PBP` | PMD: Plastic verpakkingen, metalen en drinkpakken | `PACKAGES` |
| | `PAPIER` | Papier/Karton | `PAPER` |
| | `KERSTBOOM` | Kerstboom | `TREE` |

Any other code is shown under the code itself as "check with your collector", never as a bin to put out. The nightly live check fails on a new one.

## Put-out rules

| Collector | Codes | From | The collector's text, quoted |
| --- | --- | --- | --- |
| Blink (Helmond) | `PMD` | evening before | "Zet de PMD-zak op de inzameldag vóór 7.30 uur aan straat. U mag de zak ook de avond ervoor vanaf 22.00 uur buiten zetten." |
| Gemeente Land van Cuijk | `ZAK_BLAUW`, `GFT`, `PBP`, `PAPIER` | evening before | "Op de dag van inzameling vóór 7.00 uur, of op de avond voor de inzameldag op zijn vroegst ná 22.00 uur." |

Helmond publishes no put-out time for its containers, and Boekel publishes none at all. Without a rule, waste goes out the evening before. The rules are static, from the pages listed in each registry entry's `sources`. Check them when the live check flags a new code, and once a year when the next calendar is published.

## Testing

`DeAfvalApp.layerTest()` runs the real SDK against `Testing.ts`, an in-memory data service and address register that answer as the live ones do.

The live test (`KLIKO_LIVE=1`) samples random PDOK addresses in every served municipality, in Helmond's two pilot districts and in the main towns of Land van Cuijk's five former municipalities. For each home it compares Kliko's days and streams with the website's calendar file, read with a session of its own, its own parser and its own table of names. See `VERIFICATION.md`.
