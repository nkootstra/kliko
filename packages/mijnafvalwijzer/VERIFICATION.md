# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, page or upstream id is recorded here or anywhere else. Every number below was computed from the live test's own reports (`KLIKO_LIVE_REPORT`) and the BAG checks, all on 12 December 2026.

## The rule

A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve on MijnAfvalwijzer and the routing sends them to this entry, never to another collector, and no lookup fails;
- addresses with regular bins have pickups after January of next year (a page showing only the first days of next year proves nothing);
- **at most about 1 in 30** sampled homes with a calendar has pickups this year but none next year.

Only mapped bins count as regular. Christmas trees, branches, textile, drop-off trucks and every `Unknown` type don't.

**Why 1 in 30, not zero.** Across the platform, MijnAfvalwijzer leaves about 1 in 200 households without next year's calendar in December (7 of 1,396 sampled homes in served municipalities, spread over many municipalities). A zero rule would exclude more municipalities the more you sample. The owner chose to allow rare gaps (December 2026). Such a household sees its calendar end in December, and `calendar_known_until` says so: never a wrong date. Municipalities with more than 1 in 30 are excluded.

**The nightly check rechecks before failing** (the owner's decision, 14 December 2026). Its six homes per municipality break 1 in 30 with a single home, so a nightly sample that breaks it is asked again about fresh addresses, 30 at a time and up to 90, until 30 of them have a calendar, and judged on those alone: it fails only if 90 addresses hold fewer than 30 homes with a calendar, or more than 1 in 30 of them lack next year. Every round counts: a second round is drawn because the first had too few homes, not because of what they showed. Every other rule fails at once, on both samples. A sample of 30 or more, as in a proof run, gets no recheck. The decision is `LiveSample.nextYearVerdict` and the recheck `LiveSample.recheckSample`, in `packages/pdok/testing`, and the summary shows the recheck's counts as a row of its own, marked "(recheck)".

**Detection limit.** With 30 to 80 samples per municipality, a problem affecting fewer than about 1 in 20 addresses may go unseen. The live test is the canary: run it before relying on a municipality for a new year.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=… KLIKO_LIVE_REPORT=… bun run test` in `packages/mijnafvalwijzer`, through the full stack: the PDOK locator, the `Calendar` and the MijnAfvalwijzer collectors. There were runs of 6, 8, 8 and 30 addresses per municipality, plus re-samples of borderline cases. Excluded municipalities and candidates were sampled with `KLIKO_LIVE_CODES`.

## Candidate surveys on 29 December 2026

Each survey drew 30 homes. The table counts a calendar as reaching 2027 only if it has regular pickups after January. The last column counts calendars where both dates and types matched the independent reading of the page.

| Municipality | Not found or ambiguous | No regular pickups | 2026 only | Reached 2027 | Matched |
| --- | ---: | ---: | ---: | ---: | ---: |
| Roermond | 3 | 0 | 0 | 27 | 27 of 27 |
| Barneveld | 8 | 0 | 4 | 18 | 22 of 22 |
| Doetinchem with the local GFT+E rule | 2 | 0 | 5 | 23 | 28 of 28 |
| Leiderdorp | 1 | 8 | 2 | 19 | 29 of 29 |

No lookup failed or resolved at another collector.

Barneveld, Doetinchem and Leiderdorp still exceed the limit of one missing calendar in 30. In a separate first draw for Doetinchem, the shared rules alone gave the correct dates for all 28 calendars but different types for 18. The repeat used the local `GREEN` rule documented on 22 December. Both draws had 5 of 28 calendars with 2026 pickups only.

### Roermond (0957), 29 December 2026

[Gemeente Roermond](https://www.roermond.nl/afval-inzameling) names Van Kaathoven and directs residents to MijnAfvalwijzer. The first row repeats the candidate survey above. The other two draws used the proposed registry entry.

| Draw | Homes | Not found or ambiguous | 2026 only | Reached 2027 | Dates and types matched |
| --- | ---: | ---: | ---: | ---: | ---: |
| Candidate | 30 | 3 | 0 | 27 | 27 of 27 |
| Admission | 30 | 3 | 1 | 26 | 27 of 27 |
| Follow-up | 60 | 8 | 0 | 52 | 52 of 52 |

No lookup failed or resolved at another collector. No dated type was unknown. The admission draw exceeded the limit of one missing calendar in 30. The larger draw passed on its own. The draws are separate and do not establish that the missing calendar was published.

**Admission exception for Roermond only.** On 29 December 2026 the owner accepted the 60-home follow-up as evidence for admission despite the failed 30-home draw. All 52 calendars in the follow-up reached 2027 and matched the published dates and types. The usual nightly publication checks still apply. Review coverage immediately if they show another gap.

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
| Barneveld | 0203 | 6 of 58 sampled homes with a calendar lack 2027 (about 1 in 10). Rechecked 17 December 2026: 2 of 26 |
| Leiderdorp | 0547 | Reverified 12 December 2026: 1 of 19 in a run of 30, then 4 of 39 in a run of 60 sampled homes with a calendar lack 2027 (about 1 in 10). Rechecked 17 December 2026: 1 of 21 |

## Rotterdam (0599): homes with their own bins only

Admitted on 15 December 2026 on the owner's decision, for homes with their own bins (kliko's) only. Rotterdam does not meet the usual bar: random addresses do not all resolve on the site. Rotterdam's coverage entry carries `unlisted`, so:

- a home the site lists gets the site's days, plus Rotterdam's note on what the calendar leaves out (`partial_calendar`);
- a real address the site does not know is `NotListed` with Rotterdam's own reasons. It must be an exact unit in the national address register (PDOK, asked by postcode only), never "not found" and never "no pickups";
- an address the register lacks, or places in another municipality (a postcode can cross Rotterdam's border), stays "not found", and a register outage is an outage.

The README's coverage list says "homes with their own bins (kliko's) only".

### Why addresses are missing

Rotterdam explains it on its own page about collection days (https://www.rotterdam.nl/ophaaldagen-afval, read 14 December 2026). When the app does not recognise a postcode and house number, one possible reason is:

> U gebruikt voor restafval, gfe+t en papier geen huiscontainers maar wijkcontainers. In deze app staan niet de dagen waarop wij de wijkcontainers legen, alleen de huiscontainers (kliko’s).

The days on MijnAfvalwijzer are for homes with their own bins (kliko's) only. Homes that use neighbourhood containers have no fixed days: Rotterdam's page on them (https://www.rotterdam.nl/plattegrond-wijkcontainers) says each of its more than 7,000 wijkcontainers has a sensor that measures every hour how full it is, and the sensors decide when a container is emptied and which route the lorries drive. An address the site does not know may be a home on wijkcontainers, or a business, or a unit the site does not list; Kliko cannot tell these apart, so it never says "no kerbside pickups" for such an address. Until 15 December 2026 it left Rotterdam out for this reason, after a first survey in which 16 of 40 plain addresses were not found and 21 of 49 tried had a calendar.

A stratified probe on 14 December 2026 (a different frame from that survey, so the two are not comparable): 8 of 40 random addresses had a calendar (6 of 23 without a letter or addition, 2 of 17 with one). The 32 not found were, by BAG status and use: 24 homes in use, 5 not homes, 2 not yet built, 1 under renovation. Counts only; no address was recorded.

Rotterdam's page names a second reason an address is not on the site: it is a business or shop. Kliko cannot tell a wijkcontainer home, a business and a home the site simply lacks apart: no open dataset links an address to its collection method. Rotterdam's container map (kaartlaag.rotterdam.nl, about 9,400 containers) has locations only, and the BAG records no collection method. So the `NotListed` answer names Rotterdam's reasons and does not pick one.

A probe of BAG homes in use on 14 December 2026, drawn over postcode areas holding 97.8% of Rotterdam's addresses, found a calendar for 11 of 60 homes (about 18%, roughly 11–30%). Every miss was the site's own redirect to its "unknown address" page. None of 27 homes with an apartment right had a calendar, against 11 of 33 without one. With 341,933 households (CBS, 1 January 2026), about 62,000 (36,000–102,000) would get real days. Counts only; no address was recorded.

Rotterdam's page also says glass and textiles go to neighbourhood containers for everyone, and some streets have a bin for residual waste only, or residual waste and GFT. In a follow-up, 3 of 11 calendars of homes without an apartment right lacked paper and/or GFT. So the note shown with every answer says that a type not listed goes to a neighbourhood container, never that it is not collected.

### Live runs, 15 December 2026

The live test proves Rotterdam differently from other municipalities:

- Every sampled address either shows exactly the page's days (the oracle reads the month grid, as for every municipality), or is `NotListed`. A `NotListed` counts only when the site itself, asked without the SDK (its own path, no redirect followed), has no calendar for it under any spelling of its letter and addition (`A-2`, `A2`, `A 2`, upper and lower case). The site's own spelling (the SDK's) must redirect to "unknown address"; another spelling may redirect there or answer 404 (a path the site does not route, which has no calendar either). A calendar page under any spelling fails the run (`notListedButShown`), and so does any other status.
- No sampled address may be "not found": every one is real.
- None may resolve at another collector. Every dated type must be mapped, and the 1-in-30 rule for next year applies to the homes with a calendar.
- Rotterdam is sampled at 30 addresses at least, also at night. Its 1-in-30 rule is judged on the homes with a calendar, not on addresses: a first sample of fewer than 30 such homes that breaks it is rechecked, never failed at once, and the recheck draws 60 addresses a round, up to 180, until it has 30 such homes (fewer is `tooFew`, a failure). Every other rule fails at once, on the first sample and on the recheck.
- Rotterdam's addresses are asked one at a time, with a 4-second pause after each, and each address gets 10 seconds in the time limits.
- A PDOK draw that fails or comes back empty is drawn again, up to three times, and then fails the run: the sample never shrinks.
- The test draws addresses over the whole municipality. PDOK pages stop at 10,000, so each draw first picks one of 256 buckets by the first two hex digits of PDOK's own address id (a hash, about 1,500 Rotterdam addresses each), then an address in it.

| Run | Addresses | With a calendar (next year) | This year only | `NotListed`, confirmed by the site | Not found | Same days as the page |
| --- | --- | --- | --- | --- | --- | --- |
| 1 (first 10,000 in PDOK's order) | 29 | 12 | 0 | 17 | 0 | 12 of 12 |
| 2 (first 10,000 in PDOK's order) | 29 | 16 | 0 | 13 | 0 | 16 of 16 |
| 3 (over the whole municipality) | 30 | 10 | 0 | 20 | 0 | 10 of 10 |
| 4 (over the whole municipality) | 30 | 11 | 0 | 19 | 0 | 11 of 11 |

After the review (15 December 2026: the oracle tries every spelling, a failed draw fails, the recheck counts homes):

| Run | Addresses | With a calendar (next year) | This year only | `NotListed`, confirmed by the site | Not found | Same days as the page | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 5 | 30 | 7 | 0 | 22 | 0 | 7 of 7 | failed: one spelling other than the site's own answered 404; the oracle then counted 404 as above |
| 6 | 30 | 10 | 0 | 20 | 0 | 10 of 10 | passed |
| 7, first sample | 30 | 7 | 0 | 23 | 0 | 7 of 7 | passed (the recheck below was forced once, to time it) |
| 7, recheck | 120 | 34 | 0 | 85 | 0 | 34 of 34 | failed: 1 address lies under a postcode with more than 1,000 addresses, which the register refuses to read, so Kliko answers it as unavailable (resolved since; see below) |
| 8 (after #77, paced) | 30 | 9 | 0 | 21 | 0 | 9 of 9 | passed |

Run 8 ran after PDOK's register began reading up to 5,000 addresses under a postcode (#77; beyond that, Kliko's own fixed limit). It went one address at a time, with a 4-second pause after each, near one request a second: 30 addresses in 2 minutes 46 seconds, from 21:28 to 21:31. It began after another agent's MijnAfvalwijzer lookups, made under this run's lock by mistake from about 21:24 to 21:26, had stopped. No failures or rate limiting were seen, so nothing was rerun.

The forced recheck reached 34 homes with a calendar in 120 addresses (4 rounds of 30, before the rounds became 60), in 85 seconds with the first sample.

**Postcodes over the register's limit (resolved by #77).** Run 7's recheck met an address under a postcode with more than 1,000 addresses, which the register then refused to read. Since #77 it reads up to 5,000. Beyond that, an address Rotterdam's calendar does not list is answered as Kliko's own limit ("trying again will not help"), never "not found", "not listed" or "no pickups".

Runs 1 and 2 drew only among the first 10,000 of about 394,000 addresses, so their share is not Rotterdam's. Runs 3 and 4 found a calendar for 21 of 60 addresses, letters and additions included (35%). That frame counts every address, not only homes in use, so it differs from the probe's 11 of 60 homes. No run had a lookup failure, an unmapped type (Rotterdam's calendars use `restafval`, `gft` and `papier`), a `NotListed` the site knew, or a home without 2027.

## Units with a letter and an addition: the joined spelling (20 December 2026)

The nightly live check of 20 December (run 50574840939, seed 1011988650) failed Rotterdam on "NotListed only for an address the site itself does not know": 1 of 30 sampled homes (12 with a letter or addition, 23 `NotListed`, 6 with next year's days, all 6 matching the page). The seeded rerun reproduced it. One more run at the same seed, with a local uncommitted patch that recorded only the shape of each spelling and the site's fixed answer, showed that this unit has both a letter and a two-digit addition, and that the site redirected `L-99` (the SDK's spelling) and `l-99` to its "unknown address" page, answered `L99` and `l99` with a calendar page, and `L_99` (a space) with a 404. So the SDK answered `NotListed` for a home whose calendar the site shows.

`findAddresses` now asks such a unit (letter and addition both) as `A-2` and, only when the site redirects that to `/error`, once more as `A2`; its id is the path that answered. Any other failure on either spelling stays an upstream error, a bare number, a letter alone and an addition alone keep their one spelling, and nothing is dropped. The page heading confirms the postcode and number only (it never repeats a letter or addition), so the joined path is trusted as the unit asked for, as the site's own form would be: `A2` is also the site's spelling for the same number with addition `A2`, a unit the register rarely has. Whether the hyphen was ever the site's spelling for a resolving unit is not recorded: the admission counts do not split units by spelling. Break-once in `client.test.ts` and `rotterdam.test.ts`: dropping the second spelling fails 4 tests, moving on after any failure of the first fails 6, reading a failure of the second as "not found" fails 1, and joining a letter or addition alone fails 2. At seed 1011988650 after the change: Rotterdam passes, 30 tried, 23 `NotListed` (each confirmed by the site), 0 `NotListed` with a calendar, 7 with next year's days (was 6), all 7 matching the page. The evidence is this one home. No `cacheRevision` bump: a `NotListed` is never stored and "not found" is kept for one hour, so no stored answer changes.

**The register guard.** For every entry, the joined spelling is asked only when PDOK's register (postcode only) lists no unit at that number with no letter and the joined form as its addition: such a unit has the same path, so the page would be its calendar, another household's. A unit refused this way is "not found" (in Rotterdam `NotListed` when the register lists it). A register outage there is an outage, never "not found" or an unguarded `A2`. The register is read only on that second step, never when the site knows `A-2` or for a unit with one spelling; in Rotterdam once per lookup, shared with the `NotListed` check. Break-once in `client.test.ts` and `rotterdam.test.ts`: dropping the guard fails 2 tests, treating a register outage as an empty register fails 3, checking the competing unit's letter too fails 2, reading the register on every lookup fails 5, and reading it twice in Rotterdam fails 1. No `cacheRevision` bump: the joined spelling never ships unguarded.

## Reverified 12 December 2026: days and types

Every served municipality, 30 homes each, then 60 for the four with one home lacking 2027: Eindhoven 0 of 35, Maasgouw 0 of 50 and Roerdalen 0 of 51 lacked it (kept); Leiderdorp 4 of 39 (left out, above). A final run of 6 homes everywhere had one Horst aan de Maas home without 2027 (1 of 5, over the 1-in-30 allowance at that sample size); 60 more homes there found 1 of 45, a home whose paper, packaging and kitchen-waste calendar all stop in 2026, so it is kept (2 of about 75 across all runs).

The live test now compares every sampled home's days with the page itself, read by a separate parser (plain regular expressions over the page's month sections, sharing no code with the SDK's reader). Across a run of 60 homes in four municipalities and a run of 6 in all of them, 360 of 360 homes showed exactly the dates on the page. This proves Kliko passes on the dates the page shows. It does not check the types or compare with a second source.

It also fails on any dated `code|label` no rule covers. Each one found was decided from the page's own waste guide (its `#waste-<code>` section, the collector's text):

- **Put out, under the collector's own name (`KERBSIDE`):** Horst aan de Maas's "Keukenafval" (collected weekly at home in its own container) and Oldambt's "Retourstoffen" (put out at home on the day).
- **Drop-off:** Veldhoven's "KCA Wagen" (the chemical-waste truck's schedule), Horst aan de Maas's "KCA / dorp" (handed in at the village in May and November) and Zoeterwoude's chemical waste (handed in on set Wednesdays).
- **Left as "check with your collector"** (`KNOWN_UNMAPPED` in the live test, each with its reason): chemical waste elsewhere and scrap metal (the guide lists what, not how); Meierijstad's GFT outside the towns (emptied only on request); Zoeterwoude's bulky, coarse garden and leaf waste (collected only after booking); Meppel's "VET-goed" and Roerdalen's "Tuinafval" (what, not how); Leudal's "Papiercontainer" and a "GFE" entry (no guide entry at all). Meierijstad's "Spullen stroom" and "Tuinafval" (no guide entry) and its dated "Luier- en incontinentiemateriaal" (the guide describes bring-in containers only), first seen in the nightly check of 14 December 2026 and checked on 15 December: a sample of 6 addresses showed "Spullen stroom" again (the other two did not come up in it), and 5 of 5 resolved homes showed exactly the page's days. "Spullen stroom" stays unmapped: Meierijstad's own pages (read 15 December 2026) say both of its "spullen" pilots, in which residents put household goods out on a collection day, ended in October 2026: Mariaheide's "Deze pilot duurt tot en met oktober 2026" (https://www.meierijstad.nl/Alle_onderwerpen/Afval/Afval_pilot_2024/Afvalpilot_Mariaheide) and Hulzebraak in Schijndel's "van 1 oktober 2024 tot 1 oktober 2026" (https://www.meierijstad.nl/Alle_onderwerpen/Afval/Afval_pilot_2024/Afvalpilot_Hulzebraak_Schijndel). Neither announces an extension for 2027, so nothing supports reading it as a kerbside round.

## Waalwijk (0867): "Medisch afval" knowingly left unmapped (21 December 2026)

The nightly check of 21 December 2026 (run 50720196205, seed 955131081, 6 homes) failed Waalwijk on one new dated type, `md|Medisch afval`, not seen on the five nights before. A local rerun with the same seed, the same morning, gave the same result: 6 tried, 5 with next year's calendar, 1 plain address not found, 0 failed; 5 of 5 resolved homes showed exactly the days the page publishes. The new type was the only failure. Five of the six homes' pages list "Medisch afval" days, on regular weekdays through 2027.

The page's own waste guide (the `md` entry on the calendar page at mijnafvalwijzer.nl, read 21 December 2026, the text only) describes it as an extra container for households with a lot of medical waste because of illness, such as home dialysis or stoma care. A household asks for it in writing to the Gemeente Waalwijk, with a statement from its GP or specialist, and the same request can lower its waste tax. Incontinence material is not included; it goes to a nappy container. Waalwijk's own PMD leaflet (https://cuatro.sim-cdn.nl/waalwijk/uploads/pmd_folder_nederlands_2.pdf) lists medical waste with residual waste.

The pair is listed in the live test's known unmapped pairs (`KNOWN_UNMAPPED`). It is a registration-only container that no `PickupType` describes, and most homes whose pages list it have no such container. So it stays `Unknown` with the page's label, shown as "check with your collector", never as a bin to put out. No reading of an answer changed, so `cacheRevision` is not bumped.

## Pages without a calendar (14 December 2026)

A page without year sections is read as "no kerbside pickups" (container homes). The question was whether such a page carries a positive "no calendar" notice, so that a page with neither sections nor notice (a markup change) could fail instead of reading as empty. A survey script outside the repo fetched pages for random PDOK addresses as the SDK does (same URL shape and `User-Agent`, about one request a second) and recorded only whether fixed structural markers and phrases were present, and where they first appeared relative to the 2,000,000-character read cap. No address, page path or page text was kept.

| | Count |
| --- | --- |
| Page requests (Eindhoven, Geldrop-Mierlo, Valkenswaard, Amstelveen, Katwijk, Smallingerland) | 54, plus the site's `/error` page once |
| Pages with year sections | 39 |
| Pages without year sections | 7 (6 Eindhoven, 1 Valkenswaard: all Cure) |
| Redirects to `/error` (unknown address) | 8 |

What the 7 pages without a calendar show:

- **No notice.** None of the 5 checked for text had a phrase such as "geen afvalkalender", "geen ophaaldagen", "Er zijn geen", "geen gegevens" or "niet gevonden", and in 2 of them no text at all appeared only on pages without a calendar, other than the parts that come after the stop point on calendar pages (news, the waste-guide icons). The phrases "ondergrondse container", "verzamelcontainer" and "minicontainer" are in the waste guide of every page, with a calendar or not.
- **The whole calendar block is left out**, not emptied: no `jaar-YYYY` sections, no `month-sections` or month ids, no `jaaroverzicht`, no `selectedYear`, no `span-line-break` dates, no notification or pickup-request forms, no `waste-info-sections`. All 20 calendar pages checked for these markers had every one of them; the 4 empty pages checked had none, nor had the `/error` page.
- **The title is the normal address heading** (`De Afvalwijzer - …`) on all 7, so the SDK's heading check passes.
- **They are read to the cap.** In at least 5 of the 7, the first waste-guide anchor (`id="waste-`, where reading stops) comes after 2,000,000 characters (about 2.4 MB), so the SDK reads 2,000,000 characters of such a page. Within the cap, a page with a calendar always reached its anchor.

**Decision: no change to the reader.** There is no positive marker for an intentional empty calendar: the page simply lacks the calendar. Telling a markup change from a container home would rest on the absence of other markers, and all 7 empty pages came from one collector (Cure), so nothing shows how the other municipalities' empty pages look. The nightly live check stays the guard: its independent oracle reads the month sections, and a markup change that removed year sections everywhere would turn every sampled home into "no schedule".

**A possible consistency check, not adopted:** fail the page when it has no year sections but does have the calendar scaffolding (`id="month-sections"` or `id="jaaroverzicht"`). In this sample those markers were present on 20 of 20 calendar pages checked, absent from 4 of 4 empty pages checked and from the `/error` page, and always within the cap. It would catch a renamed year-section anchor, not a removed calendar block. It needs empty pages from collectors other than Cure before it is relied on.

## Horst aan de Maas (1507): 19 December 2026, the owner's decision

The scheduled live check of 19 December (run 50469573549, seed 552775197) failed Horst aan de Maas on "next year is published for nearly every home": first sample 6 tried, 4 with 2027, 1 with 2026 only; recheck 60 drawn, 50 with 2027, 2 with 2026 only, 8 not found. That is 2 of 52 homes with a calendar, over the 1-in-30 bound. A local rerun at the same seed gave the same counts at both stages. The two homes' 2026 types are Keukenafval, residual waste (GREY) and packaging: a whole kerbside service with no 2027 day, not one stream ending. Days match the site for 52 of 52 homes. Horst aan de Maas passed both runs on 18 December and the one at 03:17Z on 19 December.

**The owner's decision of 19 December 2026:** keep the test failing (no tolerance) until MijnAfvalwijzer publishes 2027 for every home. If it still fails on 27 December 2026, move Horst aan de Maas to `excluded` until it is published. ROVA's De Bilt was taken out for the same reason, though as `upcoming`, ROVA's list for a move it cannot answer for yet. The recheck on 27 December uses 30 homes at a fresh seed, judged on its own.

**The recheck of 27 December 2026: failed, so Horst aan de Maas is left out.** On main 5b32d864 under the mijnafvalwijzer lock, at seed 891675435:

- 30 tried, 5 with a letter or addition.
- 26 homes with 2027 and 2 with 2026 days only. That is 2 of 28 homes with a calendar, over the 1-in-30 bound, so the test fails: "next year is published for nearly every home".
- 0 with no regular pickups, 0 placed elsewhere, 0 plain addresses and 2 units not found, 0 failed lookups.
- 28 of 28 homes showed exactly the page's days, under the bins the page names.
- The two short homes' 2026 types are Keukenafval, PACKAGES, PAPER and GREY: again a whole kerbside service with no 2027 day, not one stream ending.
- The paper calendar (the oracle's other reading): 25 homes with both years, 2 with 2026 only, 1 with 2027 only.
- The only unmapped dated type was the known `metaal|Metaal`.

**A second run the same day found no short home, and does not bring it back.** Another session ran the same test on the same main at seed 2026122706, before the result above was known: 30 tried, 26 with 2027, 0 with 2026 days only, 1 plain address and 3 units not found, 26 of 26 homes with exactly the page's days. Over both runs that is 2 of 54 homes with a calendar. It does not show that the two short homes were published: at that share, 26 homes hold none about 4 times in 10. The decision asks for 2027 at every home, so the failed run stands.

Horst aan de Maas is now under `excluded` in its own entry, with its own rules kept for its return. It comes back through a new admission run once MijnAfvalwijzer publishes 2027 for every home.

## Publication survey on 21 December 2026

The live test drew 30 addresses per municipality from PDOK with seed `21122643`. Each candidate used the shared MijnAfvalwijzer rules. No lookup failed or resolved at another collector. All 198 pages compared matched the days shown by Kliko. The two publication columns count homes with regular pickups. A home with no regular pickups is separate from an address the site does not know.

| Municipality | With a letter or addition | After January 2027 | 2026 only | No regular pickups | Not found (plain / unit) | Pages compared |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Veendam | 7 | 21 | 0 | 0 | 4 / 5 | 21 |
| Lansingerland | 0 | 26 | 0 | 0 | 4 / 0 | 26 |
| Lopik | 5 | 0 | 22 | 0 | 3 / 5 | 22 |
| Oegstgeest | 2 | 0 | 22 | 7 | 1 / 0 | 29 |
| Boxtel | 2 | 0 | 28 | 0 | 1 / 1 | 28 |
| Doetinchem | 12 | 17 | 2 | 1 | 2 / 8 | 20 |
| Barneveld | 7 | 19 | 4 | 0 | 3 / 4 | 23 |
| Leiderdorp | 0 | 21 | 1 | 7 | 1 / 0 | 29 |

Only Veendam and Lansingerland passed. Lopik, Oegstgeest and Boxtel had no regular pickups after January 2027. Doetinchem, Barneveld and Leiderdorp exceeded the limit of one missing calendar in 30 homes with regular pickups. Two dated labels also need verification before admission. Boxtel lists `plastic|Plastic verpakkingsmateriaal` and Doetinchem lists `gft|Groente, Fruit, Tuinafval en Etensresten`.

[Gemeente Veendam](https://www.veendam.nl/Onderwerpen/Afval/Afvalinzameling) collects household waste and directs residents to MijnAfvalwijzer. [Lansingerland's route notice](https://persberichten.lansingerland.nl/persberichten/wijziging-routes-afvalinzameling/) names REMONDIS and directs residents to the same calendar.

### Candidate labels checked on 22 December 2026

- **Doetinchem (0222).** [Buha's GFT guide](https://www.buha.nl/gft-etensresten) defines the four materials in `gft|Groente, Fruit, Tuinafval en Etensresten`. [Buha's collection instructions](https://www.buha.nl/containers-bij-huis) identify the container at home. Use `GREEN` for this pair in a Doetinchem admission check.
- **Boxtel (0757).** [Boxtel's PMD instructions](https://www.boxtel.nl/pmd) cover bags for plastic packaging, metal packaging and drink cartons. [The municipality links that home collection to MijnAfvalwijzer](https://www.boxtel.nl/persberichten/gemeente-verwijdert-de-bovengrondse-pmd-verzamelcontainers). The label `plastic|Plastic verpakkingsmateriaal` names only plastic. Confirm that the calendar still uses that label for the PMD round before applying `PACKAGES` in Boxtel.

Neither pair changes the shared rules. The 21 December survey still fails the publication requirement in both municipalities. Once 2027 dates are available, repeat the live comparison with the proposed local rules. A candidate survey with `KLIKO_LIVE_CODES` alone uses only shared rules.

### Served checks for Veendam and Lansingerland

A second run used the actual registry entries, seed `21122645` and 30 fresh addresses in each municipality. Both passed. Every compared page had regular pickups after January 2027. All dated types used the shared rules. No lookup failed or resolved at another collector.

| Municipality | With a letter or addition | Not found (plain / unit) | Exact matches |
| --- | ---: | ---: | ---: |
| Veendam | 7 | 2 / 7 | 21 of 21 |
| Lansingerland | 2 | 4 / 1 | 25 of 25 |

A separate live check repeated both seeds through the served entries. For each unresolved address it used the live test’s independent `siteAnswer` check, including alternative spellings of letters and additions. The site confirmed all 27 as unknown (Veendam 9 and 9, Lansingerland 4 and 5). This includes 12 of the 14 Veendam units sampled. Kliko never substitutes the bare number’s calendar.

## Katwijk (0537): homes without a schedule, and the nightly redraw (27 December 2026)

Many random Katwijk homes have no kerbside schedule on MijnAfvalwijzer, and Kliko and the page agree on each one. On 27 December 2026 the nightly 6 (seed 629854829) had no home with next year's days and failed "random addresses here resolve with next year's pickups". Nothing was wrong:

| Run | Homes | Next year's days | No schedule | Not found | Same days as the page | Failed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 14 nightly runs before 27 December | 84 | 54 | 29 | 1 | not kept | 0 |
| The night of 27 December, rerun at its seed | 6 | 0 | 6 | 0 | 6 of 6 | 0 |
| Fresh homes, seed 2712271 | 30 | 14 | 16 | 0 | 30 of 30 | 0 |

At the share of the 14 runs (30 of 84 without next year's days) the nightly 6 miss about 1 night in 480; at the fresh run's (16 of 30) about 1 in 43. The share may have moved, or the runs were lucky: open, to be read from later nights.

**The redraw.** The rule stays. The live test's first sample now redraws in Katwijk as Irado's does in Capelle aan den IJssel and Vlaardingen (`test/redraw.ts`, shared through `Redraw` in `@kliko/pdok/testing`). It runs only when none of the night's homes has next year's days and none breaks a rule. It then draws one more random home at a time, each compared with the page like the night's own, until one has next year's days, up to 12 homes in all. Reaching 12 fails the night. At the fresh run's share that is about 1 night in 1,900 ((16/30)^12); at the 14 runs' share, far less. Only a home without a schedule or one not found calls for another. A home not found has no page to compare with here, so the summary keeps comparing the night's share of them with earlier nights (below). Any other home stops the redraw: one with other days or bins than the page, an outage or a refusal (counted as failed, never as a home without a schedule), one with this year's days only (allowed 1 in 30 here, but never drawn away), one elsewhere, or one `NotListed`. Every redrawn home is in the night's counts and `strict` judges them all, so no rule is weakened. A redraw never runs in a recheck, and a recheck never follows a redraw: after a redraw the night has a home with next year's days and none with this year's only, or it has failed. The first sample's limit has room for the cap (360 s instead of 180 s); the test's timeout is unchanged. At most 6 homes are added, each with PDOK's draw and lookups, the page, and the page read again (about 6 requests, estimated, not counted), on the few nights that need them.

**The price.** If half the homes with days went empty on the page and in Kliko alike, 6 homes would miss on about 10 nights in 100 at the 14 runs' share halved (27 of 84 with days) and 12 homes on about 1 in 100; at the fresh run's share halved (7 of 30), about 20 and 4 in 100. A fault that empties every page fails every night at the cap. A fault in Kliko's page reader alone (one that reads every page as empty) fails at once on `differentDays`, with no redraw. A fault in Kliko's address lookup alone would make homes not found, which call for another home; the summary's share of homes not found still says it. So the redraw is never silent. The report line has `redrawCap` every night, and `redrawn` and `redrawStop` on a night it ran. The nightly summary then says "redraw needed" in place of "no schedule for N of M" and of an "unusual" or "changed" share without a schedule or without days next year, but only when it found a home with days, nothing failed and every home had the page's days and bins. Normally that line appears for Katwijk on about 1 night in 43 at the fresh run's share. Several in a row are the early sign to look at.

## Admitted 25 December 2026: Tynaarlo (1730), the owner's decisions of 24 December 2026

Tynaarlo's own page (https://www.tynaarlo.nl/afval/afvalinzameling, read 24 December 2026) links "de afvalkalender 2026/2027 op Mijnafvalwijzer.nl". Two runs on 24 December are recorded under "Candidates surveyed the same day, not added" (seed 2412291 passed, seed 2412292 failed); they stay recorded as they are and are not reused.

**The owner's decisions (24 December 2026), for Tynaarlo only.** They amend the decision of 17 December 2026 (a page whose heading names no town and that has no day stays unreadable and fails the municipality):

- A page whose heading names a street but no town, and that has no collection day, is answered "Kliko cannot read this calendar for this address" (lasting, `unreadable`): never "not found", never "no pickups", never another address's days. The owner was told it concerns about 1 in 30 homes.
- A page whose heading has only the house number and postcode, with neither street nor town, and no collection day, is answered the same way. The owner was told it was 5 of 120 pages over the two runs of 24 December.
- A page with a street but no town and with days is read normally, as everywhere since #296. A page with only the house number and postcode and with days still fails, and so does any other heading the page Schema refuses. Elsewhere on MijnAfvalwijzer both forms without a day stay failed lookups that fail the municipality.
- Both forms together are bounded in the live test (`test/tynaarlo.ts`): more than 3 in 30 sampled homes (6 in 60, 1 in the nightly six) fails with "look at it".

**Paper.** Tynaarlo's paper is collected by local clubs and associations (tynaarlo.nl). No sampled home in either run of 24 December (49 and 51 homes with a calendar) has a paper day on MijnAfvalwijzer, in 2026 from late October or in 2027. The entry declares paper `uncarried`, so every answer for a Tynaarlo home says its calendar has no paper days, that clubs collect it and that the municipality lists the clubs and their days where known (5 of 9 routes had no 2027 dates on 24 December), never that paper is not collected (`Coverage.uncarried`). The live test fails when a sampled Tynaarlo home shows a paper day: the declaration is then out of date. It also counts each home's paper by year and fails on any Tynaarlo home whose paper stops.

**Admission runs, chosen before any run:** seeds 2512251, then 2512252, 60 addresses each, through the served live test (`-t 'tynaarlo: Tynaarlo'`), at about one request a second, stopping at the first 403 or 429. Both must pass; either result counts. Both passed, on commit 7e4a9f5f (before the rebase onto main after #440), through `live3.sh` under the mijnafvalwijzer lock:

| | Seed 2512251 | Seed 2512252 |
| --- | --- | --- |
| Addresses tried | 60 (10 with a letter or addition) | 60 (18 with a letter or addition) |
| Regular pickups after January 2027 | 45 | 41 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 1 |
| Not found, no letter or addition | 8 | 0 |
| Not found, with a letter or addition | 4 | 13 |
| Resolved at another collector | 0 | 0 |
| Failed lookups | 0 | 0 |
| Pages that name no town and have no day ("cannot read", bound 6) | 3 | 5 |
| Homes with a paper day (declared `uncarried`) | 0 | 0 |
| Paper by year: both / 2026 only / 2027 only / none | 0 / 0 / 0 / 45 | 0 / 0 / 0 / 42 |
| Stopped types | none | none |
| Dated types no rule covers | 0 | 0 |
| Homes showing exactly the page's days (separate parser) | 45 of 45 | 42 of 42 |

The two kinds of town-less page are counted together by the live test, as the bound requires. Over the four seeded runs of 24 and 25 December, 13 of 240 pages had no town and no day (5 of 120 on 24 December, 8 of 120 on 25 December): about 1 in 18, more often than the "about 1 in 30" and "5 of 120" the owner was told, though each run stayed within the bound. The owner decided on 25 December 2026, told these numbers (13 of 240, and the 8 plain addresses not found in seed 2512251), to serve Tynaarlo.

## Admitted 20 December 2026: Bladel (1728)

Bladel's own calendar page (https://www.bladel.nl/afvalwijzer) links MijnAfvalwijzer (read 20 December 2026). A 6-home candidate survey on 20 December (seed 275088093, 14 candidates) found 5 of 6 homes with 2027 and 1 unit with a letter or addition not found. Two fresh runs of 30 addresses, each judged alone, then passed: the candidate survey (`KLIKO_LIVE_CODES=1728`), and the served live test with the entry, filtered to Bladel. Every dated type is covered by the shared rules.

| | Survey (seed 89884740) | Served test (seed 797990560) |
| --- | --- | --- |
| Addresses tried | 30 (5 with a letter or addition) | 30 (6 with a letter or addition) |
| Regular pickups after January 2027 | 30 | 28 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 0 | 1 |
| Not found, with a letter or addition | 0 | 1 |
| Resolved at another collector | 0 | 0 |
| Homes showing exactly the page's days | 30 of 30 | 28 of 28 |

## Admitted 20 December 2026: Alphen-Chaam (1723)

Alphen-Chaam's own calendar page (https://www.alphen-chaam.nl/ophaaldagenafval) links MijnAfvalwijzer (read 20 December 2026). A 6-home candidate survey on 20 December (seed 275088093, 14 candidates) found 1 of 6 homes with 2027, 1 plain address and 4 units with a letter or addition not found. Two fresh runs of 30 addresses, each judged alone, then passed: the candidate survey (`KLIKO_LIVE_CODES=1723`), and the served live test with the entry, filtered to Alphen-Chaam. Every dated type is covered by the shared rules.

| | Survey (seed 89884740) | Served test (seed 797990560) |
| --- | --- | --- |
| Addresses tried | 30 (12 with a letter or addition) | 30 (10 with a letter or addition) |
| Regular pickups after January 2027 | 22 | 25 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 1 | 0 |
| Not found, with a letter or addition | 7 | 5 |
| Resolved at another collector | 0 | 0 |
| Homes showing exactly the page's days | 22 of 22 | 25 of 25 |

## Admitted 20 December 2026: Baarle-Nassau (0744)

Baarle-Nassau's own calendar page (https://www.baarle-nassau.nl/ophaaldagenafval) links MijnAfvalwijzer (read 20 December 2026). A 6-home candidate survey on 20 December (seed 275088093, 14 candidates) found 4 of 6 homes with 2027, 2 units with a letter or addition not found. Two fresh runs of 30 addresses, each judged alone, then passed: the candidate survey (`KLIKO_LIVE_CODES=0744`), and the served live test with the entry, filtered to Baarle-Nassau. Every dated type is covered by the shared rules.

| | Survey (seed 89884740) | Served test (seed 797990560) |
| --- | --- | --- |
| Addresses tried | 30 (12 with a letter or addition) | 30 (14 with a letter or addition) |
| Regular pickups after January 2027 | 18 | 22 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 1 | 0 |
| Not found, with a letter or addition | 11 | 8 |
| Resolved at another collector | 0 | 0 |
| Homes showing exactly the page's days | 18 of 18 | 22 of 22 |
| Failed lookups, unmapped dated types | 0, 0 | 0, 0 |

At the survey's seed (89884740), rerun once with the same draws, the live test's own oracle (`siteAnswer`, without the SDK, every spelling) got the site's "unknown address" page for all 11 units and the 1 plain address Kliko did not find: the site does not list them under any spelling, so this is no spelling gap (counts only).

## Admitted 20 December 2026: Beesel (0889)

Beesel's own calendar page (https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender) sends residents to "de Afvalwijzer van RD Maasland" on MijnAfvalwijzer (read 20 December 2026). A 6-home candidate survey on 20 December (seed 275088093, 14 candidates) put Beesel forward. Two fresh runs of 30 addresses, each judged alone, then followed: the candidate survey (`KLIKO_LIVE_CODES=0889`, seed 89884740) and the served live test with the entry, filtered to Beesel (seed 588779337). The survey failed only on three dated types no rule covered. Every other rule passed in both runs.

| | Survey (seed 89884740) | Served test (seed 588779337) |
| --- | --- | --- |
| Addresses tried | 30 (4 with a letter or addition) | 30 (4 with a letter or addition) |
| Regular pickups after January 2027 | 26 | 24 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 4 | 4 |
| Not found, with a letter or addition | 0 | 2 |
| Resolved at another collector | 0 | 0 |
| Homes showing exactly the page's days | 26 of 26 | 24 of 24 |
| Failed lookups | 0 | 0 |
| Unmapped dated types | 3 (no rules yet) | 1, known: `gkbp\|Oud ijzer` |

In each run, 4 of the 26 plain addresses were not found (8 of 52 in total). That is more than in the other admissions of 20 December (0 to 2 of each 30). Kliko answers them "not found", never "no pickups". Each of the 8 was checked once more, at its run's seed (the same draws and counts; the survey's on main, without Beesel's entry), recording only counts:

- **The site.** The live test's own oracle (`siteAnswer`, without the SDK, every spelling) asked the site about each one. The site knows none of them: all 8 came back as its own "unknown address" page, as did the served run's 2 units.
- **BAG.** BAG (PDOK's BAG OGC API, by postcode and number) gave each one's status and use:

| BAG status and use | Count |
| --- | --- |
| In use, lodging (logiesfunctie) | 6 |
| In use, industry and shop | 1 |
| Not built yet ("gevormd"), with a second record marked "ten onrechte opgevoerd", both homes | 1 |
| A home in use | 0 |

These are counts of draws: the two runs may have drawn the same address, which was not recorded.

**The dated types.** The page's own waste guide (each stream's entry, read 20 December 2026) says how each one works:

- `kga|KCA Beesel` and `kca|KCA Offenbeek`: chemical waste. Residents bring it "verschillende keren per jaar tussen 15.30 en 18.30 uur" to the Markt in Beesel (KCA Beesel) or the Kerkplein in Offenbeek (KCA Offenbeek), on the dated days. Nothing is collected at the door. Both are mapped to `MOBILE_DROP_OFF` in Beesel's entry, the meaning already used for Horst aan de Maas (`kca|kca / dorp`, handed in at the village) and Zoeterwoude (`kca|klein chemisch afval`, handed in on set Wednesdays). The guide names a place and hours, not a truck. The type's wording ("bring your waste to the truck") is taken as that hand-in point, as for the other two municipalities.
- `gkbp|Oud ijzer`: scrap metal. Local clubs collect it at the door once a year in the villages of Reuver and Offenbeek, and in Beesel. Homes in the outlying area take part only after registering. In October, Beesel's residents bring it to a drop-off point instead. One dated label therefore covers a door-to-door round, a round by registration and a drop-off. It is knowingly left as "check with your collector" (`Unknown` with the label, shown as RD Maasland names it), like Horst aan de Maas's `metaal|Metaal`, and is listed in the live test's known unmapped pairs.

## Admitted 18 December 2026: Zevenaar (0299)

Zevenaar was thought to have no readable calendar: Montferland's afvalwijzer (`montferland.afvalwijzer.net`, the same collector's other calendar) knows its addresses but lists no day (`packages/montferland/VERIFICATION.md`), and zevenaar.nl answered 403 (left unread). The site was never surveyed for 0299 until a public waste-data record (https://bri-tool.herokuapp.com/waste_collection/collections/3735) named mijnafvalwijzer.nl as Zevenaar's source. A 4-home candidate survey on 18 December found 4 of 4 homes with 2027.

Who collects: the Uitvoeringsbesluit 2021 behorende bij Afvalstoffenverordening gemeente Zevenaar 2019 (https://lokaleregelgeving.overheid.nl/CVDR661814, in force from 9 September 2021, read 18 December 2026), article 2, names Reinigingsdienst De Liemers for residual waste, GFT, PMD and paper in both of Zevenaar's areas (glass: Suez, in containers; KCA in Gelders Eiland: Renewi, on request). So the entry is "Reinigingsdienst De Liemers". The AfvalWijzer app listing does not name Zevenaar, so the entry's sources are the site, which answers Zevenaar's addresses itself, and the Uitvoeringsbesluit.

Two fresh runs of 30 addresses, each judged alone: the candidate survey (`KLIKO_LIVE_CODES=0299`), then the served live test with the entry, filtered to Zevenaar. Both passed:

| | Survey | Served test |
| --- | --- | --- |
| Addresses tried | 30 (4 with a letter or addition) | 30 (6) |
| Regular pickups after January 2027 | 26 | 25 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 2 | 1 |
| Not found, with a letter or addition | 2 | 4 |
| Resolved at another collector | 0 | 0 |
| Failed (unreadable page, outage) | 0 | 0 |
| Dated types no rule covers | 0 | 0 |
| Homes showing exactly the page's days (separate parser) | 26 of 26 | 25 of 25 |

Every dated type is covered by the shared rules, so the entry has none of its own. Put-out rule, article 9, under b, of the same Uitvoeringsbesluit: "inzamelmiddelen moeten worden aangeboden op de vastgestelde inzameldag voor 07:00 uur in de ochtend" and "mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf 20.00 uur … worden aangeboden". MijnAfvalwijzer entries carry no put-out rules, so it is recorded here only.

## Admitted 17 December 2026: Stadskanaal (0037) and Zoetermeer (0637)

Both were candidates with no 2027 calendar in an earlier survey (8 addresses each).
- **Stadskanaal:** its own calendar page (https://www.stadskanaal.nl/inwoners/afval/kalender, read 17 December 2026) offers "Afvalkalender 2027" to print and sends residents to "de afvalwijzer", which links mijnafvalwijzer.nl.
- **Zoetermeer:** https://www.zoetermeer.nl/afvalkalender redirects to mijnafvalwijzer.nl (checked 17 December 2026). GSD's API names a `zoetermeer` tenant, but no Zoetermeer address resolves there (packages/afvalinfolijn/VERIFICATION.md), and the municipality does not send residents to it.

Each was run twice, 30 addresses each time: first in the candidate survey (`KLIKO_LIVE_CODES`), then in the served live test with its entry. All four runs passed.

| | Stadskanaal survey | Stadskanaal served | Zoetermeer survey | Zoetermeer served |
| --- | --- | --- | --- | --- |
| Addresses tried (with a letter or addition) | 30 (3) | 30 (10) | 30 (2) | 30 (6) |
| Regular pickups after January 2027 | 25 | 21 | 20 | 22 |
| Pickups in 2026 but none in 2027 | 0 | 0 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 | 4 | 2 |
| Not found, no letter or addition | 3 | 3 | 4 | 1 |
| Not found, with a letter or addition | 2 | 6 | 2 | 5 |
| Resolved at another collector | 0 | 0 | 0 | 0 |
| Failed (unreadable page, outage) | 0 | 0 | 0 | 0 |
| Dated types no rule covers | 0 | 0 | 0 | 0 |
| Homes showing exactly the page's days (separate parser) | 25 of 25 | 21 of 21 | 24 of 24 | 24 of 24 |

### Candidates surveyed the same day, not added

Each was surveyed with 30 addresses (`KLIKO_LIVE_CODES`):

| Municipality | CBS | Finding |
| --- | --- | --- |
| Lopik | 0331 | 0 of 23 homes with a calendar have 2027 |
| Oegstgeest | 0579 | 0 of 25 have 2027 |
| Lansingerland | 1621 | 0 of 28 have 2027 |
| Veendam | 0047 | 0 of 21 have 2027 |
| Tynaarlo | 1730 | 2 unreadable pages (fails at once), and 1 of 23 homes lacks 2027. Rerun with the same seed: the 2 pages have a heading that names only the house number and postcode, with no street or town, a form the page Schema refuses. Read with a parser that accepted it (local, not shipped), both had no bins at all, which is not proof that the address has none, so the SDK keeps such a page unavailable (decision of 17 December 2026). The same run found 5 sampled addresses not found (2 plain, 3 with a suffix) and failed the 1-in-30 rule (22 homes with 2027, 1 this year only). **Rechecked 20 and 21 December 2026, still left out.** #294 read a heading that names no town, and two runs passed (seeds 131793865 and 759708226: 25 of 30 with 2027, 0 with 2026 only, 26 of 26 matching the page). But each counted 1 town-less page with no day as "no kerbside pickups", which the decision above rules out. #296 restored the decision: such a page is unreadable. On 21 December on main (seed 164808816, 30 tried, 7 with a letter or addition): 1 failed lookup, "the page heading names no town and the page has no calendar"; 19 with 2027, 0 with 2026 only, 3 plain addresses and 7 units not found, 19 of 19 matching the page. Tynaarlo stays out while a sampled page like that fails at once. **Measured 24 December 2026, still left out.** The owner said yes that day to answering a page whose heading names no town (and which has no calendar) "cannot read" in Tynaarlo, at about 1 in 30, amending the decision of 17 December. Two seeds chosen in advance, 60 addresses each, ran with that exception and a bound of 6 such pages in 60 (not merged): seed 2412291 passed (49 with 2027, 0 with 2026 only, 1 plain address and 8 units not found, 2 town-less pages, 49 of 49 matching the page); seed 2412292 failed (51 with 2027, 0 with 2026 only, 1 plain address and 5 units not found, 2 town-less pages, and 1 page whose heading the Schema refuses, "the page heading is not in the expected form", also on retry; 51 of 51 matching the page). Seed 2412292 replayed once the same evening with the same counts, recording only that page's shape: its heading has a house number and a postcode but no street and no town, and the page has no days, the form already seen on 17 December. The exception of 24 December names pages without a town only; whether it covers this form is the owner's question. In all, 5 of 120 pages were unreadable (about 1 in 24). No sampled home (49 and 51) has a paper day on MijnAfvalwijzer, in 2026 from late October or in 2027, while tynaarlo.nl says clubs collect paper: Kliko would not know Tynaarlo's paper days. Admission needs a notice for that, the owner's answer on the other heading form, and two fresh passing seeds chosen in advance. Seed 2412292 stays recorded as failed. **Admitted 25 December 2026**, see "Admitted 25 December 2026: Tynaarlo (1730)" |
| Doetinchem | 0222 | 1 of 25 lacks 2027, and its GFT label ("Groente, Fruit, Tuinafval en Etensresten") has no rule yet |

## Admitted 17 December 2026: Oss (0828)

The municipality's page "Effe wennen" (oss.nl, found by the inventory, #166) says the 2027 collection days appear in the Afvalwijzer app and on mijnafvalwijzer.nl in mid-December. Its page "Afval inzamelen" (https://www.oss.nl/inwoners/afval-1/afvalinzameling_oss.htm, read 17 December 2026) says the municipality collects PMD, GFT, residual waste and old paper itself, each on a fixed day, that the PMD bag is put out at the street on the day, and sends residents to MijnAfvalwijzer. So the entry is "Gemeente Oss", and its one stream no shared rule covers, `plastic|PMD`, is `PACKAGES` by its own rule (the same label elsewhere stays unverified).

It was run twice, 30 addresses each time: first in the candidate survey (`KLIKO_LIVE_CODES`, without the rule), then in the served live test with its entry. The served run passed:

| | Survey | Served |
| --- | --- | --- |
| Addresses tried (with a letter or addition) | 30 (6) | 30 (6) |
| Regular pickups after January 2027 | 29 | 26 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 0 | 3 |
| Not found, with a letter or addition | 1 | 1 |
| Resolved at another collector | 0 | 0 |
| Failed (unreadable page, outage) | 0 | 0 |
| Dated types no rule covers | 1 (`plastic\|PMD`) | 0 |
| Homes showing exactly the page's days (separate parser) | 29 of 29 | 26 of 26 |

The same survey found Sint-Michielsgestel (0845) with 2026 only on MijnAfvalwijzer: 0 of 28 homes with a calendar have 2027. It moves to Afvalstoffendienst 's-Hertogenbosch on 1 January 2027 (the municipality's press release), so it is not added here.

## Admitted 17 December 2026: Midden-Groningen (1952)

The candidate survey of 17 December 2026 (30 addresses, `KLIKO_LIVE_CODES`) found 23 of 23 homes with a calendar showing 2027, but four dated streams no shared rule covers: `plastic|Plastic`, `papier|Oud papier`, `grofvuil|Grofvuil` and `takken|Takkenroute`. The municipality's own texts decide them:

- The Uitvoeringsbesluit Afvalstoffenverordening Midden-Groningen 2020 (https://lokaleregelgeving.overheid.nl/CVDR733436, in force from 1 January 2025), article 6: PMD in the municipality's PMD bags at every home at least every two weeks, and old paper in a minicontainer at every home at least every six weeks. Its waste pages (midden-groningen.nl, "Ophaaldagen afval in de Afvalwijzer" and "Afval scheiden", read 17 December 2026) say the same and send residents to MijnAfvalwijzer for the days. So `plastic|Plastic` is `PACKAGES` and `papier|Oud papier` is `PAPER`, as the entry's own rules (never shared: the same labels elsewhere stay unverified).
- Article 13 and the pages "Takkenroute" and "Grofvuilroute": both rounds are on request only, booked and paid in advance. They stay "check with your collector" (`grofvuil|Grofvuil` already was; `takken|Takkenroute` is added to the live test's known unmapped pairs).

With those rules the served live test was run once, filtered to Midden-Groningen, with `KLIKO_LIVE_SAMPLES=30`. It passed:

| | Count |
| --- | --- |
| Addresses tried | 30 (2 with a letter or addition) |
| Regular pickups after January 2027 | 28 |
| Pickups in 2026 but none in 2027 | 0 |
| No regular pickups (no kerbside collection) | 0 |
| Not found, no letter or addition | 2 |
| Not found, with a letter or addition | 0 |
| Resolved at another collector | 0 |
| Failed (unreadable page, outage) | 0 |
| Dated types no rule covers | 0 (only `grofvuil` and `takken`, known) |
| Homes showing exactly the page's days (separate parser) | 28 of 28 |

The municipality collects household waste itself (article 3), so the entry is "Gemeente Midden-Groningen".

## Admitted 17 December 2026: Aa en Hunze (1680)

It was left out on 12 and 15 December, when 2 of 54 and then 2 of 56 sampled homes with a calendar lacked 2027 (about 1 in 27, over the rule). On 17 December, three fresh runs of 30 addresses each found no such home: two candidate surveys (`KLIKO_LIVE_CODES=1680`), then the served live test with the entry admitted, filtered to Aa en Hunze, with `KLIKO_LIVE_SAMPLES=30`. All three passed:

| | Survey 1 | Survey 2 | Served test | Total |
| --- | --- | --- | --- | --- |
| Addresses tried | 30 (8 with a letter or addition) | 30 (3) | 30 (8) | 90 |
| Regular pickups after January 2027 | 23 | 26 | 22 | 71 |
| Pickups in 2026 but none in 2027 | 0 | 0 | 0 | 0 |
| No regular pickups (no kerbside collection) | 1 | 0 | 0 | 1 |
| Not found, no letter or addition | 0 | 1 | 1 | 2 |
| Not found, with a letter or addition | 6 | 3 | 7 | 16 |
| Resolved at another collector | 0 | 0 | 0 | 0 |
| Failed (unreadable page, outage) | 0 | 0 | 0 | 0 |
| Dated types no rule covers | 0 | 0 | 0 | 0 |
| Homes showing exactly the page's days (separate parser) | 24 of 24 | 26 of 26 | 22 of 22 | 72 of 72 |

The same day, Barneveld (0203) and Leiderdorp (0547) stay left out. In a 30-address survey each:
- Barneveld: 2 of 26 homes with a calendar lacked 2027.
- Leiderdorp: 1 of 21 lacked it, and 7 had no regular pickups.

## Admitted 14 December 2026: Gilze en Rijen (0784)

The earlier survey (8 addresses) found no 2027 calendar yet. A candidate survey on 14 December 2026 found 6 of 6 homes with a calendar showing 2027, so it was added and the served live test was run once, filtered to Gilze en Rijen, with `KLIKO_LIVE_SAMPLES=30`. It passed:

| | Count |
| --- | --- |
| Addresses tried | 30 (8 with a letter or addition) |
| Regular pickups after January 2027 | 22 |
| Pickups in 2026 but none in 2027 | 0 |
| No regular pickups (no kerbside collection) | 0 |
| Not found, no letter or addition | 1 |
| Not found, with a letter or addition | 7 |
| Resolved at another collector | 0 |
| Failed (unreadable page, outage) | 0 |
| Dated types no rule covers | 0 |
| Homes showing exactly the page's days (separate parser) | 22 of 22 |

The municipality collects household waste itself and sends residents to MijnAfvalwijzer and the AfvalWijzer app for the calendar (gilzerijen.nl, "Ophaaldagen afval"), so the entry is "Gemeente Gilze en Rijen". No type needed a rule of its own.

## Rechecked 14 December 2026: Maasgouw (1641) and Roerdalen (1669)

A live run of 6 homes per municipality (14 December 2026, on a branch, not the nightly on `main`) found one home without 2027 in each: 1 of 5 homes with a calendar, which breaks the 1-in-30 allowance at that sample size. Two runs of 40 homes each, filtered to the two municipalities, then found none:

| | Maasgouw | Roerdalen |
| --- | --- | --- |
| Addresses tried | 78 (19 with a letter or addition) | 77 (10 with a letter or addition) |
| Regular pickups after January 2027 | 59 | 71 |
| Pickups in 2026 but none in 2027 | 0 | 0 |
| No regular pickups (no kerbside collection) | 0 | 0 |
| Not found, no letter or addition | 5 | 1 |
| Not found, with a letter or addition | 14 | 5 |
| Resolved at another collector | 0 | 0 |
| Failed (unreadable page, outage) | 0 | 0 |
| Dated types no rule covers | 0 (only known ones) | 0 (only known ones) |
| Homes showing exactly the page's days (separate parser) | 59 of 59 | 71 of 71 |

With the 12 December runs (one home without 2027 in the first 30 there, none of the next 50 and 51), that is 2 homes without 2027 among about 140 in Maasgouw and about 150 in Roerdalen, within the 1-in-30 allowance. Both stay served; nothing changed in the registry.

## Candidates not added

| Municipality | Finding |
| --- | --- |
| Groningen (0014), Breda (0758), Tilburg (0855), Steenbergen (0851) | No sampled address is known to the site (8, 8, 7 and 8 tried) |
| Wijk bij Duurstede (0352) | 7 of 7 homes with a calendar have no 2027 yet |
| Veendam, Doetinchem, De Bilt, Houten, Leusden, Lopik, Utrecht, Leiden, Oegstgeest, Best, Boxtel, Oosterhout, Sint-Michielsgestel, Roermond, Utrechtse Heuvelrug, Borger-Odoorn, Bladel, Tynaarlo, Altena | No 2027 calendar yet (earlier survey, 8 addresses each) |
| Ermelo, Goirle, De Wolden, Moerdijk, Voorne aan Zee | No sampled address worked (earlier survey) |
| Elburg, Harderwijk, Oldebroek, Nunspeet | Addresses resolve but show no calendar (earlier survey) |
| Geertruidenberg, De Ronde Venen, Stichtse Vecht, Waterland | Already served through Opzet; one municipality, one collector |

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Eindhoven | 0772 | 2312233 | 30 | 30 | 20 | 0 | 7 | 3 | 0 | 27 | Passed |
| Bergeijk | 1724 | 2312233 | 30 | 30 | 18 | 0 | 0 | 12 | 0 | 18 | Passed |
| Lansingerland | 1621 | 2312233 | 30 | 30 | 25 | 0 | 0 | 5 | 0 | 25 | Passed |
| Oirschot | 0823 | 2312233 | 30 | 30 | 26 | 0 | 0 | 4 | 0 | 26 | Passed |
| Zoetermeer | 0637 | 2312233 | 30 | 30 | 20 | 0 | 5 | 5 | 0 | 25 | Passed |

## December baselines, 27 December 2026

Counted while MijnAfvalwijzer still showed 2026, so that a January run at the same seed can compare the same homes. Main at `5b32d864`, `KLIKO_LIVE_CODES` with `KLIKO_LIVE_SAMPLES=30`. Counts only; nothing was admitted. A January run compares only if it draws the same number of homes from the same `holds` (the number of addresses PDOK gives for the area). Not found is plain addresses plus units.

| Municipality | CBS | Seed | `holds` | Next year | This year only | No schedule | Not found | Same days |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sint-Michielsgestel | 0845 | 2712845 | 13,820 | 26 | 0 | 0 | 4 | 26 of 26 |
| Boxtel | 0757 | 501757 | 16,831 | 21 | 0 | 1 | 7 + 1 | 22 of 22 |
| Utrechtse Heuvelrug | 1581 | 2711581 | 27,796 | 0 | 23 | 0 | 2 + 5 | 23 of 23 |
| Lopik | 0331 | 501331 | 6,935 | 0 | 22 | 0 | 2 + 6 | 22 of 22 |
| Oegstgeest | 0579 | 501579 | 12,577 | 0 | 21 | 5 | 4 + 0 | 26 of 26 |

- **Sint-Michielsgestel** has 2027 here now; on 17 December 0 of 28 homes had. It moves to Afvalstoffendienst on 1 January, so its recheck stays on 2 January, at Opzet first. Of the types collected in autumn, `GREEN`, `GREY` and `PACKAGES` each stop at 2 homes.
- **Boxtel** has 2027 here now; on 21 December none of 28 homes had a regular pickup after January 2027. Its `plastic|Plastic verpakkingsmateriaal` has no rule in the shared set, so the types differ at all 22 homes.
- **Boxtel's admission run failed the same day.** With `plastic|Plastic verpakkingsmateriaal` as `PACKAGES` in Boxtel only, at seed 2712757 (`holds` 16,831): 30 tried, 5 of them units; 24 next year, 1 this year only, 0 without a schedule, 3 + 2 not found. Days and types were the same as the site's at all 25 homes. The one home had PMD and paper in 2026 and nothing dated in 2027, and the rule allows none. Among the other homes, `GREY`, `GREEN` and `PAPER` each stop at one (the counts don't say whether it is the same home). All other rounds run to November or December 2027. Recheck on 5 January at the same seed first: if the site has dropped 2026 by then, that home will look like one without bins.
- **Oegstgeest**: the 5 homes without a schedule have none on the site either.
