# Verification

How each municipality in `src/Deployment.ts` was proven, and why the others are left out. No address and no upstream id appears here: the checks pick random addresses at run time and record counts only.

## The rule

A municipality is listed under a deployment's `served` only when, against the live APIs:

1. random addresses in it (picked from PDOK's address register) resolve at that deployment,
2. the deployment reports them in that municipality (`gemeenteId` is the CBS code) and none resolves elsewhere through the `Calendar`, and
3. addresses that have regular bin pickups have them **after January** of the next calendar year (2027), and none has regular pickups that stop in January. Opzet's year calendars run about a week into the next year, so a pickup in early January proves nothing. Christmas-tree and branch rounds, textile runs and mobile drop-off trucks are not regular bins: an address with only those has no kerbside collection of its own. Two exceptions, the owner's decisions: at RWM and at Venray at most 1 in 30 sampled homes with a calendar may lack next year (see "Stein, kept served 14 December 2026" and "Venray, admitted 15 December 2026" at the end of this file).

Addresses without any schedule are counted separately. They are addresses without kerbside pickups (flats with shared containers, offices, holiday homes), and they are normal, unless they cluster in one part of a municipality.

**Detection limit.** Most municipalities were sampled with 6 to 12 addresses. A collector that left 2027 out for a small share of addresses (say under 20%) could be missed; Steenbergen's was caught at 6 samples partly by luck and confirmed at 25. Re-run the live test with a higher `KLIKO_LIVE_SAMPLES` for more certainty. A municipality is left out if its collector has published 2027 for only some addresses: a person there could get an empty calendar that is wrong rather than true.

## How it was checked (2026-12-11 and 2026-12-12)

- **Finding the deployments.** Opzet runs one copy per collector or municipality, each on its own host. Candidate hosts came from public sources (collector websites, and the open-source Home Assistant integrations that list Opzet hosts, read for facts only). Each was probed with the test postcode `0000ZZ` and kept if it answered the Opzet address endpoint with a JSON array.
- **Which municipalities each host knows.** All 342 Dutch municipalities, two random PDOK addresses each, asked of all 28 live hosts directly (not through the `Calendar`): 112 municipalities answered somewhere. Every address answered matched exactly (no plain lookup was ambiguous), and every `gemeenteId` matched PDOK's municipality code.
- **The shape of each reply.** Six random addresses per (host, municipality) pair: field types, unknown stream references, duplicates, how a year's calendar overlaps its neighbours, and whether 2027 is published. No pair broke the decoder. These findings are in the README under "What the live API does".
- **Contested and doubtful municipalities**, asked of every candidate host. The sample size is the sum of each line's counts (25 asked; a few PDOK lookups fail):
  - Kaag en Braassem: Cyclus answered 45 of 50 with a schedule and 3 with none; Meerlanden (Ximmio) answered none. Served by Cyclus.
  - Overbetuwe: Dar has 2027 pickups for 24 of 30, PreZero has calendars for none. Served by Dar; left out at PreZero.
  - Druten (Dar): 22 with 2027, 8 with no schedule. Served.
  - Veere (ZRD): 28 with 2027, 1 with no schedule. Served.
  - Alblasserdam (HVC): 24 with 2027, 5 with no schedule. Served.
  - Texel (HVC, 14 of 14 without a calendar) and Ridderkerk (HVC, 12 of 12): left out.
  - Zundert (Saver): 19 with 2026 pickups but none in 2027, 7 with 2027. Left out then; admitted on 18 December 2026 (see "Zundert, admitted 18 December 2026").
  - Steenbergen (Saver): 4 with 2026 only, 17 with 2027, 3 with none. Left out then; admitted on 14 December 2026 (see the end of this file). The other Saver municipalities had no 2026-only address in 25 (Bergen op Zoom, Halderberge, Roosendaal, Rucphen, Woensdrecht).
  - Rechecked because the live run had more addresses without a schedule than with one: Alkmaar (HVC) 19 with 2027 / 6 none; Den Helder (HVC) 19 / 6; De Ronde Venen (Cyclus) 19 / 4; Stichtse Vecht (Cyclus) 21 / 1; Sliedrecht 18 / 5; Sluis (ZRD) 20 / 4; De Fryske Marren 12 / 11. None had an address with pickups this year only.
- **Where the addresses without a calendar are.** Counted per town (town names only), 40 random addresses each, plus which streams those addresses list:
  - Ouder-Amstel (Cyclus): Ouderkerk aan de Amstel 12 with 2027 and 3 without; Duivendrecht 3 and 12; the Amsterdam-Duivendrecht part 0 and 4 (a second run: 0 and 6). Addresses without a calendar get the deployment's generic list of streams, with no dates, so the API cannot say whether an address has no kerbside pickups or is missing. Because they cluster in one part of the municipality, Ouder-Amstel was left out until 15 December 2026, when the cluster was shown to be Duivendrecht's flats (see "Ouder-Amstel, admitted 15 December 2026").
  - De Fryske Marren: spread over 14 towns, heaviest in the watersport villages (holiday parks), and no town with none at all. It stays served.
- **The years production asks for.** The cache asks each collector for the first of the month plus 430 days, which today is 2026 to 2028. One random address on each serving host was asked for `kalender/2028`: all 25 answered HTTP 200 with a JSON array, empty or not (De Fryske Marren on a second try; its 39 addresses in the town check all did too). None failed, so a year not yet published does not break the calendar.
- **The full stack.** `test/live.test.ts` with `KLIKO_LIVE_SAMPLES=8` asks PDOK and the SDK, through the `Calendar`, about eight random addresses per served municipality, sent exactly as Kliko sends them; then checks that every left-out municipality never reaches the deployment that leaves it out, and that `0000ZZ` is not found at every host.

## Results of the full-stack run

The first run (6 samples per municipality) counted any 2027 pickup, which the January overlap could satisfy. It was replaced by the strict rule above and run again with `KLIKO_LIVE_SAMPLES=8` on 2026-12-12.

Totals: 684 addresses tried, 535 with regular pickups after January 2027, **2 with regular pickups that stop in January**, 147 without regular bin pickups, 0 not found, 0 resolved at another collector.

- Veere (ZRD) had one of the two. Asked again with 20 addresses: 6 of the 15 with a calendar stop in January 2027, so ZRD has published 2027 for only part of Veere. **Left out.** The other six ZRD municipalities, 20 addresses each, had none stopping in January.
- Peel en Maas had the other, which was a test mistake: its Christmas-tree drop-off stream is unmapped on purpose and was counted as a bin. With 25 addresses, 22 have pickups after January (Peel en Maas has published into 2029) and 3 have none. Served; the test now ignores that stream too.

Every left-out municipality's check passed: its addresses never reach the deployment that leaves it out, and a municipality nobody serves answers "not covered".

| Municipality | CBS | Deployment | Tried | After Jan 2027 | Stops in Jan | No regular pickups | Not found (plain) | Not found (letter/addition) | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Alblasserdam | 0482 | hvc | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Alkmaar | 0361 | hvc | 7 | 4 | 0 | 3 | 0 | 0 | served |
| Beverwijk | 0375 | hvc | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Den Helder | 0400 | hvc | 8 | 4 | 0 | 4 | 0 | 0 | served |
| Dordrecht | 0505 | hvc | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Drechterland | 0498 | hvc | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Enkhuizen | 0388 | hvc | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Heemskerk | 0396 | hvc | 7 | 4 | 0 | 3 | 0 | 0 | served |
| Hendrik-Ido-Ambacht | 0531 | hvc | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Hollands Kroon | 1911 | hvc | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Hoorn | 0405 | hvc | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Koggenland | 1598 | hvc | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Lelystad | 0995 | hvc | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Medemblik | 0420 | hvc | 7 | 6 | 0 | 1 | 0 | 0 | served |
| Noordoostpolder | 0171 | hvc | 8 | 4 | 0 | 4 | 0 | 0 | served |
| Opmeer | 0432 | hvc | 7 | 7 | 0 | 0 | 0 | 0 | served |
| Papendrecht | 0590 | hvc | 6 | 3 | 0 | 3 | 0 | 0 | served |
| Schagen | 0441 | hvc | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Stede Broec | 0532 | hvc | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Velsen | 0453 | hvc | 6 | 6 | 0 | 0 | 0 | 0 | served |
| Waterland | 0852 | hvc | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Westland | 1783 | hvc | 7 | 7 | 0 | 0 | 0 | 0 | served |
| Wormerland | 0880 | hvc | 6 | 3 | 0 | 3 | 0 | 0 | served |
| Zaanstad | 0479 | hvc | 8 | 4 | 0 | 4 | 0 | 0 | served |
| Zeewolde | 0050 | hvc | 8 | 4 | 0 | 4 | 0 | 0 | served |
| Zwijndrecht | 0642 | hvc | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Berg en Dal | 1945 | dar | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Beuningen | 0209 | dar | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Druten | 0225 | dar | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Gennep | 0907 | dar | 7 | 6 | 0 | 1 | 0 | 0 | served from 1 January 2027 (see below) |
| Heumen | 0252 | dar | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Mook en Middelaar | 0944 | dar | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Nijmegen | 0268 | dar | 6 | 6 | 0 | 0 | 0 | 0 | served |
| Overbetuwe | 1734 | dar | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Wijchen | 0296 | dar | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Bodegraven-Reeuwijk | 1901 | cyclus | 7 | 6 | 0 | 1 | 0 | 0 | served |
| De Ronde Venen | 0736 | cyclus | 5 | 5 | 0 | 0 | 0 | 0 | served |
| Gouda | 0513 | cyclus | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Kaag en Braassem | 1884 | cyclus | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Krimpen aan den IJssel | 0542 | cyclus | 6 | 2 | 0 | 4 | 0 | 0 | served |
| Krimpenerwaard | 1931 | cyclus | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Montfoort | 0335 | cyclus | 8 | 3 | 0 | 5 | 0 | 0 | served |
| Nieuwkoop | 0569 | cyclus | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Stichtse Vecht | 1904 | cyclus | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Uithoorn | 0451 | cyclus | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Waddinxveen | 0627 | cyclus | 6 | 5 | 0 | 1 | 0 | 0 | served |
| Zuidplas | 1892 | cyclus | 8 | 5 | 0 | 3 | 0 | 0 | served |
| 's-Gravenhage | 0518 | denhaag | 7 | 5 | 0 | 2 | 0 | 0 | served |
| Alphen aan den Rijn | 0484 | alphenaandenrijn | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Cranendonck | 1706 | cranendonck | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Lingewaard | 1705 | lingewaard | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Vlissingen | 0718 | middelburgvlissingen | 7 | 5 | 0 | 2 | 0 | 0 | served |
| Peel en Maas | 1894 | peelenmaas | 8 | 6 | 1 | 1 | 0 | 0 | served |
| Arnhem | 0202 | prezero | 7 | 5 | 0 | 2 | 0 | 0 | served |
| Teylingen | 1525 | prezero | 7 | 6 | 0 | 1 | 0 | 0 | served |
| Purmerend | 0439 | purmerend | 7 | 6 | 0 | 1 | 0 | 0 | served |
| Schouwen-Duiveland | 1676 | schouwenduiveland | 7 | 6 | 0 | 1 | 0 | 0 | served |
| Sliedrecht | 0610 | sliedrecht | 7 | 5 | 0 | 2 | 0 | 0 | served |
| Haarlem | 0392 | spaarnelanden | 6 | 3 | 0 | 3 | 0 | 0 | served |
| Zandvoort | 0473 | spaarnelanden | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Súdwest-Fryslân | 1900 | sudwestfryslan | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Voorschoten | 0626 | voorschoten | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Bergen (NH) | 0373 | mijnafvalzaken | 7 | 6 | 0 | 1 | 0 | 0 | served |
| Castricum | 0383 | mijnafvalzaken | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Heiloo | 0399 | mijnafvalzaken | 8 | 4 | 0 | 4 | 0 | 0 | served |
| Uitgeest | 0450 | mijnafvalzaken | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Beek | 0888 | rwm | 7 | 6 | 0 | 1 | 0 | 0 | served |
| Echt-Susteren | 1711 | rwm | 6 | 6 | 0 | 0 | 0 | 0 | served |
| Sittard-Geleen | 1883 | rwm | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Stein | 0971 | rwm | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Hulst | 0677 | zrd | 7 | 5 | 0 | 2 | 0 | 0 | served |
| Kapelle | 0678 | zrd | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Noord-Beveland | 1695 | zrd | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Reimerswaal | 0703 | zrd | 7 | 7 | 0 | 0 | 0 | 0 | served |
| Sluis | 1714 | zrd | 7 | 5 | 0 | 2 | 0 | 0 | served |
| Tholen | 0716 | zrd | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Veere | 0717 | zrd | 8 | 6 | 1 | 1 | 0 | 0 | left out |
| Etten-Leur | 0777 | afvaldriexbeter | 8 | 6 | 0 | 2 | 0 | 0 | served |
| Bernheze | 1721 | afvalstoffendienst | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Heusden | 0797 | afvalstoffendienst | 8 | 8 | 0 | 0 | 0 | 0 | served |
| 's-Hertogenbosch | 0796 | afvalstoffendienst | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Vught | 0865 | afvalstoffendienst | 8 | 7 | 0 | 1 | 0 | 0 | served |
| De Fryske Marren | 1940 | defryskemarren | 7 | 2 | 0 | 5 | 0 | 0 | served |
| Geertruidenberg | 0779 | geertruidenberg | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Dantumadiel | 1891 | offalkalinder | 7 | 7 | 0 | 0 | 0 | 0 | served |
| Noardeast-Fryslân | 1970 | offalkalinder | 7 | 7 | 0 | 0 | 0 | 0 | served |
| Bergen op Zoom | 0748 | saver | 5 | 2 | 0 | 3 | 0 | 0 | served |
| Halderberge | 1655 | saver | 8 | 7 | 0 | 1 | 0 | 0 | served |
| Roosendaal | 1674 | saver | 8 | 5 | 0 | 3 | 0 | 0 | served |
| Rucphen | 0840 | saver | 8 | 8 | 0 | 0 | 0 | 0 | served |
| Woensdrecht | 0873 | saver | 8 | 7 | 0 | 1 | 0 | 0 | served |

## How far 2027 is published

Every served municipality was also checked for how far its calendar reaches (8 addresses each; last date per bin type):

- 77 publish through December 2027 or later.
- **Dar (all 9 municipalities) and Saver (Bergen op Zoom, Halderberge, Roosendaal, Rucphen, Steenbergen, Woensdrecht) publish only through March 2027**, for every bin type. They stay served: what they publish is right, every answer carries `calendar_known_until` (the end of March), and the cache picks up later quarters within 12 hours of publication. If they stop publishing, take them out.

## Why some addresses have no calendar

Addresses without regular pickups were looked up in BAG, the national building register (use, status, building), in the 31 municipalities with the most of them, 15 random addresses each. Of 127 such addresses:

| Reason | Count |
| --- | --- |
| Not a home (industry 23, hotel/holiday 8, shop 7, office 5, meeting place 4, other 2) | 49 |
| A flat in a building with 5 or more units (shared containers) | 33 |
| Not built yet (BAG status "gevormd") | 17 |
| A mooring or caravan pitch, not a building | 11 |
| Under renovation | 1 |
| A house (10) or a building with 2 to 4 units (6) | 16 |

Of the addresses *with* a calendar, 85% are single houses. The 16 houses without one cluster in a few neighbourhoods (Beverwijk's Broekpolder, Alkmaar's historic centre, IJmuiden-Noord) rather than spreading over a municipality, which fits areas served by underground containers. The collectors' own web calendars use the same API, so they show the same. Kliko describes an empty calendar as "no kerbside pickups are scheduled at this address (often flats that use shared containers)". No municipality is left out for this. Ouder-Amstel was, until its gaps in Duivendrecht were shown to be flats, which the municipality says have no kerbside bin (see "Ouder-Amstel, admitted 15 December 2026").


### A nightly sample of only such homes (17 December 2026)

The nightly check of 17 December (run 49966442542, issue #130) failed Beverwijk with 6 of 6 sampled addresses without a calendar, so `nextYear` was 0. The run was not seeded, so those homes cannot be drawn again. Its five earlier nights had 1, 4, 4, 3 (of 5) and 4 of 6 such homes, and the next night 3 of 6. A local run of 30 (seed 20261217) had 16 without a calendar and 14 with 2027 pickups, none with 2026 only, and 30 of 30 the same days as HVC's own API, read without the SDK. Over those 71 draws, 41 had no calendar (58%); at that rate six of six happens about one night in thirty, so the failure was the sample, not HVC. Other HVC municipalities come close (Zaanstad 0479: 5 of 6 on the next night). The live test now treats a nightly sample with no home to judge as one that cannot judge: it earns one recheck, the same fresh draw the 1-in-30 deployments use, judged by the deployment's usual rule, and fails as `noHomes` if the recheck finds no home with a calendar either (`test/judge.ts`). No tolerance changed.

## Deployment status

| Status | Deployments |
| --- | --- |
| Verified active, serving | 30 (103 municipalities): afvaldriexbeter, afvalstoffendienst, alphenaandenrijn, best, cranendonck, cyclus, dar, defryskemarren, denhaag, gad, geertruidenberg, hvc, lingewaard, middelburg, middelburgvlissingen, mijnafvalzaken, offalkalinder, peelenmaas, prezero, purmerend, rwm, saver, schouwenduiveland, sliedrecht, spaarnelanden, sudwestfryslan, venray, voorschoten, waalre, zrd |
| Migrated away from Opzet | Reinis's former host answers 404 HTML. Reinis is not on Ximmio any more either. |
| Gone | Berkelland's former Opzet host refuses connections. Berkelland stays with Twente Milieu (Ximmio). |

## Left out

| Municipality | CBS | Deployment | Why |
| --- | --- | --- | --- |
| Texel | 0448 | hvc | No address has a calendar. |
| Ridderkerk | 0597 | hvc | No address has a calendar at HVC. BAR Afvalbeheer collects there, not HVC (the municipality's afval page, https://www.ridderkerk.nl/direct-regelen/wonen-leefomgeving-verbouwen/leefomgeving/afval/, read 14 December 2026, links https://www.bar-afvalbeheer.nl/afvalkalender). BAR Afvalbeheer's site answered Kliko's user agent with 403. Since 17 December 2026 Kliko serves Ridderkerk through BAR-Afvalbeheer's BurgerPortaal calendar (see `packages/burgerportaal/VERIFICATION.md`, "BAR-Afvalbeheer"); it stays left out here. |
| Oudewater | 0589 | cyclus | Calendar ends in 2026; served by Woerden (Ximmio) from 2027. |
| Wijk bij Duurstede | 0352 | prezero | No 2027 at PreZero. ACV collects from 1 January 2027 and publishes its calendar in its app and on acv-groep.nl (seen 2026-12-15), but Kliko can't read ACV's Ximmio tenant (see `packages/ximmio/VERIFICATION.md`). |
| Overbetuwe | 1734 | prezero | No calendars; Dar collects there. |
| Borsele, Goes, Terneuzen | 0654, 0664, 0715 | zrd | No address has a calendar. Terneuzen is served through Afvalhulp since 14 December 2026 (`packages/mijnafvalhulp`). Borsele and Goes are served from their own calendar files (`packages/icalendar`). |
| Middelburg, Vlissingen, Schouwen-Duiveland | | zrd | No calendars at ZRD; they publish their own (all three are served there: Middelburg at the shared host through 2026 and its own from 2027, see below). |
| Oisterwijk | 0824 | afvalstoffendienst | Afvalstoffendienst collects until 3 January 2027; from 4 January 2027 BAT (Brabants Afval Team) collects, and Kliko serves it through BurgerPortaal from that day (https://www.oisterwijk.nl/afval/afvalkalender, read 14 December 2026; BAT's admission in `packages/burgerportaal/VERIFICATION.md`). |
| Veere | 0717 | zrd | 2027 published for only some addresses. |

Re-run the live test once a collector publishes 2027, and move the municipality to `served` when it passes.

**De Ronde Venen and Stichtse Vecht before 1 January 2027.** Cyclus takes both over from PreZero on 1 January 2027, and Kliko already serves them through Cyclus, so December 2026 is answered from Cyclus's copy of the PreZero calendar. Compared with MijnAfvalwijzer (the calendar residents use until then), the December days matched for 34 of 35 comparable homes (26 of 26 in Stichtse Vecht, 8 of 9 in De Ronde Venen); the 35th lacks two December days MijnAfvalwijzer lists. A Cyclus `starts` entry from 2027-01-01 would turn December into a gap naming PreZero, removing correct days for the 34 to protect the one, so they are left as served without a date (team-lead's call on 15 December 2026, for the owner to review). From 1 January 2027 Cyclus is the collector and the question no longer arises.

## PreZero, reverified 12 December 2026

PreZero said in March 2024 that it would stop collecting household waste for municipalities; it honours running contracts but does not extend them ([Teylingen council letter](https://teylingen.bestuurlijkeinformatie.nl/Document/View/177752d9-6af5-4601-bc20-d58342b37b17), [Arnhem council letter](https://arnhem.bestuurlijkeinformatie.nl/Document/View/cc88cd81-82df-4cd2-9da5-4b93aeb35d39)). Its one Dutch calendar host is `inzamelwijzer.prezero.nl`; the legacy SUEZ hosts no longer resolve.

**Which municipalities the host is set up for.** `GET /rest/gemeentesettings/{code}` for all 342 municipality codes (no address sent) answered for 14. Random addresses from PDOK, asked at PreZero alone (`KLIKO_LIVE_CANDIDATES`, 12 per municipality):

| CBS | Municipality | `kalender` | Known at PreZero | With a calendar | Who collects (source) | Kliko |
| --- | --- | --- | --- | --- | --- | --- |
| 0202 | Arnhem | true | 28 of 28 | 23 with 2027 | PreZero until 30 June 2027, then ROVA | served by PreZero, handed over after 2027-06-30 |
| 1525 | Teylingen | true | 27 of 28 | 22 with 2027 | PreZero, to December 2029 | served by PreZero |
| 0352 | Wijk bij Duurstede | false | 28 of 28 | 25 with 2026 only, 3 none | PreZero until 31 December 2026, then ACV ([CVDR757280](https://lokaleregelgeving.overheid.nl/CVDR757280/1), [ACV](https://acv-groep.nl/vanaf-1-januari-2027-halen-wij-jouw-afval-op)) | excluded: no 2027 at PreZero, nor on MijnAfvalwijzer (29 of 29 sampled homes 2026 only) |
| 1734 | Overbetuwe | true | 12 of 12 | 0 | Dar since 2026 | served by Dar; excluded at PreZero |
| 0907 | Gennep | true | 1 of 12 | 0 | Dar from 2027 ([Gennep](https://www.gennep.nl/dar-regelt-vanaf-2027-uw-afvalinzameling)) | served by Dar from 1 January 2027 |
| 0317 | Eemnes | true | 0 of 11 | 0 | GAD since 1 July 2026 | served by GAD (admitted 17 December 2026) |
| 0226 | Duiven | true | 0 of 12 | 0 | Circulus since 2025 | not covered |
| 0275 | Rheden | true | 0 of 12 | 0 | Circulus since 2026 | not covered |
| 0889 | Beesel | true | 0 of 12 | 0 | RDM since March 2025 | not covered |
| 0893 | Bergen (L) | true | 0 of 11 | 0 | Remondis since March 2025; PreZero only chemical waste ([CVDR735871](https://lokaleregelgeving.overheid.nl/CVDR735871/1)) | not covered |
| 0293 | Westervoort | false | 0 of 12 | 0 | Circulus since 2025 | not covered |
| 1581 | Utrechtse Heuvelrug | false | 0 of 11 | 0 | Remondis until 31 December 2026, then ACV ([heuvelrug.nl](https://www.heuvelrug.nl/nieuwe-afvalinzamelaar), seen 2026-12-14) | not covered |
| 1705 | Lingewaard | false | 0 of 12 | 0 | Remondis (its own Opzet host) | served by Gemeente Lingewaard |
| 0431 | Oostzaan | false | 0 of 11 | 0 | GP Groot | served by Ximmio |

Arnhem and Teylingen, 30 random addresses each: no failure, none resolved elsewhere, none with 2026 pickups only; every listed calendar runs to 10 to 14 January 2028. Teylingen per town, 12 each: Sassenheim 12 with 2027 pickups, Voorhout 10 (2 without a calendar), Warmond 9 (3 without).

**Other municipalities PreZero collects in today**, found in municipal regulations and news, not on its host: De Bilt (ROVA from 2027), Borger-Odoorn (Area from 2027; not covered), Stichtse Vecht and De Ronde Venen (Cyclus from 2027; Kliko already serves both through Cyclus, whose API has their December 2026 and 2027 pickups: 11 of 12 and 9 of 11 sampled homes; their December days are compared under "De Ronde Venen and Stichtse Vecht before 1 January 2027" above). PreZero collects only single streams (glass, paper, chemical waste) in a few more; those are not household calendars.

**Waste types.** Every dated PreZero stream maps to a bin, a Christmas-tree round or a drop-off. Arnhem's "De Milieubak" (`suez-transport`) was `Unknown`, which counts as a bin to put out; PreZero's own stream text describes a vehicle residents bring small bulky waste to, three or four times a year per neighbourhood, so it is now `MOBILE_DROP_OFF`, for PreZero only. "Inleveren citybin" (`kca-logo`) is mapped `KERBSIDE` (since a5837151, 12 December 2026; see the table below): a bin under PreZero's own name (`OtherKerbside`), shown as something to put out, because PreZero's text tells residents to put their old 40-litre citybin out at the road on that day to be taken away. Until 25 December the live test counted it as a regular bin, as it counts every mapped kerbside type: it was neither unverified nor in the test's list of rounds that are no regular collection. But it is one day, not a collection that comes back, so the live test now leaves it out when it judges next year's calendar (`NOT_REGULAR` in `test/watches.ts`, by its name; any other `KERBSIDE` type still counts). The nightly run of 25 December 2026 (seed 867078600, 6 Arnhem homes) failed on it: 3 with 2027, 2 without a schedule, and 1 home with no regular bin day from late October through June whose only day at the door was the citybin day in January 2027, with the Milieubak and a Christmas-tree day besides. It read as "this year only"; Kliko showed exactly PreZero's days for all 6. That home now counts as without a schedule; a home whose bins stop at New Year still counts as "this year only", citybin day or not.


## Every deployment, reverified 12 December 2026: days and stream types

The live test now compares every sampled home's days with the deployment's own API, read without the SDK (less streams the registry marks `SKIP` and days after a handover). In a run of 6 homes per municipality, all 144 tests passed and 497 of 497 homes showed exactly the days the deployment publishes, none missing and none extra.

It also fails on any dated stream no rule covers. Each rule below was decided from the stream's own description (`content`), sampled across every deployment:

| Deployment | Stream | Rule | From its own text |
| --- | --- | --- | --- |
| Alphen aan den Rijn | `busje` "Mobiele Milieu straat" | `MOBILE_DROP_OFF` | A truck in Benthuizen each first Friday where residents bring small bulky waste |
| Cranendonck | "Papier door <club> om <time>" | `PAPER` (title rule) | Paper collected at the door in the resident's area from that time |
| Cranendonck | "Papier door Ouderraad O.B.S. 't Lange (Container) van vr … tot zaterdag …" | `MOBILE_DROP_OFF` (title rules, corrected 25 December 2026) | Until 25 December 2026 the "Papier door " rule showed it as paper collected at the door. It is Gastel's paper container, which residents bring paper to: the municipality's implementation decree (https://lokaleregelgeving.overheid.nl/CVDR756819/1, read 25 December 2026) names "Een (tijdelijke) brengcontainer voor papier en karton (geldt alleen voor Gastel)". The other recorded "Papier door" streams (Remondis and two clubs, at a set time) stay door collections |
| Geertruidenberg | `geertruidenberg-repairshop` "Repair Café" | `SKIP` | A repair café, not a collection |
| Geertruidenberg | `geertruidenberg-rest` "Restafval" | `GREY` | Homes in the outskirts have their own grey-lid bin, put out at the street and emptied every four weeks; in town residents use underground containers, and the stream has no dates there (added 14 December 2026, see below) |
| Ôffalkalinder | "Oud papier huis aan huis …" | `PAPER` (title rule) | Put paper out at the street on the day |
| Ôffalkalinder | "Oud papier brengcontainer …" | `MOBILE_DROP_OFF` (title rule) | A container residents bring paper to on the listed days |
| Peel en Maas | `gpem-kca` "KCA" | `MOBILE_DROP_OFF` | Chemical waste goes to the milieupark or the chemokar |
| Peel en Maas | `gpem-kerstboom` "Kerstbomen zelf wegbrengen" | `MOBILE_DROP_OFF` | Trees are brought to collection points |
| PreZero | `kca-logo` "Inleveren citybin" | `KERBSIDE` | The old citybin is put out at the road to be taken away |
| Waalre | `grip` "Grondstoffen Inleverpunt (GRIP)" | `MOBILE_DROP_OFF` | "Een mobiele milieustraat": a wagon at set places and times where residents bring small bulky waste (read 15 December 2026) |
| Waalre | `kca` "Klein Chemisch Afval (KCA)" | `MOBILE_DROP_OFF` | Chemical waste goes to the milieustraat or the chemokar at central collection points (read 15 December 2026) |
| Spaarnelanden | `duocontainer-line` "… (duobak)" | `KERBSIDE` | One bin at the door with two compartments (no description; the title names the bin) |
| ZRD | `kliko gft papier`, `kliko gft plastic`, `kliko gft rest` | `KERBSIDE` | Outside the towns, a side-loader empties a two-compartment bin |
| ZRD | "PMD+" (title rule over the icon `pet pak blik`) | `GREY_PACKAGES` | Noord-Beveland: PMD goes in with the residual waste and is sorted out later; put the container out before 07:30 (rule added 18 December 2026) |

Left as "check with your collector" (`KNOWN_UNMAPPED` in the live test, per deployment): Peel en Maas's "Oud ijzer", whose text says only that clubs may collect it, and Alphen aan den Rijn's "Restafval" under the underground-container icon, whose text covers both the underground container and a resident's own bin put out on the day.

What the day comparison proves: Kliko shows the set of dates the deployment's API publishes, read with a separate minimal reader. It does not check the types, and it is not a second source.

## Steenbergen, admitted 14 December 2026

Steenbergen (0851) was left out because Saver had published 2027 for only some addresses. On 14 December 2026 it was moved to Saver's `served` and the full-stack live test (`live: every served municipality`) run twice with `KLIKO_LIVE_SAMPLES=30`, random PDOK addresses picked at run time:

| Run | Tried | After Jan 2027 | Stops in Jan | No regular pickups | Elsewhere | Not found (plain) | Not found (letter/addition) | Failed | Unknown types | Same days as published |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 29 | 18 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 29 of 29 |
| 2 | 29 | 24 | 0 | 5 | 0 | 0 | 0 | 0 | 0 | 29 of 29 |

No address with pickups this year lacked them after January 2027 (42 of 42 across both runs), and every home showed exactly the days Saver's API publishes. The last regular pickup listed falls between 25 and 31 March 2027, the same quarter as the other Saver municipalities. In the second run the other five Saver municipalities (30 asked each) and Zundert's exclusion check passed too.

The share of addresses without regular pickups (16 of 58) is close to Bergen op Zoom's (8 of 29) and Woensdrecht's (9 of 26) in the same run. To rule out a cluster like Ouder-Amstel's, 40 more random addresses were counted per town (town names only; 39 drawn, all resolved at Saver, none with 2026 pickups only, none failed):

| Town | With 2027 | Without regular pickups |
| --- | --- | --- |
| Steenbergen | 14 | 5 |
| Dinteloord | 5 | 1 |
| Kruisland | 3 | 2 |
| Nieuw-Vossemeer | 5 | 0 |
| De Heen | 4 | 0 |

The 8 addresses without regular pickups are spread over three towns, and in every town most addresses have a 2027 calendar, unlike Duivendrecht (3 with, 12 without). As in Ouder-Amstel, each of the 8 gets Saver's generic list of streams (44 titles, bins, bring points and drop-off services alike) with no dates. Steenbergen stays served. Zundert stays left out.

## Gennep, served by Dar from 1 January 2027 (checked 14 December 2026)

Dar takes over waste collection in Gennep on 1 January 2027: "Vanaf 1 januari 2027 regelt Dar de afvalinzameling in de gemeente Gennep" ([gennep.nl](https://www.gennep.nl/dar-regelt-vanaf-2027-uw-afvalinzameling), 24 November 2026). Until then Remondis collects and publishes the calendar: "Afvalinzamelaar Remondis haalt het afval in de gemeente Gennep op", with the 2026 calendar at [gennep.afvalinfolijn.nl](https://gennep.afvalinfolijn.nl) ([gennep.nl/afvalkalender](https://www.gennep.nl/afvalkalender)). Dar's calendar for Gennep starts in 2027, so serving Gennep from Dar in December showed January's days and none of Remondis's.

Gennep is therefore listed under Dar's `starts` with first day 2027-01-01 and Remondis as the collector until then (outside Kliko, so no handover). Until 1 January, a Gennep address resolves at Dar with Dar's days from 2027-01-01 only; every earlier day is answered as Kliko having no data (`not_covered`, or a refusal when every day asked about is earlier), saying Dar collects from 2027-01-01 and pointing to Remondis's calendar, never as "no pickups". `lookup_address` gives Remondis as the collector until then. If Dar cannot be reached, the answer still points to Remondis's calendar and says to ask again in a few minutes for days from 1 January. None of Dar's days before 2027-01-01 are ever shown. From 2 January the nightly summary lists the start as switched; the entry stays, so a past December day keeps pointing to Remondis's calendar.

The live test first checked Gennep through a preview of the routing from 1 January, comparing days from the first day on. Run on 14 December 2026 with `KLIKO_LIVE_SAMPLES=30` (one PDOK draw came back empty):

| Tried | Next year | This year only | No schedule | Elsewhere | Not found | Failed | Same days as Dar | Pickups this year | Last pickup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 29 | 26 | 0 | 3 | 0 | 0 | 0 | 29 of 29 | 0 | 2027-12-20 to 2027-12-30 |

An earlier run of 30 homes against Dar's API directly (closed PR #38) agreed: 20 with 2027 pickups, 0 with 2026 only, 10 without a schedule, and 30 of 30 showing exactly Dar's days. Since a start with no collector before it in Kliko now resolves at the starting collector, the live test checks Gennep through Kliko's real routing (no other Opzet deployment serves Gennep), so it covers both Dar's data and the routing. Rerun the same day with `KLIKO_LIVE_SAMPLES=30` (one PDOK draw came back empty):

| Tried | Next year | This year only | No schedule | Elsewhere | Not found | Failed | Same days as Dar | Pickups this year | Last pickup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 29 | 23 | 0 | 6 | 0 | 0 | 0 | 29 of 29 | 0 | 2027-12-20 to 2027-12-28 |

## Geertruidenberg's residual waste, mapped 14 December 2026

The nightly live check of 13 December 2026 failed on Geertruidenberg (0779) with one unmapped dated stream, "Restafval" under the icon `Geertruidenberg-Rest`. Every home lists the stream, but few have dates for it, so a run of 6 or 8 homes usually misses it. In a count of random PDOK addresses (counts only):

| Asked | Resolved at Geertruidenberg | Restafval with dates | Restafval days in 2027, each | Gaps between days |
| --- | --- | --- | --- | --- |
| 37 | 37 | 1 | not measured | not measured |
| 81 | 81 | 4 | 13 | 28 days, every gap |

The stream's own text says why: in town residents bring residual waste to underground containers with their pass, any time, and those homes have no dates; in the outskirts a home has its own 240-litre bin with a grey lid, put out at the street, and "Het gehele jaar zamelen wij het restafval één keer per vier weken in". Dates exist only where that bin does, and they run every four weeks, so the icon maps to `GREY`. Alphen aan den Rijn's "Restafval" stays unmapped: its dates sit under the underground-container icon, and its text covers both.

After the change the live test passed with `KLIKO_LIVE_SAMPLES=30`: 29 tried, 24 with pickups after January 2027, 0 stopping in January, 5 without regular pickups, 0 elsewhere, 0 not found, 0 failed, 0 unknown types, and 29 of 29 showing exactly the days the deployment publishes. The last regular pickup falls between 10 and 31 December 2027.

## Stein, kept served 14 December 2026

The nightly live check failed on Stein (0971, RWM) on 13 and 14 December 2026 (issue #11): one of six sampled addresses had regular pickups in 2026 and none after January 2027. Everything else held: no address resolved at another collector, no lookup failed, no stream was unmapped, and every home showed exactly the days RWM's API publishes.

Random PDOK addresses, picked at run time, asked at RWM (the live test, then the same questions read straight from RWM's API, with town names and stream titles only):

| Run | Tried | With 2027 | Stops in 2026 | No pickups |
| --- | --- | --- | --- | --- |
| Live test, `KLIKO_LIVE_SAMPLES=6` | 6 | 5 | 1 | 0 |
| Live test, `KLIKO_LIVE_SAMPLES=30` | 29 | 24 | 0 | 5 |
| API read | 59 | 52 | 0 | 7 |
| API read | 113 | 106 | 1 | 6 |
| API read, until the first that stops | 30 | 25 | 1 | 4 |
| **Total** | **237** | **212** | **3** | **22** |

Each address that stops has one stream with days, "Papier en karton": 13 days in 2026, the last on 17 December, and no 2027 entries at all, while its stream list is the same as its neighbours'. Every other address with a calendar runs to late December 2027. Of the 26 addresses PDOK lists under the last one's postcode, 6 have the same paper-only 2026 calendar and nothing in 2027, and 20 have their full calendar in 2027: the gap clusters in a building or street, not spread at random.

Stein's own pages ([afvalinzameling](https://www.gemeentestein.nl/afvalinzameling), [afvalkalender](https://www.gemeentestein.nl/afvalkalender), read 14 December 2026) say nothing about a change in 2027; they send residents to RWM's personal calendar, and say some addresses use underground containers for residual waste. RWM's own calendar page is a script that reads the same API (`/rest/adressen/…`).

Kliko shows those homes no wrong answer: an Opzet calendar is known only as far as its last published day, so Kliko says their calendar runs to 17 December 2026, never that 2027 has no pickups.

**The owner's decision (14 December 2026): Stein stays served.** At RWM (and, since 15 December 2026, Venray) at most 1 in 30 sampled homes with a calendar may lack next year's calendar, as for MijnAfvalwijzer and DeAfvalApp (`TOLERATES_ONE_IN_30` in `test/tolerance.ts`, pinned by `test/tolerance.test.ts`). It is judged by the shared `LiveSample.nextYearVerdict`: a nightly sample (6 homes) that breaks it is rechecked in the same test at 30 fresh homes, through the same stack (dated switches honoured), under its own time limit (`recheckLimit`), and judged on those alone. Every other Opzet deployment still allows none.

Checked on 14 December 2026 (counts only):

| Run | Tried | With 2027 | Stops in 2026 | No pickups | Result |
| --- | --- | --- | --- | --- | --- |
| Recheck forced once (one home without 2027 added to a first sample of 6 by a temporary edit, since reverted; 6 asked, 5 drawn) | 5 | 5 | 1 (forced) | 0 | rechecked |
| The recheck it ran (two rounds of 30) | 58 | 52 | 0 | 6 | passed |
| `KLIKO_LIVE_SAMPLES=30`, no edit | 30 | 25 | 0 | 5 | passed |

Every run: 0 elsewhere, 0 failed, 0 unmapped streams, and every home with the same days as RWM publishes; the last regular pickup falls between 21 and 30 December 2027. The rule was broken once to see it fail: forcing two homes without 2027 into the recheck failed Stein ("fail: next year is published for nearly every home"), and forcing one into Zandvoort's first sample (Spaarnelanden) failed it at once on the strict rule.

## Best and Middelburg, dated switches on 1 January 2027 (checked 14 December 2026)

Two municipalities move to their own Opzet hosts on 1 January 2027. Both are declared as dated switches, so they can merge any day before and switch at midnight by themselves.

- **Best (0753)**, `afvalkalender.gemeentebest.nl`, under `best`'s `starts` from 2027-01-01. [gemeentebest.nl/afval](https://www.gemeentebest.nl/afval) (read 14 December 2026): "Afvalinzameling vanaf 1 januari 2027", "Direct naar AfvalBest.nl" (`afvalbest.nl` now redirects to this host), and still "Zodra de afvalkalender voor 2027 beschikbaar is, vindt u uw inzameldagen: op de vernieuwde website van AfvalBest; in de Afvalapp." It names no collecting company ("Gemeente Best werkt samen met professionele partners"). Until then Best's calendar is on MijnAfvalwijzer: `afvalbest.nl` said "Bekijk uw afvalwijzer op de website 'Mijn Afvalwijzer'" and linked www.mijnafvalwijzer.nl ([archived 23 April 2026](http://web.archive.org/web/20260423030002/https://afvalbest.nl/)), and a MijnAfvalwijzer survey on 14 December 2026 (`KLIKO_LIVE_CODES=0753`, 30 random addresses) found 28 with Best's 2026 days there, none with 2027 days, and 2 not found. Kliko does not serve Best on MijnAfvalwijzer (the survey also found two unmapped types), so `previous` names Gemeente Best with https://www.mijnafvalwijzer.nl: until 1 January a Best address resolves at the new host with its days from 2027-01-01 only, and every earlier day points there, never "no pickups".
- **Middelburg (0687)**, `afvalwijzer.middelburg.nl`, under `middelburg`'s `starts` from 2027-01-01, and `middelburgvlissingen` hands it over with last day 2026-12-31. [middelburg.nl/afval](https://www.middelburg.nl/afval) (read 14 December 2026): "Er is een nieuwe Afvalwijzer App speciaal voor Middelburg. Download ‘m gelijk, want de huidige App werkt niet meer na 1 januari 2027 voor adressen in Middelburg." and [middelburg.nl/afvalkalender](https://www.middelburg.nl/afvalkalender): "We splitsen de afvalwijzer app voor inwoners van Vlissingen en Middelburg." The municipality still collects; only the calendar host changes. The shared host is in Kliko (it serves Vlissingen) and holds Middelburg's 2026 calendar, so Middelburg moved from its `excluded` (2027 not published) to `served` with a handover: December's days come from the shared host and January's from the new one. ZRD still leaves Middelburg out, pointing to the new host.

**Live test** (14 December 2026, `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30`, random PDOK addresses picked at run time, one run, counts only). Best and Middelburg at their new hosts ran before their first day: Best through the real stack (no collector in Kliko before it), Middelburg alone at its new host (`preview`, since the shared host serves it until then), each compared with the host's own days from 2027-01-01. Middelburg at the shared host is held to its own window, through 2026-12-31.

| Deployment | Municipality | Tried | With days ahead | Stops early | No regular pickups | Elsewhere | Not found (plain) | Not found (letter/addition) | Failed | Unknown types | Same days as published | Last pickup listed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| best (from 2027-01-01) | Best | 29 | 24 | 0 | 5 | 0 | 0 | 0 | 0 | 0 | 29 of 29 | 2027-12-27 to 2027-12-31 |
| middelburg (from 2027-01-01, preview) | Middelburg | 30 | 19 | 0 | 11 | 0 | 0 | 0 | 0 | 0 | 30 of 30 | 2027-12-17 to 2027-12-31 |
| middelburgvlissingen (through 2026-12-31) | Middelburg | 29 | 15 | 0 | 14 | 0 | 0 | 0 | 0 | 0 | 29 of 29 | 2026-12-18 to 2026-12-31 |
| middelburgvlissingen | Vlissingen | 25 | 16 | 0 | 8 | 0 | 0 | 1 | 0 | 0 | 24 of 24 | 2027-12-24 to 2027-12-31 |

One PDOK draw came back empty for Best and one for Middelburg at the shared host, five for Vlissingen. "With days ahead" is the live test's `reach` for each window: past January 2027 at the new hosts, past 17 December 2026 at the shared host for Middelburg. Before the switch was declared, a survey of Middelburg at the shared host alone (`KLIKO_LIVE_CANDIDATES=middelburgvlissingen:0687`, 27 homes) found 16 with days through 24 to 31 December, 11 without regular pickups, 27 of 27 with the published days, none failed and no unmapped type. The same run passed "dated starts: due" (nothing due), ZRD's exclusion of Middelburg and Vlissingen, and `0000ZZ` answered with `[]` by `best`, `middelburg` and `middelburgvlissingen`.

**Waste types.** Before the run, the streams of 12 random addresses per host were read for their icons and descriptions (counts only). Dated streams: Best's `zakken-grijs-rest` "Restafval" (not in the shared table; mapped to `GREY` for Best: "Zet de minicontainer op de inzameldag uit de afvalkalender aan de straat"), `bladeren-appel-gft` and `petfles-blik-drankpak_pmd`; Middelburg's `zak-grijs-rest`, `appel-gft`, `doos-karton-papier` and `kerstboom-zonder-kruis` ("Kerstbomen worden éénmalig weer opgehaald", a round at the door). The rest are drop-off points or information pages without dates.

**Middelburg's host ignores the year.** `kalender/2026` and `kalender/2027` return the same whole list (9 of 9 surveyed addresses with a calendar), from September 2026 through December 2027. The SDK keeps each entry's own date, filters to the range asked and removes duplicates; `test/client.test.ts` ("a host that ignores the year it is asked for") holds this. The Calendar never shows a day from this host before its first day, 1 January 2027, though it lists them.

**Across the switch.** The same day, 30 random Middelburg addresses (29 drawn) were asked through the full stack for 15 December 2026 to 31 January 2027, each home at both hosts in one answer: all 29 resolved at the shared host; 14 had regular days on both sides of 1 January, 1 only in January, 14 none, and none had December days with nothing from 1 January. No answer had a gap (not found at the new host, or unreachable). This replaces #33's comparison (5 homes, 1 with December days at the shared host and none at the new one): December now comes from the shared host.

**Tests.** `apps/mcp/test/server.test.ts` asks the real registry, over in-memory hosts, for a Middelburg home across the switch (the shared host's December days, the new host's from 1 January, neither host's days outside its window) and for a Best home before its first day (pointed to MijnAfvalwijzer, never "no pickups"). Each was broken once to see it fail: dropping the handover, dropping Middelburg's start or moving the handover a day early refuses to start the Calendar; moving both a day later fails the Middelburg test alone; dropping Best's start fails the Best test.

**Best's paper is not dated.** Best's paper stream ("Papier en karton", `doos-karton-papier`, already `PAPER` in the shared table) says "Oud papier en karton wordt eens per maand bij u opgehaald", yet 0 of 30 random Best addresses had a paper day at the new host (14 December 2026; restafval, GFT and PMD were dated for 26 of 30). The MijnAfvalwijzer survey above found paper dated in 2026, so this reads as an incomplete 2027 calendar; Best's own page still says the 2027 calendar is not available yet.

The owner's decision (14 December 2026): serve Best from 1 January, with a note. `best` lists the icon under `undated`, so a Best address whose paper stream has no day in any year fetched gets paper as unresolved with the reason `not_published`, and every answer that carries `unresolved_schedules` says its days are not published yet and to check with the municipality, never that paper is not collected. The live test "streams listed as not dated yet" checks each sampled home: it fails with "due" once Best's host dates paper for any of them (drop the icon from `undated` then), and fails if a home with the undated stream gets no note. At 10 samples after the change (14 December 2026): Best 10 of 10 with the new host's days (10 with days ahead, 0 failed, 0 unknown types), and of 9 homes drawn for the paper check, 9 listed paper undated and all 9 were told so, 0 dated. Broken once to see it fail: listing GFT, which Best dates, as undated failed with "due" (2 of 3 homes).

**Best's paper is dated (23 December 2026).** The nightly check ([run 51236360417](https://github.com/nkootstra/kliko/actions/runs/51236360417)) reported paper days. At 30 homes (seed `23122604`), 25 had paper days and 5 did not. The same homes asked again: 4 of the 5 list the paper stream but had no day in any stream. The fifth had days in three other streams and none for paper. So the icon is no longer under `undated`, as decided on 14 December: 25 of the 26 homes with a calendar have paper days, and a home without any calendar is no longer told that its paper days are still to come. For the fifth home Best's host lists the paper stream without a day; Kliko now shows no paper and no note there. The full live test on a fresh seed (`23122605`, 30 homes) then passed: 30 of 30 with exactly the published days, 23 with regular pickups after January 2027, 7 without regular pickups, 0 this year only, 0 failed, 0 unknown types.

**Same collector, new calendar.** Neither move changes who collects. Middelburg's handover carries `sameCollector: true`, so its `collector_change` says "The collector does not change on 2027-01-01, only its calendar", never that another collector takes over. Best's `previous` names the calendar (`calendar: "Best's 2026 calendar on MijnAfvalwijzer"`), so answers say Gemeente Best moves its calendar on 2027-01-01 and that until then the days are in Best's 2026 calendar on MijnAfvalwijzer. Both are pinned over MCP in `apps/mcp/test/server.test.ts`, and each fails when its field is dropped.

**Review fixes (14 December 2026).** After the switch, a past Middelburg day before 1 January is answered as "Gemeente Middelburg moves its calendar on 2027-01-01 … Before then the days were in Gemeenten Middelburg en Vlissingen's calendar", never "collects here from" or "current collector" (the Calendar names the collector that handed over, and whether only the calendar moved). A stream is called undated only while no year fetched dates any stream of its type, and the live check counts a home as told only when the note is for that stream's own type. Rerun at 10 samples: Best 9 of 9 with the new host's days (7 with days ahead, 2 without regular pickups, one empty PDOK draw); paper 9 of 9 listed undated and told so, 0 dated. Each rule broken once failed: dropping `sameCollector` from the past-day note (the MCP test at 00:00:01 on 1 January), checking only in-range days of the type (both properties), dropping the README's "only the calendar moves" (coverage test), the calendar-only wording of a switched-off or unreachable start and of an `Ends` handover (handler tests), and matching the note to the wrong type (the live check, 2 of 2 homes).

**Once the switch has passed.** Nothing is removed (decided 18 December 2026): both `starts` entries and Middelburg's handover stay, so a past day before 1 January is answered from the calendar that held it, or as a gap pointing to it, never as "no pickups". From 2 January 2027 the nightly summary lists them as switched. Middelburg has many homes without regular pickups at both hosts (14 of 29 and 11 of 30): count them per town at that rerun, as was done for Steenbergen above.

## GAD, rechecked 14 December 2026

GAD's own page (https://www.gad.nl/praktische-informatie/inzamelkalender, read 14 December 2026) tells residents to print a "PDF2027" from the online calendar. That button is not evidence of a 2027 calendar: the Opzet front end on `inzamelkalender.gad.nl` shows a next-year PDF button every December, whatever the data, and its calendar reads the same `/rest/adressen/…/kalender/<year>` endpoint Kliko reads. The PDF was not fetched (its URL holds an address id).

Random PDOK addresses, 30 drawn per municipality, asked at GAD alone (`KLIKO_LIVE_CANDIDATES=gad:0376,0317,1942,0402,0406,0417,1696`, `KLIKO_LIVE_SAMPLES=30`), counts only:

| Municipality | CBS | Tried | With 2027 | Stops in 2026 | No regular pickups | Last regular pickup |
| --- | --- | --- | --- | --- | --- | --- |
| Blaricum | 0376 | 28 | 0 | 26 | 2 | 19 to 31 December 2026 |
| Eemnes | 0317 | 29 | 0 | 25 | 4 | 30 December 2026 |
| Gooise Meren | 1942 | 27 | 0 | 22 | 5 | 19 to 30 December 2026 |
| Hilversum | 0402 | 28 | 0 | 20 | 8 | 19 to 31 December 2026 |
| Huizen | 0406 | 29 | 0 | 29 | 0 | 19 to 31 December 2026 |
| Laren | 0417 | 27 | 0 | 27 | 0 | 19 to 29 December 2026 |
| Wijdemeren | 1696 | 30 | 0 | 26 | 4 | 22 to 31 December 2026 |
| Total | | 198 | 0 | 175 | 23 | |

Every run: 0 not found, 0 failed, 0 flaky, no unmapped stream, and 198 of 198 homes showed exactly the days GAD's API publishes. GAD has published 2027 for no address, not for some: all seven stay excluded.

- **Holidays.** GAD's page moves Friday 25 December 2026 to Saturday 19 December and Friday 1 January 2027 to Saturday 2 January 2027. The API has the 19 December days (the earliest "last pickup" above); no sampled home lists a regular pickup on 2 January 2027 or later.
- **Stream types and put-out text.** No new dated stream. GAD's page says to put a bin out by 7.30, or from 20.00 the evening before, and take it in by 22.00; Kliko does not show put-out times for Opzet.

The nightly live check watches for it ("GAD's next calendar" in `test/live.test.ts`): six homes per municipality, asked at GAD alone, and it fails with "due" once a home lists a regular pickup after January 2027. It never passes on nothing: it also fails when a lookup fails, when a home's days differ from GAD's own API, or when no sampled home has a calendar (forced once on Laren, it failed). Its first run (15 December 2026): 41 homes, none past 31 December 2026. Set to 2026 once, it failed on Laren as it should. When it fires, re-run the survey above at 30 per municipality, then the live test at `KLIKO_LIVE_SAMPLES=30` with the municipalities that pass moved to `served` (see `.github/live-check.md`).

## GAD, admitted 17 December 2026

The nightly live check of 17 December (run 50025181478) failed with "due" for all seven GAD municipalities: 3 to 6 of 6 homes per municipality listed a regular pickup after January 2027. GAD's own page now offers a "PDF2027" and the 2027 holiday moves ("Vrijdag 1 januari 2027 (Nieuwjaarsdag) wordt zaterdag 2 januari 2027", https://www.gad.nl/praktische-informatie/inzamelkalender/, read 17 December 2026).

Two runs of 30 random PDOK addresses per municipality, the same day:
- the survey at GAD alone (`KLIKO_LIVE_CANDIDATES=gad:0376,0317,1942,0402,0406,0417,1696`);
- then the served live test with all seven in GAD's `served`.

Both used `KLIKO_LIVE_SAMPLES=30` and recorded counts only. The table gives homes with a regular pickup after January 2027 and homes with no schedule, per run:

| Municipality | CBS | Survey: 2027 / none | Served test: 2027 / none | 2026 only | Same days as GAD's API |
| --- | --- | --- | --- | --- | --- |
| Blaricum | 0376 | 27 / 3 | 25 / 5 | 0 | 60 of 60 |
| Eemnes | 0317 | 26 / 4 | 27 / 3 | 0 | 60 of 60 |
| Gooise Meren | 1942 | 23 / 7 | 27 / 3 | 0 | 60 of 60 |
| Hilversum | 0402 | 24 / 6 | 22 / 8 | 0 | 60 of 60 |
| Huizen | 0406 | 27 / 3 | 27 / 3 | 0 | 60 of 60 |
| Laren | 0417 | 29 / 1 | 27 / 3 | 0 | 60 of 60 |
| Wijdemeren | 1696 | 25 / 5 | 22 / 8 | 0 | 60 of 60 |

Every run:
- 420 addresses;
- 358 homes with 2027, and 0 with 2026 pickups but none in 2027;
- 0 not found, 0 resolved at another collector, 0 failed, 0 flaky;
- no unmapped stream, and no stream dated past the bar under a new icon (`unknownAhead` 0);
- 420 of 420 homes showed exactly the days GAD's API publishes.

The last regular pickups fall between 17 and 31 December 2027.

The homes with no schedule (62 of 420) get Kliko's existing answer that no kerbside pickups are scheduled there. The 14 December recheck found a similar share (23 of 198). All seven move to `served`. With none left out, the "GAD's next calendar" watch is removed, as `.github/live-check.md` prescribed. Its look-back machinery (`watches.ts`, `liveClassify.ts`'s `lookBack`) stays, tested offline, for the next year-turn watch.

## Venray, admitted 15 December 2026

Venray (0984) was left out because the municipality had not published its 2027 calendar. On 14 December 2026 it had, for most addresses but not every one. Random PDOK addresses, picked at run time, asked at Venray's deployment (counts only):

| Run | Tried | After Jan 2027 | Stops in 2026 | No regular pickups | Elsewhere | Not found | Failed | Unknown types | Same days as published |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 14 Dec, candidate survey (`KLIKO_LIVE_CANDIDATES=venray:0984`, 30 draws) | 29 | 23 | 0 | 6 | 0 | 0 | 0 | 0 | 29 of 29 |
| 14 Dec, full-stack served test (30 draws) | 30 | 25 | 1 | 4 | 0 | 0 | 0 | 0 | 30 of 30 |

The served test failed under the zero rule: one home's last regular pickup was 19 December 2026. A count of 60 more random addresses read straight from the API (town names and stream titles only) found 55 with a calendar: 53 with pickups after January 2027 and 2 whose only dated stream, "Oud papier & karton", stops in 2026 (one in Oirlo, one in Leunen); 3 had no calendar. Across the three runs 3 of 104 homes with a calendar lacked 2027, the same paper-only pattern as Stein at RWM.

**The owner's decision (15 December 2026): Venray is served under the same rule as RWM.** At the `venray` deployment at most 1 in 30 sampled homes with a calendar may lack next year's calendar (`TOLERATES_ONE_IN_30` in `test/tolerance.ts`, pinned by `test/tolerance.test.ts`), judged by `LiveSample.nextYearVerdict`, with a nightly sample that breaks it rechecked at 30 fresh homes. Every other rule still fails at once. Kliko never shows those homes a wrong answer: an Opzet calendar is known only as far as its last published day, so it says their calendar runs to its last 2026 day, never that 2027 has no pickups.

Admission run on 15 December 2026, Venray in `served`, full-stack `live: every served municipality` with `KLIKO_LIVE_SAMPLES=30`, together with every Opzet exclusion check and Venray's own-answers check (26 passed):

| Tried | After Jan 2027 | Stops in 2026 | No regular pickups | Elsewhere | Not found | Failed | Unknown types | Same days as published | Last pickup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 30 | 25 | 0 | 5 | 0 | 0 | 0 | 0 | 30 of 30 | 2027-12-27 to 2027-12-31 |

The first sample was within 1 in 30, so no recheck ran. The share without regular pickups (5 of 30; 6 of 29 and 4 of 30 before) is in line with other Opzet municipalities.

## Waalre, admitted 15 December 2026

Waalre (0866) was left out because the municipality had not published its 2027 calendar (6 of 6 sampled homes stopped in December 2026 on 14 December). On 15 December 2026 it had. Random PDOK addresses, picked at run time, counts only:

| Run | Tried | After Jan 2027 | Stops in 2026 | No regular pickups | Elsewhere | Not found | Failed | Unknown types | Same days as published | Last pickup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| Probe (`KLIKO_LIVE_CANDIDATES=waalre:0866`, 6 draws) | 6 | 5 | 0 | 1 | 0 | 0 | 0 | — | 6 of 6 | 2027-12-28 to 2027-12-29 |
| Candidate survey (30 draws, before the icons below) | 27 | 27 | 0 | 0 | 0 | 0 | 0 | 2: GRIP, KCA | 27 of 27 | 2027-12-24 to 2027-12-31 |
| Admission: Waalre in `served`, full-stack `live: every served municipality` (30 draws), with every Opzet exclusion check and Waalre's own-answers check (25 passed) | 26 | 24 | 0 | 2 | 0 | 0 | 0 | 0 | 26 of 26 | 2027-12-24 to 2027-12-31 |

Four of the 30 draws in the admission run came back empty from PDOK.

**Two dated streams, mapped from their own text (`content`, read 15 December 2026).** The candidate survey listed both as unknown types (the candidate test only reports them; the served test's `strict` assertion fails on any unknown type):
- "Grondstoffen Inleverpunt (GRIP)", icon `grip`: "Je kan de GRIP wagen vergelijken met een mobiele milieustraat": a wagon parked at set places and times where residents bring at most one big shopper of small bulky waste. It maps to `MOBILE_DROP_OFF`.
- "Klein Chemisch Afval (KCA)", icon `kca`: chemical waste goes to the milieustraat or to "een chemokar op centrale inleverlocaties", four days a year. It also maps to `MOBILE_DROP_OFF`.

Neither is put out at the door, so neither is a bin. Both mappings apply to the `waalre` deployment only. In three homes' 2027 calendars, GRIP had 72 dated entries and KCA 12, beside residual waste, GFT+E, PMD, and paper and cardboard.

## Ouder-Amstel, admitted 15 December 2026

Ouder-Amstel (0437) was left out because most Duivendrecht addresses have no calendar at Cyclus, and an empty answer could have been a missing one. The municipality's own pages explain the gap (read 15 December 2026):

- Afvalkalender (https://www.ouder-amstel.nl/Home/Afval/Afvalwijzer_afvalsoorten_en_containers/Afvalkalender): "Alle andere inwoners (in de bebouwde kom) hebben alleen een minicontainer voor GFT", with the dates "op de website van Cyclus". Homes in the outlying area also have a minicontainer for residual waste and PMD.
- Afvalsoorten (https://www.ouder-amstel.nl/Home/Afval/Afvalwijzer_afvalsoorten_en_containers/Afvalsoorten): "De meeste afvalsoorten kunt u aanbieden in een ondergrondse container of verzamelcontainer. Voor groente-, fruit- en tuinafval (GFT) hebben laagbouwwoningen een minicontainer."
- Minicontainer aanvragen (https://www.ouder-amstel.nl/Home/Afval/Afvalwijzer_afvalsoorten_en_containers/Minicontainer_aanvragen_of_defect_melden): "Voor alle laagbouwwoningen in Ouder-Amstel is een afvalcontainer voor groente-, fruit- en tuinafval (GFT) beschikbaar."
- Afvalpas (https://www.ouder-amstel.nl/Home/Afval/Afvalpas): residual waste goes into underground containers opened with the pass. The container page (https://www.ouder-amstel.nl/Home/Afval/Afvalwijzer_afvalsoorten_en_containers/Locaties_ondergrondse_containers_en_milieuparkjes) lists Duivendrecht's sites.

So a flat in Ouder-Amstel has no kerbside bin, and a low-rise home has at least a GFT bin. No other collector is involved. Amsterdam's open Afvalwijzer table has no rows for Duivendrecht's postcodes: one count request each on 15 December 2026 returned 0 rows for `postcode[like]=1114*` and for `1115*`, against 46,026 for the control `1011*`.

**Which addresses have no calendar.** Random PDOK addresses were asked at Cyclus. Each was then looked up in PDOK's BAG WFS (`https://service.pdok.nl/lv/bag/wfs/v2_0`, layer `bag:verblijfsobject`), counts only:

- The unit (verblijfsobject, VBO) was matched on `postcode`, `huisnummer`, `huisletter` and `toevoeging`, and its `gebruiksdoel` and `pandidentificatie` were read.
- A second query counted the VBOs with the same `pandidentificatie` (the first pand where a unit lies in several).
- A **home** is a unit whose `gebruiksdoel` contains `woonfunctie`.
- A **low-rise** home is one in a pand with at most 4 VBOs. A flat is in a pand with 5 or more.
- Limitation: BAG can record a terraced row as one pand with 5 or more VBOs. Such low-rise homes count as flats here, so they fall outside the low-rise guard. A probe of 68 addresses on 15 December 2026:

| | With a 2027 calendar | Empty |
| --- | ---: | ---: |
| Homes in buildings of 1 to 4 units | 25 | 2 |
| Homes in buildings of 5 or more units | 0 | 25 |
| Not homes | 0 | 13 |

Three lookups were unresolved: the probe counts only what the sampler returned. Every sampled address Cyclus names Amsterdam-Duivendrecht (22) was empty, and all 22 are flats or not homes. Duivendrecht's cluster is its high-rise.

**Admission run**, 15 December 2026: Ouder-Amstel in Cyclus's `served`, full-stack `live: every served municipality` with `KLIKO_LIVE_SAMPLES=30` and the strict rule. In the same run the BAG class of each address was counted (temporary instrumentation, not committed). Every Opzet exclusion check and Cyclus's own-answers check passed too (25 tests).

| Tried | After Jan 2027 | Stops in 2026 | No regular pickups | Elsewhere | Not found (plain) | Not found (letter/addition) | Failed | Unknown types | Same days as published | Last pickup |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| 29 | 12 | 0 | 16 | 0 | 1 | 0 | 0 | 0 | 28 of 28 | 2027-12-30 |

29 tried, not 30: the sampler (`LiveSample.randomAddresses`) skips a draw that fails or whose PDOK row has no postcode or number, and one of the 30 draws did. Duplicates are not removed. 28 of 28 is the 29 less the one not found.

| Same run, by BAG | With a 2027 calendar | No regular pickups | Not found |
| --- | ---: | ---: | ---: |
| Homes in buildings of 1 to 4 units | 11 | 0 | 0 |
| Homes in buildings of 5 or more units | 1 | 12 | 1 |
| Not homes | 0 | 4 | 0 |

No low-rise home came back empty (0 of 11). The bar agreed for this admission was at most 1 in 15. Across the probe and this run, 2 of 38 low-rise homes were empty, the same kind of unexplained gap as the single houses above. The one address not found is a home in a building of 5 or more units that Cyclus does not list. Kliko answers it as not found, never as another address's calendar.

Kliko answers an empty calendar as "no kerbside pickups are scheduled at this address (often flats that use shared containers)", which is what the municipality says of flats.


## ZRD's residual stream under a new icon, 18 December 2026

Five of ZRD's six municipalities (Hulst, Kapelle, Reimerswaal, Sluis, Tholen) failed the nightly checks of 18 December 2026 (seeds 926732292 and 489372504) on "every dated stream is mapped or known", with `zrd:Restafval`; the last clean run was the scheduled one of 17 December 09:52. The seeded rerun (seed 926732292, 6 homes each) failed the same way, and only that way: every sampled home showed exactly the days ZRD publishes (30 of 30 in the five; 6 of 6 in Noord-Beveland, which passed).

ZRD's "Restafval" stream now carries the icon `zak rest rest`, which no rule maps; before, it was under `kliko zak rest` (shared, `GREY`). A survey of 21 random homes (counts only) found one dated residual stream per home at most, never two, with days from December 2025 through December 2027, so the old days moved with the stream: no day is listed twice. Its own text: "Zet je restafvalcontainer op de juiste inzameldag vóór 07.30 uur op de aangewezen aanbiedplaats." It maps to `GREY` for ZRD. `zak rest`, "Brandbaar afval (milieustraat)", is undated (a drop-off at the milieustraat) and stays unmapped.

Noord-Beveland passed because it has no "Restafval" stream: its 6 surveyed homes list none (4 with a calendar). Residual waste there goes with PMD in one bin ("PMD+").

No other Opzet host lists `zak rest rest` (two random homes per host, 30 hosts). The code changed nothing here: no icon rule, classifier or `KNOWN_UNMAPPED` entry changed between the two runs, and #170's side-by-side hosts do not touch icons.

## Noord-Beveland's "PMD+", 18 December 2026

Noord-Beveland's residual bin is listed as "PMD+" under the icon `pet pak blik`, which the shared table maps to packaging, so Kliko showed it as a PMD bin. Its own text: "In sommige gemeenten wordt het PMD afval niet apart gescheiden en wordt dit samen met het restafval weggegooid (PMD+). … Bied restafval op de juiste dag aan en zet de container voor 07:30 uur buiten". It is now `GREY_PACKAGES` (residual waste with packaging in it), through a ZRD rule on the whole title "PMD+", marked `overIcons` (a longer title that starts the same keeps its icon's rule). Counts only, 4 random homes per ZRD municipality (24): a stream titled exactly "PMD+" in Noord-Beveland's 4 and in none of the other 20, which list "PMD" under the same icon (still packaging). Noord-Beveland lists no "Restafval" stream (6 more homes surveyed the same day).

## Sliedrecht's residual stream, 18 December 2026

Sliedrecht failed the nightly check of 18 December 2026 (seed 489372504) on "every dated stream is mapped or known", with `sliedrecht:Restafval` in 1 of 6 homes; the seeded rerun at seed 926732292 passed (no home drew it). Sliedrecht now lists a stream "Restafval" under the icon `container-ondergronds-rest`, beside the older "Restafval: graag zo min mogelijk" under the same icon. Its own text: "Restafval wordt uitsluitend opgehaald middels ondergrondse containers, bij huishoudens op de bedrijventerreinen en in het buitengebied wordt het restafval ingezameld met minicontainers."

Where it is dated (counts only; random PDOK homes per CBS neighbourhood, the neighbourhood named, never an address):

| Neighbourhoods | Homes resolved | "Restafval" dated | Calendar, "Restafval" undated | No calendar |
| --- | --- | --- | --- | --- |
| Bedrijventerrein Nijverwaard | 6 | 1 | 1 | 4 |
| Bedrijventerrein Noordoost-Kwadrant | 5 | 0 | 0 | 5 |
| Bedrijventerrein Kerkerak | 4 | 0 | 4 | 0 |
| Bedrijventerrein Stationspark | 6 | 0 | 2 | 4 |
| Het Buitengebied | 2 | 1 | 0 | 1 |
| The rest of Sliedrecht | 11 | 0 | 7 | 4 |

Both dated homes were in a neighbourhood the text names for minicontainers, with a day every two weeks (11 and 12 days published in 2027). None of 25 other homes (11 above, 14 in a survey across Sliedrecht the same day) had it dated. Not every home in a named area has it: on Bedrijventerrein Kerkerak 4 of 4 homes had a calendar with the stream undated. The owner decided on 18 December 2026 to map it as at Geertruidenberg if it is dated only at minicontainer homes: it is `GREY` for Sliedrecht. The sample is small (2 dated homes). The nightly check compares only the days each home is shown with Sliedrecht's own, not the type they are shown as: it cannot tell whether a dated "Restafval" is a minicontainer.

The older stream "Restafval: graag zo min mogelijk", under the same icon and so mapped `GREY` too, was undated in every home surveyed: 0 of 8 homes had a day in it in 2026 or 2027, and 0 of 6 more (all 6 list it) in 2027. The neighbourhood probe above did not count it. So that the mapping can never show its days silently as a grey bin, the live test fails when any Sliedrecht stream whose title starts "Restafval:" has a day (`MUST_STAY_UNDATED`). Alphen aan den Rijn's "Restafval" under the same icon stays unmapped (`KNOWN_UNMAPPED`): its text covers both an underground container and a bin put out.

## Zundert, admitted 18 December 2026

Zundert (0879) was left out because Saver had published 2027 for only some homes: 7 with 2027 and 19 this year only in the first survey, and 17 of 29 this year only on 17 December. On 18 December 2026 the new partly-published watch first found 4 of 4 homes with 2027, then 30 of 30 in its recheck at fresh homes. The admission is the one candidate survey below, a fresh random 30 in a single run with no pooling. Random PDOK addresses, picked at run time, counts only:

| Run | Tried | After Jan 2027 | Stops in 2026 | No regular pickups | Elsewhere | Not found | Failed | Unknown types | Same days as published | Last pickup |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| Candidate survey (`KLIKO_LIVE_CANDIDATES=saver:0879 KLIKO_LIVE_SAMPLES=30`) | 30 | 30 | 0 | 0 | 0 | 0 | 0 | — | 30 of 30 | 2027-12-27 to 2027-12-31 |
| Admission: Zundert in `served`, full-stack `live: every served municipality` (`KLIKO_LIVE_SAMPLES=30 -t Zundert` on `07747c6f`, run by a reviewer; PDOK held 11,623 addresses, 30 drawn) | 30 | 30 | 0 | 0 | 0 | 0 (0 plain, 0 with a suffix) | 0 (0 flaky) | 0 | 30 of 30 | — |

Every home was compared day by day with Saver's own API, read without the SDK. The dated streams were "GFT+E", "Papier", "Restafval" and "PMD (zakken)", all mapped by Saver's existing rules. The survey asked at Saver alone. The second run went through the whole `Calendar` with Zundert served, so it also shows that no other collector answers for Zundert (0 elsewhere); it saw the same 4 dated streams. `live: every served municipality` checks this every night from now on.

## Afvalstoffendienst's `blanco` icon: a known future failure

On 18 December 2026 Afvalstoffendienst listed "Restafval" and "Groente, Fruit en Tuinafval en etensresten" under the icon `blanco`, which no rule maps (2 random homes). Neither was dated then, so nothing is shown and nothing fails. The day Afvalstoffendienst dates them, the nightly check fails on "every dated stream is mapped or known" for its municipalities. Map them then, from each stream's own text; `blanco` carries no meaning of its own, so a rule by title (not by icon) may be needed.


## Veere recheck on 22 December 2026

Veere stays excluded. The ZRD candidate survey (seed `22122601`, 30 homes) matched all 30 calendars. Twenty had regular pickups after January 2027, two did not reach that point and eight had no schedule. No lookup failed. The survey records counts only. The two short calendars prevent admission.

## Spaarnelanden, intermittent empty years on 22 December 2026

[Live check 51031732477](https://github.com/nkootstra/kliko/actions/runs/51031732477) found different dates at one of six Haarlem homes and two of six Zandvoort homes. A local replay (seed `93331159`, six homes each) missed 98 dates at one Haarlem home. Zandvoort matched on that replay.

A second comparison counted entries per year on both reads, before any filtering. For one Zandvoort home the SDK received zero, 53 and one entries for 2026, 2027 and 2028. The stream list advertised two next dates. One was missing. The independent read then received 53, 53 and one entries. Kliko missed one day in the comparison window. All six Haarlem homes matched during this comparison. The earlier Haarlem mismatch is consistent with a missing year but its original responses cannot be reconstructed.

The first safeguard added one calendar read per suspicious empty year for Spaarnelanden alone. The current and following years qualify when a stream announces an upcoming date in the requested range that year, or another calendar overlaps that year from today onwards. The SDK keeps only actual calendar entries. If a promised next day is still missing for that stream, the lookup fails. Overlap alone cannot prove that the entire year was published. Without a next date or overlap an empty year remains indistinguishable from an unpublished year. The independent live check still fails on any difference.

After the change, the same seed matched all 12 calendars. Haarlem had three homes with regular pickups after January and three without regular rounds. All six Zandvoort homes had regular pickups after January. No lookup failed. This single replay does not establish how often Spaarnelanden returns an empty year.

Two synthetic HTTP cases also cover an overlap first seen during a recheck. Both years start empty. A stream points into one year and the second read of that year reveals a date in its neighbour. The SDK checks the neighbour once, in either direction, and keeps only dates returned by the calendars. It still makes at most two additional calendar reads before HTTP retries. These fixtures do not establish how often this occurs upstream.

A later comparison with the same seed matched six of six Zandvoort homes and four of six Haarlem homes. Kliko showed two and 55 extra days in the two differences. The cause of those differences is unknown.

A single instrumented Haarlem replay matched five of six homes. Neither empty-year check ran. For one home the SDK received one row for 2027. One upcoming date advertised by a stream was absent for that stream across all years. The independent read received 105 rows for 2027 with no such contradiction. The SDK showed three days for 2027 against 104 independently published days. All other years matched.

The same one-read limit now applies when a nonempty current or coming year contradicts a stream. Only a valid upcoming date in the requested range counts, matched by stream ID and calendar day across all years. Spaarnelanden has no skipped or undated stream rules. A stream date alone never supplies a pickup. A persistent contradiction makes the calendar unavailable. Partial replies that include all advertised next dates can still escape detection. The independent comparison is unchanged.

## Spaarnelanden, dropped days on 23 December 2026

[Live check 51236360417](https://github.com/nkootstra/kliko/actions/runs/51236360417) (seed `100211812`) still found different dates at two of six Haarlem homes and one of six Zandvoort homes, with the safeguards above in place.

Two probes read the same calendars repeatedly and recorded row counts only. The first (seed `23122601`, 24 homes) found short replies only among years read one at a time, also in the later reads of homes first read side by side as the SDK does. None of those 12 homes' side-by-side reads was short. That sample is too small to say whether the order matters. The second (seed `23122602`, seven Zandvoort homes with a calendar, 2026 and 2027 read seven times each) found 6 short replies in 98. A full reply lists the year's own days, sometimes with the last days of the year before and the first of the year after. A short reply had lost one or more of these parts whole: the year's own days in 4 of the 6, only the neighbouring days in the other 2. The next read was usually complete.

The earlier safeguards missed a coming year without its own days when no calendar reached into it, or when the days repeated in December's calendar already covered every advertised next date. They are replaced by one rule: a current or coming year without a single day of its own is read once more if the address has any day or upcoming next date. The next-date check stays. The SDK makes at most two additional calendar reads before HTTP retries, and one for an address whose coming year is not published yet, so usually one per uncached lookup until 2028 is published. A year still without days of its own after that read is taken as published, as before, unless a next date contradicts it.

The independent comparison had the same weakness: it read each year once, so its own short replies showed up as extra days in Kliko. That can explain the 2 and 55 extra days on 22 December but cannot be confirmed. It now reads each Spaarnelanden year three times and counts every day any reply lists. Kliko must still show exactly those days.

After the change all 12 homes of the nightly seed matched, and all 24 homes on a fresh seed (`23122603`). No lookup failed. Of these 36 homes 20 had regular pickups after January and 16 had no regular rounds, so 20 calendars carry the comparison.

## Saver, a new residual waste icon on 23 December 2026

Saver replaced the icon of its "Restafval" stream (`saver-rest-kliko`) with `saver-restafval-afvalcontainer`. Kliko did not know the new icon, so it showed the bin under Saver's own name with the advice to check with the collector. The dates were right.

All 24 homes read in four municipalities had the new icon, as did 14 more across all seven. The stream kept its id and title, and its text tells residents to use the grey bin. The new icon is therefore mapped to residual waste. The old one stays mapped. Every other dated stream at those 14 homes had an icon Kliko already knew.

After the change the live check passed in all seven municipalities (seed `122309801`, six homes each): 42 homes resolved, every date matched Saver's own API and no dated stream was left unmapped. 33 homes had regular pickups after January and nine had no regular rounds.

## Spaarnelanden, a second recheck on 23 December 2026

A local run (seed `122309701`, 20 homes in Haarlem) found one home with 23 days missing in Kliko, with the single recheck in place. The likely cause is a year that came back empty twice in a row. It was not caught in the act.

A probe then read 2026 and 2027 eight times each for 32 homes (24 in Haarlem, 8 in Zandvoort, seed `122310001`), one read at a time, and recorded row counts only. Two homes had no days at all. For the other 30:

| Year | Replies | Without any of the year's days | In part | Twice in a row | Three times in a row |
| --- | --- | --- | --- | --- | --- |
| 2026 | 240 | 10 | 0 | 0 | 0 |
| 2027 | 240 | 10 | 0 | 1 | 0 |

About one reply in 25 is empty. If replies fail independently, one recheck still loses a year at about one home in 300, silently. The SDK now rechecks a second time, which would make that about one in 7,000; no year came back empty three times to test it.

The cost, replacing the counts under 23 December above: at most four additional calendar reads per lookup before HTTP retries, and two for an address whose coming year is not published yet. So most uncached lookups of a home with pickups make two extra requests until 2028 is published. Answers are cached for 12 hours, and only Haarlem and Zandvoort are affected. The rereads of one round run side by side. A year still empty after both adds no days, as before.

After the change (seed `122309701` again, 20 homes in each municipality) all 40 homes matched the published days and no lookup failed. In Haarlem 9 homes had regular pickups after January and 11 no regular rounds, in Zandvoort 16 and 4.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Gouda | 0513 | 2312231 | 30 | 30 | 19 | 0 | 11 | 0 | 0 | 30 | Passed |
| Alkmaar | 0361 | 2312231 | 30 | 30 | 13 | 0 | 17 | 0 | 0 | 30 | Passed |
| Krimpenerwaard | 1931 | 2312231 | 30 | 30 | 26 | 0 | 4 | 0 | 0 | 30 | Passed |
| Hollands Kroon | 1911 | 2312231 | 30 | 30 | 21 | 0 | 9 | 0 | 0 | 30 | Passed |
| Zuidplas | 1892 | 2312231 | 30 | 30 | 27 | 0 | 3 | 0 | 0 | 30 | Passed |
| Hoorn | 0405 | 2312231 | 30 | 30 | 26 | 0 | 4 | 0 | 0 | 30 | Passed |
| Nijmegen | 0268 | 2312231 | 30 | 30 | 26 | 0 | 4 | 0 | 0 | 30 | Passed |
| Lelystad | 0995 | 2312231 | 30 | 30 | 23 | 0 | 7 | 0 | 0 | 30 | Passed |
| Wijchen | 0296 | 2312231 | 30 | 30 | 27 | 0 | 3 | 0 | 0 | 30 | Passed |
| Medemblik | 0420 | 2312231 | 30 | 30 | 25 | 0 | 5 | 0 | 0 | 30 | Passed |
| Schagen | 0441 | 2312231 | 30 | 30 | 19 | 0 | 11 | 0 | 0 | 30 | Passed |
| Westland | 1783 | 2312231 | 30 | 30 | 18 | 0 | 12 | 0 | 0 | 30 | Passed |
| Bergen (NH.) | 0373 | 2312231 | 30 | 30 | 14 | 0 | 16 | 0 | 0 | 30 | Passed |
| Zwijndrecht | 0642 | 2312231 | 30 | 30 | 18 | 0 | 12 | 0 | 0 | 30 | Passed |
| Echt-Susteren | 1711 | 2312231 | 30 | 30 | 28 | 0 | 2 | 0 | 0 | 30 | Passed |
| Heusden | 0797 | 2312231 | 30 | 30 | 25 | 0 | 5 | 0 | 0 | 30 | Passed |
| Sittard-Geleen | 1883 | 2312231 | 30 | 30 | 23 | 0 | 7 | 0 | 0 | 30 | Passed |
| Stein (L.) | 0971 | 2312231 | 30 | 30 | 28 | 0 | 2 | 0 | 0 | 30 | Passed |
| 's-Gravenhage (gemeente) | 0518 | 2312231 | 30 | 30 | 27 | 0 | 3 | 0 | 0 | 30 | Passed |
| Lingewaard | 1705 | 2312231 | 30 | 30 | 25 | 0 | 5 | 0 | 0 | 30 | Passed |
| Venray | 0984 | 2312231 | 30 | 30 | 24 | 2 | 4 | 0 | 0 | 30 | Failed, twice with identical counts: 2 of 26 homes with a calendar lack 2027, over 1 in 30 on a first sample of 30 (no recheck) |
| Purmerend | 0439 | 2312231 | 30 | 30 | 20 | 0 | 10 | 0 | 0 | 30 | Passed |
| Etten-Leur | 0777 | 2312231 | 30 | 30 | 25 | 0 | 5 | 0 | 0 | 30 | Passed |
| Dordrecht | 0505 | 2312232 | 40 | 40 | 18 | 0 | 22 | 0 | 0 | 40 | Passed |
| Velsen | 0453 | 2312232 | 40 | 40 | 19 | 0 | 21 | 0 | 0 | 40 | Passed |
| Zaanstad | 0479 | 2312232 | 40 | 40 | 23 | 0 | 17 | 0 | 0 | 40 | Passed |
| Noordoostpolder | 0171 | 2312242 | 30 | 30 | 21 | 0 | 9 | 0 | 0 | 30 | Passed |
| Noardeast-Fryslân | 1970 | 2312242 | 30 | 30 | 25 | 0 | 5 | 0 | 0 | 30 | Passed |
| Alphen aan den Rijn | 0484 | 2312242 | 30 | 30 | 17 | 0 | 13 | 0 | 0 | 30 | Passed |
| Schouwen-Duiveland | 1676 | 2312242 | 30 | 30 | 22 | 0 | 8 | 0 | 0 | 30 | Passed |
| Súdwest-Fryslân | 1900 | 2312242 | 30 | 30 | 22 | 0 | 8 | 0 | 0 | 30 | Passed |
| 's-Hertogenbosch | 0796 | 2312248 | 40 | 40 | 26 | 0 | 14 | 0 | 0 | 40 | Passed |
| Venray | 0984 | 2312232 | 100 | 100 | 84 | 2 | 13 | 1 | 0 | 99 | Within 1 in 30: 2 of 86 (live test did not finish (`FIRST_LIMIT`); counted by scratch harness, see below) |

Venray, seed 2312232 (fixed beforehand, 100 homes): the live test's 3-minute `FIRST_LIMIT` ended it before it wrote a counts line, so it was counted by a scratch harness with the same draws key, the same `classify` and the same oracle (not committed). Its output file was later deleted; these are the counts recovered from the run's recorded output. Pooled, nothing dropped and seed 2312231 counted once: 3 of 104 before admission, 0 of 19 in the wide run of 23 December, 2 of 26 and 2 of 86 tonight, 7 of 235 (2.98%), within 1 in 30; with the admission run of 15 December (0 of 25), 7 of 260 (2.69%). Every affected home tonight had only paper ("Oud papier & karton") in 2026 and no day in 2027; the four affected homes were not all in one village. Venray stays served under the recorded rule (no registry or tolerance change). Venray's paper is collected by local associations, which announce their own days (college decision of 31 March 2026, gmb-2026-191823); that the associations' 2027 rounds are simply not dated yet is an inference, not a statement, and no public statement that the rounds end or change in 2027 was found.
