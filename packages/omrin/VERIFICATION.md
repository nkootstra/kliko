# Verification

How each municipality in `src/Registry.ts` was proven or left out, as counts only. No address, address id (`postcode:number:letter:addition`), Omrin lookup id, cookie, form token, page or PDF is recorded here or anywhere else. Every number below comes from the feasibility probes (14 and 15 December 2026, at most one request a second, Kliko's own user agent) or the live test's own reports (`KLIKO_LIVE_REPORT`).

## Permission and terms

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. [omrin.nl/zelf-regelen/afvalkalender](https://www.omrin.nl/zelf-regelen/afvalkalender) shows it for a postcode and house number, with no login. |
| Does it need a key, login or CAPTCHA? | No. The form needs the anti-forgery cookie and tokens its own page hands out, and a session cookie for the result; the SDK takes them from the page in a session of its own per lookup. |
| What does Kliko call? | The form, as a resident's browser does, and the address lookup its script calls (`/api/postcodeapi/…`). Never the app's API (`api.omrinafvalapp.nl`), which needs app credentials. |
| `robots.txt`? | Read 15 December 2026: `User-Agent: *` / `Disallow: /bin/` / `Disallow: /umbraco/`, plus sitemaps. Neither the calendar page nor the lookup is disallowed. |
| Terms of use? | The [disclaimer](https://www.omrin.nl/disclaimer): "Het beschikbaar stellen van deze informatie houdt geen licentie in voor het verveelvoudigen en/of verspreiden van deze informatie. Dergelijke handelingen zijn niet toegestaan zonder de voorafgaande schriftelijke toestemming van Omrin, haar klanten of de betreffende derde, behoudens ingeval van wettelijk toelaatbare handelingen zoals het printen en downloaden van informatie op deze website voor persoonlijk, niet commercieel gebruik." Omrin is the trade name of Afvalsturing Friesland N.V. and N.V. Fryslân Miljeu. |
| Rate limit? | None published or signalled. |
| Classification | **`PERMISSION_REQUIRED`**: reuse needs Omrin's prior written permission, and Kliko has none. |
| Decision | **The owner's decision (16 December 2026): proceed under Omrin's terms, as with DeAfvalApp.** **The owner's decision of 18 December 2026: a find reads the result page (about 8 Omrin requests per uncached question instead of 5; an unknown-address page is confirmed once in a second session of its own, 8 requests; a whole find or calendar read ends as an outage after 25 s), so that an address Omrin does not know is 'not found'. The 16 December terms otherwise stand.** Omrin has not given permission. The owner also accepted the transport, the rule for units whose PDF Omrin refuses, the put-out rules and the scope (Groningen and Gelderland with Friesland). How Kliko proceeds: per address question, a find (the lookup and one form session; Omrin's unknown-address page confirmed once in a second session of its own) and a calendar read (the lookup and one form session of its own), each ending as an outage after 25 s, then Kliko's encrypted cache; an honest user agent (`kliko-omrin/0.1.0 (+https://github.com/nkootstra/kliko)`); no browser imitation; no address stored; Omrin credited on every answer. **The collectors come out if Omrin objects** (`KLIKO_DISABLED_PROVIDERS=omrin` pauses them at once). |

Nothing private is asked for: no waste pass, bulky-waste appointment or account.

## Who the municipalities belong to

Taken from PDOK samples: random addresses per municipality, asked of Omrin's lookup (5 per municipality, 14 and 15 December 2026).

| | Municipalities | Lookup |
| --- | --- | --- |
| Omrin's | the 20 in `excluded` (see the README) | 83 of 100 addresses known. The 17 unknown were 10 units with a letter or addition and 7 plain numbers, in municipalities whose other addresses Omrin knew (PDOK lists non-residential addresses too) |
| Not Omrin's | Dantumadiel (1891), Noardeast-Fryslân (1970), Smallingerland (0090), Súdwest-Fryslân (1900), De Fryske Marren (1940), Vlieland (0096), Groningen (0014), Midden-Groningen (1952), Westerkwartier (1969), Oldambt (1895), Veendam (0047), Stadskanaal (0037) | 0 of 60 known |

None of the 20 was served or left out by another collector in Kliko when this was written; the production calendar build (`apps/mcp/test/coverage.test.ts`) proves no municipality is claimed twice.

## The rule

The same rule as Irado, ROVA and Circulus, with no allowance. A municipality is served only when, for 30 random addresses there (from PDOK at run time):

- addresses resolve at Omrin, never at another collector, and no lookup fails;
- addresses with a bin at the door have pickups after January next year;
- **no** sampled home has pickups this year but none next year;
- every sampled home shows exactly the days and streams in **Omrin's own calendar PDF** for it, this year and next. The live test asks `/api/CalendarPdf` directly for the address PDOK gave (no form, no session, not Kliko's id), reads the PDF's text with its own reader (the stream names in the margin, the day numbers in twelve month columns) and its own stream table, and compares every day and stream from today. Where the name alone does not settle a stream, the oracle reads that stream's note from Omrin's result page for the address (its own session, cookie handling and note reader, sharing no code with the SDK): chemical waste is a drop-off only when its note names the truck ("inzamelauto"), and a stream whose note points to a shared container ("verzamelvoorziening", "verzamelcontainer") is left unmapped. These rules are tested offline in `test/live.test.ts`;
- every home Kliko answers "no kerbside pickups" has no day in the PDF either (`emptyInKlikoOnly` must be 0);
- every address Kliko answers "not found" is refused by the PDF as well (`pdfFindsKlikoMisses` must be 0), and every address without a letter or addition Kliko finds is known to the PDF (`pdfRefusesFound` must be 0);
- **units whose PDF Omrin refuses** (`oracleUnavailable`) are reported, never a pass, and never count toward the 30. The test keeps drawing until 30 homes are actually compared (at most 90 draws), and fails if more than 1 in 5 drawn units have no PDF (the owner's decision, 16 December 2026);
- every stream Omrin dates is mapped, or knowingly left as "check with your collector";
- neighbours' addresses are never Omrin's, and a made-up house number or unit is "not found".

## How it was checked

### The oracle

Before the live test, a separate script (outside the repository) compared the PDF with the result page for random homes in Leeuwarden, Het Hogeland and Harlingen: the PDF listed exactly the page's days and streams in 22 of 22 home-years it answered. For 2 unit-years with a letter or addition the PDF answered `400` while the page had a calendar. That is the page's own "Afvalkalender" download link, broken for those units on Omrin's site: the PDF is no oracle for them. The live test counts them as `oracleUnavailable` (see the rule above). A PDF `400` also cannot confirm that a unit Kliko does not find is unknown, so `missedSuffix` is reported, not judged.

Three trial live runs on 15 December 2026, 2 to 4 homes each, every municipality treated as a candidate. **These counts predate 17a4bdc**, which reads each stream's note (put-out, chemical waste, shared containers), and the oracle's note reading that followed it; the fourth run, further down, checks both in Eemsdelta and Harlingen.

- Harlingen, Leeuwarden, Het Hogeland, Ameland, Terschelling, Harderwijk, Waadhoeke, Eemsdelta and Elburg: 27 of 27 homes compared had exactly the PDF's days and streams, and none differed. The third run found a stream no rule knew ("BEST-tas", Leeuwarden), now listed as unmapped. 3 homes Kliko answered "not found" were refused by the PDF too. Vlieland: 4 of 4 not found.
- Terschelling: 2 of 3 homes had pickups in 2026 but none dated in 2027. That breaks the rule, so Terschelling stays out unless a later run finds 2027 dated.
- Eemsdelta: 1 of 2 homes failed. Omrin's lookup knows the address, but its result page has the calendar section and both PDF links with no year tab: the shape Omrin gives an unknown address. Kliko answers "can't be read right now" for it (the SDK fails closed). Probes found the same page for 2 of 45 more Eemsdelta homes the lookup knew (whether any was the same address was not recorded) and for none of 23 in Leeuwarden and Heerenveen. Since 18 December 2026 Kliko answers them "not found" (see "Known to the lookup, not to the calendar" below).

A fourth trial run on 16 December 2026, after the owner's decision, ran the SDK's and the oracle's note reading live in Eemsdelta and Harlingen (`KLIKO_LIVE_CANDIDATES=1`, `KLIKO_LIVE_SAMPLES=4`), 4 homes wanted in each:

- Harlingen: 6 addresses drawn (2 with a letter or addition), 4 homes compared, 4 of 4 with exactly the PDF's days and streams. 3 had pickups next year and 1 no bin at the door. Kliko answered "not found" for 2 units, and the PDF refused both. 0 failed. Chemisch afval was dated and unmapped (its note names no truck), with Grofvuil, Snoeiafval and Elektrische apparaten.
- Eemsdelta: 5 addresses drawn (1 with a letter or addition), 4 homes compared, 4 of 4 with exactly the PDF's days and streams, all 4 with pickups next year. Klein chemisch afval was dated and unmapped (its note names no truck), with Grofvuil. 1 address failed, twice in a row: Omrin's lookup knows it, but its result page lists no year (the open case above). It was not compared with the PDF. Eemsdelta's run therefore failed, as expected while this case is open.
- Neither run had a home whose days differed from the PDF, an address the PDF knew that Kliko did not, or a unit without a PDF.

### Notes and put-out

The note (tooltip) of every stream was read for 2 random homes per municipality, in all 20, on 15 December 2026 (34 homes; generic text only, no address). What it showed:

- **Put-out sentences** ("Zet … op de aangegeven datum voor … aan de weg") on the Sortibak, Biobak, GFT, residual-waste and paper streams wherever these are at the door. The time differs by municipality (7.00, 07:30, 7:30) and for paper even between homes of one municipality (Waadhoeke: 8.30 and 18.00; Ermelo: 07:30 and 08:00). So the SDK quotes each home's own sentence, never a time fixed in the registry.
- **Chemisch afval** means three things: a truck at a stop (Leeuwarden, Tytsjerksteradiel), a booked pickup at home (Harlingen, Ooststellingwerf, Opsterland; Eemsdelta's "Klein chemisch afval"), or a recycling centre (Ameland, Elburg, Ermelo, Oldebroek). Only the first is `MOBILE_DROP_OFF`.
- **Shared containers.** Restafval, GFT afval or Oud papier en karton with "kan in de dichtstbijzijnde verzamelvoorziening" (or "verzamelcontainer") in Ameland, Leeuwarden, Terschelling, Pekela and Eemsdelta. A follow-up count of 15 homes in those five found no day on any such stream.
- **Restafvalcontainers** (Eemsdelta): "Zet de grijze container op de aangegeven datum voor 7.00 uur aan de weg": a grey bin at the door, dated.

### Suffixes

0 of 28 made-up units (a real number with a letter or addition its building does not have, in Leeuwarden, Heerenveen, Eemsdelta and Weststellingwerf) fell back to the bare number: the lookup answered `204` and the form an empty page every time.

### Years not dated yet

On 15 December 2026, 2027 listed streams with no day for 2 of 5 homes in Ameland, 4 of 4 in Schiermonnikoog and 1 of 4 in Westerwolde. Kliko shows those homes' calendars through 2026 only and never "no pickups" for 2027; under the rule above those municipalities cannot be admitted until the days appear.

### Known to the lookup, not to the calendar

Two probes, at most one request a second, counts only:

- 17 December 2026, 40 random Eemsdelta addresses: 35 with a calendar, 5 units unknown to the lookup, and 1 plain address the lookup knew with no year on its page. Its page came back the same in a second session; Omrin's PDF refused it for 2026 and 2027 (`400`); its visible text matched, line for line, the page for a made-up number in the same postcode. The BAG lists it as a home with an industrial use as well; the 35 with a calendar were 33 homes only and 2 homes with a shop or industry, so its use is no explanation.
- 17 December 2026, Eemsdelta again, until 2 such addresses were found: 60 drawn, 56 known to the lookup, 2 with no year. For both the whole page's tags and classes were identical to the page for a made-up number (0 differing lines), with an empty tab list and no text in the calendar section.

Omrin's own calendar (form and PDF) does not know these addresses; only the lookup does. So `findAddresses` reads the result page as well as the lookup and answers Omrin's exact unknown-address page "not found" once a second session of its own shows it again (the team lead's decision and the owner's of 18 December 2026). The live test counts them as not found, plain or unit, like any other address the PDF refuses. Heerenveen's run on 17 December failed on 1 such home before this change.

### Admission

The 30-home counts per municipality, under the rule above, one run per municipality with every municipality treated as a candidate (`KLIKO_LIVE_CANDIDATES=1`, `KLIKO_LIVE_SAMPLES=30`), at most one request a second.

### Admission: Friesland

Run on 17 December 2026. "Drawn" counts every random PDOK address asked; "compared" the homes Kliko found whose calendar was compared with Omrin's PDF (this year and next, day by day and stream by stream). "No bin" is a home Kliko finds whose dated streams include no bin at the door (bulky waste, booked chemical waste and the like): Kliko lists no bin day and no put-out rule for it, and the PDF lists no bin day either. "Not found" is an address Kliko answers "not found" that the PDF refuses too.

| Municipality | Drawn (units) | Compared | Same days as the PDF | Next year | No bin | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Harlingen (0072) | 35 (8) | 30 | 30 | 21 | 9 | 1, 4 | 0 | 0 | served |
| Leeuwarden (0080) | 37 (11) | 30 | 30 | 22 | 8 | 3, 4 | 0 | 0 | served |

In both: no home had pickups this year but none next year, no home Kliko answered "no kerbside pickups" had a day in the PDF (`emptyInKlikoOnly` 0, and `emptyOnBoth` 0), no address the PDF knows was "not found" in Kliko, and every plain address Kliko found was known to the PDF. Dated but left as "check with your collector": Grofvuil, Snoeiafval, Elektrische apparaten and Chemisch afval (its note names no truck) in Harlingen; BEST-tas and Grofvuil aanmelden in Leeuwarden. These two runs predate the count of why a home has no bin (`noScheduleWhy`); the runs that follow report it.

Run on 18 December 2026, on `main` at 2361747 (#198: Omrin's exact unknown-address page is "not found") or later; Achtkarspelen's pass of 17 December, on the code before #198, was run again there and only that run counts. "No bin" is broken down by why, from the streams on Omrin's own result page (`noScheduleWhy`): a bin stream whose note sends residents to a shared container, a bin stream listed with no day, or no bin stream at all.

| Municipality | Drawn (units) | Compared | Same days as the PDF | Next year | No bin: shared container, undated, no bin stream | Empty in both | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Achtkarspelen (0059) | 33 (5) | 30 | 30 | 30 | 0 | 0 | 1, 2 | 0 | 0 | served |
| Heerenveen (0074) | 34 (2) | 30 | 30 | 27 | 3: 2, 0, 1 | 1 | 2, 2 | 0 | 0 | served |
| Ooststellingwerf (0085) | 33 (3) | 30 | 30 | 29 | 1: 1, 0, 0 | 0 | 1, 2 | 0 | 0 | served |
| Weststellingwerf (0098) | 32 (3) | 30 | 30 | 30 | 0 | 0 | 1, 1 | 0 | 0 | served |
| Waadhoeke (1949) | 40 (10) | 30 | 30 | 29 | 1: 1, 0, 0 | 0 | 3, 7 | 0 | 0 | served |
| Opsterland (0086) | 34 (6) | 30 | 30 | 30 | 0 | 0 | 1, 3 | 0 | 0 | not served: a stream no rule knew ("Biobak op afroep") |
| Tytsjerksteradiel (0737) | 35 (5) | 30 | 30 | 30 | 0 | 0 | 0, 3 | 2 | 0 | not served: 2 of 5 drawn units had no PDF, above 1 in 5 |

In every run: no home had pickups this year but none next year, no home Kliko answered "no kerbside pickups" had a day in the PDF (`emptyInKlikoOnly` 0), no address the PDF knows was "not found" in Kliko, and every plain address Kliko found was known to the PDF. Heerenveen's home that is empty in both lists no day at all, in Kliko and in Omrin's PDF. Dated but left as "check with your collector": Grofvuil en elektrische apparaten and Snoeiafval (Achtkarspelen, Heerenveen); Grofvuil en elektrische apparaten, Elektrische apparaten and Chemisch afval, its note naming no truck (Ooststellingwerf); Grof tuinafval en takken, Elektrische apparaten and Grofvuil (Waadhoeke); none in Weststellingwerf.

Heerenveen's first run, on 17 December on the code before #198, compared 30 of 30 homes with the PDF's days but failed on 1 address the lookup knew whose page listed no year (now "not found", the case #198 settles); it is not counted.
