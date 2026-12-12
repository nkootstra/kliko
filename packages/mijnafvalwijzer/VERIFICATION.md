# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, page or upstream id is recorded here or anywhere else.

## The rule

A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve on MijnAfvalwijzer and the routing sends them to this entry, never to another collector;
- addresses with regular bins have pickups after January of next year (a page showing only the first days of next year proves nothing);
- **no** address has pickups this year but none next year.

Only mapped bins count as regular. Christmas trees, branches, textile, drop-off trucks and every `Unknown` type don't. Anything else goes under `excluded`, with the reason shown to people.

**Detection limit.** The rule is checked with 8 to 25 samples per municipality. A problem affecting fewer than about 1 in 10 addresses may go unseen. The live test is the canary: run it again before relying on a municipality for a new year.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=8 KLIKO_LIVE_REPORT=… bun run test` in `packages/mijnafvalwijzer`, twice, on 12 December 2026, through the full stack: the PDOK locator, the `Calendar` and the MijnAfvalwijzer collectors. Follow-up runs used 20 to 25 samples for the municipalities in question. Candidates were surveyed with `KLIKO_LIVE_CODES`.

## Strict runs: the 37 municipalities first listed

| | Count |
| --- | --- |
| Addresses tried | 541 |
| Regular pickups after January 2027 | 442 |
| Pickups in 2026 but none in 2027 | 3 (Aa en Hunze 1, Horst aan de Maas 1, Waalwijk 1) |
| No regular pickups (no kerbside collection) | 14 |
| Not found, no letter or addition | 35 |
| Not found, with a letter or addition | 47 |
| Resolved at another collector | 0 |
| Failed (unreadable page, outage) | 0 |

Follow-up runs found 2 more addresses with pickups in 2026 but none in 2027 in Barneveld (out of 20; earlier runs found 4 out of 23).

### Why some addresses have pickups this year only

A BAG check of the addresses with 2026 pickups but none in 2027, recording only BAG status and use, found ordinary homes in use (3 of 3). They are not offices, construction sites or moorings: those households simply have no 2027 calendar on the site yet. Their municipalities are excluded until they do.

### Why some plain addresses are not found

A BAG check of 13 addresses without a letter or addition that the site doesn't know:

| BAG | Count |
| --- | --- |
| Not built yet ("gevormd") | 4 |
| Not a home (office, industry, shop, lodging) | 7 |
| A home in use | 2 |

### Letters and additions

47 of the 541 sampled addresses had a house letter or addition and were not found (the number of lettered addresses sampled was not recorded). The site doesn't know every unit by its letter or addition, and Kliko never drops one to find a calendar (see the transport decision in `README.md`). A nonsense addition (`ZZ9`) at a real number is not found (live test), so the site doesn't confirm units that don't exist.

## Status

| Municipality | CBS | Status |
| --- | --- | --- |
| Eindhoven, Geldrop-Mierlo, Valkenswaard | 0772, 1771, 0858 | Served (Cure) |
| Amstelveen, Bergeijk, Dijk en Waard, Dongen, Dronten, Eersel, Hilvarenbeek, Kampen, Katwijk, Leiderdorp, Leudal, Loon op Zand, Maasgouw, Meierijstad, Meppel, Midden-Drenthe, Nederweert, Noordenveld, Oirschot, Oldambt, Putten, Reusel-De Mierden, Rhenen, Rijssen-Holten, Roerdalen, Rotterdam, Smallingerland, Veldhoven, Westerkwartier, Zoeterwoude | | Served (the municipality) |
| Aa en Hunze | 1680 | Excluded: an address with 2026 pickups and none in 2027 |
| Barneveld | 0203 | Excluded: addresses with 2026 pickups and none in 2027 (6 in 4 runs) |
| Horst aan de Maas | 1507 | Excluded: an address with 2026 pickups and none in 2027 |
| Waalwijk | 0867 | Excluded: an address with 2026 pickups and none in 2027 |

## Candidates not added

From the AfvalWijzer app listing and an earlier survey (8 random addresses each):

| Municipality | Finding |
| --- | --- |
| Groningen (0014), Breda (0758), Tilburg (0855), Steenbergen (0851) | No sampled address is known to the site (8, 8, 7 and 8 tried) |
| Wijk bij Duurstede (0352) | 7 of 8 addresses have pickups in 2026 but none in 2027 |
| Stadskanaal, Veendam, Doetinchem, De Bilt, Houten, Leusden, Lopik, Utrecht, Leiden, Oegstgeest, Zoetermeer, Best, Boxtel, Gilze en Rijen, Oosterhout, Oss, Sint-Michielsgestel, Roermond, Utrechtse Heuvelrug, Borger-Odoorn, Bladel, Tynaarlo, Midden-Groningen, Altena | No 2027 calendar yet (earlier survey) |
| Ermelo, Goirle, De Wolden, Moerdijk, Voorne aan Zee | No sampled address worked (earlier survey) |
| Elburg, Harderwijk, Oldebroek, Nunspeet | Addresses resolve but show no calendar (earlier survey) |
| Geertruidenberg, De Ronde Venen, Stichtse Vecht, Waterland | Already served through Opzet; one municipality, one collector |
