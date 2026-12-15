# Verification

How each municipality in `src/Tenant.ts` was proven, and why the others are left out. No address appears here: the checks pick random addresses at run time and record counts only.

## The rule

A municipality is listed under a tenant's `served` only when, against the live APIs:

1. random addresses in it (picked from PDOK's address register) resolve at that tenant,
2. none of them resolves at another tenant, and
3. addresses that have a schedule have pickups in the next calendar year (2027).

Addresses without any schedule, now or next year, are counted separately. They are addresses without kerbside pickups, mostly flats that use shared containers, and they are normal.

## How it was checked

- **Tenant codes and hosts** (2026-12-11): every company code found in public sources was tried on every Ximmio host. A live code answers `status: true`; an unknown one answers code 164. Each collector's own website was checked for the code it embeds (`modules.ximmio.com?companyCode=…`); those pages are listed in `sources` in the registry.
- **No address belongs to two tenants** (2026-12-11): all 342 Dutch municipalities, a few random addresses each, asked of every live tenant directly (not through the `Calendar`, which only asks the serving tenant), three passes. No address matched two tenants. This is the evidence that municipality routing is safe.
- **The full stack** (2026-12-12): `test/live.test.ts` with `KLIKO_LIVE_SAMPLES=8` asks PDOK and the SDK, through the `Calendar`, about 8 random addresses per municipality, sent exactly as Kliko sends them. An earlier run found that 7 tenants send coordinates as text, which the SDK could not read; the SDK now decodes only the fields it uses, and a regression test covers that.

The live test passes a municipality when at least one address has pickups next calendar year, no address has pickups this year but none next year, and no lookup fails. All 43 passed. That `Calendar` never asks a tenant about a left-out municipality is proven by the unit tests; the live run checks that left-out municipalities answer "not covered".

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

## Left out

| Municipality | Tenant | Why |
| --- | --- | --- |
| Haaksbergen (0158) | Twente Milieu | No dates in the API. Rechecked 15 December 2026 with random PDOK addresses (counts only): 8 of 8 resolved with an empty calendar in one run; 5 resolved with no days and 3 were not found in another. Twente Milieu's Haaksbergen pages (https://www.twentemilieu.nl/haaksbergen, /haaksbergen/afval) link no PDF calendars any more; they send residents to Mijn Twente Milieu, which needs registration or a login. |
| Zandvoort (0473) | Meerlanden | No calendar in Ximmio; not in the Meerlanden app. |
| Kaag en Braassem (1884) | Meerlanden | Collected by Cyclus; almost no data in Ximmio. |
| Helmond (0794) | Blink | Ximmio returns every waste type on every day (over 1,100 entries per address). Helmond uses its own app. |
| Voorschoten (0626) | Avalex | The municipality collects its own waste and has its own app. |
| Westland (1783) | own tenant | Moved to HVC; Ximmio holds stale addresses. |
| Buren, Culemborg, Maasdriel, Neder-Betuwe, Tiel, West Betuwe, West Maas en Waal, Zaltbommel | Avri | Data for 2025 and 2026, nothing yet for 2027. Add them back once Avri publishes 2027. |

Tenants that moved, whose codes answer 164 on every host: BAR (moved to Burgerportaal), Meppel (moved to mijnafvalwijzer), Reinis (moved to another system).

Tenants whose codes answer 164 on every host (2026-12-11) but that have not visibly moved:

- **ACV**, which refuses unsigned requests. Its calendar page (`acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender`) still loads the Ximmio module with ACV's company code on `wasteapi.ximmio.com` (seen 2026-12-14). On 2026-12-15, the day ACV published its 2027 calendar, one more unsigned address lookup (postcode 0000ZZ) got a response of the same size as the 164 answer (inferred; messageCode not read). ACV serves Ede, Renkum, Renswoude, Scherpenzeel, Veenendaal and Wageningen, and from 1 January 2027 Wijk bij Duurstede ([CVDR757280](https://lokaleregelgeving.overheid.nl/CVDR757280/1)) and Utrechtse Heuvelrug, where Remondis collects until then ([heuvelrug.nl](https://www.heuvelrug.nl/nieuwe-afvalinzamelaar), seen 2026-12-14).
- **Area Reiniging.** Its calendar page (`area-afval.nl/afvalkalender`) still calls `wasteapi.ximmio.com` with Area's company code, with no key header in its script (seen 2026-12-15). Why the code answers 164 was not established: no request was sent to check, so Area is not described as refusing unsigned requests.

Kliko does not sign requests or take keys from an app or page, so neither is covered.

The host `wasteapi.2go-mobile.com` has an expired TLS certificate and is not used.

## Repeating it

```bash
KLIKO_LIVE=1 bunx vitest run packages/ximmio/test/live.test.ts
KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 bunx vitest run packages/ximmio/test/live.test.ts   # more addresses
```
