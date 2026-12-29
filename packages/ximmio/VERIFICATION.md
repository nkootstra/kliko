# Verification

How each municipality in `src/Tenant.ts` was proven, and why the others are left out. No address appears here: the checks pick random addresses at run time and record counts only.

## The rule

A municipality is listed under a tenant's `served` only when, against the live APIs:

1. random addresses in it (picked from PDOK's address register) resolve at that tenant,
2. none of them resolves at another tenant, and
3. addresses that have a schedule have pickups in the next calendar year (2027).

Addresses without any schedule, now or next year, are counted separately. They are addresses without kerbside pickups, mostly flats that use shared containers, and they are normal.

## How it was checked

- **Tenant codes and hosts** (2026-12-11): every company code found in public sources was tried on every Ximmio host. A live code answers `status: true`; an unknown one answers code 164 (but see "Area Reiniging and ACV were never refused"). Each collector's own website was checked for the code it embeds (`modules.ximmio.com?companyCode=…`); those pages are listed in `sources` in the registry.
- **No address belongs to two tenants** (2026-12-11): all 342 Dutch municipalities, a few random addresses each, asked of every live tenant directly (not through the `Calendar`, which only asks the serving tenant), three passes. No address matched two tenants. This is the evidence that municipality routing is safe.
- **The full stack** (2026-12-12): `test/live.test.ts` with `KLIKO_LIVE_SAMPLES=8` asks PDOK and the SDK, through the `Calendar`, about 8 random addresses per municipality, sent exactly as Kliko sends them. An earlier run found that 7 tenants send coordinates as text, which the SDK could not read; the SDK now decodes only the fields it uses, and a regression test covers that.

The live test passes a municipality when at least one address has pickups next calendar year (since 18 December 2026 a nightly sample with none is rechecked first; see "Next year's pickups: rechecked before failing"), no address has pickups this year but none next year, and no lookup fails. All 43 passed. That `Calendar` never asks a tenant about a left-out municipality is proven by the unit tests; the live run checks that left-out municipalities answer "not covered".

Totals: 328 addresses tried, 264 with 2027 pickups, **0 with pickups this year but none in 2027**, 34 without any schedule, 14 not found (no letter or addition), 16 not found or ambiguous (with a letter or addition). A few PDOK lookups failed and are not counted, which is why some rows tried fewer than 8.

| Municipality | CBS | Tenant | Tried | 2027 pickups | No schedule | Not found (plain) | Not found (letter/addition) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Almelo | 0141 | twentemilieu | 8 | 5 | 2 | 1 | 0 |
| Berkelland | 1859 | twentemilieu | 8 | 5 | 0 | 1 | 2 |
| Borne | 0147 | twentemilieu | 8 | 8 | 0 | 0 | 0 |
| Enschede | 0153 | twentemilieu | 8 | 7 | 0 | 0 | 1 |
| Hengelo | 0164 | twentemilieu | 7 | 6 | 0 | 0 | 1 |
| Hof van Twente | 1735 | twentemilieu | 8 | 7 | 0 | 0 | 1 |
| Losser | 0168 | twentemilieu | 8 | 6 | 0 | 1 | 1 |
| Oldenzaal | 0173 | twentemilieu | 8 | 8 | 0 | 0 | 0 |
| Wierden | 0189 | twentemilieu | 7 | 7 | 0 | 0 | 0 |
| Aalsmeer | 0358 | meerlanden | 8 | 7 | 0 | 1 | 0 |
| Bloemendaal | 0377 | meerlanden | 7 | 7 | 0 | 0 | 0 |
| Diemen | 0384 | meerlanden | 6 | 5 | 1 | 0 | 0 |
| Haarlemmermeer | 0394 | meerlanden | 7 | 6 | 0 | 1 | 0 |
| Heemstede | 0397 | meerlanden | 8 | 7 | 0 | 1 | 0 |
| Hillegom | 0534 | meerlanden | 8 | 8 | 0 | 0 | 0 |
| Lisse | 0553 | meerlanden | 7 | 6 | 0 | 0 | 1 |
| Noordwijk | 0575 | meerlanden | 8 | 5 | 3 | 0 | 0 |
| Asten | 0743 | blink | 7 | 7 | 0 | 0 | 0 |
| Deurne | 0762 | blink | 8 | 5 | 0 | 2 | 1 |
| Gemert-Bakel | 1652 | blink | 8 | 8 | 0 | 0 | 0 |
| Heeze-Leende | 1658 | blink | 8 | 6 | 0 | 0 | 2 |
| Laarbeek | 1659 | blink | 8 | 7 | 0 | 0 | 1 |
| Nuenen, Gerwen en Nederwetten | 0820 | blink | 8 | 8 | 0 | 0 | 0 |
| Someren | 0847 | blink | 8 | 8 | 0 | 0 | 0 |
| Son en Breugel | 0848 | blink | 8 | 8 | 0 | 0 | 0 |
| Delft | 0503 | avalex | 7 | 5 | 2 | 0 | 0 |
| Leidschendam-Voorburg | 1916 | avalex | 7 | 4 | 3 | 0 | 0 |
| Midden-Delfland | 1842 | avalex | 8 | 6 | 2 | 0 | 0 |
| Pijnacker-Nootdorp | 1926 | avalex | 8 | 2 | 5 | 0 | 1 |
| Rijswijk | 0603 | avalex | 7 | 1 | 6 | 0 | 0 |
| Wassenaar | 0629 | avalex | 8 | 7 | 1 | 0 | 0 |
| Gorinchem | 0512 | waardlanden | 8 | 6 | 2 | 0 | 0 |
| Hardinxveld-Giessendam | 0523 | waardlanden | 8 | 6 | 2 | 0 | 0 |
| Molenlanden | 1978 | waardlanden | 8 | 6 | 1 | 1 | 0 |
| Vijfheerenlanden | 1961 | waardlanden | 8 | 6 | 1 | 1 | 0 |
| Hoeksche Waard | 1963 | rad | 7 | 6 | 0 | 0 | 1 |
| Goeree-Overflakkee | 1924 | rad | 6 | 4 | 0 | 1 | 1 |
| Woerden | 0632 | woerdenoudewater | 8 | 5 | 2 | 1 | 0 |
| Oudewater | 0589 | woerdenoudewater | 7 | 7 | 0 | 0 | 0 |
| Almere | 0034 | almere | 8 | 6 | 1 | 1 | 0 |
| Hellendoorn | 0163 | hellendoorn | 8 | 7 | 0 | 1 | 0 |
| Oostzaan | 0431 | oostzaan | 7 | 7 | 0 | 0 | 0 |
| Venlo | 0983 | venlo | 8 | 6 | 0 | 0 | 2 |

"No schedule" means the address resolved but has no pickups at all, this year or next: no kerbside collection. It is high in Rijswijk (6 of 7), Pijnacker-Nootdorp (5 of 8), Leidschendam-Voorburg and Noordwijk (3 of 8 each). For those addresses Kliko answers "no kerbside pickups scheduled" (`calendar_known_until: null`); whether they are all flats with shared containers is not verified.

## Reverified 12 December 2026

Every served municipality, 30 random homes each. The live test now compares every sampled home's days with Ximmio's own answer, read with a separate minimal reader instead of the SDK: in a 6-home run, 193 of 193 homes showed exactly the dates Ximmio publishes, none missing and none extra. This proves Kliko passes on the dates Ximmio's API publishes. It does not check the types or compare with a second source. The test also fails on any dated type no rule maps (only Avalex's `GREENBASKET` is known and left as "check with your collector": Ximmio describes none of its types, and it is not proven to be Delft's small city-centre GFT bin).

A first run seemed to show 2027 published for only some homes in Enschede (7 of 24), Haarlemmermeer (13 of 25) and Heemstede (4 of 26), all ending 7 to 15 January. That was the test, not Ximmio: unlike the other platforms' checks, it counted the Christmas-tree round as a pickup, so a flat whose only entry is the January tree round looked like a home without 2027. Counting only regular bins, as the others do, a rerun of 30 homes each found 0 without 2027 in all three (14 of 14, 16 of 16 and 24 of 24 homes with bins have 2027).

## Avri, added 14 December 2026

Avri collects for Buren (0214), Culemborg (0216), Maasdriel (0263), Neder-Betuwe (1740), Tiel (0281), West Betuwe (1960), West Maas en Waal (0668) and Zaltbommel (0297), the eight municipalities of its joint arrangement (https://lokaleregelgeving.overheid.nl/CVDR722701).

- **Tenant code and host** (2026-12-14): Avri's own calendar page, https://www.avri.nl/nl/inwoners/afval/afvalkalender, embeds company code `78cd4156-394b-413d-8936-d407e334559a`. It answers on `wasteapi.ximmio.com` (`status: true`, message code 107 for the impossible postcode `0000ZZ`) and is unknown (164) on `wasteprod2api.ximmio.com`.
- **Terms.** Avri's disclaimer, https://www.avri.nl/nl/disclaimer (read 2026-12-14), says under "Rechten op inhoud": "Alle teksten, foto's, logo's en andere inhoud op onze website zijn eigendom van Avri. Deze inhoud mag u alleen gebruiken voor persoonlijke, niet-commerciële doeleinden. U mag de inhoud niet kopiëren, aanpassen, of verspreiden zonder toestemming van Avri." Classified as permitted with conditions. **The owner's decision (14 December 2026): proceed.** Kliko asks only about the address a person asked about, with its own user agent, and credits Avri on every answer (a Ximmio answer otherwise names the collector but not its website or that the data is Avri's) ("Calendar from Avri (avri.nl), read by Kliko. Kliko is not affiliated with Avri."). It never crawls, lists or republishes calendars in bulk.
- **Put-out rule**, from https://www.avri.nl/nl/inwoners/afval/aanbiedregels (under "Afval aanbieden in een minicontainer"): "Zet uw container of pmd-zak de avond van tevoren vanaf 18.00 uur of op de ophaaldag uiterlijk 7.30 uur aan de straat." and "Zet de container of zak bij stormachtig weer pas in de ochtend neer (uiterlijk 7.30 uur)." Both sentences are the quoted `instruction`; it reads as `EveningBefore` with `earliest` 18:00. The 07:30 deadline lives only in the quoted text, because `PutOut` has no field for a latest time. Kliko gives it for residual waste, GFT, paper and PMD (`GREY`, `GREEN`, `PAPER`, `PACKAGES`): Avri empties these minicontainers, and PMD bags, at the door. No other type gets it.
- **Waste types.** In a diagnostic of 2026-12-14, 201 random homes resolved at Avri. They were dated for only four Ximmio codes: 0 `GREY` (39 homes), 1 `GREEN` (185), 2 `PAPER` (198) and 10 `PACKAGES` (187, including the high-rise PMD-bag routes). Every one of those pickups carried the rule. Ximmio dates nothing else for Avri:
  - Christmas trees: https://www.avri.nl/nl/nieuws/nieuws-rond-feestdagen-1 says "Kerstbomen levert u gratis in bij de milieustraat. De boom mag ook in kleine stukken in de container voor groente-, fruit- en tuinafval (gft). [...] Culemborg en Maasdriel hebben een inzamelactie voor kerstbomen." Those municipal rounds are not in Ximmio.
  - Textiles go to drop-off containers with the waste pass (https://www.avri.nl/nl/inwoners/afval/scheid-mijn-afval/textiel).
  - Nappies go to special containers (https://www.avri.nl/nl/inwoners/afval/scheid-mijn-afval/luiers-incontinentiemateriaal).
  - Bulky waste and coarse garden waste are collected only by appointment (https://www.avri.nl/nl/inwoners/afval/scheid-mijn-afval/grofvuil, https://www.avri.nl/nl/inwoners/afval/scheid-mijn-afval/groente-fruit-tuinafval).
  
  None of these has a dated type to map.
- **Residual waste is mostly brought, not collected.** Many homes have no residual-waste (`GREY`) pickup, and that is Avri's own arrangement, not missing data. https://avri.nl/nl/inwoners/afval/afvalinzameling/meer-informatie-over-containers: "Grondstoffen zamelen wij in aan huis en restafval brengt u zelf weg. In sommige gevallen is dat anders." The tariffs page, https://avri.nl/nl/inwoners/afval/betaal-mijn-afval/tarieven, puts in the basic rate "één restafvalcontainer of toegang met een afvalpas tot een ondergrondse container voor restafval". https://www.avri.nl/nl/inwoners/afval/scheid-mijn-afval/restafval: "Restafval kan in de ondergrondse container voor restafval of in de container voor restafval die sommige inwoners (uit het buitengebied en kleine dorpen) thuis hebben." For a house in a built-up area (https://www.avri.nl/nl/inwoners/afval/afvalinzameling/woon-huis/woon-huis-binnen-bebouwde-kom), "Dit halen we op aan huis" lists GFT, PMD and paper, and residual waste is under "Dit brengt u zelf weg: met afvalpas (betaald)"; only the rural page (https://www.avri.nl/nl/inwoners/afval/afvalinzameling/woon-huis/woon-huis-buitengebied) lists residual waste under "Dit halen wij op aan huis". In the city centres of Culemborg, Tiel and Zaltbommel, residents bring their waste to shared containers, "Soms is er ruimte voor een eigen gft- of papiercontainer" (https://www.avri.nl/nl/inwoners/afval/afvalinzameling/woon-huis/woon-huis-stadscentrum), so a centre home can still have GFT or paper dates.
- **2027.** The API already held 2027 for every sampled home with a schedule on 14 December, but Avri announced its 2027 calendar for 16 December 2026. The live test was run again on that day; see "Admission run after Avri's 2027 publication" below.

`test/live.test.ts` with `KLIKO_LIVE_SAMPLES=30`, 2026-12-14. Every municipality passed: no lookup failed, none resolved at another collector, no home with a schedule lacks 2027 pickups, every dated type is mapped, and every home that resolved showed exactly the days Ximmio publishes (202 of 202). The last regular pickup listed is between 10 and 31 December 2027.

| Municipality | CBS | Tried | 2027 pickups | This year only | No schedule | Not found (plain) | Not found (letter/addition) | Same days as published |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Buren | 0214 | 30 | 25 | 0 | 1 | 2 | 2 | 26 of 26 |
| Culemborg | 0216 | 30 | 30 | 0 | 0 | 0 | 0 | 30 of 30 |
| Maasdriel | 0263 | 30 | 23 | 0 | 0 | 5 | 2 | 23 of 23 |
| Neder-Betuwe | 1740 | 29 | 24 | 0 | 0 | 3 | 2 | 24 of 24 |
| Tiel | 0281 | 28 | 23 | 0 | 1 | 2 | 2 | 24 of 24 |
| West Betuwe | 1960 | 30 | 26 | 0 | 0 | 2 | 2 | 26 of 26 |
| West Maas en Waal | 0668 | 29 | 25 | 0 | 1 | 0 | 3 | 26 of 26 |
| Zaltbommel | 0297 | 29 | 23 | 0 | 0 | 2 | 4 | 23 of 23 |

Totals: 235 homes tried, 199 with 2027 pickups, 0 with pickups this year but none in 2027, 3 without any schedule, 16 not found (no letter or addition), 17 not found or ambiguous (with a letter or addition). For some municipalities the sampler returned fewer than 30 homes.

**Which addresses go unresolved (diagnostic, 2026-12-14).** This was a separate run of 30 random PDOK addresses per municipality, paced at one request per 1.1 seconds. For each address the diagnostic looked up the BAG purpose and status through PDOK's BAG API. For every miss, it asked Ximmio again with the bare number. Counts only:
- 235 addresses tried: 201 resolved at Avri, 34 not found, 0 ambiguous, 0 elsewhere.
- Every dwelling in use resolved:
  - 186 objects whose only purpose is `woonfunctie` (one of them in use but not yet measured);
  - 9 mixed-use objects in use that include `woonfunctie`, and 1 under renovation;
  - both caravan pitches (standplaatsen) sampled.
- The 34 misses break down as:
  - 3 dwellings still being built ("Verblijfsobject gevormd");
  - 30 non-residential objects: industry 16, office 5, shop 4, gathering 3, lodging 2;
  - 1 houseboat berth (ligplaats).
- What Ximmio holds under the bare number for each miss:
  - nothing, for 21 misses (12 plain, 9 with a letter or addition);
  - only the bare number, for 7 units with a letter or addition. These are non-residential units beside a home. Answering them with the bare number would give another household's calendar, so they stay "not found".
  - other units only, for 6 misses.
  - the same unit with its letter and addition split differently, for 0 misses.
- So the misses are not a gap in Ximmio's lookup. They are addresses without a household calendar of their own. The `AddressRegister` cannot turn any of them into a correct answer: it can only confirm that the address exists, and Ximmio still has no calendar for it.

**Admission run after Avri's 2027 publication (16 December 2026).** `test/live.test.ts` ran with `KLIKO_LIVE_SAMPLES=30` for Avri's eight municipalities, in two parts:
- a first run, with the sampler from before #123, for Buren and Culemborg, which got their 30 homes;
- a rerun on #123's sampler for the other six. Five of them had come back with 28 or 29 homes, and West Maas en Waal had no case in the first run.

Every municipality passed:
- no lookup failed;
- none resolved at another collector;
- no home with a schedule lacks 2027 pickups;
- no dated type is unmapped;
- every home that resolved showed exactly the days Ximmio publishes (201 of 201).

The last regular pickup listed is between 6 and 31 December 2027.

| Municipality | CBS | Tried | 2027 pickups | This year only | No schedule | Not found (plain) | Not found (letter/addition) | Same days as published |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Buren | 0214 | 30 | 27 | 0 | 1 | 1 | 1 | 28 of 28 |
| Culemborg | 0216 | 30 | 26 | 0 | 0 | 1 | 3 | 26 of 26 |
| Maasdriel | 0263 | 30 | 26 | 0 | 1 | 1 | 2 | 27 of 27 |
| Neder-Betuwe | 1740 | 30 | 26 | 0 | 1 | 2 | 1 | 27 of 27 |
| Tiel | 0281 | 30 | 21 | 0 | 0 | 2 | 7 | 21 of 21 |
| West Betuwe | 1960 | 30 | 25 | 0 | 0 | 2 | 3 | 25 of 25 |
| West Maas en Waal | 0668 | 30 | 23 | 0 | 0 | 3 | 4 | 23 of 23 |
| Zaltbommel | 0297 | 30 | 24 | 0 | 0 | 2 | 4 | 24 of 24 |

Totals:
- 240 homes tried;
- 198 with 2027 pickups;
- 0 with pickups this year but none in 2027;
- 3 without any schedule;
- 14 not found (no letter or addition);
- 25 not found or ambiguous (with a letter or addition).

**Every miss checked against Ximmio's own lookup (16 December 2026).** The live test does not record which addresses it missed, so a separate check was run, counts only:
- 30 fresh random PDOK addresses per municipality, 240 in all;
- each one asked through Kliko;
- for each address Kliko answered "not found" or "ambiguous", Ximmio's raw `FetchAdress`, which is the lookup Avri's own calendar page uses, asked by postcode and number, with no code from the SDK.

Results:
- 202 addresses resolved at Avri, and 38 were missed.
- For 0 of the 38 misses does Ximmio hold exactly the unit asked for. So Kliko misses no address that Avri knows.
- What Ximmio holds for the 38 misses:
  - nothing under the postcode and number, for 25 (17 plain, 8 with a letter or addition);
  - only the bare number, for 3 units with a letter or addition;
  - only other units, for 5 with a letter or addition;
  - only other units under a plain number, for 5 plain addresses that Kliko answers as ambiguous. The bare number is not a unit of its own there, so no single household's calendar can be given.

| Municipality | CBS | Tried | Resolved | Ximmio has nothing | Bare number only | Other units only (not found) | Other units only (ambiguous, plain) | Ximmio has the exact unit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Buren | 0214 | 30 | 26 | 2 | 1 | 1 | 0 | 0 |
| Culemborg | 0216 | 30 | 27 | 3 | 0 | 0 | 0 | 0 |
| Maasdriel | 0263 | 30 | 27 | 1 | 0 | 0 | 2 | 0 |
| Neder-Betuwe | 1740 | 30 | 22 | 5 | 2 | 1 | 0 | 0 |
| Tiel | 0281 | 30 | 24 | 5 | 0 | 0 | 1 | 0 |
| West Betuwe | 1960 | 30 | 26 | 2 | 0 | 1 | 1 | 0 |
| West Maas en Waal | 0668 | 30 | 24 | 5 | 0 | 1 | 0 | 0 |
| Zaltbommel | 0297 | 30 | 26 | 2 | 0 | 1 | 1 | 0 |

In the first admission run of 16 December, on the sampler from before #123, Zaltbommel had 5 plain misses of 28. On #123's sampler it had 2 plain misses of 30, and the separate check found 2 plain misses there: 1 that Ximmio has nothing for, and 1 number that Ximmio holds only as other units.

## Next year's pickups: rechecked before failing (owner's decision, 18 December 2026)

The scheduled live run 50268129770 (seed 489372504, 6 samples) failed Haarlemmermeer: 6 tried, 0 with next year's pickups, 5 without a schedule, 1 not found. A repro at that seed drew the same homes and gave the same counts, and so did a second look at those homes later. Meanwhile 18 of 20 fresh Haarlemmermeer homes resolved: 12 had bins with pickups through December 2027, and 6 had only the Christmas-tree round, which the test does not count as a bin. Meerlanden had not moved Haarlemmermeer, and its 2027 calendar was published. In the 12 December rerun only 16 of 30 Haarlemmermeer homes had bins, so a sample of six can hold none.

The owner decided that "random addresses here resolve at this tenant with next year's pickups" gets one recheck. If no home in a nightly sample (fewer than 30 asked for) has next year's pickups, the same test draws a fresh sample of 30 homes with a calendar (`LiveSample.recheckSample`, at most 90 addresses) and judges that sample alone. It fails only if no home there has next year's pickups either. A recheck is never rechecked, and a proof run (30 or more asked for) gets none.

Every other rule still fails at once, on the first sample and on the recheck: a failed lookup, days that differ from Ximmio's own answer, an unmapped type, and a home with pickups this year but none next year. `test/judge.ts` holds the judgement. `test/judge.test.ts` pins three things: the recheck happens, a recheck where no home has bins cannot pass, and the live test is wired through it.


## Empty calendars can be outages: cached five minutes (owner's decision, 18 December 2026)

On 18 December 2026, from about 11:51 to 11:55, every Meerlanden home sampled came back with no pickups: 21 resolved homes in Haarlemmermeer and Heemstede, over every date range tried, including ranges that had returned full calendars minutes earlier. In Heemstede about nine in ten homes have bins. From 11:56 to 12:07 a poll every 33 seconds (two homes, held in memory only) showed full calendars each time. The empty answers looked like successes, so the SDK and the live test's oracle both read them as valid empty calendars. The nightly counts of 12 to 18 December show no other such window in any tenant: no night's count of homes without a schedule was above twice its usual share plus three, and no tenant had half its municipalities with no schedule at all. Those runs sample only about 1% of that time, though, so the window could recur unseen.

Ximmio uses that same empty answer for homes without kerbside bins, so nothing can tell the two apart. Kliko would answer "no kerbside pickups scheduled", and the cache would keep that answer. The owner therefore decided that an empty Ximmio calendar (no pickup at all) is cached for five minutes (`EMPTY_SCHEDULE_FRESH`, set on every Ximmio collector as `emptyScheduleFresh`) and never served stale during an outage. A calendar with any date keeps the usual 12 hours. Five minutes is of the order of the window seen: a wrong answer outlives an outage by at most five minutes, and a flat's real empty answer costs one request per address per five minutes asked.

## Code 164 for a registered tenant is an outage (owner's decision, 19 December 2026)

From 18 to 19 December 2026 the nightly runs failed every lookup at Avri (all 8 municipalities), Waardlanden (4) and Almere (1) with `CollectorUnavailable`, on and off, with no code change in between. On 19 December one seeded rerun per tenant (2 homes per municipality) and targeted probes (2 homes each, counts only) found:

- Every refusal was Ximmio's code 164, "the company code is unknown", inside an HTTP 200 reply: no 429, no 5xx and no timeout.
- Avri answered 164 on every call, to the address lookup and the calendar, on both Ximmio hosts.
- Almere changed from one call to the next: one address was found and its calendar then refused with 164.
- Waardlanden answered normally at that moment (4 of 4 tests passed).
- Twente Milieu, on the same host, answered normally at the same time.
- Avri's own calendar page still embedded the company code in the registry.

Until then the SDK read 164 as an answer, meant for a wrong code in the registry: not transient, never retried. So during such an outage Kliko answered with an error instead of the calendar the cache had kept.

The owner decided that for a tenant in the registry, code 164 counts as transient (for an address lookup at Area Reiniging and ACV, see the exception below). A 164 is retried under the same policy and budget as an HTTP 503, and is reported as `CollectorUnavailable` with `transient: true` and reason `upstreamError`. The cache may then serve its stale answer, under the existing rule: stale data only during an outage, for up to 7 days. Every other rejection (102, 103, 163) is still an answer, never retried and never hidden behind stale data. A code that was really retired still shows up, because the nightly live test fails on it. `test/http.test.ts` pins both sides: a 164 serves the stale calendar, and a 163 does not.

## A unit written in other fields than the register (21 December 2026)

A not-found audit on 20 and 21 December 2026 drew 30 random PDOK addresses in each of the 51 served municipalities (1,530 in all). For every address Kliko answered "not found" or "ambiguous" (193), it listed Ximmio's rows under the postcode and number without the SDK. Ximmio knew 2 of those units, each under another split of the same letters:

- Noordwijk (Meerlanden): PDOK has no letter and an addition of a letter and digits; Ximmio has the letter and the digits in two fields.
- Culemborg (Avri): PDOK has a letter and no addition; Ximmio has no letter and that letter as the addition.

`Collector.selectAddress` compares letter with letter and addition with addition, so both homes were "not found" while Ximmio had a calendar for each. The other 191 were not on Ximmio's list in any spelling. Most are plain numbers with no rows at all, likely non-residential addresses.

The SDK now takes such a unit only when exactly one row reads the same joined, and only when PDOK's register lists no other unit at the number that reads the same under another split (see the README). `cacheRevision` is 2, because a lookup that was "not found" can now be an address.

The live recheck reran the audit seed for those two municipalities: 30 homes each, with the same draws as the audit.

| Municipality | Resolved before | Resolved after | Ximmio still knowing a not-found unit | Resolved homes with exactly Ximmio's days |
| --- | ---: | ---: | ---: | ---: |
| Noordwijk | 22 | 23 | 0 | 23 of 23 |
| Culemborg | 26 | 27 | 0 | 27 of 27 |

"Ximmio's days" are the days its raw calendar publishes, read without the SDK.

## Area Reiniging and ACV were never refused (corrected 23 December 2026)

From 11 to 23 December this page said Ximmio refused ACV's and Area Reiniging's codes to unsigned requests. That was wrong. Every check had used the made-up `0000ZZ`, and these two tenants answer 164, not an empty list, to an address they do not know. The Home Assistant integrations use the same unsigned requests, and one of them reported a live ACV lookup on 22 December, which led to this recheck.

On 23 December, with Kliko's own user agent and no key or signature:

| Request on `wasteapi.ximmio.com` | ACV | Area | Avri (control) |
| --- | --- | --- | --- |
| Address lookup, `0000ZZ` | 164 | 164 | 107, empty |
| Address lookup, real homes | 107, found (2 of 2) | 107, found (2 of 3; 164 for the other) | 107, found (3 of 3) |
| Address lookup, number 99999 at a real postcode | 164 (5 of 5) | 164 (5 of 5) | 107, empty (5 of 5) |
| Calendar, an address id that does not exist | 164, empty list | 107, empty list | 107, empty list |

The user agent made no difference, nor did leaving out the `community` field the integrations send (12 of 12 calendars equal). ACV's page loads Ximmio's module, which signs its requests. The API does not require it, and Kliko does not sign.

ACV refuses that last calendar with 164 too, but with an empty list; a company code that does not exist is refused with 127 and no list.

So 164 alone cannot tell "not found" from "outage". For Area, the calendar of an id that does not exist helps (`refusesUnknown`, see the README): a 164 is "not found" only after three refusals in a row with that calendar answering between each.

For ACV, whose refused calendar still carries a list, that list is the only sign, so the distinction is weaker there.

**This is an exception to the decision of 19 December, approved by the owner on 23 December 2026 for Area Reiniging and ACV.** How that calendar behaves during a real 164 outage has not been seen, and Almere's outage changed from one call to the next. An outage that refuses only address lookups while that calendar keeps answering would read as "not found" for every address not in the cache, for as long as it lasts and up to an hour after. None has been seen, and nothing rules it out. It would never give another home's days or "no pickups".

## Area Reiniging, added 23 December 2026

Area collects in Coevorden (0109), Emmen (0114), Hoogeveen (0118) and De Wolden (1690), and in Borger-Odoorn (1681) from 1 January 2027 ([CVDR763443](https://lokaleregelgeving.overheid.nl/CVDR763443/1)). Who collects in Borger-Odoorn until then was not established, so the registry names no previous collector.

- **Code and host.** Area's calendar page (`area-afval.nl/afvalkalender`) sends this code to `wasteapi.ximmio.com` as an unsigned form post.
- **Terms: `PERMISSION_REQUIRED`.** The [disclaimer](https://www.area-afval.nl/disclaimer) (re-read 2026-12-20), under "Intellectueel eigendom": "Zonder uitdrukkelijke schriftelijke toestemming van N.V. Area Reiniging is het níet toegestaan tekst, fotomateriaal of andere materialen op deze website opnieuw te gebruiken." Area has not given permission.
- **The owner's decision (20 December 2026): proceed, as the Home Assistant integrations do** ("If home assistant can use it, so can we"), as with Omrin and DeAfvalApp. Kliko asks only about the address a person asked about, with its own user agent. **The collector comes out if Area objects.**
- **`PLASTIC` is PMD.** Area's own calendar script labels it "PMD".

The live test, 30 random homes per municipality on two seeds (122309503 and 122309505). Every home's days equal the days Ximmio's raw calendar publishes; Borger-Odoorn is compared from 1 January.

| Municipality | Tried | 2027 pickups | This year only | No schedule | Not found (plain) | Not found (letter/addition) | Same days |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Coevorden | 60 | 43 | 0 | 7 | 4 | 6 | 50 of 50 |
| Emmen | 60 | 48 | 0 | 0 | 3 | 9 | 48 of 48 |
| Hoogeveen | 60 | 53 | 0 | 0 | 3 | 4 | 53 of 53 |
| De Wolden | 60 | 52 | 0 | 2 | 1 | 5 | 54 of 54 |
| Borger-Odoorn | 60 | 38 | 0 | 0 | 3 | 19 | 38 of 38 |

Two faults showed up first and are fixed: `PLASTIC` had no type, and seven Borger-Odoorn homes failed as unreadable because Area lists holiday-park units with an empty address id. Those units have no calendar at Area and are now "not found": 7 of the 22 not found in Borger-Odoorn on the two seeds were such homes in the first sample; the second was not split out.

A separate count of 86 resolved homes in the four current municipalities, over October 2026 to December 2027, found none that loses a waste type in 2027.

## ACV, added 23 December 2026: Renkum and Wijk bij Duurstede

ACV collects in Ede, Renkum, Renswoude, Scherpenzeel, Veenendaal and Wageningen, and from 1 January 2027 in Wijk bij Duurstede ([CVDR757280](https://lokaleregelgeving.overheid.nl/CVDR757280/1)) and Utrechtse Heuvelrug ([heuvelrug.nl](https://www.heuvelrug.nl/nieuwe-afvalinzamelaar)). acv-groep.nl publishes no reuse terms (its sitemap and footer link only `/cookies`; checked 2026-12-20).

The live test on seeds 122309502 (30 homes) and 122309504 (60 homes, only the five that passed the first). Every resolved home showed exactly the days Ximmio publishes.

| Municipality | Tried | 2027 pickups | This year only | No schedule | Not found (plain) | Not found (letter/addition) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Renkum | 90 | 83 | 0 | 0 | 2 | 5 |
| Wijk bij Duurstede | 90 | 84 | 0 | 0 | 2 | 4 |
| Ede | 90 | 69 | 0 | 0 | 5 | 16 |
| Utrechtse Heuvelrug | 90 | 61 | 0 | 10 | 2 | 17 |
| Renswoude | 90 | 75 | 1 | 0 | 7 | 7 |
| Scherpenzeel | 30 | 21 | 1 | 0 | 5 | 3 |
| Veenendaal | 30 | 21 | 2 | 0 | 3 | 4 |
| Wageningen | 30 | 16 | 5 | 3 | 1 | 5 |

ACV's 2027 calendar is incomplete for some homes, and the live test sees that only for pickups still to come this year. Two more counts looked further back:

- **October 2026 to December 2027.** In Ede the gap is in Otterlo: of 23 homes with bins there, each matched to its exact unit, 4 have pickups through 31 December 2026 and none after. (A first count, 7 of 73 across Ede, was wrong: it took the first unit where several share a number. All its short homes were in Otterlo.) Of 78 Renkum homes none lost its pickups, and none lost a waste type.
- **Utrechtse Heuvelrug.** Of 102 homes, 19 had only the Christmas-tree round at ACV. The current calendar on MijnAfvalwijzer lists pickups in 2026 for all 17 of those it could show. Kliko would have told these homes there are no pickups.

A third sample with the final code (seed 122309506, 30 homes each) gave Renkum 26 and Wijk bij Duurstede 28 homes with 2027 pickups, none with this year only, and the same days for all 54.

So Renkum and Wijk bij Duurstede are served and the other six are left out until ACV's calendar is complete. In Wijk bij Duurstede all 57 homes of a separate count had bins in 2027.

### Where the 2027 gaps are (23 December 2026)

290 random homes (seed 122320231), drawn per town, or per 4-digit postcode area in Wageningen and Veenendaal. Each home was matched to its exact unit. Its regular rounds from 1 October to 31 December 2026 were compared with its rounds from February 2027 on. The counts came from an uncommitted script with the same classification as `test/typeSurvey.ts`'s `profile`; the stricter verdict came later.

- **Not municipal rates.** The strata were not drawn in proportion to their addresses: Otterlo got 15 of Ede's 50, and each postcode area 10 (Veenendaal 3906: 5). Wageningen 6703 to 6705 (2,430 of 21,214 addresses) were not drawn.
- **"Lose one"** means 2027 days, but not for every type the home had in 2026.
- **Not found.** A code-164 answer was counted as "not found" without the three refusals the SDK asks for, to save requests.
- **Utrechtse Heuvelrug** has no 2026 days at ACV, which starts there on 1 January 2027.

| Municipality | Drawn | 164 (unconfirmed) | No matching unit | Other | Bins in 2026 | Complete in 2027 | Lose one | None in 2027 |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| Ede, Otterlo | 15 | 1 | 9 | | 5 | 3 | 0 | 2 |
| Ede, seven other places | 35 | 0 | 9 | | 26 | 24 | 2 | 0 |
| Renswoude | 30 | 3 | 1 | 1 new in 2027 | 25 | 25 | 0 | 0 |
| Scherpenzeel | 35 | 3 | 1 | | 31 | 30 | 1 | 0 |
| Veenendaal | 55 | 6 | 5 | 1 no schedule | 43 | 39 | 4 | 0 |
| Wageningen | 60 | 6 | 9 | 2 no schedule | 43 | 22 | 1 | 20 |
| Utrechtse Heuvelrug | 60 | 7 | 7 | | (another collector) | 40 with regular 2027 days | | 6 tree only |

- **Ede.**
  - Both Otterlo homes without 2027 days had only PMD in 2026. Earlier counts found 4 of 23 Otterlo homes with bins without 2027 days.
  - Elsewhere, one home lost rest (Bennekom) and one lost GFT (Ederveen).
  - In Ede town, 3 of 8 calendars for 2027 have PMD without a rest bin.
- **Scherpenzeel.** The home that loses types is a unit; it loses GFT and paper.
- **Veenendaal.** Paper is missing at one home each in 3901, 3902, 3903 and 3905 (10 drawn in each; 3906 got 5), and one of them also loses rest.
- **Wageningen.**
  - Homes without 2027 days per postcode area, of the homes with bins there: 6701 2 of 6, 6702 6 of 6, 6706 2 of 9, 6707 4 of 7, 6708 5 of 7, 6709 1 of 8.
  - All 20 had paper and PMD in 2026. None had a rest bin, and one also had GFT.
  - In 6706, 6707, 6708 and 6709 no 2027 calendar sampled has paper or PMD without GFT. 6702 has no 2027 calendar at all, and in 6701 the counts leave one home open.
  - The municipality is moving flats to shared containers ([wageningen.nl/afval](https://www.wageningen.nl/afval)), but no page says paper and PMD rounds end.
- **Utrechtse Heuvelrug.**
  - Tree-only homes: Driebergen-Rijsenburg 4 of 11 answered, Doorn 2 of 9, and 0 of 26 in Leersum, Maarn, Amerongen and Maarsbergen. Overberg had no answered home: all 6 drawn were units ACV does not list.
  - Of the 40 homes with regular days, 36 have rest, 36 PMD, 38 paper and 38 GFT.
  - ACV writes that the right days have been in its calendar since 15 December 2026 and that residents keep their bins ([acv-groep.nl](https://acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op)). These 6 homes were not compared with the previous collector, so they do not contradict that by themselves. In the earlier count, all 17 tree-only homes that MijnAfvalwijzer could show had 2026 rounds there.
- **ACV in general.** ACV says routes are redrawn from 1 January 2027 and that only the day changes, not how often a bin is emptied ([acv-groep.nl](https://acv-groep.nl/nieuws/vanaf-1-januari-2027-nieuwe-ophaaldagen)). No page explains the gaps.

The nightly live test catches a home without 2027 days only while its last 2026 day is within the 62-day look-back, and it never catches a home that loses one type. `test/rechecks.ts` makes the nightly check "due" for each of the six after 4 January 2027, with no requests. `test/live-survey.test.ts` repeats the type comparison on demand (see `.github/live-check.md`).

### December counts for January's rechecks (27 December 2026)

The committed type survey (`test/live-survey.test.ts`, at `e175d246`), run while 2026 can still be read: if Ximmio drops October to December 2026 on 1 January, the survey ends in "noBaseline" and these counts are the only comparison left. Not an admission run, and none passed. Each run stops at 30 homes with 2026 days; no request was refused.

| Municipality | Seed | Drawn | Complete in 2027 | Lose one | None in 2027 | Not found or no matching unit | Other | Lost types |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Ede | 27120228 | 36 | 27 | 2 | 1 | 6 | | GFT 1, paper 1 |
| Ede, Otterlo only | 27120228 | 61 | 23 | 5 | 2 | 29 | 1 new, 1 no schedule | paper 4, rest 2, GFT 1 |
| Renswoude | 27120339 | 33 | 27 | 2 | 1 | 3 | | GFT 1, paper 1 |
| Scherpenzeel | 27120279 | 36 | 25 | 5 | 0 | 6 | | paper 3, rest 1, PMD 1 |
| Veenendaal | 27120345 | 33 | 28 | 2 | 0 | 3 | | GFT 2 |
| Wageningen | 27120289 | 38 | 18 | 0 | 12 | 8 | | |

- Wageningen's 12 homes had only paper and PMD in 2026, as 19 of the 20 did on 23 December.
- Renswoude had no gap in 25 homes on 23 December and has 3 in 30 now, so one clean sample there is not enough.
- The survey reports no `draws` line, so January's run at the same seed can't be shown to meet the same homes. Compare shares, not homes.
- Utrechtse Heuvelrug has no 2026 days at ACV; its December counts at the previous collector are in [MijnAfvalwijzer's VERIFICATION.md](../mijnafvalwijzer/VERIFICATION.md).

## Oudewater's bins in 2027 (the owner's decision, 24 December 2026)

From 1 January 2027 Woerden's own service collects GFT, PMD and residual waste in Oudewater ([Woerdense Courant, 17 June 2026](https://www.woerdensecourant.nl/nieuws/nieuws/467896/woerden-neemt-afvalinzameling-oudewater-over)). Paper is not part of the takeover. [oudewater.nl/Afval](https://www.oudewater.nl/Afval) (read 24 December 2026) says Christmas trees go out on the day residual waste is collected, Monday 11, Tuesday 12 or Wednesday 13 January 2027.

Live runs on 24 December 2026, between 08:53 and 09:00, under the `ximmio` lock. Counts only. Each home's days in Kliko were compared with Ximmio's raw `GetCalendar` per type.

| Run | Homes | Paper in 2027, no GREEN and no GREY | Also no PACKAGES | Kliko's days equal Ximmio's |
| --- | ---: | ---: | ---: | --- |
| Seed 148142354, same-seed rerun | 6 | 2 | 1 | 2 of 2 |
| Seed 2412264, fresh | 30 | 10 | 6 | 10 of 10 |
| **Pooled** | **36** | **12** | **7** | |

**Proven:**

- In every one of the 12 homes, Ximmio's own API lists no GREEN and no GREY day in 2027. In 7 of them it lists no PACKAGES day either.
- Kliko shows exactly the days Ximmio publishes, per type, both the 2027 count and the last day.
- All 12 homes have paper through December 2027.
- All 12 have the same last 2026 days: GREEN 18 December, PACKAGES 28 December, GREY 31 December.
- 9 of the 10 fresh homes are in the town of Oudewater and 1 is in Hekendorp. 4 of the 10 are units with a letter or an addition, so this is not a flats pattern.

**Inferred, not proven:**

- Woerden has not yet loaded 2027 routes for about a third of Oudewater's addresses.
- Every home with a residual bin gets a residual day in the week of 11 January. That comes from the oudewater.nl sentence, not from Ximmio.
- No page says collection ends for these homes.

The triage report has one inconsistency. Its count says 7 of 12 homes have no PACKAGES, but its impact line says 4 of the 12 keep PACKAGES, where 12 − 7 = 5. The table above uses the counts.

**What Kliko would do without a change.** From 1 January such a home sees only paper, and PACKAGES for some homes. Nothing tells it about its other bins.

**The owner's decision (24 December 2026): Oudewater stays served, and Kliko answers "we don't know" for the types without 2027 days.** It covers Oudewater only and is no general rule: another municipality, or another type, needs a decision of its own. The alternative, moving Oudewater to `excluded` until Ximmio is complete, was not taken. Kliko lists the case under `leftOut` in `Tenant.ts`: Oudewater (0589), GREY, GREEN and PACKAGES, 2027. An Oudewater home whose 2027 calendar has a day of a household bin but none of one of these types gets that type as a collection without further days (`no_further_days`). This is Ermelo's reason and wording (Omrin), checked against the case:

- It is true here. Ximmio's calendar for the address runs past the last day it lists for the type (31 December 2026 for GREY), and Kliko does not know whether the collection goes on, moves or stops. Kliko does not say "it is collected", and `not_published` would say exactly that.
- A home on shared containers that never had a grey bin gets the same notice, because the rule cannot look at 2026, which Ximmio may drop after New Year. "The last day it lists for this collection, if it lists any" covers a home with no day at all. Kliko then claims no bin at the door and no collection, and only sends the resident to the collector or the municipality.

How it decides:

- **Where.** By the municipality the `Calendar` routed the address under (PDOK), passed to every `schedules` call as `municipality`, the next collector's across a switch included. Ximmio's address lookup names only a town, and Hekendorp is in Oudewater. The address id and the cache key do not change. A postcode that lies in both Woerden and Oudewater is routed as Woerden, the first one the tenant serves. That fails towards today's answer, never towards a false notice.
- **Which days.** Ximmio answers only the days asked for, so the rule judges the whole of 2027. A question that touches 2027 is asked over the whole year, and only its own days are returned. A question that ends in 2026 still carries the notice, because `unresolved` always reads the year ahead, as Ermelo's does: "the days it does list hold, also any outside this answer".
- **Merged types.** `GREY_PACKAGES` (Ximmio's `BULKYRESTWASTE`) holds GREY and PACKAGES. `PACKAGESBAG` and `PLASTIC` already read as PACKAGES.
- **What counts as days.** Only a household bin (GREY, GREEN, PAPER, PACKAGES, GREY_PACKAGES) counts. A year with only a Christmas-tree round, or no day at all, says nothing; `knownUntil` covers that case.
- **Cache.** The notice is part of the stored window and does not depend on the clock. A window stored in December is never fresh in January, so it is read again. In an outage it is served stale with the notice. `leftOut` is part of the tenant's cache version, so windows stored before the change are never read for this tenant, and removing the entry later changes the version again. `cacheRevision` stays 3, with the new source hash recorded. Under an unchanged registry entry the same Ximmio answer still gives the same schedule, because the rule exists only where an entry lists it. A bump would also empty the cache of the other 13 tenants days before New Year, leaving them no stale answer during an outage.
- **Going away.** The notice goes away for a home once its stored window is read again after Ximmio dates the type (at most 12 hours). `test/rechecks.ts` makes the nightly check "due" after 4 January 2027. Then rerun 30 fresh Oudewater homes before mid-February, while the look-back still sees December 2026. Remove the entry once `stoppedTypes` shows no GREEN, GREY or PACKAGES: no home that had the type in December lacks it in 2027. Do not wait for `leftOut` 0, because a home that never had a type keeps the notice for good. How many such homes Oudewater has is not known: the report's collapsed counts give only types that stopped (one stopped home may never have had PACKAGES, which would explain 4 versus 5). A clean nightly sample of 6 proves nothing: with a third of homes affected, 6 clean homes happen about one night in eleven.

**Live check.** The verdicts do not change. These homes already pass as "next year" because of their paper, and a home without any 2027 day still fails. At the one tenant with a `leftOut` entry (Woerden and Oudewater) the check now also reads Kliko's notices, and it reads Ximmio's raw 2027 calendar for every sampled Oudewater home, with its own copy of the rule by raw type text, and counts `leftOut` (homes where Kliko names exactly the types the oracle finds) and `leftOutWrong`. `leftOutWrong` must be 0, so a notice in Woerden fails the night, and so does a missing or wrong notice in Oudewater. The oracle reads a home by the municipality Kliko routed it to, not the one it was drawn in, so a home drawn in Oudewater whose postcode is routed as Woerden is never counted wrong; such homes are counted as `routedElsewhere`. Other tenants are covered by offline tests only, and are not asked again each night.

Live run of the live test at this change (commit 594b7442), 24 December 2026, seed 2412265, 30 homes each, under the `ximmio` lock. Counts only. Both passed.

| Municipality | Tried | With 2027 days | With the notice | `stoppedTypes` GREY | `stoppedTypes` GREEN | `stoppedTypes` PACKAGES | `leftOutWrong` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Oudewater (0589) | 30 | 29 | 4 | 4 | 3 | 3 | 0 |
| Woerden (0632) | 30 | | 0 | | | | 0 |

For Woerden only the tries and the notice counts were recorded. Homes affected in Oudewater so far: 12 of 36 on the triage runs and 4 of 30 on this run, 16 of 66 pooled. The seeds are drawn separately, so a home can be in more than one run. Every Oudewater home with the notice had it exactly where the oracle found the types left out, and no Woerden home had one.

## Left out

| Municipality | Tenant | Why |
| --- | --- | --- |
| Haaksbergen (0158) | Twente Milieu | No dates in the API. Rechecked 15 December 2026 with random PDOK addresses (counts only): 8 of 8 resolved with an empty calendar in one run; 5 resolved with no days and 3 were not found in another. On 24 December 2026 Twente Milieu's Haaksbergen page (https://www.twentemilieu.nl/haaksbergen/afval) links four 2027 PDFs, one per stream (residual waste, paper, GFT, packaging). All four were read on 24 December 2026, and each is a drawn zone map with a year grid, with no street list or house-number ranges. Residual waste and packaging share one map of 10 zones over the whole municipality; GFT has 5 other zones, and weekly summer GFT applies only inside the built-up areas. Paper maps only the village, in 7 numbered zones; its date grid uses 4 colours and no zone numbers, and the countryside, Sint Isidorushoeve and Buurse get no paper dates. So an address cannot be placed in a zone, and the PDFs are no per-address calendar. The calendar per address is in Mijn Twente Milieu, which needs registration or a login; the municipality says Twente Milieu's app will have it from mid-2027. |
| Zandvoort (0473) | Meerlanden | No calendar in Ximmio; not in the Meerlanden app. |
| Kaag en Braassem (1884) | Meerlanden | Collected by Cyclus; almost no data in Ximmio. |
| Helmond (0794) | Blink | Ximmio returns every waste type on every day (over 1,100 entries per address). Helmond uses its own app. |
| Voorschoten (0626) | Avalex | The municipality collects its own waste and has its own app. |
| Westland (1783) | own tenant | Moved to HVC; Ximmio holds stale addresses. |

Tenants that moved, whose codes answer 164 on every host: BAR (moved to Burgerportaal), Meppel (moved to mijnafvalwijzer), Reinis (moved to another system).

Westland's code still answers on `wasteprod2api.ximmio.com`, but Westland moved to HVC and Ximmio holds stale addresses (see the table above).

The hosts `wasteapi.2go-mobile.com` (an alias of `wasteapi.ximmio.com`, expired TLS certificate) and `wasteprodapi.ximmio.com` (named in Area's script, self-signed certificate) are not used. No Ximmio host has an IPv6 address.

## Repeating it

```bash
KLIKO_LIVE=1 bunx vitest run packages/ximmio/test/live.test.ts
KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bunx vitest run packages/ximmio/test/live.test.ts   # more addresses
```

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Enschede | 0153 | 2312250 | 30 | 30 | 16 | 0 | 5 | 9 | 0 | 21 | Passed |
| Pijnacker-Nootdorp | 1926 | 2312250 | 30 | 30 | 12 | 0 | 12 | 6 | 0 | 24 | Passed |
| Wassenaar | 0629 | 2312250 | 30 | 30 | 23 | 0 | 6 | 1 | 0 | 29 | Passed |
| Goeree-Overflakkee | 1924 | 2312250 | 30 | 30 | 17 | 0 | 0 | 13 | 0 | 17 | Passed |
| Almere | 0034 | 2312250 | 30 | 30 | 22 | 0 | 7 | 1 | 0 | 29 | Passed |
| Venlo | 0983 | 2312250 | 30 | 30 | 25 | 0 | 5 | 0 | 0 | 30 | Passed |
| Emmen | 0114 | 2312250 | 30 | 30 | 25 | 0 | 1 | 4 | 0 | 26 | Passed |
| Haarlemmermeer | 0394 | 2312251 | 40 | 40 | 22 | 0 | 10 | 8 | 0 | 32 | Passed |
| Delft | 0503 | 2312251 | 40 | 40 | 19 | 0 | 20 | 1 | 0 | 39 | Passed |
| Leidschendam-Voorburg | 1916 | 2312251 | 40 | 40 | 19 | 1 | 18 | 2 | 0 | 38 | Failed, twice with identical counts: 1 home lacks 2027 (no tolerance for Ximmio) |
| Rijswijk (ZH.) | 0603 | 2312251 | 40 | 40 | 14 | 0 | 24 | 2 | 0 | 38 | Passed |
| Leidschendam-Voorburg | 1916 | 2312252 | 100 | 100 | 42 | 0 | 55 | 3 |  | 97 | 0 of 42 lack 2027 (scratch harness; collector not checked) |

Leidschendam-Voorburg, seed 2312252 (fixed beforehand, 100 homes): counted with a scratch harness using the same draws, the live test's classification (regular bins only) and the raw `GetCalendar` oracle, because 100 homes do not fit the live test's 3-minute `FIRST_LIMIT`. The harness did not check which collector each home resolved at, so Elsewhere is not known for it. Pooled, nothing dropped and seed 2312251 counted once: 0 of 4 at admission, 0 of 9 in the wide run of 23 December, 1 of 20 and 0 of 42 tonight, 1 of 75 homes with a calendar lack 2027 (the 42 from the harness, collector not checked). The reverification of 12 December passed but did not record per-municipality counts. One home has pickups in 2026 and none in 2027, and Ximmio's own API lists no 2027 day for it either, so Kliko shows exactly what Avalex publishes. No public statement by Avalex or the municipality that rounds end, move to containers or are published later was found.

**The owner's decision (23 December 2026): Leidschendam-Voorburg stays served.** It is about this one case only, not a tolerance: Ximmio's rule (no home without next year) and the live test stay as they are, so a nightly failure here still fails and goes to the owner. `.github/live-check.md` gives the January recheck at seed 2312251; if that home still has no 2027 days, or another home lacks next year, it goes back to the owner.

## Diemen, 24 December 2026

The nightly run of 24 December ([51499206615](https://github.com/nkootstra/kliko/actions/runs/51499206615), seed `148142354`) failed Diemen (0384, Meerlanden): one home has pickups in 2026 and none in 2027. A rerun at the same seed gave the same counts, and Ximmio's own API lists no 2027 day for that home either. Two fresh samples followed, run from main at `df1ed810` with the full-stack live test. Counts only; regular bins only.

| Seed | Asked | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 148142354 | 6 | 0 | 1 | 4 | 1 | 0 | 5 | Failed, twice with identical counts |
| 2412261 | 60 | 15 | 0 | 39 | 6 | 0 | 54 | Passed |
| 2412264 | 100 | 36 | 0 | 52 | 12 | 0 | 88 | Passed |

Together 1 of 52 homes with a calendar lacks 2027. The second fresh sample was added after the first had passed, to narrow the share; it was not drawn in answer to a failure. More than half of the sampled homes have no kerbside calendar.

**The owner's decision (24 December 2026): Diemen stays served.** As for Leidschendam-Voorburg, this is about this one case only, not a tolerance: Ximmio's rule (no home without next year) and the live test stay as they are, so a sample that draws such a home still fails and has to be looked at.

## One address under two ids (24 December 2026)

A one-off count (seed 2412251, local scratch test, counts only): per served tenant, 30 random PDOK homes plus 15 with a letter or addition, one `FetchAdress` each, and for an address listed under more than one id one `GetCalendar` per id over a year. 14 tenants, 630 homes, 630 Ximmio requests, no refusal.

| | Asked | Listed once | Twice, same calendar | Twice, different calendar | More than twice | Rows, none exactly the unit | Not found | Code 164 | Failed |
|---|---|---|---|---|---|---|---|---|---|
| Random homes | 420 | 391 | 0 | 0 | 0 | 4 | 22 | 3 | 0 |
| Homes with a letter or addition | 210 | 132 | 0 | 0 | 0 | 26 | 43 | 9 | 0 |

No address of the 523 Ximmio lists was listed under two ids (fewer than about 0.6% at 95% confidence). Since then the SDK answers such an address as unreadable, never with the first row's days (`test/duplicates.test.ts`).

Not measured: one home under one id with letter `A` and under another with addition `A` (the same unit split two ways). The count took only rows whose letter and addition were exactly PDOK's, and asked with PDOK's letter, which Ximmio uses as a prefix filter, so a row with the addition `A` and no letter was not counted and often not even returned. The SDK then takes the exact (letter) row without a word; `splitOtherwise` is tried only when no row is exact.
