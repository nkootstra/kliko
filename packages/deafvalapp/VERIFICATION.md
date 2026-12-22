# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (`postcode:number:letter:addition`), session cookie, calendar file or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or from surveys that printed counts only, on 13 December 2026, with the 2027 calendars of Helmond, Land van Cuijk and Boekel already published.

## Permission and terms: PERMISSION_REQUIRED

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. DeAfvalApp's site and apps show it for a postcode and house number, with no login. Helmond's and Land van Cuijk's own pages send residents to DeAfvalApp. |
| Does the calendar need a key, login, cookie or CAPTCHA? | No. The data service (`dataservice.deafvalapp.nl/dataservice/DataServiceServlet`) answers without a key or cookie. The website keeps the chosen address in session cookies; Kliko's SDK never uses the website. |
| Terms of use? | The disclaimer (`www.deafvalapp.nl/calendar/kalender_disclaimer.jsp`), verbatim: "Een bezoeker mag geen auteursrechtelijk beschermde werken of andere in deze website opgeslagen informatie overnemen, openbaar maken of verveelvoudigen zonder voorafgaande schriftelijke toestemming van AfvalApp." It also says: "Het is niet toegestaan om de normale werking van deze site te verstoren", and "DeAfvalApp is een product van Certus". |
| Who runs it? | Certus.biz (support page: "DeAfvalApp en AfvalApp Echt-Susteren zijn ontwikkeld door Certus.biz"). Its privacy statement covers the app's own use only. |
| `robots.txt`? | None: `www.deafvalapp.nl`, `dataservice.deafvalapp.nl` and `deafvalapp.nl` answer 404. |
| Rate limit? | None published or observed. |
| Classification | **PERMISSION_REQUIRED.** The disclaimer forbids taking over, publishing or copying the site's information without written permission from AfvalApp, and Kliko has none. |
| Decision | **The owner's decision (13 December 2026): proceed without written permission.** Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent, and credits DeAfvalApp, Certus.biz and the collector on every answer. It never crawls, lists or republishes calendars in bulk. **If Certus objects, the collectors are removed.** |

Nothing private is ever asked for: no account, waste card, disposal history, diftar charges, container application, appointment, payment or push registration.

## Who the municipalities belong to

- **Helmond (0794): Blink.** Blink collects in Helmond for the municipality; Helmond's pages point residents to DeAfvalApp for the calendar, and its waste coach is at Blink. Ximmio's Blink tenant lists Helmond as excluded (Blink's Ximmio API returns every type on every day for Helmond), so Helmond was served by no collector in Kliko before; the exclusion's reason now points here, and a served entry wins over an exclusion.
- **Land van Cuijk (1982): Gemeente Land van Cuijk**, its own waste service, which sends residents to DeAfvalApp.
- **Boekel (0755): Gemeente Boekel.** Boekel's service runs with Land van Cuijk's: the paper calendar's phone number is Land van Cuijk's, the recycling centres are shared, and Boekel's container page links to Land van Cuijk. DeAfvalApp lists them as one ("Land van Cuijk, Boekel") and uses the same codes.
- **Maashorst (1991): Gemeente Maashorst**, admitted on 22 December 2026 after the publication watch found December 2027 days. See the admission below.
- **No overlap.** None of the four is served by another collector in Kliko; 0794 appears elsewhere only as Ximmio's exclusion. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves that no municipality is claimed twice.

The CBS codes were checked against PDOK.

## Addresses: the national register, the owner's decision

DeAfvalApp cannot tell a real address from a made-up one. Survey counts, December 2026:

| Asked | Result |
| --- | --- |
| The fake postcode `0000ZZ`, a house number no address has, and in-range numbers between real ones | 12 of 12: `200` with an empty body, the same as a real home without kerbside pickups |
| The website's session, for a supported postcode | Accepted any house number and addition in the survey (9 of 9 each), and once in the live runs refused an address the register lists; the calendar file is empty for unknown numbers |
| A made-up addition on a real number | 7 of 11 empty; 4 of 11 the main number's calendar, the file echoing the made-up addition |

So the SDK doesn't take DeAfvalApp's word that an address exists. It asks PDOK for every address under the postcode (the postcode alone, redacted; never the house number) and accepts exactly the unit asked for (**the owner's decision, 13 December 2026**). An address the register does not list is "not found"; the live test checks two made-up cases every night.

DeAfvalApp joins the letter and addition in `huisnrtoev`. If two units at the same postcode and number give the same value, Kliko returns “not found” for both before contacting DeAfvalApp. The offline test uses a letter `A` with addition `2` and an addition `A2`. Both would request the same calendar.

A listed unit with a letter or addition is checked with DeAfvalApp once more: if it lists no days from today for the unit but some for the bare number, the unit is "not found", never "no pickups" and never the bare number's days (**the owner's decision, 13 December 2026**; see "Earlier runs"). A unit with any day ahead, even only the tree round, is found. An empty answer for any other listed address is no pickups at the door.

## The rule

The same rule as Rd4, ROVA and Circulus, except that at most 1 in 30 homes may lack next year's calendar, as for MijnAfvalwijzer (**the owner's decision, 13 December 2026**, after 1 of 294 in run 1 and 0 of 73 in a follow-up). A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at the expected collector, never at another, and no lookup fails;
- addresses with regular bins have pickups after January 2027;
- at most 1 in 30 sampled homes, per municipality or stratum, has pickups in 2026 but none in 2027 (0 of 295 in the final run; the nightly check rechecks at 30 fresh homes before failing on it, as for MijnAfvalwijzer: see its `VERIFICATION.md`);
- every sampled home shows exactly the days and streams DeAfvalApp's own website shows. The oracle opens a session on `www.deafvalapp.nl` for each home (its own cookie jar), downloads the calendar file the site offers (`afvalkalender.ics`), reads it with its own parser and names each stream from its own table of the file's labels (not the SDK's code tables). The file lists days from today, so that is the window compared, through 31 December of the last year with December days in the file;
- no unit with a letter or addition is shown without any day while its bare number has days ahead (the SDK answers such a unit "not found");
- every code is mapped, or knowingly left as "check with your collector".

Only mapped bins count as regular: a tree round doesn't.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=n KLIKO_LIVE_REPORT=… bunx vitest run --project deafvalapp test/live.test.ts`, through the full stack: the PDOK locator, PDOK's address register, the `Calendar` and the collectors. One address at a time, three seconds apart.

The main run asked about 30 random addresses per municipality and per stratum (about 25 minutes). Each run also checks Maashorst ("due"), two neighbours and two made-up addresses (below).

## Served municipalities (3): the main run

`KLIKO_LIVE_SAMPLES=30`, the final run (after the two fixes under "Earlier runs").

| | Count |
| --- | --- |
| Addresses tried (3 municipalities and 7 strata) | 295 |
| With a house letter or addition | 35 |
| Regular pickups after January 2027 | 271 |
| Pickups in 2026 but none in 2027 | **0** |
| No regular pickups, no letter or addition | 10 |
| No regular pickups, with a letter or addition (a tree round or nothing; bare number without days either) | 6 |
| Not found, no letter or addition | 0 |
| Not found, with a letter or addition (no days ahead while the bare number has some, as decided) | 7 |
| Resolved at another collector | 0 |
| Refused by DeAfvalApp's website | 0 |
| Lookups failed | 0 |
| Failed once, answered when asked again (`flaky`; PDOK) | 1 |
| Codes without a mapping | 0 |
| **Same days and streams as DeAfvalApp's website** | **288 of 288** |

Per municipality and stratum (tried / next year / no regular pickups / not found / same days):

| Collector | Area | Tried | Next year | No pickups | Not found | Same days |
| --- | --- | --- | --- | --- | --- | --- |
| Blink | Helmond | 29 | 26 | 2 | 0 | 29 of 29 |
| Blink | Helmond, Dierdonk (pilot) | 30 | 30 | 0 | 0 | 30 of 30 |
| Blink | Helmond, 't Hout (pilot, in part) | 29 | 25 | 3 | 1 | 28 of 28 |
| Gemeente Land van Cuijk | Land van Cuijk | 30 | 26 | 3 | 1 | 29 of 29 |
| Gemeente Land van Cuijk | Boxmeer | 30 | 29 | 1 | 0 | 30 of 30 |
| Gemeente Land van Cuijk | Cuijk | 30 | 27 | 1 | 2 | 28 of 28 |
| Gemeente Land van Cuijk | Grave | 28 | 27 | 1 | 0 | 28 of 28 |
| Gemeente Land van Cuijk | Mill | 29 | 27 | 0 | 2 | 27 of 27 |
| Gemeente Land van Cuijk | Sint Anthonis | 30 | 27 | 3 | 0 | 30 of 30 |
| Gemeente Boekel | Boekel | 30 | 27 | 2 | 1 | 29 of 29 |

## Earlier runs

Three earlier 30-sample runs the same day found what the final run is built on, all with 100% of compared homes the same as the website:

- **Run 1 (294 addresses):** 20 units with a letter or addition had no days, 17 of them while their bare number had. A survey then found no spelling that helps (`" A"`, `"A 1"` and any spaced string, even a made-up one, return the same unrelated calendar). **The owner's decision (13 December 2026):** such a unit is "not found", never "no pickups" and never the bare number's days. One home in 't Hout had pickups in 2026 but none in 2027; a follow-up of 73 more Helmond addresses (36 in 't Hout) found none. **The owner's decision:** allow at most 1 in 30 per municipality or stratum, as for MijnAfvalwijzer, recorded here.
- **Run 2 (286):** 2 units still slipped through: their answer held only past days. Fix: only days from today count when checking a unit. One Land van Cuijk address was refused by DeAfvalApp's website itself (none of 76 more was); the oracle now counts a refusal as no days, compared and reported (`refusedBySite`), not failed.
- **Run 3 (289):** 1 unit in 't Hout listed only the tree round while its bare number had bins. DeAfvalApp knows it, so it is found (a survey of 54 Helmond units: 13 list only `KERSTBOOM`, sometimes with `PMD`); the check now applies only to units with no day at all.

Before these, surveys printing counts only: 24 addresses (8 per municipality) parsed with zero unreadable lines, and every stream had 2027; 2028 ran unevenly (Helmond every stream through January, Land van Cuijk and Boekel only GFT+E and PMD in its first week), which is why days are shown through 31 December only (README, "Calendar").

## Left out, neighbours and made-up addresses (every run)

| Check | Result |
| --- | --- |
| Maashorst: December 2027 days, 4 addresses | None: not due |
| Gemert-Bakel, Geldrop-Mierlo: days from DeAfvalApp, 4 addresses each | 0 of 8 |
| A Helmond postcode with house number 99999, and a real number with the made-up addition `ZZ9` | `AddressNotFound`, both |

## Waste types

Every code in the sampled answers is mapped (see README, "Waste types"), from the stream names in DeAfvalApp's calendar file, surveyed as label counts only: Helmond `Rest`, `GFT`, `PMD` ("Plastic en Metalen verpakkingen (blik) en Drankenkartons"), `Papier`, `Kerstboom`; Land van Cuijk and Boekel `Restafval`, `GFT+E` ("Groente- fruit- en tuinafval en Etensresten"), `PMD` ("Plastic verpakkingen, metalen en drinkpakken (PMD)"), `Papier/Karton`, `Kerstboom`. Every event is all-day (`DTSTART;VALUE=DATE`).

## Put-out rules

Quoted from the collectors' own pages (13 December 2026): Helmond's PMD (helmond.nl/afval-scheiden) and Land van Cuijk's rule for everything collected at home (gemeentelandvancuijk.nl/afvalinzameling, repeated in its news of 3 December 2026 on the 2027 days). Helmond publishes no time for its containers, and Boekel none at all; those go out the evening before.

## Known limits

- **No written permission** (above): the collectors come out if Certus objects.
- **Kept on (the owner's decision, 14 December 2026).** The Gemeente Helmond's own page (`helmond.nl/afvalapp`, titled "DeAfvalApp (afvalkalender)") sends residents to DeAfvalApp, its website calendar and its apps, as the way to see their calendar: it is the municipality's official channel, not a third party's copy. Municipal calendar data should be open to every resident; Kliko keeps answering one address at a time, credited, and removes the collectors if Certus objects. The switch `KLIKO_DISABLED_PROVIDERS=deafvalapp` pauses them at once if that happens. A search for an original source behind DeAfvalApp (Land van Cuijk's own form, Van Kaathoven, AMCS) was started and stopped once this was settled; it is not a finding either way.
- **Units DeAfvalApp doesn't know** are "not found" (28 of 118 sampled units across runs 2 to 4, about 1 in 4); ask for the bare number.
- **High-rise homes** in Land van Cuijk use shared GFT cocoons or containers with a pass; DeAfvalApp then lists fewer or no days, which Kliko shows as they are.
- **Helmond's pilot** (residual waste four-weekly in Dierdonk and part of Mierlo-Hout) runs through 31 December 2027; the dates show it, nothing is assumed.
- **The next January** appears only once the next year is published to December.

## Maashorst admission on 22 December 2026

The [municipal calendar](https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/) includes events as well as collections. The data service uses codes. The website export uses Dutch labels. The SDK and the live test read them independently.

| Code | Export | Treatment |
| --- | --- | --- |
| REST | Rest | Grey bin, on the day before 07.30 |
| GFT | Gft+e | Green bin, on the day by 07.30 |
| PBD | PBD | Plastic, metal and drink cartons |
| PAPIER | Papier | Paper |
| SNOEIAFVAL | Emmer | Kitchen caddy beside the underground residual waste container |
| REPAIR | Repair Café | Residents bring items for repair. No home collection. |
| COMPOST | Compost | Residents collect compost. No home collection. |

The initial comparison (seed `22122605`) differed on two entries at one home. The export listed Emmer on those days. The [GFT+E instructions](https://www.gemeentemaashorst.nl/inwoners/afval/afvalsoorten/gfte/) describe the kitchen caddy. The [residual waste instructions](https://www.gemeentemaashorst.nl/inwoners/afval/afvalsoorten/restafval/) specify the grey bin. The [Repair Café](https://www.gemeentemaashorst.nl/inwoners/duurzaamheid/hergebruiken-materialen-en-grondstoffen/repaircafe/) and [compost distribution](https://www.vanberkelgroep.nl/landelijke-compostdagen-21-en-28-maart-2026/) take place at collection points. Neither is a pickup at home. No dated KCA or KRINGLOOP entry was seen in this sample's comparison window. Neither code has a verified rule.

With the corrected mapping the same seed passed. Of 30 draws (nine units), 25 had regular pickups after January 2027, three units had no regular schedule and two units were not found. All 28 comparisons matched. No lookup failed, resolved elsewhere or had regular pickups this year only.

A fresh sample (seed `22122606`) also passed. Of 30 draws (ten units), 23 had regular pickups after January 2027, six had no regular schedule and one unit was not found. All 29 comparisons matched. No lookup failed or resolved elsewhere.
