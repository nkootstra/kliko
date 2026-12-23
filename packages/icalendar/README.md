# @kliko/icalendar

An Effect-native SDK for waste calendars that a municipality publishes itself, as one iCalendar file (`.ics`) per address and year. It also provides the `WasteCollector`s on it for `@kliko/core`, and `Ics`, the strict iCalendar reader any provider can use to read `.ics` files.

```ts
import { ICalendar, collectors } from "@kliko/icalendar"
import { Pdok } from "@kliko/pdok"

const Live = Calendar.layer(collectors).pipe(
  Layer.provide(ICalendar.layer.pipe(Layer.provide(Pdok.layerRegister()))),
  Layer.provide(FetchHttpClient.layer)
)
```

`Ics.parse(text)` returns every event in a file: its day, name, uid and whether it is cancelled. It reads date and date-time starts, folded lines and escaped text. It fails on anything that could change which days the file means, such as a recurrence rule or a time zone other than Amsterdam's. See the comment in `src/Ics.ts`.

## Collectors

The registry (`src/Registry.ts`) has one declarative entry per municipality. Each entry gives the calendar site and its URL paths, a table mapping waste names to types, the municipality's own put-out rules, and the credit shown with every answer.

| Entry | Municipality | Status |
| --- | --- | --- |
| `borsele` | Borsele (0654) | Served, from `afvalkalender.borsele.nl` |
| `goes` | Goes (0664) | Served, from `afvalkalender.goes.nl` |
| `edamvolendam` | Edam-Volendam (0385) | Left out: its file ignores the year asked for, and 2027 appears only on 1 January |

The sites name no municipality, so routing is PDOK's: an address reaches Borsele's site only when PDOK places its postcode in Borsele, and Goes's likewise.

## Terms

Borsele's and Goes's proclaimers (`www.borsele.nl/cookies-en-proclaimer`, `www.goes.nl/cookies-en-proclaimer`) say the same: "U kunt de informatie voor persoonlijk (niet commercieel) gebruik overnemen. Wij vragen u het materiaal niet te veranderen en bij verspreiding de bron te vermelden. Voor commercieel gebruik van materiaal van deze website vragen wij u contact met ons op te nemen."

**The owner decided on 14 December 2026 to proceed with both, classified as PERMITTED_WITH_CONDITIONS.** The conditions:

- Kliko is non-commercial.
- Every answer credits the municipality, the Gemeente Borsele or the Gemeente Goes (the collector's `attribution`).
- Days and names are shown as the municipality publishes them.

Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent. See `VERIFICATION.md`.

## What the live site does

Observed in December 2026, with random addresses and counts only:

- **The result page decides whether an address exists.**
  - `GET /afval/afvalkalender/{postcode}/{number}{letter}` (for example `/0000ZZ/12A`) answers 200 for an address the site knows. Under "Downloads", the page links a PDF and a calendar file for each published year: `/afval/afvalkalender/{year}/{postcode}-{number}{letter}.ics`.
  - For an address it does not know, the page answers 302 back to itself with `?module=GemeenteGarbage&command=Default`. This includes a letter the address does not have.
- **The calendar file never says no.**
  - It answers 200 with an empty `VCALENDAR` for an unknown address, a made-up letter and an unpublished year alike.
  - So the SDK asks for a file only for a year the page links, and an empty file for such a year is an error (`UpstreamDecodeError`, answered as "unavailable"), never "no pickups": it is the same file the site sends for an address it does not know, so it cannot be told from a fault on the site's side. No sampled Borsele home had one (see `VERIFICATION.md`).
- **The file's format:** CRLF lines, `PRODID:-//CARE Internet Services//Sitebox CMS`, and one `VEVENT` per collection:
  - `DTSTART;VALUE=DATE:20270111`;
  - `SUMMARY` set to the bin ("Groene container", "Grijze container", "Papierinzameling");
  - `DESCRIPTION` set to the year;
  - a `UID`.

  There is no recurrence, time zone or folding.
- **Additions:** the form takes a number and a letter only. All four additions tried (PDOK lists 14 in Borsele) were refused.
- **Access:** no key, cookie or login. `robots.txt` contains only a sitemap line. No rate limit is published; the live test keeps to about one request a second.

### Goes, where it differs

Observed in December 2026, with random addresses and counts only:

- **Paths:** the result page is `/{postcode}-{house}.html` and a file `/{year}/{postcode}-{house}.ics`, where `{house}` is the number, letter and addition joined, with a hyphen only between two digits: `12A`, `12-3`, `12A3`, and `12B101` for an addition that starts with a letter. The form (`POST /`, one house-number field) redirects to the same path. Goes also answers `12A-3` and `12-B101`, pages its form never shows residents; Kliko reads the form's (19 and 21 December 2026). That spelling can name two units (`12` with addition `A3`, `12A` with `3`): when the register lists both, each is "not found", never the shared page's days (none in Goes on 21 December 2026).
- **Unknown:** an address, letter or addition Goes does not know is redirected to `/?errorGarbageAddress=true`. Of 15 random units with an addition, 9 were known as `12-3` and 6 were not (2 of those had a letter as well). For 8 of the 9 known, Goes did not know the bare number, so dropping the addition would not have worked anyway. Of 4 units with a letter, 3 were known as `12A`.
- **The calendar file:** a year Goes has not published, or an unknown address, is a 302 to the home page, never an empty calendar. Past years are kept (2025: 64 events in a sampled home).
- **Names:** "Grijze container", "Groene container", "Papierinzameling" and "Kerstboom" (one Christmas-tree day in January, on a GFT day). Some flats have "GFT Verzamelcontainer" instead: a shared GFT container, emptied on its own days, which residents never put out. Kliko leaves it unmapped on purpose, so it is shown under its own name as "check with your collector", never as a bin to put out. Moved days ("Datum vervalt, nieuwe datum" on the page) are already moved in the file.
- **Homes without kerbside collection** (flats with a shared container and a waste pass): the page is a 200 with files for each year, the files list no days, and the page has no list of next collections (`class="garbage-dates-list"`). Only when page and file agree like that does Kliko answer "no pickups at the door"; an empty file beside a page that lists collections is an error. A unit with both a letter and an addition is the exception (the owner's decision of 20 December 2026, `noDaysPublished` in the registry): every such unit Goes knows had an empty calendar (9 of 9 found among 30 random ones), so Kliko cannot tell "nothing at the door" from "not published for this unit". It answers one collection it cannot date (`no_days_published`), named "Afvalkalender Goes (afvalkalender.goes.nl): geen ophaaldagen voor dit adres": check with the collector, and share what they said, without your address, on Kliko's issues page (an issue template asks for the municipality, the kind of address and what the collector said, never the address). A unit with a letter and an addition that has days, and every other address, is unchanged.
- `robots.txt` holds only a sitemap line.

## Addresses

`findAddresses` handles an address in four steps:

1. At Borsele, an address with an addition is never asked of the site (the owner's decision); see the last step. Goes takes the addition (`12-3`, `12A3` with a letter, `12B101` for an addition that starts with a letter); a unit whose spelling the register gives another unit too is "not found".
2. PDOK's address register, asked by postcode only, must list exactly the unit asked for: the same number and letter, neither dropped nor added. The register also gives the street and town, which the site does not name.
3. The municipality's result page must know the unit.
4. A redirect from the page means "not found". Any other non-200 answer, or a 200 page that links no calendar file for the address, means the collector is unavailable, never "not found".

At Borsele, "not found" is checked once more (`unlisted`, the owner's decision of 18 December 2026): Borsele's calendar does not know every real address, and takes no additions. When the register lists the exact unit and places it in Borsele, the answer is `NotListed`, with a reason that names afvalkalender.borsele.nl, warns that the bare number's calendar is another address's, and sends the resident to the Gemeente Borsele, never "not found"; an address the register lacks, or places elsewhere, stays "not found", and a register outage is "unavailable". Every Borsele answer carries the note that its calendar does not list every real address. Goes is unchanged: an address it does not know is "not found".

An address id is `postcode:number:letter:addition`. The three-part `postcode:number:letter` the SDK built before it took additions is still read, as the same address with no addition, so answers cached under it keep working. It holds the address, so it is never logged.

## Calendar

`schedules` works per year:

- It reads the result page, then the calendar file for each year the range touches **and the page links**.
- The result page the lookup has just read is the calendar's: it is kept for 30 seconds in the Worker's memory (`operations/pages.ts`, over `Upstream.keepAnswers`: never in a store, never logged, a failure never kept), so a cold question asks for it once, not twice. A lookup always asks the site itself.
- An unlinked year is not published. Its days are absent, never "no pickups", and its file is never asked for.
- Every event in a file must fall in the year asked for. A file holding another year's days is an error, never a calendar. Goes's files may hold one in two cases: that year's own file, linked by the page, lists the same day and stream; or the page says a collection of the file's year moved there (1 January 2027's residual waste to 30 December 2026, struck out as "Datum vervalt, nieuwe datum"). The other year's file is read as well when the page says a collection moved into the range. Once such a day is past, the page no longer lists it and nothing can confirm it: within a week of the file's year it is then left out, never shown and never an error.
- Cancelled events are dropped, and a day listed twice under one name counts once.
- A page that no longer knows an address it once did is an error.

## Waste types

Each entry has a table keyed on the event's name, matched in lowercase. Borsele's table (Goes's is the same, plus "Kerstboom", the Christmas-tree day, as TREE):

| Name | Type | Borsele's own description (the result page) |
| --- | --- | --- |
| Groene container | GREEN | "Groene Container: GFT-afval" |
| Grijze container | GREY | "Grijze container: Restafval" |
| Papierinzameling | PAPER | "Papierinzameling", collected in a grey container with a blue lid or a blue one |

Any other name is `Unknown` under its own text. Kliko shows it as "check with your collector", never as a bin to put out.

## Put-out rules

Borsele (`borsele.nl/huisvuilcontainers-algemeen`, 14 December 2026): "Zet uw container altijd uiterlijk om 07.30 uur buiten!"

Kliko records this as `SameDay` for all three containers, so it never says "tonight". The text states no earliest time, so none is recorded.

Goes (`goes.nl/ophaaldagen-afval-en-ledigingen-digid`, 14 December 2026): "U mag uw container op zijn vroegst de avond voor de dag van lediging aanbieden, vanaf 22.00 uur. De container moet uiterlijk om 07.00 uur 's ochtends op de aanbiedplaats staan."

Kliko records this as `EveningBefore` with the earliest time 22:00, for the grey, green and blue (paper) containers (`goes.nl/rolcontainers`). The Christmas tree has no rule of its own.

## Testing

- `test/ics.test.ts`: the reader. It covers what it reads and refuses, that it never quotes the file, and round-trip laws.
- `test/http.test.ts`: the wire. It covers the fixed host and paths, no redirects followed, no tracing, the page's redirect as the only "unknown", files read strictly, retries, the timeout, the size cap and privacy.
- `test/client.test.ts`: what a person sees, over the in-memory site and register (`Testing.ts`).
- `test/registry.test.ts` and `test/properties.test.ts`: the registry rules and laws.
- `test/live.test.ts`: runs only with `KLIKO_LIVE=1`. It samples random addresses in each served municipality from PDOK and compares Kliko's days with the municipality's printable calendar (the per-year PDF), read by its own code. See `VERIFICATION.md`.
