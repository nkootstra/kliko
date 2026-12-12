# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, page or upstream id is recorded here or anywhere else. Every number below was computed from the live test's own reports (`KLIKO_LIVE_REPORT`) and the BAG checks, all on 12 December 2026.

## The rule

A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve on MijnAfvalwijzer and the routing sends them to this entry, never to another collector, and no lookup fails;
- addresses with regular bins have pickups after January of next year (a page showing only the first days of next year proves nothing);
- **at most about 1 in 30** sampled homes with a calendar has pickups this year but none next year.

Only mapped bins count as regular. Christmas trees, branches, textile, drop-off trucks and every `Unknown` type don't.

**Why 1 in 30, not zero.** Across the platform, MijnAfvalwijzer leaves about 1 in 200 households without next year's calendar in December (7 of 1,396 sampled homes in served municipalities, spread over many municipalities). A zero rule would exclude more municipalities the more you sample. The owner chose to allow rare gaps (December 2026). Such a household sees its calendar end in December, and `calendar_known_until` says so: never a wrong date. Municipalities with more than 1 in 30 are excluded.

**Detection limit.** With 30 to 80 samples per municipality, a problem affecting fewer than about 1 in 20 addresses may go unseen. The live test is the canary: run it before relying on a municipality for a new year.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=… KLIKO_LIVE_REPORT=… bun run test` in `packages/mijnafvalwijzer`, through the full stack: the PDOK locator, the `Calendar` and the MijnAfvalwijzer collectors. There were runs of 6, 8, 8 and 30 addresses per municipality, plus re-samples of borderline cases. Excluded municipalities and candidates were sampled with `KLIKO_LIVE_CODES`.

## Served municipalities (34), all runs

| | Count |
| --- | --- |
| Addresses tried | 1,716 |
| Regular pickups after January 2027 | 1,389 |
| Pickups in 2026 but none in 2027 | 7 (at most 1 per municipality; none more than 1 in 30) |
| No regular pickups (no kerbside collection) | 59 |
| Not found, no letter or addition | 89 |
| Not found, with a letter or addition | 172 |
| Resolved at another collector | 0 |
| Failed (unreadable page, outage) | 0 |

### Letters and additions

In the 30-sample run, 183 of 965 addresses had a house letter or addition, and 100 of those (55%) were not found. The site doesn't know most units by their letter or addition. Kliko never drops one to find a calendar, a choice the owner confirmed: a neighbour's calendar is never given as yours. A nonsense addition (`ZZ9`) at a real number is not found (live test), so the site doesn't confirm units that don't exist.

### Why some plain addresses are not found

A BAG check of 13 addresses without a letter or addition that the site doesn't know, recording only BAG status and use:

| BAG | Count |
| --- | --- |
| Not built yet ("gevormd") | 4 |
| Not a home (office, industry, shop, lodging) | 7 |
| A home in use | 2 |

### Why some homes have pickups this year only

A BAG check of 3 such addresses (Barneveld 2, Aa en Hunze 1) found ordinary homes in use. They are not offices, construction sites or moorings: those households have no 2027 calendar on the site yet.

## Excluded

| Municipality | CBS | Finding |
| --- | --- | --- |
| Barneveld | 0203 | 6 of 58 sampled homes with a calendar lack 2027 (about 1 in 10) |
| Aa en Hunze | 1680 | 2 of 54 lack 2027 (about 1 in 27) |
| Rotterdam | 0599 | Many addresses unknown to the site: 16 of 40 plain addresses not found; 21 of 49 tried had a calendar. Excluded on the owner's decision |

## Candidates not added

| Municipality | Finding |
| --- | --- |
| Groningen (0014), Breda (0758), Tilburg (0855), Steenbergen (0851) | No sampled address is known to the site (8, 8, 7 and 8 tried) |
| Wijk bij Duurstede (0352) | 7 of 7 homes with a calendar have no 2027 yet |
| Stadskanaal, Veendam, Doetinchem, De Bilt, Houten, Leusden, Lopik, Utrecht, Leiden, Oegstgeest, Zoetermeer, Best, Boxtel, Gilze en Rijen, Oosterhout, Oss, Sint-Michielsgestel, Roermond, Utrechtse Heuvelrug, Borger-Odoorn, Bladel, Tynaarlo, Midden-Groningen, Altena | No 2027 calendar yet (earlier survey, 8 addresses each) |
| Ermelo, Goirle, De Wolden, Moerdijk, Voorne aan Zee | No sampled address worked (earlier survey) |
| Elburg, Harderwijk, Oldebroek, Nunspeet | Addresses resolve but show no calendar (earlier survey) |
| Geertruidenberg, De Ronde Venen, Stichtse Vecht, Waterland | Already served through Opzet; one municipality, one collector |
