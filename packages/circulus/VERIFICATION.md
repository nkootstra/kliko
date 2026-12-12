# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (Kliko's `postcode:number:suffix`, Circulus's `arisId` or `objectCode`), unit link, session cookie or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`), on 12 December 2026.

## The rule

The same rule as Ximmio, Opzet and ROVA, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at Circulus, Circulus puts them in that municipality, and no lookup fails;
- homes with containers have pickups after January 2027 (a calendar showing only the first days of next year proves nothing);
- **no** sampled home has pickups in 2026 but none in 2027;
- every resolved home shows exactly the days, under exactly the names, that Circulus's calendar file holds for it (see "The oracle");
- every stream is mapped or knowingly left as "check with Circulus".

Only the containers (`GREY`, `GREEN`, `PAPER`, `PACKAGES`) count as proof of a calendar. The Christmas-tree round, the BEST-tas and every `Unknown` stream don't.

**Detection limit.** With about 29 samples per municipality, a problem affecting fewer than about 1 in 10 addresses may go unseen in one municipality; across all 13 (379 addresses), fewer than about 1 in 125. The nightly live check samples 6 more per municipality every night.

## The oracle

For every resolved home, the live test reads Circulus's calendar file (`/afvalkalender.ics?year=2026` and `?year=2027`, the file its site offers residents to import) in a session of its own, with its own reading of the unit list and nothing of the SDK's. It requires `text/calendar`, one whole day per event, a title of the form "… wordt opgehaald", and no repeat rules. It then compares `name|day` pairs from today to the end of 2027 with what Kliko shows. A day missing, a day extra or a stream under another name fails the test. The file comes from the same collector as the JSON the SDK reads, so it rules out mistakes in Kliko, not mistakes at Circulus.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=… bunx vitest run --project circulus test/live.test.ts`, through the full stack: the PDOK locator, the `Calendar` and the Circulus collector. The run also checks Circulus's own answers: `0000ZZ` is not found, and the addition `ZZ9` at a real number in Apeldoorn is not confirmed.

Before that, a survey asked Circulus about 3 plain random addresses in each of the 13 municipalities (all resolved, in the right municipality, with 2026 and 2027 dates), and a run with 10 per municipality found the one unnamed code (`RESTAFR`, "Restafval op maat"; see the README).

## Served municipalities (13)

| | Count |
| --- | --- |
| Addresses tried | 379 |
| With a house letter or addition | 61 |
| Container pickups after January 2027 | 329 |
| Pickups in 2026 but none in 2027 | **0** |
| No container pickups (shared containers, or only collections on request) | 6 |
| Same days and names as Circulus's calendar file | 335 of 335 resolved |
| Different days or names | **0** |
| Not found, no letter or addition | 24 |
| Not found, with a letter or addition | 20 |
| Resolved at another collector | 0 (the live stack holds only Circulus; that no municipality is claimed twice across platforms is proven by the production calendar build in `apps/mcp/test/coverage.test.ts`) |
| Lookups failed (outage, unreadable answer), or flaky | 0 |

"Not found" is an address PDOK lists that Circulus doesn't know as typed. With a letter or addition, it is mostly a home Circulus holds as the bare number: Kliko never drops a letter or addition to find a calendar, so these are honest "not found" answers, and asking for the bare number finds them. Without one, it is an address Circulus answers "Het opgegeven adres is niet bij ons bekend" for; which kind of building it is was not recorded, as that would mean writing the address down.

| CBS | Municipality | Circulus | Tried | 2027 | 2026 only | None | Not found | Suffix | Same days |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0200 | Apeldoorn | 2 | 29 | 20 | 0 | 3 | 6 | 2 | 23 |
| 1876 | Bronckhorst | 3 | 29 | 25 | 0 | 2 | 2 | 8 | 27 |
| 0213 | Brummen | 4 | 29 | 26 | 0 | 0 | 3 | 3 | 26 |
| 0150 | Deventer | 5 | 29 | 28 | 0 | 0 | 1 | 8 | 28 |
| 0221 | Doesburg | 6 | 29 | 22 | 0 | 0 | 7 | 6 | 22 |
| 0226 | Duiven | 11 | 30 | 26 | 0 | 0 | 4 | 2 | 26 |
| 0232 | Epe | 7 | 29 | 23 | 0 | 0 | 6 | 4 | 23 |
| 0262 | Lochem | 8 | 29 | 23 | 0 | 1 | 5 | 9 | 24 |
| 0275 | Rheden | 13 | 30 | 29 | 0 | 0 | 1 | 6 | 29 |
| 0277 | Rozendaal | 14 | 30 | 28 | 0 | 0 | 2 | 0 | 28 |
| 0285 | Voorst | 10 | 30 | 27 | 0 | 0 | 3 | 7 | 27 |
| 0293 | Westervoort | 12 | 30 | 29 | 0 | 0 | 1 | 4 | 29 |
| 0301 | Zutphen | 9 | 26 | 23 | 0 | 0 | 3 | 2 | 23 |

"Tried" is below 30 where PDOK returned no usable address for a draw. "Not found" adds both kinds; "Suffix" is how many sampled addresses had a letter or addition.

## Streams left as "check with Circulus"

| Name (code) | Seen in | Why |
| --- | --- | --- |
| BEST-tas op afroep (`BESTAFR`) | Apeldoorn, Epe, Zutphen | Collected only after the resident books it |
| GFT op maat (`GFTAFR`) | Bronckhorst, Lochem | "Inzamelen op maat": emptied only after the resident registers the container for a round |
| Restafval op maat (`RESTAFR`) | Apeldoorn, Bronckhorst, Lochem | The same, for the grey container |

These are in `KNOWN_UNMAPPED` in the live test. Any other unmapped name fails it.

## Excluded

None. Every municipality Circulus lists passed.
