# Verification

How each municipality in `src/Registry.ts` was proven or left out, as counts only. No address, address id (`postcode:number:extension`), Irado address text, area code, cookie or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or the feasibility probes, on 14 December 2026 unless dated otherwise (Capelle aan den IJssel again on 24 December), with Irado's 2027 calendar already published.

## Permission and terms

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. Irado's site (`/afvalkalender`) and the Irado App show it for a postcode and house number, with no login. The privacy statement: "We gebruiken je postcode en huisnummer om de juiste afvalkalender of containerlocaties te tonen." |
| Does the calendar need a key, login, cookie or CAPTCHA? | No. `GET /wp-json/wsa/v1/location/address/calendar/pickups` answers without any. It sets a `PHPSESSID` cookie it does not need; the SDK sends none. |
| What is the endpoint? | A route in Irado's public WordPress REST namespace `wsa/v1`, which lists its own routes at `/wp-json/wsa/v1`. Irado's website does not call it: its calendar page is a form posted back to WordPress. |
| Terms of use, API terms, licence? | None for visitors. The [disclaimer](https://www.irado.nl/disclaimer): "De gegevens op deze website zijn uitsluitend bedoeld als algemene informatie en ook met dat doel opgenomen. Aan deze algemene gegevens kunnen dan ook op geen enkele wijze rechten worden ontleend en NV Irado is niet aansprakelijk voor schade als gevolg van mogelijke onjuistheden of onvolledigheden." No reuse clause. The footer's [Algemene Voorwaarden NV IRADO](https://www.irado.nl/files/IRADO_Algemene_voorwaarden.pdf) govern services to an "opdrachtgever" (a business client); its Art. 10 Auteursrecht covers documents Irado gives its clients. The shop terms cover web-shop orders. |
| `robots.txt`? | `User-agent: *` / `Disallow:` (Yoast block): everything allowed; the other block disallows only `/wp-admin/` and WooCommerce paths. The endpoint sends `x-robots-tag: noindex` (indexing, not access). |
| Rate limit? | None published or signalled. Answers took about two seconds. |
| Classification | Unclear: no permission and no prohibition. |
| Decision | **The owner's decision (14 December 2026): proceed, as permitted with conditions.** One lookup and one calendar request per person's question, then Kliko's encrypted cache; an honest user agent (`kliko-irado/0.1.0 (+https://github.com/nkootstra/kliko)`); no address stored; Irado credited on every answer. If Irado objects, the collectors come out (`KLIKO_DISABLED_PROVIDERS=irado` pauses them at once). |

Nothing private is asked for: no waste pass (afvalpas), bulky-waste appointment, report or account.

**Access.** Every request in this file went over ordinary HTTPS with Kliko's own user agent, from a home connection, and got Irado's JSON. Irado answered the same from data-centre networks on 14 December 2026: from Cloudflare Workers (the PR preview's smoke test: lookups and all three calendar tools answered, no block page, no 403) and from GitHub's runners (the live check: every Irado test passed). A later block is handled as an outage: see `.github/live-check.md`.

## Who the municipalities belong to

- **Schiedam (0606), Vlaardingen (0622) and Capelle aan den IJssel (0502): served**, Capelle on the evidence of 24 December 2026 (see "Capelle aan den IJssel" below). Irado collects household waste in all three. Its site has a section per municipality (`/capelle`, `/schiedam`, `/vlaardingen`) with the waste types, the calendar and the put-out rules, and its "Waar woon je?" menu lists them.
- **Voorne aan Zee (1992): not Irado's household waste.** Irado works there since 2026 in the public space only ([irado.nl/voorne-aan-zee](https://www.irado.nl/voorne-aan-zee): "onkruid verwijderen op straten …", "zwerfafval opruimen …", "bovengrondse afvalbakken legen in Hellevoetsluis en Oudenhoorn"). The municipality's own calendar page sends residents to the Reinis-app ("Bekijk wanneer uw afval wordt opgehaald … via de Reinis-app (voorheen AfvalWijzer)", [voorneaanzee.nl/afvalkalender](https://www.voorneaanzee.nl/afvalkalender)). Irado's endpoint knows none of its addresses: 4 of 4 random addresses `{"valid":false}` in the feasibility probe, and 4 of 4 "not found" in the live test. It is not in the registry at all, not even as left out: Kliko answers a left-out municipality with "Irado collects in Voorne aan Zee", which would be untrue. Kliko answers it through Reinis (`packages/reinis`).
- **No overlap.** None of the three was served or left out by another collector in Kliko. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves no municipality is claimed twice.

## The rule

The same rule as Rd4, ROVA and Circulus, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at the expected collector, never at another, and no lookup fails;
- addresses with a bin at the door have pickups after January 2027;
- **no** sampled home has pickups in 2026 but none in 2027;
- every sampled home shows exactly the days and streams **Irado's own website** shows for it. The live test fills in the website's calendar form for each address (a session of its own, from the address PDOK gave, not Kliko's id), reads the month grid with its own parser and stream table, and compares every day and stream from today through the earlier of the last displayed month and the end of the 400-day query;
- every home Kliko answers "no kerbside pickups" has an empty month grid on the website too, counted apart (`emptyOnBoth`, `emptyInKlikoOnly`, which must be 0);
- every address Kliko answers "not found" is unknown to the website as well (`siteFindsKlikoMisses` must be 0);
- every stream Irado dates is mapped, or knowingly left as "check with your collector".

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bunx vitest run packages/irado/test/live.test.ts`, 14 December 2026; Capelle aan den IJssel again with `KLIKO_LIVE_SAMPLES=24`, because none of its first 8 homes had a calendar; then Schiedam and Vlaardingen with `KLIKO_LIVE_SAMPLES=30` (3 seconds between homes), counting empty homes apart (`emptyOnBoth`, `emptyInKlikoOnly`). On 24 December 2026, Capelle aan den IJssel alone with `KLIKO_LIVE_SAMPLES=30` and then 60, on fresh seeds, against its own calendar page (see "Capelle aan den IJssel" below).

### Random addresses

| Municipality | Tried | Next year's pickups | No bin at the door (empty on both) | Not found (website: not found either) | Elsewhere | Failed | Same days as the website |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Capelle aan den IJssel, 14 December (left out) | 8 + 24 | 0 | 6 + 24 | 2 (plain numbers) | 0 | 0 | 6 + 24 of 30 (all empty) |
| Schiedam | 8 | 5 | 2 | 1 | 0 | 0 | 7 of 7 |
| Vlaardingen | 8 | 2 | 5 | 1 (with an addition) | 0 | 0 | 7 of 7 |
| Schiedam, 30 samples | 29 | 15 | 6 (empty on both 6, in Kliko only 0) | 8 (3 plain, 5 with an addition) | 0 | 0 | 21 of 21 |
| Vlaardingen, 30 samples, first run | 30 | 14 | 7 (empty on both 7, in Kliko only 0) | 3 (2 plain, 1 with an addition) | 0 | **6** | 21 of 21 |
| Vlaardingen, 30 samples, again | 29 | 13 | 13 (empty on both 13, in Kliko only 0) | 3 (1 plain, 2 with an addition) | 0 | 0 | 26 of 26 |
| Vlaardingen, 25 December, seed 2512257 | 30 | 13 | 9 (empty on both 9, in Kliko only 0) | 8 (5 plain, 3 with an addition) | 0 | 0 | 22 of 22 |
| Capelle aan den IJssel, 24 December, seed 2412271 | 30 | 2 | 24 (empty on both 24, in Kliko only 0) | 4 (plain numbers) | 0 | 0 | 26 of 26 |
| Capelle aan den IJssel, 24 December, seed 2412273 | 60 | 3 | 50 (empty on both 50, in Kliko only 0) | 7 (2 plain, 5 with an addition) | 0 | 0 | 53 of 53 |

In the second Capelle run of 14 December the empty homes were counted apart: 24 of 24 were empty on Irado's website too (`emptyOnBoth` 24, `emptyInKlikoOnly` 0). The first 30-sample Vlaardingen run failed its "no lookup failed" check: Irado answered 6 lookups with HTTP 503 after every retry (and 1 more recovered on a retry), during the run. Kliko answered each as "can't be read right now", never as "not found" or "no pickups", and every home it did read matched the website. The run was repeated about ten minutes later and passed with none failed. No sampled home had pickups in 2026 but none in 2027. The website's grid ran 13 months (December 2026 to December 2027) for every known address.

### Units with an addition

Irado keeps its own address list, and many units with an addition in the national register are not on it. Sampled among addresses with an addition only:

| Municipality | Tried | Found | Not found by Kliko | Of those, found by the website |
| --- | ---: | ---: | ---: | ---: |
| Capelle aan den IJssel, 14 December | 7 | 0 | 7 | 0 |
| Capelle aan den IJssel, 24 December, seed 2412271 | 30 | 2 (both without pickups; empty on the website too) | 28 | 0 |
| Schiedam | 8 | 4 (1 with pickups, 3 without; same days as the website) | 4 | 0 |
| Vlaardingen | 8 | 0 | 8 | 0 |

The feasibility probe tried each such unit in every spelling (letter and addition together, with a dash, with a space, the addition alone, the letter alone, the bare number): Irado matched none that the exact spelling did not, and ignored only case and separators (`A9`, `A-9`, `A 9` and `a9` were one unit, in 1 Schiedam case). Kliko answers these units "not found", as Irado's own website does, and never with the bare number or another unit. Asking without the suffix never returned a unit's calendar (3 of 3 cases where the unit was known).

### Neighbours

| Municipality | Tried | Not found by Irado |
| --- | ---: | ---: |
| Rotterdam (0599) | 4 | 4 |
| Maassluis (0556) | 4 | 4 |
| Voorne aan Zee (1992) | 4 | 4 |

A made-up house number (99999) and a made-up addition (ZZ9) at a real Schiedam address were both "not found".

**22 December 2026.** The Rotterdam neighbour test failed again with seed `93331159` from [run 51031732477](https://github.com/nkootstra/kliko/actions/runs/51031732477). Irado recognised one plain address out of four. Its API and website calendar both showed zero days. The `Calendar` with PDOK and only the Irado collectors returned `NotCovered` for that address. Recognition by Irado alone does not establish household collection or change routing.

**24 December 2026.** It failed once more, with seed `148142354` from [run 51499206615](https://github.com/nkootstra/kliko/actions/runs/51499206615): one of four Rotterdam addresses is known to Irado, without a day in the next 400. A rerun at the same seed gave the same counts.

The neighbour test still requires four refusals. For unexpected matches it checks the lookup's calendar from today through 400 days ahead, as in the served checks. The report distinguishes matches with and without dates from lookup errors. A match with dates requires checking Irado's website and PDOK routing before drawing conclusions about coverage.

### Breaking the rules once

Each rule's test was checked by breaking the rule: dropping the addition from the extension, reading a block page as "not found", skipping the date cross-check, removing Vlaardingen's GFT rule, mapping `kunststof` silently, reading an address Irado no longer knows as "no pickups", letting the fake fall back to the bare number, and dropping `Upstream.guard` each made unit tests fail. Shifting every day by a week in the SDK made the live test fail on `differentDays` (2 of 2 homes with pickups, against the website).

## Capelle aan den IJssel

**Served on the evidence of 24 December 2026**, as its own entry (`irado-capelle`), so Irado's paper rule for Capelle can be quoted without touching Schiedam.

**14 December 2026: left out.** Irado collects household waste there, and Kliko agreed with Irado's website for every Capelle home it checked: 30 known homes, all empty on both, and 2 plain numbers and 7 units with an addition unknown to both. But not one of 32 random homes had a calendar, so no home with pickups could be compared with the website, and the rule ("addresses with a bin at the door have pickups after January 2027", checked against the website) was not met. It was listed under `excluded` on the Schiedam entry.

**Why it was looked at again.** The municipality's own pages expect homes with minicontainers to have a personal Irado calendar with days ("Kijk in uw persoonlijke afvalkalender van Irado wanneer uw minicontainers worden geleegd rondom de feestdagen.", capelleaandenijssel.nl/openingstijden-feestdagen), and its waste page (capelleaandenijssel.nl/afval: "Irado haalt het afval op in Capelle aan den IJssel.") links Irado's Capelle page, `https://www.irado.nl/capelle/afvalkalender`, not the general `/afvalkalender`. The 14 December runs used the old sampler, which only reached the first 10,000 PDOK rows; PDOK holds 35,518 addresses in Capelle. That this explains why no home with days was found is likely, not proven.

**24 December 2026: the rule met.** The live test, with the oracle now reading Capelle's own page (`/capelle/afvalkalender`), ran at a local commit (08eede3f, never pushed) with Capelle added to `served` inside the `irado-schiedam` entry. The collector code is the same for every entry; only the registry entry (and so the put-out rule) differs, and Capelle has had its own entry since. Two runs on fresh seeds (`KLIKO_LIVE_SAMPLES=30`, then 60; counts in the tables above):

- 90 random homes: 5 with 2027 days, 74 empty on both, 11 unknown to both (6 plain numbers, 5 with a suffix).
- 79 of 79 known homes showed exactly the days and streams of Irado's own Capelle page (`differentDays` 0, `emptyInKlikoOnly` 0, `siteFindsKlikoMisses` 0).
- No lookup failed, none resolved elsewhere, none had pickups this year but none in 2027, and no stream came unmapped. The website's grid ran 13 months for every known address.
- 30 units with an addition (first seed only): 2 empty on both, 28 unknown to both.

**Neighbours.** The Rotterdam neighbour test's failures of 22 and 24 December (see "Neighbours") were one of four Rotterdam addresses that Irado's register knows, asked of the `irado-schiedam` collector directly, with no day in the next 400 (`found without dates`); the `Calendar` with PDOK and only the Irado collectors answered that address `NotCovered`, since no Irado entry serves Rotterdam (Kliko answers Rotterdam through MijnAfvalwijzer, not Irado). Capelle's homes are routed the same way, by PDOK's code 0502, so it has no bearing on Capelle. Capelle's other neighbours, Krimpen aan den IJssel and Zuidplas (both Cyclus, on Opzet), were not checked and are not added: the neighbour list is not every border (Midden-Delfland, which borders Schiedam and Vlaardingen, was never on it) but Rotterdam, the large neighbour of Schiedam and Capelle, and the two municipalities another integration (mampfes' waste collection schedule) lists as Irado's, Maassluis and Voorne aan Zee. No source recorded in this repository lists Krimpen or Zuidplas as Irado's.

**Nightly check.** At the nightly sample of 6 homes, a share of 5 in 90 would find no home with next year's days on about 7 nights in 10. The rule ("at least one home with next year's pickups") stays; instead, for Capelle only, when the night's homes have none with days and none fails a rule, the live test draws one more random home at a time, each compared with Irado's Capelle page like the others, until one has next year's days, up to 80 homes in all (`test/redraw.ts`). Reaching 80 fails the night: at 5 in 90 that is about 1 night in 100 ((85/90)^80), the 1% BurgerPortaal's empty-share check allows itself; a 60-home cap would miss about 3 in 100. A night asks about 19 homes on average (about 110 requests, PDOK and Irado about half each) and at most 80 (about 480, 240 to Irado), 3 seconds apart. A home that fails a rule, or an outage, stops the redraw: the night fails as it is, and an outage is never counted as an empty calendar. The counts row reports `redrawCap` every night and, on a night the redraw ran, `redrawn` and `redrawStop` (from which the nightly summary says "redraw needed", in place of "no schedule for N of M" only when it found a home with days and Kliko and Irado's page agree on every empty home; see "The price of the redraw" below), and per stream how many homes Kliko and the website date it for (`klikoStreams`, `websiteStreams`), so the next run shows which streams Capelle's homes use; the runs of 24 December recorded no stream names, only that none was unmapped.

**Vlaardingen's nightly check, from 25 December 2026.** The nightly run of 25 December (seed 867078600) failed Vlaardingen on "random addresses here resolve with next year's pickups": of 6 homes, 3 were empty on both Kliko and Irado's page and 3 unknown to both (`siteFindsKlikoMisses` 0), so none had days, and every home agreed with the website. A rerun at that seed gave the same counts. One run of 30 homes at a fresh seed (2512257, row above) passed with 13 of 30 with next year's days, the share recorded before. So, as far as these counts show, the night was chance: at 29 of 67 (the rows above before that run) 6 homes miss on about 1 night in 30, and at the nightly runs' own 25 of 66 (19 to 24 December; some of those runs may share a seed, so they are not 11 independent samples) about 1 in 17.

Vlaardingen now has Capelle's redraw with a cap of 12 homes in all (`test/redraw.ts`): only when none of the night's homes has days and none fails a rule, every extra home held to the same rules, and 12 without one fails the night. A home not found (at Irado and on its website alike) counts like an empty one: it neither stops the redraw nor fails the night, so it calls for the redraw and is one of the 12. At 29 of 67 the redraw misses about 1 night in 900 (at the share found on 27 December, below, about 1 in 20). At most 6 homes are added, about 36 requests, on the nights that need them. The test's time limit is unchanged (it is set by Capelle's cap of 80); the 6 extra homes need about 3 minutes of it at most (30 seconds each in the limit's own reckoning).

**27 December 2026: red again, and the share above is too high.** The scheduled run (52093870618, seed 978142946) drew 12 homes and none had days: 9 empty, 3 not found. Irado's website agreed on every home, and a rerun at that seed gave the same counts. No calendar was lost, as far as homes sampled before can show:

| Seed | First drawn | Homes | With days / empty / not found | On 27 December |
| --- | --- | ---: | --- | --- |
| 553180398 | 24 December, nightly | 6 | 2 / 3 / 1 | the same |
| 148142354 | 24 December, nightly | 6 | 2 / 3 / 1 | the same |
| 2512257 | 25 December | 30 | 13 / 9 / 8 | the same |
| 2712622 | 27 December | 30 | 4 / 21 / 5 | |

The likely reason for the higher share is the sampler; that was not tested separately. Until 23 December (#355) it reached only the first 10,000 of the municipality's 41,067 addresses, and all of the 29 of 67 above, and the nightly runs up to that day, were drawn there. Since then, counting only the first 6 homes of each night, 5 of 36 nightly homes and 17 of 60 in the two runs of 30 had days: 22 of 96, about 1 in 4. At that share 12 homes have none on about 1 night in 20, not 1 in 900, and the redraw starts on about 1 night in 5, not 1 in 30. Both are rough: the two runs of 30 differ a lot (13 and 4), and the first alone would fit the old share. This may also be why more homes are not found (see "Open" below), but that was not checked.

The cap stays at 12: raising it would hide more of a real fault, and is the owner's decision. On a red Vlaardingen night, rerun seed 2512257 with 30 homes first. If it no longer gives 13 / 9 / 8 at `holds` 41067, days have really gone.

**The price of the redraw.** It also hides part of a fault the 6 homes would have shown. If half the homes that have days went empty at Irado and in Kliko alike (both agree, so no other rule fails), the share would fall to about 2 in 10: 6 homes would then miss on about 23 nights in 100 (a red night after about 4 nights), 12 homes on about 5 in 100 (after about 19). A fault that empties every home still fails every night. So the redraw is never silent: every night it ran, the nightly summary's signals say "redraw needed" with the municipality, how many first homes had no days and how many homes were drawn in all (`scripts/live-signals.ts`, for Capelle too), a signal and never a verdict. Normally that line appears on about 1 night in 30 for Vlaardingen; under such a fault on about 1 in 4. (These figures assume 29 of 67. At about 1 in 4 homes with days, half of them lost would mean 6 homes miss on about 48 nights in 100 and 12 homes on about 23.) Several in a row are the early sign to look at.

**Open: more homes not found.** The share of random homes Irado does not know (Kliko answers "not found", Irado's website agrees on every one) was 7 of 67 in the rows before 25 December, against 3 of 6 on the night, 8 of 30 in the run at seed 2512257, and about 13 of 66 in the nightly runs of 19 to 24 December. Not explained. It does not break a rule, but it lowers the share of homes with days, and so it makes the redraw run more often.

**Empty calendars: the owner's decision of 24 December 2026.** A Capelle home Irado knows and answers with an empty calendar may be told "no kerbside pickups", as in Schiedam and Vlaardingen (in January, "Kliko does not know", as in all three). In Capelle 74 of 79 known random homes had an empty calendar. The decision covers only that answer: an address Irado does not know is "not found", and an outage or an answer Kliko cannot read is "unavailable", never "no pickups" (`test/http.test.ts`, "Capelle aan den IJssel").

## No bin at the door

A home Irado knows but lists no day for is answered "no kerbside pickups". Irado's own text says that is common, and that the calendar is only for bins at the door:

- The calendar page: "Bekijk wanneer Irado jouw minicontainer of kliko aan huis leegt."
- Capelle aan den IJssel, residual waste ([capelle/afvalsoorten/restafval](https://www.irado.nl/capelle/afvalsoorten/restafval)): "In de wijken zijn boven- en ondergrondse restafvalcontainers geplaatst om je restafval in weg te gooien." and "Heb je een minicontainer voor restafval aan huis, dan kun je daar je restafval in weggooien. Eenmaal per twee weken legen we deze minicontainer."
- Capelle, GFT: "In verschillende wijken in Capelle staan in buurt van de restafvalcontainers bovengrondse containers voor GFT en etensresten." Paper: "In elke wijk staan verzamelcontainers voor oud papier." beside the "Minicontainer voor papier/karton aan huis".
- Schiedam, residual waste: a kliko at home only for "een laagbouwwoning, een woning met een tuin/ achterom of andere grondgebonden woning"; others use the "boven- en ondergrondse restafvalcontainers".
- Vlaardingen, GFT: "Heb je een voor- of achtertuin? Dan is de minicontainer voor gft het door de gemeente aangewezen inzamelmiddel."; residual waste goes in underground containers opened with an afvalpas.

Every such home in the live test had an empty grid on Irado's website as well: each counts under "same days as the website" above, and the second Capelle run of 14 December counted them apart (`emptyOnBoth` 24, `emptyInKlikoOnly` 0).

## Waste types

Streams seen with days: `rest`, `gft`, `papier`, in Schiedam and Vlaardingen. `kunststof` appears in an address's list of streams but never with a day: plastic, metal and drinks cartons go in the residual waste in all three ("Pmd mag voortaan bij het restafval worden weggegooid", Schiedam; "In Capelle gooi je pmd bij het restafval"; "In Vlaardingen gooi je plastic verpakkingen, metalen verpakkingen en drankenkartons bij het restafval"). It stays unmapped; the live test fails if it, or any other unmapped name, comes with a day.

## Put-out rules

Recorded per municipality from Irado's own pages (14 December 2026); the served ones are quoted in `src/Registry.ts`:

- **Vlaardingen, GFT and paper:** "Zet de minicontainer(s) op de ophaaldag tussen 6.00 en 7.30 uur ’s ochtends aan de stoeprand of op de verzamelplaats." (`/vlaardingen/afvalwijzer`): on the day, from 06:00.
- **Capelle aan den IJssel, paper:** "Bied de container voor 7.30 uur op de ophaaldag aan de straat of aanbiedplaats aan." (`/capelle/afvalsoorten/oud-papier`): on the day; no earliest time stated.
- **Schiedam, paper: none.** "Maandagavond: Sveaparken en Woudhoek / Dinsdagavond: Vlinderhoven en Gaarden / Donderdagavond: Schiedam West" are emptied in the evening by schools and associations; "In de overige wijken leegt Irado … ’s ochtends de kliko’s. Bied dan de container voor 7.30 uur aan de weg …". The calendar doesn't say which an address is, so no rule is quoted.
- No time is published for residual waste or GFT in Capelle and Schiedam, or residual waste in Vlaardingen.

## Website calendar range, 1 January 2027

The [1 January check](https://github.com/nkootstra/kliko/actions/runs/53081219646) reported one differing home in each municipality. A repeat with seed `232158740` drew six homes per municipality. The website showed 13 months for all 17 known homes. Both sources missed one address. All day and stream pairs through January 2028 matched. The API listed four additional pairs in February, beyond the website calendar. Schiedam had one, Vlaardingen two and Capelle aan den IJssel one.

The live check counts those later pairs as `unverifiedPairs` per municipality and sample. The summary reports positive counts separately. A difference within the displayed months still fails. A known calendar with fewer than 13 months or an unexpected month sequence also fails. The SDK still returns the published pickups within the requested range.
