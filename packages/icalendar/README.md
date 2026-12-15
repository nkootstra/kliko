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
| `goes` | Goes (0664) | Left out until proven: its 2027 files appeared on 14 December 2026 |
| `edamvolendam` | Edam-Volendam (0385) | Left out: its file ignores the year asked for, and 2027 appears only on 1 January |

The site names no municipality, so routing is PDOK's: an address reaches Borsele's site only when PDOK places its postcode in Borsele.

## Terms

The proclaimer at `www.borsele.nl/cookies-en-proclaimer` says: "U kunt de informatie voor persoonlijk (niet commercieel) gebruik overnemen. Wij vragen u het materiaal niet te veranderen en bij verspreiding de bron te vermelden. Voor commercieel gebruik van materiaal van deze website vragen wij u contact met ons op te nemen."

**The owner decided on 14 December 2026 to proceed, classified as PERMITTED_WITH_CONDITIONS.** The conditions:

- Kliko is non-commercial.
- Every answer credits the Gemeente Borsele (the collector's `attribution`).
- Days and names are shown as Borsele publishes them.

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

## Addresses

`findAddresses` handles an address in four steps:

1. An address with an addition is "not found" at once, without any request (the owner's decision).
2. PDOK's address register, asked by postcode only, must list exactly the unit asked for: the same number and letter, neither dropped nor added. The register also gives the street and town, which the site does not name.
3. Borsele's result page must know the unit.
4. A redirect from the page means "not found". Any other non-200 answer, or a 200 page that links no calendar file for the address, means the collector is unavailable, never "not found".

An address id is `postcode:number:letter`. It holds the address, so it is never logged.

## Calendar

`schedules` works per year:

- It reads the result page, then the calendar file for each year the range touches **and the page links**.
- An unlinked year is not published. Its days are absent, never "no pickups", and its file is never asked for.
- Every event in a file must fall in the year asked for. A file holding another year's days is an error, never a calendar.
- Cancelled events are dropped, and a day listed twice under one name counts once.
- A page that no longer knows an address it once did is an error.

## Waste types

Each entry has a table keyed on the event's name, matched in lowercase. Borsele's table:

| Name | Type | Borsele's own description (the result page) |
| --- | --- | --- |
| Groene container | GREEN | "Groene Container: GFT-afval" |
| Grijze container | GREY | "Grijze container: Restafval" |
| Papierinzameling | PAPER | "Papierinzameling", collected in a grey container with a blue lid or a blue one |

Any other name is `Unknown` under its own text. Kliko shows it as "check with your collector", never as a bin to put out.

## Put-out rules

Borsele (`borsele.nl/huisvuilcontainers-algemeen`, 14 December 2026): "Zet uw container altijd uiterlijk om 07.30 uur buiten!"

Kliko records this as `SameDay` for all three containers, so it never says "tonight". The text states no earliest time, so none is recorded.

## Testing

- `test/ics.test.ts`: the reader. It covers what it reads and refuses, that it never quotes the file, and round-trip laws.
- `test/http.test.ts`: the wire. It covers the fixed host and paths, no redirects followed, no tracing, the page's redirect as the only "unknown", files read strictly, retries, the timeout, the size cap and privacy.
- `test/client.test.ts`: what a person sees, over the in-memory site and register (`Testing.ts`).
- `test/registry.test.ts` and `test/properties.test.ts`: the registry rules and laws.
- `test/live.test.ts`: runs only with `KLIKO_LIVE=1`. It samples random Borsele addresses from PDOK and compares Kliko's days with Borsele's printable calendar (the per-year PDF), read by its own code. See `VERIFICATION.md`.
