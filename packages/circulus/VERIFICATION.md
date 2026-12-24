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

**Detection limit.** With about 29 samples per municipality, a problem affecting fewer than about 1 in 10 addresses may go unseen in one municipality; across all 13 (373 addresses), fewer than about 1 in 125. The nightly live check samples 6 more per municipality every night.

## The oracle

For every resolved home, the live test reads Circulus's calendar file (`/afvalkalender.ics?year=…` for each year in the window, the file its site offers residents to import) in a session of its own, with its own reading of the unit list and nothing of the SDK's. It requires `text/calendar`, one whole day per event, a title of the form "… wordt opgehaald", and no repeat rules. It then compares `name|day` pairs from today to 400 days ahead with what Kliko shows. That window crosses into 2028, where Circulus's JSON already lists days no file holds (a few in January for every home, paper through 2029 for some in Zutphen). Before the SDK asked the file whether a later year is published, the oracle caught exactly those days as extra (first with the window pushed through 2028, then in Zutphen with an earlier rule that counted a year as published from a pickup after January). A third run caught the SDK trusting any event in the file: for a year Circulus has not published, the file holds the rest of the current year instead. The SDK now asks the file only whether it holds a day in the year asked; the days themselves still come from the JSON and are compared one by one. A day missing, a day extra or a stream under another name fails the test. The file comes from the same collector as the JSON the SDK reads, so it rules out mistakes in Kliko, not mistakes at Circulus.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=… bunx vitest run --project circulus test/live.test.ts`, through the full stack: the PDOK locator, the `Calendar` and the Circulus collector. The run also checks Circulus's own answers: `0000ZZ` is not found, and the addition `ZZ9` at a real number in Apeldoorn is not confirmed.

Before that, a survey asked Circulus about 3 plain random addresses in each of the 13 municipalities (all resolved, in the right municipality, with 2026 and 2027 dates), and a run with 10 per municipality found the one unnamed code (`RESTAFR`, "Restafval op maat"; see the README).

## Served municipalities (13)

The final run, on the code in this branch:

| | Count |
| --- | --- |
| Addresses tried | 373 |
| With a house letter or addition | 69 |
| Container pickups after January 2027 | 309 |
| Pickups in 2026 but none in 2027 | **0** |
| No container pickups (shared containers, or only collections on request) | 5 |
| Same days and names as Circulus's calendar files | 314 of 314 resolved |
| Different days or names | **0** |
| Not found, no letter or addition | 30 |
| Not found, with a letter or addition | 29 |
| Resolved at another collector | 0 (the live stack holds only Circulus; that no municipality is claimed twice across platforms is proven by the production calendar build in `apps/mcp/test/coverage.test.ts`) |
| Lookups failed (outage, unreadable answer), or flaky | 0 |

"Not found" is an address PDOK lists that Circulus doesn't know as typed. With a letter or addition, it is mostly a home Circulus holds as the bare number: Kliko never drops a letter or addition to find a calendar, so these are honest "not found" answers, and asking for the bare number finds them. Without one, it is an address Circulus answers "Het opgegeven adres is niet bij ons bekend" for; which kind of building it is was not recorded, as that would mean writing the address down.

| CBS | Municipality | Circulus | Tried | 2027 | 2026 only | None | Not found | Suffix | Same days |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0200 | Apeldoorn | 2 | 28 | 19 | 0 | 4 | 5 | 10 | 23 |
| 1876 | Bronckhorst | 3 | 30 | 25 | 0 | 1 | 4 | 4 | 26 |
| 0213 | Brummen | 4 | 27 | 21 | 0 | 0 | 6 | 5 | 21 |
| 0150 | Deventer | 5 | 28 | 25 | 0 | 0 | 3 | 7 | 25 |
| 0221 | Doesburg | 6 | 28 | 23 | 0 | 0 | 5 | 3 | 23 |
| 0226 | Duiven | 11 | 29 | 26 | 0 | 0 | 3 | 0 | 26 |
| 0232 | Epe | 7 | 29 | 17 | 0 | 0 | 12 | 11 | 17 |
| 0262 | Lochem | 8 | 29 | 24 | 0 | 0 | 5 | 8 | 24 |
| 0275 | Rheden | 13 | 29 | 26 | 0 | 0 | 3 | 5 | 26 |
| 0277 | Rozendaal | 14 | 29 | 27 | 0 | 0 | 2 | 3 | 27 |
| 0285 | Voorst | 10 | 30 | 28 | 0 | 0 | 2 | 4 | 28 |
| 0293 | Westervoort | 12 | 30 | 29 | 0 | 0 | 1 | 2 | 29 |
| 0301 | Zutphen | 9 | 27 | 19 | 0 | 0 | 8 | 7 | 19 |

"Tried" is below 30 where PDOK returned no usable address for a draw. "Not found" adds both kinds; "Suffix" is how many sampled addresses had a letter or addition.

**Earlier runs.** Five earlier full runs led to the final code; each failure below failed closed (the test failed, or Kliko answered "unavailable"), never showing another home's days.

- The first (379 addresses, compared only to the end of 2027) passed, 335 of 335 the same.
- With the window at 400 days, the second (378) caught two Zutphen homes showing 2028 days that no calendar file holds, under a rule that counted a year as published from a pickup after January.
- The third (379) caught every home showing January 2028 days, once the SDK trusted any event in the 2028 file (an unpublished year's file holds the current year instead). It also had three lookups where the oracle could not pick out the unit: labels whose addition repeats the house number (`Teststraat 12 A 12`), which the oracle read wrongly and the SDK reads right. Fixed in the oracle; a probe of 963 unit labels in Duiven and Deventer then found no disagreement. One unit list the SDK could not read did not recur.
- The fourth (375) passed, 319 of 319 the same.
- The fifth (380) added a check that the page heading's street equals the street Circulus gave when registering. Three homes failed it: Circulus's page and its register answer do not always write a street the same way, though a probe of 406 more homes found no such difference. As postcode, number and suffix together are unique, the street is now compared only where the heading could be read as another number (a street part ending in a number).

## Streams left as "check with Circulus"

| Name (code) | Seen in | Why |
| --- | --- | --- |
| BEST-tas op afroep (`BESTAFR`) | Apeldoorn, Epe, Zutphen | Collected only after the resident books it |
| GFT op maat (`GFTAFR`) | Bronckhorst, Lochem | Circulus's Bronckhorst page describes "Inzamelen op maat": emptied only after the resident registers the container for a round. Lochem has no such page; the same reading there is an inference |
| Restafval op maat (`RESTAFR`) | Apeldoorn, Bronckhorst, Lochem | The same, for the grey container. Apeldoorn and Lochem have no such page |

These are in `KNOWN_UNMAPPED` in the live test. Any other unmapped name fails it.

## Excluded

None. Every municipality Circulus lists passed.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Apeldoorn | 0200 | 2312234 | 30 | 30 | 21 | 0 | 6 | 3 | 0 | 27 | Passed |
| Deventer | 0150 | 2312234 | 30 | 30 | 30 | 0 | 0 | 0 | 0 | 30 | Passed |
