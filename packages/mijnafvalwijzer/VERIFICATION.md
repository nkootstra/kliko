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
| Leiderdorp | 0547 | Reverified 12 December 2026: 1 of 19 in a run of 30, then 4 of 39 in a run of 60 sampled homes with a calendar lack 2027 (about 1 in 10) |
| Rotterdam | 0599 | Many addresses unknown to the site: 16 of 40 plain addresses not found; 21 of 49 tried had a calendar. Excluded on the owner's decision. Why, from Rotterdam itself: below |

### Rotterdam: why so many addresses are unknown

Rotterdam explains it on its own page about collection days (https://www.rotterdam.nl/ophaaldagen-afval, read 14 December 2026). When the app does not recognise a postcode and house number, one possible reason is:

> U gebruikt voor restafval, gfe+t en papier geen huiscontainers maar wijkcontainers. In deze app staan niet de dagen waarop wij de wijkcontainers legen, alleen de huiscontainers (kliko’s).

The days on MijnAfvalwijzer are for homes with their own bins (kliko's) only. Homes that use neighbourhood containers have no fixed days: Rotterdam's page on them (https://www.rotterdam.nl/plattegrond-wijkcontainers) says each of its more than 7,000 wijkcontainers has a sensor that measures every hour how full it is, and the sensors decide when a container is emptied and which route the lorries drive. An address the site does not know may be a home on wijkcontainers, or a business, or a unit the site does not list; Kliko cannot tell these apart, so it cannot say "no kerbside pickups" with confidence and leaves Rotterdam out.

A stratified probe on 14 December 2026 (a different frame from the 21-of-49 count above, so the two are not comparable): 8 of 40 random addresses had a calendar (6 of 23 without a letter or addition, 2 of 17 with one). The 32 not found were, by BAG status and use: 24 homes in use, 5 not homes, 2 not yet built, 1 under renovation. Counts only; no address was recorded.

## Reverified 12 December 2026: days and types

Every served municipality, 30 homes each, then 60 for the four with one home lacking 2027: Eindhoven 0 of 35, Maasgouw 0 of 50 and Roerdalen 0 of 51 lacked it (kept); Leiderdorp 4 of 39 (left out, above). A final run of 6 homes everywhere had one Horst aan de Maas home without 2027 (1 of 5, over the 1-in-30 allowance at that sample size); 60 more homes there found 1 of 45, a home whose paper, packaging and kitchen-waste calendar all stop in 2026, so it is kept (2 of about 75 across all runs).

The live test now compares every sampled home's days with the page itself, read by a separate parser (plain regular expressions over the page's month sections, sharing no code with the SDK's reader). Across a run of 60 homes in four municipalities and a run of 6 in all of them, 360 of 360 homes showed exactly the dates on the page. This proves Kliko passes on the dates the page shows. It does not check the types or compare with a second source.

It also fails on any dated `code|label` no rule covers. Each one found was decided from the page's own waste guide (its `#waste-<code>` section, the collector's text):

- **Put out, under the collector's own name (`KERBSIDE`):** Horst aan de Maas's "Keukenafval" (collected weekly at home in its own container) and Oldambt's "Retourstoffen" (put out at home on the day).
- **Drop-off:** Veldhoven's "KCA Wagen" (the chemical-waste truck's schedule), Horst aan de Maas's "KCA / dorp" (handed in at the village in May and November) and Zoeterwoude's chemical waste (handed in on set Wednesdays).
- **Left as "check with your collector"** (`KNOWN_UNMAPPED` in the live test, each with its reason): chemical waste elsewhere and scrap metal (the guide lists what, not how); Meierijstad's GFT outside the towns (emptied only on request); Zoeterwoude's bulky, coarse garden and leaf waste (collected only after booking); Meppel's "VET-goed" and Roerdalen's "Tuinafval" (what, not how); Leudal's "Papiercontainer" and a "GFE" entry (no guide entry at all). Meierijstad's "Spullen stroom" and "Tuinafval" (no guide entry) and its dated "Luier- en incontinentiemateriaal" (the guide describes bring-in containers only), first seen in the nightly check of 14 December 2026 and checked on 15 December: a sample of 6 addresses showed "Spullen stroom" again (the other two did not come up in it), and 5 of 5 resolved homes showed exactly the page's days. "Spullen stroom" stays unmapped: Meierijstad's own pages (read 15 December 2026) say both of its "spullen" pilots, in which residents put household goods out on a collection day, ended in October 2026: Mariaheide's "Deze pilot duurt tot en met oktober 2026" (https://www.meierijstad.nl/Alle_onderwerpen/Afval/Afval_pilot_2024/Afvalpilot_Mariaheide) and Hulzebraak in Schijndel's "van 1 oktober 2024 tot 1 oktober 2026" (https://www.meierijstad.nl/Alle_onderwerpen/Afval/Afval_pilot_2024/Afvalpilot_Hulzebraak_Schijndel). Neither announces an extension for 2027, so nothing supports reading it as a kerbside round.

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
| Stadskanaal, Veendam, Doetinchem, De Bilt, Houten, Leusden, Lopik, Utrecht, Leiden, Oegstgeest, Zoetermeer, Best, Boxtel, Oosterhout, Oss, Sint-Michielsgestel, Roermond, Utrechtse Heuvelrug, Borger-Odoorn, Bladel, Tynaarlo, Midden-Groningen, Altena | No 2027 calendar yet (earlier survey, 8 addresses each) |
| Ermelo, Goirle, De Wolden, Moerdijk, Voorne aan Zee | No sampled address worked (earlier survey) |
| Elburg, Harderwijk, Oldebroek, Nunspeet | Addresses resolve but show no calendar (earlier survey) |
| Geertruidenberg, De Ronde Venen, Stichtse Vecht, Waterland | Already served through Opzet; one municipality, one collector |
