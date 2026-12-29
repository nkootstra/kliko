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
| Decision | **The owner's decision (16 December 2026): proceed under Omrin's terms, as with DeAfvalApp.** **The owner's decision of 18 December 2026: a find reads the result page (about 8 Omrin requests per uncached question instead of 5; an unknown-address page is confirmed once in a second session of its own, 8 requests; a whole find or calendar read ends as an outage after 25 s), so that an address Omrin does not know is 'not found'. The 16 December terms otherwise stand.** **The owner's decision of 24 December 2026, amending the one of 18 December (a calendar read in a session of its own, about 8 requests per uncached question): the calendar read reuses the page the find has just read, kept decoded in this Worker's memory for 30 seconds (the address as Omrin's lookup gives it (street, number, Omrin's spelling of the letter and addition, postcode, town), the address the result page's PDF links echo (postcode, number, addition), and the calendar's streams, days and notes, at most 32 addresses at once; no Omrin id, cookie, token or raw page; nothing in KV; never logged), as the other sources already do, so an uncached question about a new address costs 4 Omrin requests instead of 8.** Omrin has not given permission. The owner also accepted the transport, the rule for units whose PDF Omrin refuses, the put-out rules and the scope (Groningen and Gelderland with Friesland). How Kliko proceeds: per address question, a find (the lookup and one form session; Omrin's unknown-address page confirmed once in a second session of its own) and a calendar read (the page the find read if that was in the last 30 seconds, otherwise the lookup and one form session of its own), each ending as an outage after 25 s, then Kliko's encrypted cache; an honest user agent (`kliko-omrin/0.1.0 (+https://github.com/nkootstra/kliko)`); no browser imitation; no address stored, except in memory for 30 seconds (the address as Omrin's lookup gives it (street, number, Omrin's spelling of the letter and addition, postcode, town), the address the result page's PDF links echo (postcode, number, addition), and the calendar's streams, days and notes, at most 32 addresses at once; no Omrin id, cookie, token or raw page; nothing in KV; never logged); Omrin credited on every answer. **The collectors come out if Omrin objects** (`KLIKO_DISABLED_PROVIDERS=omrin` pauses them at once). |

Nothing private is asked for: no waste pass, bulky-waste appointment or account.

## Who the municipalities belong to

Taken from PDOK samples: random addresses per municipality, asked of Omrin's lookup (5 per municipality, 14 and 15 December 2026).

| | Municipalities | Lookup |
| --- | --- | --- |
| Omrin's | the 20 in `excluded` (see the README) | 83 of 100 addresses known. The 17 unknown were 10 units with a letter or addition and 7 plain numbers, in municipalities whose other addresses Omrin knew (PDOK lists non-residential addresses too) |
| Not Omrin's | Dantumadiel (1891), Noardeast-Fryslân (1970), Smallingerland (0090), Súdwest-Fryslân (1900), De Fryske Marren (1940), Vlieland (0096), Groningen (0014), Midden-Groningen (1952), Westerkwartier (1969), Oldambt (1895), Veendam (0047), Stadskanaal (0037) | 0 of 60 known |

Nunspeet (0302) was added on 17 December 2026: its own site sends residents to Omrin's calendar, and it is listed under `excluded` until its admission run. The live test's neighbour check (4 random addresses each, all "not found") covers Súdwest-Fryslân, Smallingerland, Noardeast-Fryslân and Vlieland, and since 18 December 2026 Groningen, Midden-Groningen, Oldambt and Stadskanaal around the Groningen municipalities and Putten (0273) and Hattem (0244) around the Gelderland ones: 4 of 4 not found in each, in each of three runs on 18 December 2026 and once more on 19 December 2026 (run head 46cf86e, seed 300344390).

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
- every stream Omrin dates is mapped, or knowingly left as "check with your collector" (`KNOWN_UNMAPPED`); a stream the oracle itself reads as a drop-off at that home (a dated block whose note says "Breng … naar" and puts no bin out) is reported apart (`dropOffTypes`), never exempt by name elsewhere;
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
- **Drop-offs** (Elburg, 18 December 2026, found by the admission run): 2 of 30 homes list "Oud papier en karton" twice a year, once with 52 days and the note "Breng oud papier en karton op de aangegeven datum naar … waar een container van … staat" (names masked when it was read), and once with no day and a shared-container note. Nothing is collected at the door, so a stream whose note tells residents to bring it somewhere ("Breng … naar") is `Unknown`, in the SDK and, written apart, in the oracle, unless the note also has a put-out sentence ("Zet … aan de weg."), which keeps it a bin with that rule (the team lead's decision, 18 December 2026); each block is read by its own note, and the oracle names a PDF day only from its title's dated blocks.
- **Drop-off check where Omrin is served or about to be** (18 December 2026, on main at e58a4d6, 30 random addresses each, Omrin's result page only, counts only): dated "Oud papier en karton" blocks with a "Breng … naar" note: 0 of 34 in Leeuwarden, 0 of 46 in Achtkarspelen, 0 of 44 in Heerenveen, 0 of 52 in Ooststellingwerf, 0 of 28 in Weststellingwerf and 0 of 32 in Waadhoeke (one block per home and year). Harlingen dated no stream under that name for any of the 30 (21 had a calendar), so the check says nothing about paper there under another name.
- **Restafvalcontainers** (Eemsdelta): "Zet de grijze container op de aangegeven datum voor 7.00 uur aan de weg": a grey bin at the door, dated.

### Suffixes

0 of 28 made-up units (a real number with a letter or addition its building does not have, in Leeuwarden, Heerenveen, Eemsdelta and Weststellingwerf) fell back to the bare number: the lookup answered `204` and the form an empty page every time.

Blank suffixes (Nunspeet, 20 December 2026): 2 of 10 homes drawn at the nightly seed 1011988650 failed with "the page names another address than was sent", twice in the live test and once more in a lookup-only pass. A diagnostic pass that printed fixed labels only found the same at both: no letter or addition asked; postcode and number echoed the same; the lookup's suffix was blanks alone, and the page's links named no addition. The SDK now takes a suffix of blanks and none as the same home (`sameAddition` in `findAddresses.ts`); a letter or addition must still be echoed exactly.

### Years not dated yet

On 15 December 2026, 2027 listed streams with no day for 2 of 5 homes in Ameland, 4 of 4 in Schiermonnikoog and 1 of 4 in Westerwolde. On 19 December, in the islands' admission runs ("Admission: Friesland"), Ameland dated 2027 for every home with a bin, Terschelling had not for 7 of 30 homes, and no sampled Schiermonnikoog home had a bin stream at all. Kliko shows those homes' calendars through 2026 only and never "no pickups" for 2027; under the rule above those municipalities cannot be admitted until the days appear.

A year with no day while another year has days is "not published"; a page with no day in any year is a home without kerbside days (Kliko lists no pickup and `calendar_known_until` is null), as for Heerenveen's one home that was empty in both Kliko and the PDF (`emptyOnBoth` 1 in its admission run). The live test counts the first as no 2027 (`thisYearOnly`, which fails admission) and the second as `emptyOnBoth`, which passes only when the PDF lists no day either.

### Ermelo's paper in 2027

Paper collection in Ermelo changes on 1 January 2027: Omrin takes it over from volunteers. [The municipality says](https://www.ermelo.nl/afval/oud-papier-inzamelen/veel-gestelde-vragen-papiercontainers) flats may keep putting out loose paper, on a new weekday that Omrin's calendar gives. It also lists a new paper container for one apartment complex from the same day (both read 23 December 2026). For some homes Omrin's 2027 calendar has other days, but leaves paper out.

**The owner's decision (23 December 2026): Ermelo stays served, and Kliko says that 2027 has no paper days for such a home.** The registry lists the case under `leftOut`. The home gets paper as a collection without further days (`no_further_days`) and the advice to check with the collector or the municipality. Kliko does not say paper is still collected, nor that it stops, as neither is known for one home. The rule reads the 2027 tab alone, so it still holds after Omrin drops 2026, and it stops by itself once paper has a day.

- It applies to homes whose town is Ermelo in Omrin's lookup. The lookup names no municipality. The register has one town of that name, and it is the municipality's only one (PDOK, 23 December 2026).
- The live test counts such a home as `paperLeftOut`, only in Ermelo, only when paper is the one collection at its door, and only when Kliko says so and the oracle reads the same case from the 2027 PDF and page. Any other home without next year's days still fails. There is no limit on their number.
- A home whose paper is left out while its other bins go on in 2027 is also counted as stopped paper, under `stoppedTypes` in the counts line and in the nightly summary's "Collections that stop" section (`CoreTesting.stoppedTypes`). This is expected for Ermelo and is not a new finding. It is only a report, and the `paperLeftOut` and `paperNotes` counts above remain the checks.
- `paperNotesWrong` must be 0: Kliko says it exactly where the oracle finds it.
- Recheck in January 2027, and remove the entry once Omrin dates paper for these homes.

Three live runs on 23 December 2026, all passed. Every compared home's days equal Omrin's PDF.

| Seed | Homes compared | With 2027 days | `paperLeftOut` | `paperNotes` | `paperNotesWrong` |
| --- | ---: | ---: | ---: | ---: | ---: |
| 122309701 | 20 | 19 | 1 | 1 | 0 |
| 122319301 | 60 | 59 | 1 | 2 | 0 |
| 122319302 | 30 | 29 | 1 | 1 | 0 |

The seeds are drawn separately, so a home can be in more than one row.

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

Admission runs for the next five, on 19 December 2026, on `main` at 0ef083d: Omrin's code as served since #261 (e10867d), with #245 (each stream named by its own block's note, "Breng … naar" a drop-off) and #257 (`Biobak op afroep` left to the collector). Changes merged after that run's start touch only the live test and core's cache, which the live test does not use (#237, #256, #266); the Omrin code is the same. Each run is judged on its own, never pooled with another. Each has an explicit seed (`KLIKO_LIVE_SEED`), recorded below exactly as used, so its homes can be drawn again. The seeds were small integers because of a generator bug (fixed), not random 32-bit values; each was fixed before its run, and seeds 2 and 3 were reused across different municipalities. "No bin" is broken down by why, from the streams on Omrin's own result page (`noScheduleWhy`): a bin stream whose note sends residents to a shared container, a bin stream listed with no day, or no bin stream at all.

| Municipality | Seed | Drawn (units) | Compared | Same days as the PDF | Next year | No bin: shared container, undated, no bin stream | Empty in both | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Achtkarspelen (0059) | 1 | 38 (6) | 30 | 30 | 29 | 1: 1, 0, 0 | 0 | 4, 4 | 0 | 0 | served |
| Heerenveen (0074) | 3 | 41 (5) | 30 | 30 | 26 | 4: 3, 0, 1 | 1 | 7, 4 | 0 | 0 | served |
| Ooststellingwerf (0085) | 4 | 39 (9) | 30 | 30 | 28 | 2: 2, 0, 0 | 0 | 2, 7 | 0 | 0 | served |
| Weststellingwerf (0098) | 2 | 36 (5) | 30 | 30 | 27 | 3: 3, 0, 0 | 3 | 4, 2 | 0 | 0 | served |
| Waadhoeke (1949) | 2 | 32 (4) | 30 | 30 | 30 | 0 | 0 | 1, 1 | 0 | 0 | served |

In every run: no home had pickups this year but none next year, no home Kliko answered "no kerbside pickups" had a day in the PDF (`emptyInKlikoOnly` 0), no address the PDF knows was "not found" in Kliko, and every plain address Kliko found was known to the PDF. A home that is empty in both lists no day at all, in Kliko and in Omrin's PDF: Omrin has no kerbside day for it in any year. Dated but left as "check with your collector": Grofvuil en elektrische apparaten and Snoeiafval (Achtkarspelen, Heerenveen); Grofvuil en elektrische apparaten, Chemisch afval, its note naming no truck, and Biobak op afroep (Ooststellingwerf); Grof tuinafval en takken, Elektrische apparaten and Grofvuil (Waadhoeke); none in Weststellingwerf.

**Achtkarspelen, 22 December 2026.** The [nightly check](https://github.com/nkootstra/kliko/actions/runs/51031732477) failed on PDF availability. The local replay with seed `93331159` drew seven addresses. The only unit with a suffix had both a letter and an addition. Omrin showed a calendar but its own PDF link returned HTTP 400 both inside and outside the page session. One unavailable PDF in one drawn unit exceeds the one-in-five limit. This unit did not count toward the six comparisons. All six matched. Five had pickups after January 2027 and one used a shared container. Both dated names left to the collector, Grofvuil en elektrische apparaten and Snoeiafval, were already in `KNOWN_UNMAPPED`.

Earlier runs, not counted:

- 18 December, on `main` at 2361747 (#198) or later, before #245, with no recorded seed: Achtkarspelen, Heerenveen, Ooststellingwerf, Weststellingwerf and Waadhoeke each compared 30 of 30 homes with the PDF's days. #245 then changed how the oracle names a stream, so they were run again.
- 18 December, on `main` at c9181fd (#245, before #257 and #261), with no recorded seed: all five compared 30 of 30 homes with the same days as the PDF. Ooststellingwerf failed the unmapped check on `Biobak op afroep`, a stream the test did not know until #257. #261 then changed Omrin's session code, so all five were run again.
- 19 December, Ooststellingwerf on `main` at 0ef083d, with no recorded seed: 30 of 30 the same; run again with a seed, and only that run counts.
- 17 December, Heerenveen, on the code before #198: compared 30 of 30 homes with the PDF's days but failed on 1 address the lookup knew whose page listed no year (now "not found", the case #198 settles). Achtkarspelen's pass of 17 December was on the code before #198 too.

Opsterland (0086), admitted on its own: its run of 18 December found `Biobak op afroep`, a GFT bin emptied only on request, which no rule knew; #257 leaves it to the collector under its name, never the GFT round. Its run of 19 December, on the same code as the five above (`main` at 0ef083d) and with an explicit seed, counts alone. Its earlier runs do not count: on 18 December one failed on the unknown stream; one with `Biobak op afroep` known but before #245 had 2 homes differ from the PDF, because the oracle then pooled notes across a title's blocks (paper read as Kliko's PAPER on one side only); a rerun of that draw on #245's head matched 30 of 30 (a diagnosis, never an admission); and one on c9181fd with the stream known passed, before #261 and with no recorded seed.

| Municipality | Seed | Drawn (units) | Compared | Same days as the PDF | Next year | No bin: shared container, undated, no bin stream | Empty in both | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Opsterland (0086) | 3 | 36 (7) | 30 | 30 | 30 | 0 | 0 | 3, 3 | 0 | 0 | served |

As in the five: no home had pickups this year but none next year, `emptyInKlikoOnly` 0, `pdfFindsKlikoMisses` 0 and `pdfRefusesFound` 0. Dated but left as "check with your collector": Grofvuil en elektrische apparaten, Snoeiafval, Chemisch afval (its note naming no truck) and Biobak op afroep.

The islands, each run once on 19 December 2026 with a random seed (`KLIKO_LIVE_SEED`, from `/dev/urandom`) and judged on its own, on `main` at 463f8918 with Opsterland's registry entry (the Omrin code as served; #272, merged after, changes only fixed error texts, the team lead's ruling). No result page was unreadable in any of the three (`failed` and `flaky` empty). None of the three dated a stream outside the mapped ones and `KNOWN_UNMAPPED`, and none has a ferry-day or other island-only round.

| Municipality | Seed | Drawn (units) | Compared | Same days as the PDF | Next year | This year only | No bin: shared container, undated, no bin stream | Empty in both | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Ameland (0060) | 4009748242 | 44 (14) | 30 | 30 | 18 | 0 | 12: 11, 0, 1 | 12 | 2, 12 | 0 | 0 | served |
| Schiermonnikoog (0088) | 4254157528 | 36 (8) | 30 | 30 | 0 | 0 | 30: 0, 0, 30 | 30 | 3, 3 | 0 | 0 | left out: no home has next year's pickups |
| Terschelling (0093) | 1968917334 | 40 (18) | 30 | 30 | 22 | 7 | 1: 0, 0, 1 | 1 | 2, 7 | 1 | 0 | left out: 7 homes with no day in 2027 |

**Ameland** is served. 12 of its 30 compared homes have no bin at the door: 11 whose bin streams send them to a shared container ("verzamelvoorziening") and 1 with no bin stream at all. Each of the 12 lists no day in Omrin's PDF either, so Kliko answers them with no pickups (`calendar_known_until` null), as the PDF does. That share is higher than in the mainland runs (0 to 4 of 30), as holiday homes and flats on the island would explain; every rule holds (`emptyInKlikoOnly` 0, `pdfFindsKlikoMisses` 0, `pdfRefusesFound` 0), and the other 18 homes have days in 2027. On 15 December 2 of 5 of its homes had no day in 2027; on 19 December none had.

**Tytsjerksteradiel** (0737) is served from its run of 20 December 2026, on `main` at b6d627c5, which includes #284. Before #284, 56 of 90 drawn addresses were unreadable on 19 December, and 5 of 9 in a capped pre-check that afternoon (seed 2455654414); both runs recorded only "unreadable response". The cause was most likely the blank-suffix echo #284 fixed (Omrin's lookup writes a suffix of blanks for some homes without one, while the result page's links name no addition): on #284's code the same 9 draws of the pre-check gave 0 unavailable, against 5 before (6 found, 3 not found). On 18 December 2 of 5 drawn units had no PDF, above the 1 in 5 allowed. None of those runs counts; the run of 20 December, with a random seed, counts alone.

| Municipality | Seed | Drawn (units) | Compared | Same days as the PDF | Next year | This year only | No bin | Empty in both | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tytsjerksteradiel (0737) | 527844701 | 38 (9) | 30 | 30 | 30 | 0 | 0 | 0 | 0, 8 | 0 | 0 | served |

8 of the 9 drawn units were not found. Each was not found in Omrin's printable calendar either (an address the PDF knows but Kliko does not is `pdfFindsKlikoMisses`, here 0), so they count as Omrin's, not Kliko's; the rule sets no limit on units Omrin does not know. That is more than the 16 other served municipalities' 76 of 124 drawn units (61%, Elburg included), but close to the highest of them: Ameland 12 of 14, Westerwolde 5 of 6, Heerenveen 4 of 5, Ooststellingwerf 7 of 9. No plain home was not found (0 of 29).

No result page was unreadable (`failed` and `flaky` empty), `emptyInKlikoOnly`, `pdfFindsKlikoMisses` and `pdfRefusesFound` were 0, and no stream was dated outside the mapped ones. Finding an address took 407 ms at the median and at most 569 ms.

Not served yet in Friesland:

- Schiermonnikoog (0088): Omrin's calendar lists no kerbside collection for sampled homes: all 30 compared homes have no bin stream on Omrin's result page, and Omrin's PDF lists no day for any of them. Kliko cannot answer for the island from Omrin's calendar. The municipality's own pages describe how the island collects instead. Household waste goes into underground containers that open with a tag (https://www.schiermonnikoog.nl/afval-huishoudelijk-afval), and volunteers collect paper once a month (https://www.schiermonnikoog.nl/oud-papier-en-kartonafval). Neither page publishes collection days per address. This rests on the coverage research's summary of one fetch of each page, without an address, on 26 December 2026; the pages were not re-read for the change that added it. The island stays left out. It is rechecked only if Omrin lists collection days for its homes.
- Terschelling (0093): 2027 is not dated for 7 of 30 homes (pickups in 2026, none in 2027); the rule allows none. Rechecked in January 2027. One drawn unit of 18 had no PDF (within 1 in 5).

### Admission: Groningen

Run on 19 December 2026, one 30-home run per municipality, each judged on its own, on main at 3a3a97c (its `packages/omrin/src` equal to a696427's; it includes #198, Omrin's exact unknown-address page is "not found", #245, a drop-off note is never a bin and the oracle names PDF days from each title's dated blocks, and #261, the shared upstream helpers) plus this admission's two live-test commits (the neighbour list with Nunspeet as a candidate, and `findMs`): run head 46cf86e. Each run's seed (`KLIKO_LIVE_SEED`) is given so it can be replayed. Columns as in "Admission: Friesland"; "No bin" here is a home whose bin streams send it to a shared container ("verzamelvoorziening"), the only reason found.

| Municipality | Seed | Drawn (units) | Compared | Same days as the PDF | Next year | No bin | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pekela (0765) | 659984267 | 34 (5) | 30 | 30 | 28 | 2 | 1, 3 | 0 | 0 | served |
| Westerwolde (1950) | 414455714 | 36 (6) | 30 | 30 | 30 | 0 | 1, 5 | 0 | 0 | served |
| Het Hogeland (1966) | 80393945 | 33 (4) | 30 | 30 | 28 | 2 | 1, 1 | 1 | 0 | left out: 1 of 4 drawn units had no PDF |
| Eemsdelta (1979) | 762798257 | 35 (5) | 30 | 30 | 30 | 0 | 3, 1 | 1 | 0 | served |

In the three served: no home had pickups this year but none next year, no home Kliko answered "no kerbside pickups" had a day in the PDF (`emptyInKlikoOnly` 0; `emptyOnBoth` 2 in Pekela), no address the PDF knows was "not found" in Kliko (`pdfFindsKlikoMisses` 0), and every plain address Kliko found was known to the PDF (`pdfRefusesFound` 0). Eemsdelta's one unit without a PDF (`oracleUnavailable`: the page had a calendar, the PDF answered `400`) is 1 of 5 drawn units, at the 1 in 5 the rule allows (it fails only above it); it was not compared and does not count toward the 30. Finding an address took 511 to 633 ms at the median and at most 1,994 ms per municipality.

**Het Hogeland** failed on 19 December. One of four sampled units lacked a PDF, above the limit of one in five. The 18 December run on c9181fd had two of ten.

**Het Hogeland passed on 21 December 2026** at `0fc4adb8` with seed `21122644`. The candidate run drew 39 addresses, seven with a letter or addition. Four plain addresses and four units were not found. One unit lacked a PDF and did not count toward the 30 comparisons. All 30 matched Omrin’s dates and streams. Of these, 29 had pickups after January 2027 and one used a shared container. No lookup failed or resolved elsewhere. No home with 2026 pickups lacked 2027 pickups. Snoeiafval and Grofvuil keep the existing “check with your collector” answer.

Dated but left as "check with your collector" (`Unknown`, compared day by day with the PDF all the same): Grofvuil and Klein chemisch afval in Eemsdelta (the chemical note books a pickup at home and names no truck, so it is no `MOBILE_DROP_OFF`; Kliko lists the days under Omrin's name and never as a bin to put out); Snoeiafval and Grofvuil in Het Hogeland. Pekela and Westerwolde dated no stream outside the mapped ones.

Runs of 17 and 18 December, before #245 or on c9181fd before #261 (their seeds not recorded), do not count; on c9181fd all four had passed, Het Hogeland with 2 of 10 units without a PDF. Omrin's neighbours: see "Who the municipalities belong to" (seed of the neighbour run on 46cf86e: 300344390, 4 of 4 not found in each of the 10).

### Admission: Gelderland

Run on 19 December 2026, one 30-home run per municipality, each judged on its own, on the same code as "Admission: Groningen" (run head 46cf86e). Columns as there; "No bin" is again a home sent to a shared container, the only reason found.

| Municipality | Seed | Drawn (units) | Compared | Same days as the PDF | Next year | This year only | No bin | Not found: plain, unit | PDF unavailable | Failed | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Ermelo (0233) | 267909213 | 43 (14) | 30 | 30 | 30 | 0 | 0 | 3, 9 | 1 | 0 | served |
| Oldebroek (0269) | 32438017 | 34 (5) | 30 | 30 | 29 | 0 | 1 | 1, 3 | 0 | 0 | served |
| Nunspeet (0302) | 938456148 | 33 (3) | 30 | 30 | 30 | 0 | 0 | 1, 2 | 0 | 0 | served |

In all three: no home had pickups this year but none next year, `emptyInKlikoOnly` 0, `pdfFindsKlikoMisses` 0 and `pdfRefusesFound` 0. Ermelo's one unit without a PDF is 1 of 14 drawn units, within the 1 in 5 allowed. Finding an address took 403 to 435 ms at the median and at most 635 ms. Dated but left as "check with your collector" (`Unknown`, compared with the PDF all the same) in all three: Grofvuil, Textiel, and Takken en snoeiafval.

- **Elburg** (0230) was left out of the Gelderland admission. Some of its homes list "Oud papier en karton" twice a year, once dated with a drop-off note ("Breng oud papier en karton op de aangegeven datum naar … waar een container … staat") and once undated at a shared container (see "Notes and put-out"). Since #245 Kliko leaves such a stream to the collector under its name, which the unmapped check failed on: its run on 46cf86e (seed 547885142; 38 drawn, 11 units, 30 compared, all 30 the same as the PDF) failed on "Oud papier en karton". #266 lets the check excuse a name only where the oracle itself read a drop-off at that home; Elburg's fresh run on main at a696427 (seed 230137068; 44 drawn, 17 units, 30 compared, all 30 the same as the PDF, 27 with next year, 3 no bin, not found 2 plain and 12 units, 0 without a PDF, 0 failed; drop-offs read at sampled homes: Oud papier en karton, Grofvuil, Takken en snoeiafval) passed. Elburg is served since then, on that run alone (the follow-up to this admission).
- **Harderwijk** (0243) stays under `excluded`: in its run of 18 December (on 37a3675; 32 drawn, 5 units, 30 compared, all 30 the same as the PDF; seed not recorded), 3 of 30 homes had pickups in 2026 and none dated in 2027. The rule allows none, so it is rechecked with the live test in January 2027.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Leeuwarden | 0080 | 2312249 | 35 | 44 | 21 | 0 | 14 | 9 | 0 | 35 of 35 (`samePdfDays`) | Passed |

## December baselines, 27 December 2026

Counted while Omrin still showed 2026, so that January's admission runs have a December reading. Main at `5b32d864`, `KLIKO_LIVE_CANDIDATES=1` with `KLIKO_LIVE_SAMPLES=30`. Counts only; both stay under `excluded`.

| Municipality | CBS | Seed | Tried (units) | Compared | Next year | This year only | No schedule | Not found | Same days as the PDF |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Harderwijk | 0243 | 2712243 | 34 (4) | 30 | 18 | 12 | 0 | 0 + 4 | 29 of 30 |
| Terschelling | 0093 | 2712093 | 39 (16) | 30 | 17 | 13 | 0 | 2 + 7 | 30 of 30 |

- **An empty home in January may be one of these.** If Omrin drops 2026 before 2027 is dated, homes counted here as "this year only" would have no schedule at all, and the year comparison could no longer see them. A January run therefore has to be read beside these counts: 12 of 30 and 13 of 30 had days in 2026 only.
- **Harderwijk** has one home with 4 days in Kliko that the PDF doesn't give, all of the stream `Textiel`. Settle that stream before admitting it.
- **Terschelling** lists `Klein tuinafval` and `Klein tuinafval zomer`, which Kliko leaves as "check with your collector".
