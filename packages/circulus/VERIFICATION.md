# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (Kliko's `postcode:number:suffix`, Circulus's `arisId` or `objectCode`), unit link, session cookie or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`), on 12 December 2026.

## The rule

The same rule as Ximmio, Opzet and ROVA, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at Circulus, Circulus puts them in that municipality, and no lookup fails;
- homes with containers have pickups after January 2027 (a calendar showing only the first days of next year proves nothing);
- **no** sampled home has pickups in 2026 but none in 2027;
- every resolved home shows exactly the days, under exactly the names, that Circulus's calendar files hold for it, from today to 400 days ahead (see "The oracle");
- every stream is mapped or knowingly left as "check with Circulus".

Only the containers (`GREY`, `GREEN`, `PAPER`, `PACKAGES`) count as proof of a calendar. The Christmas-tree round, the BEST-tas and every `Unknown` stream don't.

**Detection limit.** With about 29 samples per municipality, a problem affecting fewer than about 1 in 10 addresses may go unseen in one municipality; across all 13 (375 addresses), fewer than about 1 in 125. The nightly live check samples 6 more per municipality every night.

## The oracle

For every resolved home, the live test reads Circulus's calendar file (`/afvalkalender.ics?year=…` for each year in the window, the file its site offers residents to import) in a session of its own, with its own reading of the unit list and nothing of the SDK's. It requires `text/calendar`, one whole day per event, a title of the form "… wordt opgehaald", and no repeat rules. It then compares `name|day` pairs from today to 400 days ahead with what Kliko shows. That window crosses into 2028, where Circulus's JSON already lists days no file holds (a few in January for every home, paper through 2029 for some in Zutphen). Before the SDK asked the file whether a later year is published, the oracle caught exactly those days as extra (first with the window pushed through 2028, then in Zutphen with an earlier rule that counted a year as published from a pickup after January). A third run caught the SDK trusting any event in the file: for a year Circulus has not published, the file holds the rest of the current year instead. The SDK now asks the file only whether it holds a day in the year asked; the days themselves still come from the JSON and are compared one by one. A day missing, a day extra or a stream under another name fails the test. The file comes from the same collector as the JSON the SDK reads, so it rules out mistakes in Kliko, not mistakes at Circulus.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=… bunx vitest run --project circulus test/live.test.ts`, through the full stack: the PDOK locator, the `Calendar` and the Circulus collector. The run also checks Circulus's own answers: `0000ZZ` is not found, and the addition `ZZ9` at a real number in Apeldoorn is not confirmed.

Before that, a survey asked Circulus about 3 plain random addresses in each of the 13 municipalities (all resolved, in the right municipality, with 2026 and 2027 dates), and a run with 10 per municipality found the one unnamed code (`RESTAFR`, "Restafval op maat"; see the README).

## Served municipalities (13)

The final run, on the code in this branch:

| | Count |
| --- | --- |
| Addresses tried | 375 |
| With a house letter or addition | 61 |
| Container pickups after January 2027 | 310 |
| Pickups in 2026 but none in 2027 | **0** |
| No container pickups (shared containers, or only collections on request) | 9 |
| Same days and names as Circulus's calendar files | 319 of 319 resolved |
| Different days or names | **0** |
| Not found, no letter or addition | 22 |
| Not found, with a letter or addition | 34 |
| Resolved at another collector | 0 (the live stack holds only Circulus; that no municipality is claimed twice across platforms is proven by the production calendar build in `apps/mcp/test/coverage.test.ts`) |
| Lookups failed (outage, unreadable answer), or flaky | 0 |

"Not found" is an address PDOK lists that Circulus doesn't know as typed. With a letter or addition, it is mostly a home Circulus holds as the bare number: Kliko never drops a letter or addition to find a calendar, so these are honest "not found" answers, and asking for the bare number finds them. Without one, it is an address Circulus answers "Het opgegeven adres is niet bij ons bekend" for; which kind of building it is was not recorded, as that would mean writing the address down.

| CBS | Municipality | Circulus | Tried | 2027 | 2026 only | None | Not found | Suffix | Same days |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0200 | Apeldoorn | 2 | 29 | 19 | 0 | 3 | 7 | 8 | 22 |
| 1876 | Bronckhorst | 3 | 28 | 24 | 0 | 2 | 2 | 6 | 26 |
| 0213 | Brummen | 4 | 25 | 22 | 0 | 0 | 3 | 2 | 22 |
| 0150 | Deventer | 5 | 30 | 23 | 0 | 2 | 5 | 10 | 25 |
| 0221 | Doesburg | 6 | 30 | 24 | 0 | 0 | 6 | 4 | 24 |
| 0226 | Duiven | 11 | 29 | 26 | 0 | 0 | 3 | 2 | 26 |
| 0232 | Epe | 7 | 30 | 22 | 0 | 1 | 7 | 8 | 23 |
| 0262 | Lochem | 8 | 29 | 23 | 0 | 0 | 6 | 7 | 23 |
| 0275 | Rheden | 13 | 29 | 24 | 0 | 0 | 5 | 3 | 24 |
| 0277 | Rozendaal | 14 | 30 | 27 | 0 | 0 | 3 | 3 | 27 |
| 0285 | Voorst | 10 | 29 | 26 | 0 | 0 | 3 | 3 | 26 |
| 0293 | Westervoort | 12 | 29 | 26 | 0 | 1 | 2 | 1 | 27 |
| 0301 | Zutphen | 9 | 28 | 24 | 0 | 0 | 4 | 4 | 24 |

"Tried" is below 30 where PDOK returned no usable address for a draw. "Not found" adds both kinds; "Suffix" is how many sampled addresses had a letter or addition.

**Earlier runs.** Three earlier full runs led to the final code. The first (379 addresses, compared only to the end of 2027) passed, 335 of 335 the same. With the window at 400 days, the second (378) caught two Zutphen homes showing 2028 days that no calendar file holds, under a rule that counted a year as published from a pickup after January. The third (379) caught every home showing January 2028 days, once the SDK trusted any event in the 2028 file. The third also had four lookups fail twice in a row: three where the oracle could not pick out the unit the SDK had chosen, and one unit list the SDK could not read. They did not recur in the final run or in a probe of 164 unit labels in Apeldoorn and Deventer. Both fail closed (the oracle fails the test; the SDK answers "unavailable", never another home's calendar), and the live test now reports the SDK's own wording and the labels' shapes (letters as `a`, digits as `9`, never a label) if they come back.

## Streams left as "check with Circulus"

| Name (code) | Seen in | Why |
| --- | --- | --- |
| BEST-tas op afroep (`BESTAFR`) | Apeldoorn, Epe, Zutphen | Collected only after the resident books it |
| GFT op maat (`GFTAFR`) | Bronckhorst, Lochem | Circulus's Bronckhorst page describes "Inzamelen op maat": emptied only after the resident registers the container for a round. Lochem has no such page; the same reading there is an inference |
| Restafval op maat (`RESTAFR`) | Apeldoorn, Bronckhorst, Lochem | The same, for the grey container. Apeldoorn and Lochem have no such page |

These are in `KNOWN_UNMAPPED` in the live test. Any other unmapped name fails it.

## Excluded

None. Every municipality Circulus lists passed.
