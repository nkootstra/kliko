# @kliko/montferland

An Effect-native SDK for the Gemeente Montferland's digital afvalwijzer (`montferland.afvalwijzer.net`, built by GSD ICT-Services), and the `WasteCollector` on it for `@kliko/core`. Reinigingsdienst De Liemers collects Montferland's waste; the municipality links the afvalwijzer from its own site (`montferland.info/afvalwijzer`, which redirects to an `http://` host; the SDK uses only the `https` host and follows no redirect). It is public: an address is all it asks for, no login or key.

**Montferland is left out for now.** For most homes the afvalwijzer lists 2027's paper (`Papier`) only on two Saturdays in January and February, while 2026 has paper every month; rest, GFT and PMD run through December 2027. The municipality's own notice ([montferland.info/afval](https://www.montferland.info/afval)) says the year's paper overview is not complete for every address and expects it complete in the last week of January 2027. Missing paper days are a publication gap, never "no paper pickups": Kliko does not answer for Montferland until they are published, and checks again from 1 February 2027. Kliko serves a municipality once next year is published in full. The nightly live check asks Montferland as if it were served, compares every home with the afvalwijzer's month views, and fails with "due" once no sampled home's paper stops by February.

```ts
import { Montferland } from "@kliko/montferland"

const program = Effect.gen(function*() {
  const api = yield* Montferland
  const address = yield* api.findAddresses(query) // query from Address.toQuery
  return yield* api.calendar({ addressId: address.id, from, to }) // each day and the name the afvalwijzer prints
}).pipe(Effect.provide(Montferland.layer), Effect.provide(FetchHttpClient.layer))
```

The Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality the entry serves. For now that is none.

## Permission

Kliko uses the afvalwijzer with written permission from Montferland/De Liemers, which the owner states also covers the website (17 December 2026; not reproduced here, see `VERIFICATION.md`). Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent.

## Transport

The afvalwijzer is an ASP.NET WebForms site. The SDK does what a resident's browser does, in one session per lookup:

1. `GET /aanmelden.aspx`: `302` to `/aanmelden.aspx` with the session cookie (`ASP.NET_SessionId`); then `GET /aanmelden.aspx` again: the address form, with its hidden fields (`__VIEWSTATE`, `__VIEWSTATEGENERATOR`, `__EVENTVALIDATION`), read fresh each time.
2. `POST /aanmelden.aspx` with those fields, the postcode, the number, the letter and addition together in the form's one addition field, and the button (`Verder`). A known address: `302` to `/introductie.aspx`. An unknown one: `200`, the form again with "Postcode of huisnummer incorrect !".
3. `GET /kalender.aspx`: the calendar page. Its "Uw adres:" block names the address the session holds, and its year tabs (postbacks such as `ctl00$content$bt2023`, labelled `2026`) list the published years.
4. Per year asked for: the tab's postback (`POST /kalender.aspx`, `302` to `/kalender.aspx`), then `GET /rpt_afvalkalender.aspx`: that year's printable calendar, a one-page PDF of about 425 KB.

The SDK never follows a redirect: it compares each `Location` with the one path it expects there, and anything else is an error. Every request goes to the fixed host through `Upstream.guard` (no client spans), under the session's own cookie jar (a `Ref` per session, never shared, stored or logged), with a timeout per attempt and the shared retry policy. Pages are read with a 512 KiB cap, the PDF with 2 MiB. A window over two years takes about nine requests.

**What the live site does** (observed in Montferland, December 2026):

- **Years.** 2025, 2026 and 2027 are published, each as a tab, a month view per month, and a PDF. The PDF and the month views listed the same days (every month from December 2026 through May 2027, 2 homes compared by hand; the live test compares every sampled home).
- **Units.** The site keeps its own address list, not every unit in the BAG. It accepts the suffix typed after the number with or without a space, in either case; with a dash it refuses. It names a unit as `Teststraat 12 A 3` on the calendar page and `Teststraat 12A 3` in the PDF. Counts are in `VERIFICATION.md`.
- **Neighbours.** It knows many Zevenaar addresses, with no day in any year; Doetinchem and Oude IJsselstreek addresses it refuses.
- **The PDF's footnote** says the printed calendar does not show changes for weather or holidays; the month views showed the same days as the PDF in every compared month.
- No rate limit is published or signalled. `robots.txt` answers 404.

**Addresses.** The calendar page must name exactly the unit asked for: the same number, the same letter and addition (spaces and case aside), the same postcode. Anything else is "not found", never another unit's calendar. A refusal is "not found" too. The street and town come from the page. Each PDF must name the same address and be for the year asked for.

**The PDF reader** (`src/schemas/Pdf.ts`) is strict: one page, each stream ending where its `/Length` says, one uncompressed content stream, one compressed glyph map (`bfchar` only), and only the drawing operators the afvalwijzer uses. It finds the title (`Afvalwijzer 2027`), the two address lines, the twelve month headings and, per month, rows of a day, a name and a weekday; each row's weekday must be its date's. Any other shape is an upstream error, never a guess.

**The SDK fails closed.** A changed form, an unknown redirect, a page with no address, a PDF it cannot read: each is an upstream error, so an outage or a redesign is never read as "not found" or "no pickups". A known address with no day in any year asked for (Zevenaar's addresses) is unavailable ("no day is published for this address yet"), never "no pickups". Days are never shown past the last day the PDF lists.

## Waste types

| Name | Kliko |
| --- | --- |
| `Restafval` | `GREY` |
| `GFT afval` | `GREEN` |
| `Papier` | `PAPER` |
| `PMD` | `PACKAGES` |

Any other name is `Unknown` ("check with your collector"), never a bin to put out. The live test fails on one it has not seen.

## Put-out rules

None. Kliko quotes a rule only when the municipality states one for every address, and none was found: the regulation published as gmb-2025-505089 is the afvalstoffenheffing (the waste tax), not a put-out rule.

## Zevenaar

Zevenaar shares the collector, Reinigingsdienst De Liemers, but the afvalwijzer lists no day for its addresses (2026 and 2027). It is not in the registry, where its residents would be told the Gemeente Montferland collects there. The nightly check fails with "due" if the afvalwijzer starts listing days there. Kliko serves Zevenaar through MijnAfvalwijzer, where its calendar is (since 18 December 2026).
