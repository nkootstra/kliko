# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (`koad` or Kliko's `postcode:number:addition`) or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`), on 12 December 2026, three days after ROVA published its 2027 calendars.

## The rule

The same rule as Ximmio and Opzet, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at ROVA and the routing sends them to ROVA, never to another collector, and no lookup fails;
- addresses with regular bins have pickups after January 2027 (a calendar showing only the first days of next year proves nothing);
- **no** sampled home has pickups in 2026 but none in 2027.

Only mapped bins count as regular. The GRIP-wagen (a drop-off truck) and every `Unknown` type don't.

**Detection limit.** With about 57 samples per municipality, a problem affecting fewer than about 1 in 20 addresses may go unseen. The nightly live check samples 4 more per municipality every night.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=… bunx vitest run --project rova test/live.test.ts`, twice, through the full stack: the PDOK locator, the `Calendar` and the ROVA collector. Each run also checks the exclusions and ROVA's own answers (below).

Before that, a survey asked ROVA about 4 random addresses in each of the 23 municipalities in ROVA's 2025 annual report, in Leusden, De Bilt and Arnhem, and in 35 neighbouring municipalities.

## Served municipalities (22), both runs

| | Count |
| --- | --- |
| Addresses tried | 1,261 |
| With a house letter or addition | 226 |
| Regular pickups after January 2027 | 1,025 |
| Pickups in 2026 but none in 2027 | **0** |
| No regular pickups (no kerbside collection, such as flats with shared containers) | 49 |
| Not found, no letter or addition | 86 |
| Not found, with a letter or addition | 101 |
| Resolved at another collector | 0 (the live stack holds only ROVA; that no municipality is claimed twice across platforms is proven by the production calendar build in `apps/mcp/test/coverage.test.ts`) |
| Lookups failed (outage, unreadable answer) | 0 |

"Not found" is an address PDOK lists that ROVA doesn't know as typed: mostly units known by another letter or addition, garages, sheds and new builds. Kliko never drops a letter or addition to find a calendar, so these are honest "not found" answers.

| CBS | Municipality | ROVA | Tried | 2027 | 2026 only | None | Not found | Suffix |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0197 | Aalten | 1 | 58 | 50 | 0 | 1 | 7 | 14 |
| 0307 | Amersfoort | 2 | 54 | 42 | 0 | 7 | 5 | 10 |
| 0313 | Bunschoten | 3 | 59 | 40 | 0 | 8 | 11 | 10 |
| 0148 | Dalfsen | 4 | 57 | 50 | 0 | 1 | 6 | 11 |
| 1774 | Dinkelland | 22 | 60 | 50 | 0 | 0 | 10 | 10 |
| 0160 | Hardenberg | 5 | 60 | 43 | 0 | 1 | 16 | 12 |
| 0244 | Hattem | 6 | 57 | 41 | 0 | 5 | 11 | 14 |
| 0246 | Heerde | 7 | 58 | 53 | 0 | 0 | 5 | 8 |
| 1773 | Olst-Wijhe | 10 | 54 | 48 | 0 | 3 | 3 | 10 |
| 0175 | Ommen | 11 | 55 | 45 | 0 | 0 | 10 | 15 |
| 1586 | Oost Gelre | 12 | 56 | 50 | 0 | 1 | 5 | 11 |
| 0177 | Raalte | 13 | 60 | 50 | 0 | 2 | 8 | 11 |
| 0180 | Staphorst | 14 | 57 | 50 | 0 | 0 | 7 | 9 |
| 1708 | Steenwijkerland | 15 | 58 | 47 | 0 | 0 | 11 | 11 |
| 0183 | Tubbergen | 23 | 59 | 52 | 0 | 1 | 6 | 3 |
| 1700 | Twenterand | 16 | 58 | 43 | 0 | 5 | 10 | 10 |
| 0184 | Urk | 17 | 58 | 51 | 0 | 2 | 5 | 6 |
| 1701 | Westerveld | 18 | 56 | 45 | 0 | 0 | 11 | 12 |
| 0294 | Winterswijk | 19 | 58 | 44 | 0 | 4 | 10 | 9 |
| 0351 | Woudenberg | 24 | 55 | 47 | 0 | 2 | 6 | 5 |
| 1896 | Zwartewaterland | 20 | 57 | 48 | 0 | 1 | 8 | 7 |
| 0193 | Zwolle | 21 | 57 | 36 | 0 | 5 | 16 | 18 |

"Suffix" counts sampled addresses with a house letter or addition, found or not.

**Waste types.** Every stream seen maps to a bin (table in the README), except one stream ROVA calls "Medisch afval", seen in Westerveld. It is shown under ROVA's own name. GRIP-wagen days come from a separate endpoint (see the README). A third run of 30 addresses per municipality, with them included: 632 tried, 534 with 2027 pickups, none with 2026 only, none elsewhere; one lookup failed (Olst-Wijhe, the GRIP answer could not be read), which neither 49 more GRIP answers there nor a rerun of 30 reproduced. Any GRIP failure makes that address's calendar unavailable, never a calendar without the truck. Lettered homes and additions: the GRIP endpoint refused exactly the 13 of 31 that `/api/address` did not know either.

## ROVA's own answers

Checked on every run:

- `0000ZZ 1` is not found.
- A random Zwolle address with the made-up addition `ZZ9` is not found, never answered with the bare number's calendar. In the survey, 64 of 64 made-up additions at real numbers were refused.

## Excluded

| Municipality | Why | Evidence |
| --- | --- | --- |
| Oost Gelre | Left out on 18 December 2026, the owner's decision: ROVA's address API refuses its addresses (`500`, `adres_niet_in_werkgebied`, "not in the service area") while `/api/municipalities` still lists Oost-Gelre (id 12). Served until then (the admission counts in the table above). Kliko answers it as not covered, with that reason, until ROVA answers for it again. | Scheduled run 50268129770 (seed 489372504, about 10:00Z): 6 of 6 homes failed with the address endpoint's HTTP 500; a local run at the same seed, the same. Raw probes (statuses and error codes only): 3 of 3 plain homes `adres_niet_in_werkgebied` at about 11:00Z; at 12:08Z, 2 of 2 plain homes the same and 1 home with a letter or addition `adres_niet_gevonden`. Run 50216081100 (03:18Z that day) had passed it, 6 of 6 with 2027 days, so ROVA changed between about 04:00Z and 10:00Z. No source says ROVA leaves Oost Gelre. The live test's watch (`test/withdrawn.ts`) asks ROVA about 4 random Oost Gelre homes each night as if it served them, and fails with "due" once one resolves again. Only ROVA's own refusal, confirmed raw, counts as "still refused": a watch that judged no home (a PDOK or ROVA outage, another 500) fails as "could not judge". On 18 December it judged 4 homes: 2 refused, 2 not found. |
| Kampen | The municipality collects household waste itself (Afvalstoffenverordening Kampen 2023, art. 3). ROVA collects only glass and chemical waste there. Answered through MijnAfvalwijzer. | ROVA knew none of the survey's 4 random addresses (all `adres_niet_gevonden`). The live test checks on every run that the ROVA collector never accepts a Kampen address. |

## De Bilt: back to upcoming (the owner's decision, 18 December 2026)

**De Bilt is `upcoming`, not served.** On 18 December 2026 the owner moved it back from `served` with a dated start to `upcoming`, as for Leusden on 15 December. It is not routed to ROVA, so its addresses are answered as not covered, before and after 1 January, until a 30-home recheck finds every home ROVA knows there with 2027 days. From 1 January the nightly check fails with "due", which triggers that recheck.

**Why.** ROVA knows homes in De Bilt that it has published no 2027 day for:

- Two live runs failed on one De Bilt home each, both with GRIP's "address invalid, yet the address endpoint knows it": run 49819300590 (16 December, 1 of 6 homes) and scheduled run 50268129770 (18 December, seed 489372504, 1 of 6 homes). Three other runs drew no such home (17 and 18 December, 6 homes each).
- A local run of the whole live file at seed 489372504 (18 December, 6 homes per municipality) failed De Bilt the same way: 6 tried, 5 with 2027 pickups, 5 of 5 the same days as ROVA publishes, 1 failed.
- The same 6 homes were then asked raw, twice each (counts and statuses only). The failing home has no letter or addition. ROVA's address endpoint answered 200 and put it in municipality 26 (De Bilt). GRIP answered 500 `ADDRESS_INVALID` both times. **ROVA's 2027 calendar for it held 0 entries.** The other 5 homes had 13 to 90 entries, and GRIP answered 204 for them (De Bilt has no GRIP-wagen).
- So GRIP's refusal was the only thing that kept Kliko from answering that home. Had GRIP answered 204, the SDK would have found the home still known at ROVA and shown it as having no pickups, which is Leusden's blocker.

Before 1 January, PreZero collects (outside Kliko; residents use Mijn Afvalwijzer). No collector in Kliko hands De Bilt over, and none is left with a gap: every De Bilt address is answered as not covered, never as "no pickups".

### The admission of 15 December 2026, kept for the record

De Bilt moves from PreZero to ROVA on 1 January 2027 ([De Bilt](https://www.debilt.nl/afval-en-groen/afval/afvalinzameling-gaat-naar-rova): "Vanaf 1 januari 2027 gaat ROVA het afval in gemeente De Bilt inzamelen"; its table names PreZero as the collector until then, and residents use the Afvalwijzer app for 2026, whose site is Mijn Afvalwijzer). ROVA lists it as municipality 26 with 2027 calendars. It was served with a `starts` entry from 15 to 18 December 2026: before 1 January its addresses resolved to ROVA, the days before were a gap naming PreZero and Mijn Afvalwijzer, and none of ROVA's days before 1 January were shown.

Two runs of `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 … -t "Leusden|De Bilt|dated starts"` with both in `served` (the sampler drew 26 and 28 De Bilt addresses):

| | Run 1 | Run 2 |
| --- | --- | --- |
| Addresses tried | 26 | 28 |
| With a house letter or addition | 5 | 2 |
| Regular pickups after January 2027 | 22 | 26 |
| Pickups in 2026 but none in 2027 | **0** | **0** |
| ROVA lists no day at all | 0 | 0 |
| Days, none for a regular bin | 0 | 0 |
| Not found, no letter or addition | 2 | 1 |
| Not found, with a letter or addition | 2 | 1 |
| Resolved at another collector | 0 | 0 |
| Lookups failed | 0 | 0 |
| Same days as ROVA's own answer, from 1 January | 22 of 22 | 26 of 26 |
| ROVA days before 1 January (hidden) | 0 | 0 |

Every stream seen is mapped. Two probes (a throwaway script, not committed; counts only) asked ROVA's 2027 calendar and Mijn Afvalwijzer's 2026 page for random De Bilt addresses. In the first, 33 of 36 had ROVA days; the 3 without all had a letter or addition (whether ROVA knew them was not asked). The second also asked ROVA's address endpoint: all 30 of 35 addresses ROVA knows had 2027 days; 5 were unknown at ROVA (3 with a letter or addition; 2 without, both with 2026 kerbside days at Mijn Afvalwijzer), which Kliko answers as not found, never as no pickups. Mijn Afvalwijzer had 2026 kerbside days for every De Bilt home ROVA has days for.

### Cross-check with 2026, 28 December 2026: gaps

The opt-in cross-check (`test/live-crosscheck.test.ts`, `KLIKO_CROSSCHECK=debilt`, seed 2812310, at `873aef45`) compared 30 homes: each regular type at Mijn Afvalwijzer in October to December 2026 against its days at ROVA in 2027. Counts only. It is not an admission run.

| | Homes |
| --- | ---: |
| Drawn | 38 |
| Not compared (7 unknown at Mijn Afvalwijzer, 1 drawn twice) | 8 |
| **Compared** | **30** |
| Every 2026 type has 2027 days | 20 |
| Known at ROVA, some types without a 2027 day | 7 |
| Known at ROVA, no regular 2027 day | 2 |
| Unknown at ROVA | 1 |

- The 7 homes each lack GFT, residual waste and packaging, and have at least one other regular type at ROVA, which the report does not name. A combined residual and packaging bin there would also read as losing both. The 2 homes lack those three and paper.
- No stream was unmapped, GRIP refused no home, and the run finished, which a 403 or 429 would have prevented.
- The check cannot tell a calendar ROVA has not published yet from a collection that ends. Until that is known, Kliko could show the 2 homes as having no pickups, and leave bins out at the 7. De Bilt stays `upcoming`.
- The runs of 15 December did not compare types, so they could not show the 7.

## Leusden: not admitted yet (15 December 2026)

ROVA lists Leusden (municipality 25) with 2027 calendars, but too many homes ROVA knows have none. Two live runs at 30: 6 of 30 and 4 of 29 sampled homes resolved at ROVA with no day at all, against 49 of 1,261 across the 22 served municipalities. Eight probes of 35 to 39 random Leusden addresses each (a throwaway script, not committed; counts only) compared ROVA with Mijn Afvalwijzer's 2026 calendar. Each found homes with no ROVA day in 2027 but 2026 kerbside days at Mijn Afvalwijzer (from the second probe on, all among homes ROVA's address endpoint knows). In the last, with every 2026 stream counted, 8 homes ROVA knows had no ROVA day in 2027, and all 8 had kerbside days in late 2026 (6 GFT, paper and PMD, the same streams as the 27 homes ROVA has days for; 1 paper and PMD; 1 PMD). Leusden's page says residents keep their containers, so these homes most likely will have collections that ROVA has not published yet. Kliko would show them as having no pickups, so Leusden stays in `upcoming`: from 1 January the nightly check fails with "due", and it is sampled again then.

### Cross-checks with 2026, 24 and 28 December 2026: gaps

The same cross-check for Leusden (`KLIKO_CROSSCHECK=leusden`), counts only:

| | 24 December, seed 2412266 | 28 December, seed 2412266 | 28 December, seed 2812327 |
| --- | ---: | ---: | ---: |
| Drawn | 34 | 34 | 34 |
| Not compared: unknown at Mijn Afvalwijzer | 3 | 3 | 2 |
| Not compared: no regular day there in October to December | 1 | 1 | 2 |
| **Compared** | **30** | **30** | **30** |
| Every named 2026 type has 2027 days | 28 | 28 | 27 |
| Known at ROVA, some types without a 2027 day | 0 | 0 | 1 |
| Known at ROVA, no 2027 day of a regular type Kliko can name | 2 | 2 | 2 |
| Homes with an unmapped stream, of all found at Mijn Afvalwijzer | not reported | 30 of 31 | 31 of 32 |

- Paper is the only named type lost: at 2, 2 and 3 homes. The homes with no named 2027 day had paper as their only named type in 2026. The same seed gave the same counts four days later. The report does not show that the same homes were drawn, but if so, ROVA had not filled those gaps.
- **These runs most likely left GFT and packaging out.** On 28 December nearly every home found at Mijn Afvalwijzer had a stream that no rule maps. The check leaves such a stream out, so its loss did not show, and "every named 2026 type has 2027 days" does not mean a home is complete. A third, small run that day (seed 2812410, 10 homes compared, 12 drawn) reported the names. The streams are `GFT afval` and `PMD`. The shared Mijn Afvalwijzer rules match a code and label together: none has the label `GFT afval`, and `PMD` is mapped only with the code `pmd`, so Leusden's must use another. That the two earlier runs left out the same streams is an inference: their reports do not name them. Of the 11 homes found there:

  | Unmapped at Mijn Afvalwijzer, October to December | Homes | Streams ROVA has in 2027 besides the named ones |
  | --- | ---: | --- |
  | `GFT afval` and `PMD` | 9 | GFT and packaging |
  | `GFT afval` and `PMD` | 1 | packaging only |
  | `PMD` | 1 | none |

  Two of 11 homes may lack a 2027 stream. The report shows only additions. It omits a type already named in the baseline, even if ROVA lists it. The labels alone cannot establish a mapping. All 10 compared homes read as complete on their named types alone. That run ends as "no baseline" by design, because it compares fewer than 30 homes.
- Every run finished; a 403 or 429 would have stopped it. Leusden stays `upcoming`.

The admission check now returns `unknown` if an otherwise passing run counts any unmapped stream. This includes a home with only unmapped streams in the baseline. A mapped gap still gives `gaps`. Fewer than 30 comparable homes still gives `noBaseline`. One date per mapped type in 2027 shows only that ROVA published that type. It cannot confirm collection frequency or coverage throughout the year.

Mijn Afvalwijzer drops the 2026 calendar on 1 January 2027. The 30-home ROVA check can then verify published dates, but it cannot repeat the comparison or show that the gaps closed. Investigate missed addresses and empty calendars. Before admission, confirm expected paper, GFT and PMD service per home with ROVA or the municipality, or document an explicit owner exception. Record counts only.

## Upcoming

Announced moves to ROVA. They are not routed or counted until verified; from their date, the live test samples them and fails with "due".

| Municipality | From | Until then | State on 12 December 2026 |
| --- | --- | --- | --- |
| De Bilt | 2027-01-01 | PreZero | Served with a dated start from 15 December; moved back here on 18 December 2026 (the owner's decision, above): ROVA knows homes there with no 2027 day. Verify again in January, every one of 30 homes with 2027 days. |
| Leusden | 2027-01-01 | Remondis | ROVA has 2027 calendars (municipality 25), but not for every home it knows (above). Verify again in January. |
| Arnhem | 2027-07-01 | PreZero, through Kliko's Opzet collector | ROVA doesn't know Arnhem addresses yet. |

Sources: [ROVA annual report 2025](https://jaarverslag.rova.nl/jaarverslag-rova-2025/over-rova#kerncijfers-rova-gemeenten), [Leusden](https://www.leusden.nl/rova), [De Bilt](https://www.debilt.nl/afval-en-groen/afval/afvalinzameling-gaat-naar-rova), [Kampen's regulation](https://lokaleregelgeving.overheid.nl/CVDR691575/1).

## Not ROVA

None of 4 random addresses in each of 35 neighbouring municipalities was known at ROVA.

## Days, compared with ROVA's own answer (12 December 2026)

The live test now compares every sampled home's days with ROVA's calendar and GRIP endpoints, read without the SDK. In a run of 6 homes per municipality, all 28 tests passed and 102 of 102 homes showed exactly the dates ROVA publishes, GRIP-wagen stops included. This proves Kliko passes on the dates ROVA's API publishes; it does not check the types or compare with a second source.

## GRIP refusing homes ROVA knows (December 2026)

ROVA's GRIP endpoint answers `500 ADDRESS_INVALID` for some homes its address endpoint knows. Kliko then fails closed: that home's whole calendar is "can't be read", never shown without the truck (README, "The GRIP-wagen"). The live test names the answer since 15 December (#74).

- **16 December** (nightly run 49966442542, not yet seeded): Urk, 1 of 6 homes, "address invalid, yet the address endpoint knows it". A local run of 30 Urk homes on 17 December (seed 20261217) had none: 24 with 2027 pickups, 6 not found, 24 of 24 the same days as ROVA publishes.
- **17 December** (nightly run 50025181478, seed 276442313): Hattem, 1 of 6 homes, the same answer. The same seed drew the same homes locally that day, and the same home failed the same way, again on the test's second try. It has no letter or addition. GRIP answered 500 to every request for it that day, in the nightly run and in two local runs about two hours later, so it is lasting for that home, not a passing fault.
- **16 and 18 December** (runs 49819300590 and 50268129770): De Bilt, 1 of 6 homes each time. At seed 489372504 the refused home had no 2027 calendar entry at all (see "De Bilt" above), so there GRIP refused a home ROVA knows but has not published.
- **16 December, 14:25Z** (run 49819300590): besides De Bilt, Raalte and Winterswijk, 1 of 6 homes each.
- **18 and 19 December** (runs 50386834525 at 20:57Z, 50436741226 at 03:17Z, 50469573549 at 09:14Z, each its own seed): Dalfsen and Twenterand at 20:57Z, Twenterand and Westerveld at 03:17Z, Dalfsen at 09:14Z, 1 of 6 homes each time. Run 50216081100 (18 December, 03:18Z) had none.
- **The pattern, 19 December.** 0 to 3 homes a run, each in a different municipality: 11 refusals in 8 runs from 16 to 19 December, in 8 municipalities (De Bilt, served until 18 December, among them); runs at 03:17Z, 09:14Z, 14:25Z and 20:57Z all have them, so it is not the time of day. The homes it could be told for (Hattem, De Bilt) have no letter or addition, so it is not a unit kind. Where a home was asked again (Hattem, De Bilt) it was refused again, hours later. The one refused home whose calendar was read (De Bilt) had no 2027 day, which points at homes ROVA knows but has not published; one home is not proof. A live-test-only diagnostic (approved on 19 December, after #267) will count, per refused home, whether ROVA's 2027 calendar has days, so the next runs say which it is. It changes no verdict.
- **The diagnostic** (`test/gripDiagnostic.ts`, approved on 19 December, after #267). When GRIP refuses a home (`addressGone` on `grip:`), the live test reads that home's calendar once (`/api/waste-calendar/year`, the year the next-year rule judges: next year in December), its retry included, and the report line counts `gripRefused: { published, unpublished, unread }` (a list with days, an empty list, any other answer or none). Counts only: never the answer, the address or ROVA's id. It runs for every GRIP refusal, whether or not the address endpoint still knows the home, and a home refused once and answered on the retry (`flaky:`) is counted too. The nightly summary lists the counts under "Homes GRIP refused, by their calendar". The home fails exactly as before, with the same error, whatever the read says; `test/gripDiagnostic.test.ts` checks that, and pins the live test's wiring.
- **Before #74** the same failure ("grip: unreadable response", answer unnamed) hit one home each in Heerde and Westerveld (14 December) and Olst-Wijhe ("Waste types" above); none could be drawn again. In Heerde and Westerveld, GRIP answered 204 (no GRIP-wagen) for all 8 homes found in a sample of 10 on 15 December, so if those two failures were refusals, GRIP refuses some homes even where there is no truck; their answers were not named, and whether Urk, Hattem and Olst-Wijhe have a GRIP-wagen was not checked.

- **23 December, a wide local run** (seed `122309701`, 20 homes in each of 21 municipalities, drawn from every address since #355): GRIP refused 6 of 420 homes, 3 in Ommen and 1 each in Aalten, Steenwijkerland and Zwolle. The diagnostic read all 6: ROVA's 2027 calendar was an empty list for every one (`published` 0, `unpublished` 6, `unread` 0). With De Bilt's that is 7 of 7 refused homes read so far without a 2027 day.
- **20 to 24 December, nine nightly runs** (1,188 homes drawn): 7 refusals in 5 municipalities: Staphorst 3, and Westerveld, Dinkelland, Tubbergen and Urk 1 each. The diagnostic read all 7: `unpublished` every time. Run 51565175330 (24 December, seed 553180398) had 3 of 132, in Dinkelland, Tubbergen and Urk, as many as any nightly run so far. A local rerun at its seed gave the same 3 refusals.
- **All nightly runs from 16 to 24 December:** 18 refusals in 17 runs. Together with the wide run, 14 municipalities served today have had at least one: Aalten, Dalfsen, Dinkelland, Hattem, Ommen, Raalte, Staphorst, Steenwijkerland, Tubbergen, Twenterand, Urk, Westerveld, Winterswijk and Zwolle.
- **Refused homes whose calendar was read, from every source:** 15 of 15 had no 2027 day (7 nightly, 6 in the wide run, De Bilt 1, Oost Gelre 1). These are 15 reads, not certainly 15 different homes. To be read again on 4 January 2027: homes still without a 2027 calendar by then have no days at all.

So: about one home in 70 in the wide run and one in 170 in the nightly runs since 20 December, more than the one in a few hundred noted on 19 December, refused by GRIP while ROVA's address endpoint knows it. Every refused home read so far has no 2027 calendar at ROVA either, so the refusal hides no 2027 days Kliko could show. For such a home Kliko shows no calendar at all. Showing its calendar without the GRIP-wagen days (with a note that ROVA does not list the truck for it) would change the rule that a GRIP failure makes the calendar unavailable: that is the owner's decision, not made here.

## The address endpoint failing for a home ROVA's calendar knows (21 December 2026)

ROVA's address endpoint (`/api/address`) answers HTTP 500 with an empty body for at least one Hardenberg home whose calendar ROVA does publish. This is not GRIP's refusal above, not the `404 adres_niet_gevonden` for an unknown address, and not Oost Gelre's `500 adres_niet_in_werkgebied`.

- **21 December** (nightly run 50720196205, seed 955131081, 6 homes): Hardenberg failed, 1 of 6 homes with `upstreamError: address: HTTP 500`, twice in a row. A local rerun at the same seed that morning (07:20Z) gave the same result: 6 tried, 3 with 2027 pickups, 2 plain addresses not found, 1 failed; 3 of 3 had the same days as ROVA publishes.
- The same 6 homes were drawn again in memory and asked raw, twice each, about 1.5 seconds apart. Only statuses, ROVA's error codes and entry counts were read. 3 homes got 200 in municipality 5 (Hardenberg), 2 got `404 adres_niet_gevonden`, and the failing home got HTTP 500 with an empty body both times. It has no letter or addition. ROVA's calendar endpoint answered 200 for that home: 96 entries for 2026 and 48 for 2027.

Kliko answers that address as unavailable (an upstream error), never with wrong days or "no pickups". The SDK is not changed: reading the calendar without the address lookup would drop the check that the address is ROVA's and in a municipality Kliko routes to ROVA. The live test gets no tolerance for it either, so the nightly check fails on the nights it draws such a home. If it recurs across nights for other homes, it is reported.

**23 December: the same failure in Dinkelland.** The nightly run 51236360417 (seed `100211812`) failed on 1 of 6 Dinkelland homes with `address: HTTP 500`. A local rerun at the same seed gave the same result: 6 tried, 5 with 2027 pickups and exactly the days ROVA publishes, 1 failed. Whether ROVA's calendar knows that home was not checked. This is the second municipality in three days, so it is reported here as said above. The SDK and the live test are unchanged.

## Oost Gelre recheck on 22 December 2026

Oost Gelre stays excluded. The publication watch reported that address lookups worked again. A temporary served entry with ROVA number 12 failed the live check (seed `22122603`). GRIP rejected one home that the address service recognised. The diagnostic found no published calendar there. Of 30 draws, 22 had next year's pickups, two had only drop-off days and five were not found (two plain and three units). All 24 comparisons matched. The test requires zero failed lookups.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Amersfoort | 0307 | 2312235 | 40 | 40 | 27 | 0 | 10 | 3 | 0 | 37 | Passed |

## Oost Gelre recheck on 24 December 2026

Oost Gelre stays excluded. The publication watch was due: it judged 4 of 6 sampled homes, and ROVA published a calendar for all 4. A temporary served entry with ROVA number 12 failed the live check (seed `2412263`, 30 homes). One home failed with `upstreamError: address: HTTP 500`, so this time the address endpoint failed, not GRIP. A rerun at the same seed gave the same counts. Of 30 draws, 28 had next year's pickups and one unit was not found. None had pickups only this year, and none resolved at another collector. All 28 comparisons matched ROVA's published days. Afterwards the same 30 homes were drawn again in memory and looked up once more, one at a time. 28 were found again, the same unit was not found, and the same home failed with the address 500. That home has a letter or addition. Asked once more, raw, its address lookup answered HTTP 500 with an empty body and no content type. That matches the empty-body 500 seen in Hardenberg (see above), not Oost Gelre's `adres_niet_in_werkgebied` refusal. Dinkelland failed with the same error on 23 December, but its body was not read. The Oost Gelre home still did not answer at about 09:00 local.

Both attempts together (22 and 24 December): 60 draws. 50 had next year's pickups, 2 had only drop-off days and 6 were not found (2 plain addresses, 4 units). 2 lookups failed, one refused by GRIP and one with an address 500. All 52 comparisons matched. The test requires zero failed lookups, so the watch keeps running.

**The owner's decision (24 December 2026):** Oost Gelre stays left out until a new attempt in January 2027. That attempt has to pass the usual rule, with no failed lookups.
