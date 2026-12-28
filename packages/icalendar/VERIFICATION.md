# Verification

How each municipality in `src/Registry.ts` was proven or left out, as counts only. Nothing here records an address, an address id (`postcode:number:letter:addition`), a result page, calendar file or PDF URL, a PDF title or a response, and neither does anything else in the repository. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or from feasibility probes that printed counts only. All of it is from 14 December 2026, when Borsele's 2027 calendar was already published.

## Permission and terms: PERMITTED_WITH_CONDITIONS (the owner's decision)

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. `afvalkalender.borsele.nl` shows it for a postcode and house number, with no login. The municipality's own page (`borsele.nl/afvalkalender`) sends residents there. |
| Does the calendar need a key, login, cookie or CAPTCHA? | No. The result page and the calendar files answer plain GETs. |
| Terms of use? | The proclaimer (`www.borsele.nl/cookies-en-proclaimer`), verbatim: "Alle informatie inclusief beeldmateriaal behoort auteursrechtelijk toe aan de gemeente Borsele. U kunt de informatie voor persoonlijk (niet commercieel) gebruik overnemen. Wij vragen u het materiaal niet te veranderen en bij verspreiding de bron te vermelden. Voor commercieel gebruik van materiaal van deze website vragen wij u contact met ons op te nemen." |
| `robots.txt`? | `afvalkalender.borsele.nl/robots.txt` holds only `Sitemap: /sitemap.xml`. Nothing is disallowed. |
| Rate limit? | None published or observed. The live test keeps to about one request a second. |
| Classification | **PERMITTED_WITH_CONDITIONS**, the owner's decision (14 December 2026). The proclaimer allows taking over the information for personal, non-commercial use. A public server passing it on may not count as "persoonlijk", so the classification was put to the owner rather than assumed. |
| Conditions | Kliko is non-commercial. Every answer credits the Gemeente Borsele: the collector's `attribution`, shown with every answer. Days and names are shown as Borsele publishes them, never extended or renamed (a name Kliko does not map is shown as it is written). |

Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent. It never crawls, lists or republishes calendars in bulk.

## Who the municipalities belong to

- **Borsele (0654): the Gemeente Borsele**, which publishes its own calendar.
  - Before this package, Kliko listed Borsele as excluded under ZRD in Opzet: ZRD's API knows the addresses but has no calendar for them. That exclusion is removed here.
  - No other collector in Kliko serves Borsele. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves no municipality is claimed twice.
- **Goes (0664): the Gemeente Goes**, which publishes its own calendar on the same software (`afvalkalender.goes.nl`).
  - Goes published its 2027 files on 14 December 2026 (in the morning the 2027 file answered 302 to the home page; by the afternoon 3 of 3 random plain homes linked 2026 and 2027, each 2027 file holding 65 events, all in 2027).
  - Before this, Kliko listed Goes as excluded under ZRD in Opzet (ZRD's API has no calendar for it). That exclusion is removed, as is the nightly "due" check that waited for Goes's 2027 files.
  - Served under the same conditions as Borsele, the owner's decision (14 December 2026): see "Goes" below.
- **Edam-Volendam (0385)**: left out.
  - Its download (`/trash-calendar/download/{postcode}/{number}/{letter}?year=`) ignores `year`: asked for 2027, it returned the same bytes as for 2026, only the rest of December 2026 (one home: 10 events).
  - Its own page says: "LET OP! De kalender voor 2027 wordt op 1 januari weergegeven."
  - No reuse terms were found: `/proclaimer` and `/disclaimer` answer 404, and `/over-deze-website` and `/privacy` say nothing about reuse. Its terms are therefore UNCLEAR.
  - An unknown address got 200 with an empty calendar.

The CBS codes were checked against PDOK's municipality records: 0654 Borsele, 0664 Goes, 0385 Edam-Volendam.

## Edam-Volendam: what an admission must solve first (26 December 2026)

Read on 26 December 2026, no address sent.

- **The underground-container warning comes first.** [Persoonlijke inzamelkalender](https://www.edam-volendam.nl/persoonlijke-inzamelkalender) says: "Heeft u een ondergrondse restafval,- of papiercontainer in de buurt? Dan zijn de dagen waar 'rest' of 'papier' bij komen te staan voor u niet van toepassing." So the per-address list gives some homes residual-waste and paper days that do not apply to them. Served as it is, Kliko would tell those residents wrong days. The address register does not say which homes use an underground container. An admission must solve this first, and how those homes are answered is the owner's decision.
- **Paper is dated for some homes.** The same page says the list holds grofvuil, paper and GFT days, and that the paper rounds of local associations are not in it.
- **The 2027 PDF exists.** The page `edam-volendam.nl/afvalkalender-0` links "Afvalkalender 2027" (1,454,663 bytes, 2 pages, SHA-256 `5616efaad88c4fac32ece38d6d2c48ee849fd0f14159aef2ae2bf43f3038a273`). It is one sheet for the whole municipality, with areas named in prose and no postcode list. It cannot place a home in an area.
- **Its legend combines streams.** A legend text joins a GFT or grofvuil area with "restafval heel Edam, Volendam en Purmer". One colour can stand for an area's GFT or grofvuil and for residual waste everywhere. An oracle that expects each stream's days to equal one legend class would reject correct calendars.
- **It contradicts itself on Purmer.** One legend puts Purmer in "Edam, Middengebied, Broeckgouw en Purmer", but its grofvuil note says Purmer residents book grofvuil by appointment. The per-address page's list of villages with appointments leaves Purmer out.

No fixture is built from the PDF until the container question is answered. The 1 January look at the per-address file stands.

## Feasibility probes (Borsele, before any code)

| Asked | Result |
| --- | --- |
| Random plain addresses: form, then result page | 10 of 10: redirect to the result page, 200, files linked for 2026 and 2027 |
| The same: the 2027 file | 10 of 10: 200, 63 to 65 events, the names "Groene container", "Grijze container" and "Papierinzameling" only |
| Random addresses with a house letter | 4 of 4 resolve under two spellings each (`12A`, `12 A`), each with its own files; a fifth, among the 10 above, too |
| Homes linking next year only | 1 of 15 probed (a lettered one): 2027 only |
| Random addresses with an addition (PDOK lists 14 in Borsele) | 4 of 4 refused by the form under all three spellings tried (addition joined, after a hyphen, after a space) |
| The fake postcode `0000ZZ`, a made-up letter on a real number, the unpublished year 2028 | Each: a 200 calendar file holding an empty `VCALENDAR` (106 bytes). The result page answered the first two with a 302 (`command=Default`) |
| The 2025 file for a real home | 200, a full year (65 events): the site keeps past years |

So the calendar file never says "no". The result page decides whether an address is known, and which years are published.

## The rule

A Borsele address is answered only if:

- PDOK's register lists exactly that unit, with the same number and letter;
- it has no addition (the owner's decision, from the probes above);
- Borsele's result page answers 200 and links at least one calendar file for it.

**A real address Borsele's calendar does not list (the owner's decision of 18 December 2026).** Borsele's calendar does not know every address the national register lists, and lists no additions. Where the register lists the exact unit and places it in Borsele, the answer is `NotListed` with Borsele's reason, never "not found" (`unlisted` in the registry). The reason names afvalkalender.borsele.nl as the calendar that does not list the address, says the calendar for the same number without its letter or addition is another address's and may not be this home's, and sends the resident to the Gemeente Borsele; it never suggests the bare number's calendar applies. This includes units with an addition, which Borsele's calendar never lists: it supersedes the owner's decision of 14 December 2026 that such a unit is "not found" (the rule above still holds that the site is never asked about one). An address the register lacks, or places in another municipality, stays "not found". Every answer for a Borsele address carries the note that its calendar does not list every real address. The nightly check allows one such plain address in a run of fewer than 30 sampled plain homes, otherwise at most 1 in 30, each confirmed with Borsele's own address form, and fails on any "not found" for a sampled address (every sampled address is the register's). Offline: `test/client.test.ts` ("Borsele: a real address its calendar does not list") and `test/outcome.test.ts` ("addresses a site does not know"); removing the check failed 3 tests, and loosening either nightly rule failed 1.

Days come only from files for years the page links. Every event in a file must fall in that year, or the answer is an error. See the README.

## How it was checked

`test/live.test.ts` samples random Borsele addresses from PDOK and asks the full stack about each: the PDOK locator, PDOK's address register, the collectors. It compares every sampled home's days, from today to 400 days ahead, with Borsele's **printable calendar**, the PDF the result page offers per year.

The oracle shares no code with the SDK and never reads the calendar files:

- It finds the day numbers and the icons drawn in the PDF's page, and gives each icon the day of the cell it sits in.
- It names each icon's picture after the stream on the result page whose next days that picture covers, in any of the address's PDFs. The pictures are the same bytes in an address's 2026 and 2027 PDFs (3 of 3 homes checked), so a next year's PDF is read with the names learned from this year's. Each day still takes the meaning its own PDF's year gives the picture first, and another year's only where that year gives none (19 December 2026, below).
- It names streams with its own table.

Kliko must show exactly the days and streams the PDFs show.

The oracle was checked twice against a deliberately broken SDK, one that dropped every day ending in 1. In the first run, 4 of 4 homes differed. In the second, with the final oracle, 3 of 4 differed (8 to 10 days missing each). The fourth home had no day ending in 1 in its range, so it was the same either way.

## Served municipality: the main run

One run of `test/live.test.ts` on 14 December 2026, with `KLIKO_LIVE_SAMPLES=30`, paced at one address every 6 seconds (no more than one request a second to either host). It asked for days from that day to 400 days ahead.

| Count | Borsele (0654) |
| --- | --- |
| Tried (random register addresses, additions included) | 29 |
| With a letter or addition | 2 |
| Next year's calendar (`nextYear`) | 29 |
| Pickups this year but none next year (`thisYearOnly`) | 0 |
| No schedule | 0 |
| Answered by another collector (`elsewhere`) | 0 |
| A plain address not found (`missedPlain`) | 0 |
| Failed or flaky | 0 |
| Names not mapped (`unknownTypes`) | none |
| **Same days and streams as the PDFs** | **29 of 29** |
| Different days | 0 |

An earlier run that day, before the oracle's last change (naming icons by picture, see "How it was checked"), gave 28 of 28 with the same days.

**One home without next year.** During the mutation check (4 homes), one home came back `thisYearOnly`: it had December 2026 days, and both Kliko and its PDFs showed nothing for 2027. The cause is likely that its result page links no 2027 file, but that was not checked. Kliko answered correctly: it shows the days Borsele publishes and says how far they reach. It never reports "no pickups" for 2027. A survey of 80 more random addresses (plain and lettered, page links only, counts only) found none linked to 2026 alone (78 linked to 2026 and 2027, 2 linked to 2027 only). So about 1 in 150 homes is in this case.

**The owner's decision (14 December 2026): at most 1 in 30 sampled homes may lack next year's calendar**, as for MijnAfvalwijzer and DeAfvalApp. The live test checks it with the shared rule (`LiveSample.nextYearVerdict`): a nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone. The test's own first version of this check was broken once: with an SDK that read only the current year, 3 of 3 homes lacked next year, and it failed ("expected 90 to be at most 3"). It has since been replaced by the shared rule, which `packages/pdok` tests.

**Plain addresses Borsele does not know.** In the six runs of 28 to 30 homes on 14 to 16 December, 1 of 157 plain addresses (no letter, no addition) was unknown to Borsele: on 16 December, 1 of 29, confirmed against Borsele's own result page. The live test required every plain address to resolve (the owner's decision of 17 December 2026), so a single one failed the night; since the owner's decision of 18 December 2026 such an address is `NotListed`, at most 1 in 30 (see "The rule").

**The nightly of 18 December** (run 50216081100, `KLIKO_LIVE_SEED=926732292`, 6 homes) failed on that rule: "every plain address resolves: expected 1 to equal +0". It was reproduced at the same seed, with the same counts: 6 tried, none with a letter or addition, 4 with next year's calendar, 1 with this year's only, 1 plain address not found, 5 of 5 compared with the same days. The rule failed before the next-year recheck could run. Asked again that day (counts only):
- the home with this year's days only: its result page links 2026 alone, so Borsele had not published 2027 for it;
- the address not found: its result page redirects as unknown, and Borsele's own address form answers "Dit adres kan niet gevonden worden". Borsele's calendar does not have an address the national register lists.

Neither is a fault of Kliko's. The owner decided on 18 December 2026 that such an address is answered as one Borsele does not list (`NotListed`), at most 1 in 30 plain homes in the nightly (see "The rule").

## Neighbours and made-up addresses

- **Neighbours:** 4 random addresses each in Goes (0664) and Kapelle (0678) were asked of Borsele's collector directly. None was found.
- **Made-up addresses:** a number no address has (99999), a letter the address does not have, and an addition are each "not found".

## Waste types

| Name in the file | Type | Borsele's own description (result page) |
| --- | --- | --- |
| Groene container | GREEN | "Groene Container", "GFT-afval" |
| Grijze container | GREY | "Grijze container", "Restafval" |
| Papierinzameling | PAPER | "Papierinzameling", collected in a grey container with a blue lid, or a blue one (`borsele.nl/huisvuilcontainers-algemeen`) |

No other name was seen in the sampled 2026 and 2027 files.

## Put-out rules

Borsele (`borsele.nl/huisvuilcontainers-algemeen`, 14 December 2026): "Zet uw container altijd uiterlijk om 07.30 uur buiten!" The page also says the containers must be off the street by the end of the collection day.

Kliko records this as `SameDay` for all three containers, with no earliest time, because the text states none.

## Known limits

- **A home linked to next year only** (1 of 15 probed, probably a new address) shows next year's days and nothing before them.
- **Additions are never answered with days.** Borsele's calendar knows numbers and letters only; a real unit with an addition is `NotListed` (the owner's decision of 18 December 2026).
- **A home without next year's file** (about 1 in 150; see the main run) shows this year's days only. The live test allows at most 1 in 30, the owner's decision.
- **Goes: about half of the units with an addition are "not found"** (46 of 96 sampled; each confirmed against Goes's own page for that exact unit). Goes's calendar does not know them; Kliko never answers them with the bare number's days (the owner's decision). The owner accepted this rate (the owner's decision of 17 December 2026; it may be revisited).
- **Goes: a plain address Goes does not know** is "not found", checked in the live test against Goes's own result page for that unit in the runs counted here (since 18 December 2026, with Goes's own address form instead; see "How it was checked"): 1 of 24, 2 of 21, 0 of 20 and 0 of 28 plain addresses (no letter, no addition) in the four admission runs of 15 and 16 December, 3 of 93 in all (about 1 in 31). This line used to give 2 of 29, 0 of 24 and 0 of 30, counted over every address tried rather than plain ones, and left one run out. An earlier survey, not recounted here, gave about 1 in 20. The live test allows at most 1 in 20 plain addresses (one in a run of fewer than 20), that observed rate (the owner's decision of 17 December 2026). Borsele answers such an address as `NotListed` instead (the owner's decision of 18 December 2026, above).
- **Goes: a shared GFT container** ("GFT Verzamelcontainer") is shown under its own name as "check with your collector".
- **Goes: a linked year whose file redirects to the home page** (seen at 1 of 45 homes in one survey, then 0 in 88, 53 and 28) makes the answer for that address an error ("unavailable"), never "no pickups". The live test counts it as `upstream302` only when Goes's own link for the same year redirects too (it asks the SDK alone once per year, and every year that failed there must be one the site now redirects), at most 1 in 30 homes (one in a run of fewer than 30), the owner's decision of 17 December 2026; any other failure, or more such homes, fails the run.

## Goes

### Permission and terms: PERMITTED_WITH_CONDITIONS (the owner's decision, 14 December 2026)

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. `afvalkalender.goes.nl` shows it for a postcode and house number, with no login. Goes's own page (`goes.nl/ophaaldagen-afval-en-ledigingen-digid`) sends residents there. |
| Key, login, cookie or CAPTCHA? | No. The result page and the calendar files answer plain GETs. |
| Terms of use? | The proclaimer (`www.goes.nl/cookies-en-proclaimer`), verbatim: "Alle informatie inclusief beeldmateriaal behoort auteursrechtelijk toe aan de gemeente Goes. U kunt de informatie voor persoonlijk (niet commercieel) gebruik overnemen. Wij vragen u het materiaal niet te veranderen en bij verspreiding de bron te vermelden. Voor commercieel gebruik van materiaal van deze website vragen wij u contact met ons op te nemen." |
| `robots.txt`? | Only a sitemap line. Nothing is disallowed. |
| Classification | **PERMITTED_WITH_CONDITIONS**, as for Borsele: non-commercial, every answer credits the Gemeente Goes (the collector's `attribution`), days and names as Goes publishes them. |

### Feasibility probes (random addresses, counts only)

| Asked | Result |
| --- | --- |
| Units with an addition | 15 random: 9 known as `12-3` (number, letter, hyphen, addition), 6 redirected to `/?errorGarbageAddress=true` (2 of those also had a letter). For 8 of the 9 known, Goes did not know the bare number. |
| Units with a letter | 4 random: 3 known as `12A`, 1 unknown |
| The fake postcode `0000ZZ`, an unknown unit | 302 to `/?errorGarbageAddress=true` |
| A year Goes had not published yet (2027, the morning of 14 December), or an unknown address's file | 302 to the home page, never an empty calendar |
| A past year (2025) for a real home | 200, 64 events: past years are kept |
| Names in the files | "Grijze container", "Groene container", "Papierinzameling", "Kerstboom" (one day in January, on a GFT day); some flats "GFT Verzamelcontainer" |
| Homes without kerbside collection | A 200 page with files for each year that list no days. On 15 December, 4 of 4 random such homes had a page without the list of next collections (`class="garbage-dates-list"`), and 23 of 23 homes with days had it |

### The rule

A Goes address is answered only if:

- PDOK's register lists exactly that unit, with the same number, letter and addition;
- Goes's result page for exactly that unit, at the path Goes's own form sends residents to (`/{postcode}-{number}{letter}.html`, an addition after a hyphen without a letter, `-12-3`, and right after a letter, `-12A3`), answers 200 and links calendar files for exactly that unit. The bare number is never asked on a unit's behalf, and a unit Goes does not know is "not found", never the bare number's days (the owner's decision);
- only the redirect to `/?errorGarbageAddress=true` on Goes's own host means "unknown". Any other redirect is an error;
- **a day of another year in a file** is kept only when that year's own file, linked by the page, lists the same day and stream; it is then shown once. Otherwise the answer is an error (the owner's decision, 15 December 2026; Borsele keeps refusing any such day). Collections moved across New Year are a second case since 23 December (see "Collections moved across New Year"). Probes: 1 of 47 random homes had one (its 2026 file listed a 2027 paper day that its 2027 file lists too); in the live runs before this rule, 1 of 26, 2 of 53 and 2 of 27 Goes homes failed on it;
- **an empty file for a linked year** is "no kerbside pickups" only when the page has no list of next collections either (`class="garbage-dates-list"`), so page and file agree; an empty file beside a page that lists collections is an error.

`test/client.test.ts` covers each of these; breaking each once failed its tests (ignoring the redirect's marker: 1; refusing additions at Goes too: 1; dropping the addition from the path: 4; asking the bare number instead: 1; accepting any day of another year: 3; any empty file as no pickups: 1; ignoring the page's list: 1; Borsele accepting a confirmed day of another year: 1).

### How it was checked

The same oracle as Borsele's: Goes's printable calendar, the per-year PDF its result page offers, read without the SDK, with icons named by picture from the result page's next days. Where Goes differs:

- The result page lists a full year ahead per stream without years. The oracle rolls the year forward when a month goes back.
- A moved collection is shown on the page as the old date struck out and the new date added. The PDF draws a marker on the old day. The oracle counts the new day and skips a picture whose days are all struck-out days on the page.
- The page notes the Christmas-tree day inside a GFT line. The oracle counts it as its own stream.
- Every "not found" is checked with the site's own address form (`test/siteForm.ts`), the unit typed as a resident types it (`12A 3`), never the page path the SDK builds: if the form knows it, the run fails. Until 18 December 2026 the check asked the result page at the SDK's own path, which would have agreed with a wrong spelling; on 18 December, counts only, the form gave its "not found" error for every unit the page did not know (8 of 8, three spellings each) and redirected every unit the page knew to its page (6 of 6, with a dash or a space), at Borsele as well (plain, letter and addition). The 8 were the 6 units of the failing nightly of 18 December (`KLIKO_LIVE_SEED=489372504`) and the 2 units the page did not know among 8 random units drawn with another seed; the 6 the page knew were the other 6 of those 8.
- Page and files must agree both ways: every home whose files list days has the list of next collections (`class="garbage-dates-list"`), and no home with that list has only empty files. A template change that drops the list fails the run instead of turning homes into "no pickups". Breaking it once (an oracle that never finds the list) failed 2 of 2 Goes homes with days ("Kliko shows collections, the page lists none").
- Goes draws a home's green container and the shared GFT container with one picture. Each day of a picture that streams with different meanings share is named by exactly the streams the page lists on that day; a day none of them lists fails. Named after the longer stream instead (the first version), green days read as GFT: 3 of 28 resolved units with an addition differed (1 missing and 27 extra, twice; 2 and 2 once), and in each Kliko's extra days all carried the picture and were listed on the page as "groene container". The naming is a pure function (`test/oracleNames.ts`) tested offline: the old rule and a widened one (every shared stream on every day) each failed 5 of 7 tests, and a green day Kliko invents (on a GFT day, or on a day without the picture) or drops is caught.
- One year's meaning never renames another year's days (19 December 2026). A Goes unit moved to the shared GFT container shows its green container's last day and the shared container's days with one picture in the 2026 PDF (two meanings), and only the shared container's in the 2027 PDF (one meaning). The oracle kept the last PDF's meaning for every year, so the 2026 green day read as GFT. That failed the units test of run 50436741226 (19 December, seed 115596358: 1 of 4 resolved units differed, "1 missing, 1 extra"). Its rerun at the seed had the same counts. Run 50469573549 the same day failed with the same verdict (1 of 5); it was not rerun. On that one date the result page itself lists "groene container" and Kliko shows GREEN: Kliko was right. With the fix, the same seed gave 4 of 4 resolved units with the same days. Tested offline: the old rule fails 4 of 4 new tests, the first with the nightly's "1 missing, 1 extra", and the PDF order no longer matters. Where a picture's own year gives it no meaning, it takes the nearest other year's (an earlier one first), whatever order the PDFs come in; a test pins this fallback with three PDFs in every order, and removing it, or letting the last PDF win, fails it.

Since 18 December 2026, each live sample also asks the form about one home Kliko found, which it must know (so a changed form that refuses everything cannot confirm every "not found"), and for every unit with a letter or addition that Kliko found, the form must send the resident to exactly the page the oracle reads that unit's days from. On 18 December, counts only, that held at both sites: at Goes 5 of 5 units with an addition, at Borsele 6 of 6 random units with a letter (the form writes the letter as the oracle does). The live test's source is pinned offline (`test/siteForm.test.ts`), so removing either check fails there.

### The main run

One run of `test/live.test.ts` on 16 December 2026, with `KLIKO_LIVE_SAMPLES=30`, paced at one address every 6 seconds.

| Count | Goes (0664) | Goes, units with an addition |
| --- | --- | --- |
| Tried (random register addresses) | 30 | 10 |
| Next year's calendar (`nextYear`) | 25 | 5 |
| Pickups this year but none next year (`thisYearOnly`) | 0 | 0 |
| No kerbside schedule (`noSchedule`) | 4 | 1 |
| Answered by another collector (`elsewhere`) | 0 | 0 |
| Not found, each checked against Goes's own page | 0 | 4 |
| A linked year's file redirected, the site's own link too (`upstream302`) | 1 | 0 |
| Failed or flaky | 0 | 0 |
| Names not mapped (`unknownTypes`) | none (GFT Verzamelcontainer on purpose) | GFT Verzamelcontainer, on purpose |
| **Same days and streams as the PDFs** | **29 of 29** | **6 of 6** |
| Different days | 0 | 0 |
| Homes with a picture two streams share | 25 | 0 |

Units with an addition, in all samples since the owner's decision on additions: 96 tried, 50 resolved, 46 not found (each confirmed against Goes's own page): 4 of 6, 16 of 30, 22 of 50 and 4 of 10 on 15 and 16 December (two probes in between, of 12 and 20 units, recorded no such counts).

The nightly samples of 6 units since: 2, 3, 1 and 6 not found (17 December twice, 18 December twice), 12 of 24.

### The nightly of 18 December

Run 50268129770 (`KLIKO_LIVE_SEED=489372504`) failed the units test: "Goes answers units with an addition: expected +0 to be above +0". It was reproduced at the same seed: 6 tried, 0 resolved, 6 not found, 0 failed, 0 different, 0 answered elsewhere. No unit was answered with another unit's days.

The test confirmed each "not found" against Goes's result page at the path Kliko itself builds, so it would have agreed with Kliko on a wrong spelling. So Goes's own address form was asked too (counts only). Each of the 6 units, typed three ways (`12-3`, `12 3`, `123`), got the form's "Dit adres kan niet gevonden worden": 18 of 18. Their bare numbers were known for 5 of 6. The 6 units had 6 different postcodes. At about half of all units unknown, 6 of 6 happens about once in 80 nights. Goes's calendar does not know these units; this is not a fault of Kliko's.

**The owner's decision of 18 December 2026: a units sample where none resolves is rechecked.** The live test draws 30 fresh units and judges on those alone; it fails only if none of them resolves either. The guards hold on both samples: no lookup fails, no unit is answered elsewhere or with days other than its own PDFs show. Offline, `test/outcome.test.ts` ("Goes's units with an addition") holds the rule; failing at once on a first sample, or passing a recheck where none resolves, each failed it. At the failing seed (`KLIKO_LIVE_SEED=489372504`) the test now passes: the first 6 units, 0 resolved, so a recheck: 30 fresh units, 19 resolved, 19 of 19 with the same days as their PDFs, 11 not found, 0 failed, 0 different.

### Units with a letter and an addition (19 December 2026)

After #263 the live test asks Goes's own form, for every unit it compares, which page the form sends residents to. At seed 552775197 one unit with a letter and an addition was sent to `12A3` (number, letter and addition run together), while Kliko read `12A-3`. Goes answers both with a 200.

Probe at a fresh seed (731942), 30 random units with a letter and an addition (PDOK lists 224 in Goes), counts only:
- 21 not found;
- 9 found. The form sent all 9 to `12A3`, never `12A-3` (typed with a space; the unit at 552775197 went to the same page typed with a space and with a dash).
- All 9 have an empty calendar on both spellings: no listed collections and no PDF days. Days cannot tell the two pages apart, so this is not proof that they are one unit.

The lead's decision: Kliko reads the page the form gives residents, `12A3`, for a unit with both a letter and an addition. Units with only a letter (`12A`) or only an addition (`12-3`) are unchanged. The live test now also checks that the form's page is the page Kliko reads (the SDK's own path); this check comes with the existing one, that it is the page the oracle reads. No tolerance was added.

With the change (and #281's oracle fix):
- seed 552775197: 6 units, 5 found, 5 of 5 with the same days, 1 not found, 0 failed;
- seed 731942, letter and addition only: 30 drawn, 9 found, 9 of 9 the same (all with no pickups), 21 not found, 0 failed.

Offline, `test/client.test.ts` reads `4A2` and never `4A-2`, even when the fake answers `4A-2` with other days. Reverting the spelling failed 5 tests. `cacheRevision` is 2, so answers stored under the old path are never read again.

Every unit with a letter and an addition that Goes knows had no pickups. Whether Kliko should answer such a unit as "no pickups" is a separate question, for the owner.

### Units with a letter and an addition and an empty calendar: the owner's decision of 20 December 2026

All 9 found units with a letter and an addition (of 30 random ones; 21 not found) have an empty calendar on both spellings. Kliko cannot tell "nothing collected at the door" from "not published for this unit". **The owner's decision:** such a unit is answered "check with your collector", never "no kerbside pickups".

How it is answered:
- The registry's `noDaysPublished` names Goes's calendar.
- The SDK returns one collection it cannot date, with the reason `no_days_published` (a new value of `@kliko/core`'s `UnresolvedReason`, usable by any collector). Its name is "Afvalkalender Goes (afvalkalender.goes.nl): geen ophaaldagen voor dit adres".
- The MCP answer tells the resident that the collector's own calendar publishes no collection days for the address, and never to say nothing is collected. It tells them to check with the collector and to share what the collector said, without their address, on Kliko's issues page.
- `.github/ISSUE_TEMPLATE/what-the-collector-said.yml` asks for the municipality, the kind of address and what the collector said. It has no address field.

What triggers it: a unit with both a letter and an addition, a page without its list of next collections, and every linked file in the range empty. The years read are those of the asked range only. A question about one year whose file is empty is answered `no_days_published` even if the next linked year has days. This is intended: it fails safe ("check with your collector", never "no pickups"), and asking over both years shows the days. A unit with a letter and an addition that has days, an empty file beside a page that lists collections (still unavailable), and every other address are unchanged. A plain home with an empty calendar is still "no kerbside pickups".

Tests:
- `apps/mcp/test/server.test.ts` checks all four tools over the MCP client.
- `test/client.test.ts` checks the SDK.
- Breaking it once each way failed the MCP test: switching the rule off ("no pickups" for the unit), and widening it to every shape (the plain home became "check with your collector").
- Each part of the rule is pinned by an SDK test, each broken once:
  - dropping the letter condition fails (a `12-3` unit with an empty calendar stays "no pickups");
  - dropping the addition condition fails (a `12A` unit likewise);
  - "every file empty" relaxed to "some file empty" fails (a unit with one empty year and days in the other shows its days);
  - dropping the page condition fails (a page that lists collections beside an empty file stays unavailable).

`cacheRevision` is 3, so a stored "no pickups" for such a unit is never read again.

### Put-out rules

Goes (`goes.nl/ophaaldagen-afval-en-ledigingen-digid`, 14 December 2026): "U mag uw container op zijn vroegst de avond voor de dag van lediging aanbieden, vanaf 22.00 uur. De container moet uiterlijk om 07.00 uur 's ochtends op de aanbiedplaats staan."

Kliko records this as `EveningBefore` with the earliest time 22:00 for the grey, green and paper containers. The Christmas tree and the shared GFT container have no rule.

### Waste types

| Name in the file | Type |
| --- | --- |
| Groene container | GREEN |
| Grijze container | GREY |
| Papierinzameling | PAPER |
| Kerstboom | TREE |
| GFT Verzamelcontainer | not mapped: shown under its own name as "check with your collector" (a shared container residents never put out) |

### Units whose addition starts with a letter (21 December 2026)

The nightly run of 21 December 2026 (seed 955131081) failed "Goes's units with an addition": Goes's own form sent one unit to a page other than the one Kliko and the oracle read. The seeded rerun failed the same way (6 units: 2 found, 2 of 2 with the same days, 3 not found, 1 failure). A shape-only probe showed why: the unit has no house letter and an addition that starts with a letter (letter and digits). Kliko read `12-B101`; the form, typed with a space, sends residents to `12B101`. The form-page check came in on 20 December, so this was its first meeting with that shape; before then the oracle compared the hyphen page, which gives the same days.

Probes, counts only:
- The failing unit's two spellings: both known, 54 days each in the window, all 54 the same, the same last day. This is one unit only.
- PDOK alone (Goes, every page read): 2056 units with an addition, 1861 with a letter, 3691 distinct units. 231 have no letter and an addition that starts with a letter (229 a letter and digits, 2 a single letter), at only 7 house numbers. No two distinct units at one postcode and number share a joined spelling (number, letter and addition run together): 0 groups, 0 involving such a unit.

The lead's decision: Kliko reads the page the form gives residents, number, letter and addition joined with a hyphen only between two digits (`12-3`, `12A3`, `12B101`; the registry's `additions` is now `hyphenBetweenDigits`). Only units whose addition starts with a letter change. That spelling can name two units (`12` with addition `A3`, `12A` with `3`; `12` with addition `A`, and `12A`), so a unit whose spelling the register gives another unit too is "not found", and the shared page is never asked, as for MijnAfvalwijzer's joined spelling (#285). It applies to Goes only: Borsele never takes an addition. The live test's oracle spells the form's way too; the form-page check is unchanged. No tolerance was added.

With the change, at seed 955131081: 6 units, 3 found, 3 of 3 with the same days as their PDFs (the letter-first unit among them), 3 not found, 0 failed, 0 different.

Empty calendars at these units (the lead's check, since the owner's decision of 20 December 2026 came from units with a letter and an addition that all had empty calendars): 30 random units with no letter and an addition that starts with a letter (of 231; seed 1200817560), read at the joined spelling with the live test's own classification, counts only: 11 found, all 11 with next year's days and the same days as their PDFs, 0 with an empty calendar, 19 not found, 0 failed, 0 different. With no empty calendar found, `no_days_published` is not extended to them; should one appear, the nightly sample still compares it with its PDFs.

Offline, `test/client.test.ts` reads `7B1` and never `7-B1`, even when the fake answers `7-B1` with other days; two units spelled alike (`8C3`, `9D`) are both not found and nothing is asked; Borsele still finds `2A` beside a unit `2` with addition `A`. Each broken once: the old spelling failed 3 tests (path, `7B1`, spelled alike), dropping the guard failed 1 (spelled alike), applying it to Borsele failed 1. The owner's decision of 20 December 2026 is unchanged: it covers units with both a letter and an addition, and a unit with only an addition that starts with a letter is not one; an empty calendar there stays "no kerbside pickups", as for `12-3`.

`cacheRevision` is 4: the guard can turn an address stored as found into "not found", and the path changes for these units, so the same upstream answers can now give another result and answers stored under revision 3 are never read again.

### Collections moved across New Year (23 December 2026)

Kliko gave no calendar to about one in eight Goes homes with bins (4 of 30 sampled homes, seed `122309701`). Their 2027 file lists residual waste on 30 December 2026, their 2026 file does not, and the rule of 15 December refuses such a day. It is a real collection: the result page strikes out "Vrijdag 1 januari" with "Datum vervalt, nieuwe datum" and gives "Woensdag 30 december".

A day of another year in a Goes file is now also shown when the page says a collection of the same stream moved there from a day in the file's year. The weekday, day and month of both must fit, and they must be at most a week apart. The other year's file is read as well when the page says a collection moved into the range, so 30 December shows when only December is asked for.

The page lists only what is still to come. On 23 December it listed that day's own collection for 6 of 6 homes that had one, so the move is confirmed through the day itself. From the next day nothing confirms it. Such a past day, within a week of the file's year, is then left out instead of refusing the calendar. So a question about a past 30 December does not show that collection, and neither does it show a past day that only the other year's file holds.

A file that still lists the old day of such a move contradicts the page: that is an error too, never both days. Any other day of another year is still an error, and Borsele still refuses all of them.

Breaking each rule once failed `test/client.test.ts`: keeping the day moved away (1); any stream moved away (1); ignoring the page's move (4); refusing a past day (2); showing an unconfirmed past day (2); leaving out today's (1); leaving out any past day (1); any stream (1); never reading the other year for a move (2); always reading it (1); any weekday (2); more than a week (1).

The oracle takes such a day from the page, since no PDF draws it: the 2026 PDF leaves it out and the 2027 PDF cannot hold it.

Live, 30 random homes at each site per seed, counts only:

| Seed | Site | With a calendar | Same days as published | No bins | Not found or not listed | Failed |
| --- | --- | --- | --- | --- | --- | --- |
| `122309701` | Goes | 25 | 25 | 4 | 1 | 0 |
| `122309701` | Borsele | 29 | 29 | 0 | 1 | 0 |
| `122309901` | Goes | 22 | 22 | 5 | 3 | 0 |
| `122309901` | Borsele | 29 | 29 | 0 | 1 | 0 |

The Goes row of seed `122309701` is a rerun of the final rule. The other rows ran on a first version, which differed only for past days and for which years' files it read.

`cacheRevision` is 5: the same files can now give a calendar where they gave an error.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Borsele | 0654 | 2312240 | 10 | 10 | 9 | 0 | 0 | 0 | 0 | 9 | Passed |

## Paper that is always on a green day (26 December 2026)

The nightly run 51889346100 (26 December, seed 744847734) failed for 1 of 6 Borsele homes: "oracle pdf: an icon of a shared picture on a day none of its streams lists". The rerun at the seed failed the same way. The fault was the live test's oracle, not Kliko.

- **Cause:** Borsele's page lists three days a stream. At this home paper is collected every four weeks, always on a green day, so the green picture carried every listed day of both streams and the oracle read it as shared. The first green day after the page's third had no stream to name it.
- **Rule:** a stream that another picture names alone does not share a picture whose other streams cover its days, as far as the page lists them (`test/oracleNames.ts`). Goes's one picture for the green container and the shared GFT container is still shared.
- **Checked:** at the same seed the whole live file passed (10 of 10 tests, both municipalities). Offline, the old rule fails 2 of the 3 new tests, and the rule without its guard fails the third.

No reading of an answer changed, so `cacheRevision` is not bumped.
