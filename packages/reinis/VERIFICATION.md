# Verification

How each municipality in `src/Registry.ts` was proven or left out, as counts only. No address, address id (`postcode:number:addition`), Reinis address id, cookie or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or counts-only probes, on 14 and 15 December 2026, with Reinis's 2027 calendar already online.

## Permission and terms

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. Reinis's site (`/postcode`, then `/kalender`) and the Reinis app show it for a postcode and house number, with no login. |
| Does the calendar need a key, login, cookie or CAPTCHA? | No key or login. The site opens an anonymous session for every visitor who enters an address (cookies `scoop_at`, a JWT valid for an hour, `scoop_rt`, `scoop_address_id`, `scoop_address`); its calendar page reads the calendar in that session. The SDK does the same, one session per lookup, never stored. |
| What is the endpoint? | No public API. The address form is a Next.js server action (`POST /postcode` with `Next-Action: <id>`); the calendar is `GET /api/proxy/pickups/calendar?addressId=&from=&to=`, the route Reinis's own page reads. |
| Is there another way in? | Not from public sources. The Reinis app (App Store id1213825764, Play `nl.twogoMobile.reinis`, v6.0.0 of 8–9 November 2026, "volledig vernieuwde Reinis-app") moved to the same platform; it publishes no API, and Kliko did not look inside it. Scoop B.V. (Deventer), which builds the site, publishes no developer docs (`scoop.systems/nl/docs`, `/developers`, `/api`: 404). The open-source Home Assistant integrations for Reinis (`pippyn/Home-Assistant-Sensor-Afvalbeheer`, `xirixiz/homeassistant-afvalwijzer`, both rewritten in November 2026) use the same server action and calendar route ("There is no public address API anymore, so this follows what the website does"). |
| Terms of use, API terms, licence? | None. The [privacy statement](https://reinis.nl/privacy) covers personal data (waste pass, container chips, appointments, contact); the footer says "© 2026 Reinis. Alle rechten voorbehouden". No reuse clause. |
| `robots.txt`? | `User-agent: *` with `Disallow: /api/` (allowing `/api/media/` and `/api/og/`), `/account/` and `/corp/`. The calendar route is under `/api/`. |
| Rate limit? | None published. The form refuses with `RATE_LIMITED` when it applies one (never seen). Answers took under a second. |
| Classification | Unclear: no permission and no prohibition, and a robots rule against `/api/`. |
| Decision | **The owner's decisions.** 14 December 2026: proceed although `robots.txt` disallows `/api/`, using the site as Reinis's own calendar page does, the robots rule read as a rule for crawlers (as for Rd4). 15 December 2026: use the address form's server action and the JSON calendar route (`/api/proxy/pickups/calendar`), with the action id pinned and failing closed (a 409 is an upstream error and the nightly check flags it), one session per lookup never stored or logged, the exact check against the chosen address, stream ids mapped strictly, and an empty or errored calendar never read as "no pickups". Kliko never crawls or lists addresses: it asks only about the address a person asked about, then its encrypted cache, with its own user agent (`kliko-reinis/0.1.0 (+https://github.com/nkootstra/kliko)`), and stores no address. No app credentials, no tenant guessing. Reinis is credited on every answer. If Reinis objects, the collector comes out (`KLIKO_DISABLED_PROVIDERS=reinis` pauses it at once). 16 December 2026: the nightly check fails with "due" 30 days before the earliest `publishedThrough` a sample sees, not as soon as Kliko's year runs past it (which would stay red for most of the year while Kliko already stops at that day), and once per run a range past anything published must come back with `publishedThrough`. |

Nothing private is asked for: no waste pass, container registration, bulky-waste appointment, report or account.

**Access.** Every request in this file went over ordinary HTTPS with Kliko's own user agent, from a home connection. Reinis answered the same from Cloudflare Workers on 15 December 2026 (the PR preview's smoke test, 3 random Voorne aan Zee addresses per run): in the first run 3 lookups and 2 homes' three calendar tools answered, and 1 home's calendar failed as an unreadable answer, which fits a home without data (then reported as lasting; it is now reported as temporary); in the second run, after that change, 3 of 3 lookups and all three calendar tools answered. No block page, no 403. A later block is handled as an outage: see `.github/live-check.md`.

## Who the municipalities belong to

- **Voorne aan Zee (1992): served.** The municipality's calendar page sends residents to the Reinis app ([voorneaanzee.nl/afvalkalender](https://www.voorneaanzee.nl/afvalkalender)). Irado works in its public space only (see `packages/irado/VERIFICATION.md`).
- **Nissewaard (1930): Reinis's, left out** (see below). "We laten in Nissewaard het afval gescheiden inzamelen door Reinis" ([nissewaard.nl, afval](https://www.nissewaard.nl/wonen-en-leefomgeving/beheer-van-de-leefomgeving/afval)).
- Reinis's own site configuration names exactly these two (`gemeenten: ["Nissewaard", "Voorne aan Zee"]`), and its form refuses addresses elsewhere with `ADDRESS_OUT_OF_REGION`.
- **No overlap.** Neither was served or left out by another collector in Kliko. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves no municipality is claimed twice.

## The rule

The same rule as Rd4, ROVA, Circulus and Irado, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at Reinis, never at another collector, and no lookup fails;
- addresses with a bin at the door have pickups after January 2027;
- **no** sampled home has pickups in 2026 but none in 2027;
- every sampled home shows exactly the days and streams **Reinis's own site** shows for it. The live test's oracle enters each address in Reinis's form in a session of its own (from the address PDOK gave, not Kliko's id), then reads (1) the calendar page, `/kalender`, which Reinis renders on its server, from today to the end of its window (about ten weeks ahead until 15 December 2026; from 17 December 2026 to the end of December of next year), cut at the 365 days Kliko was asked for, and (2) the calendar route that page reads, for the coming year, cut at Reinis's own `publishedThrough` (where the coming year's answer leaves it out, at the earliest end the far year or, while each is silent, the two years after it state, read as the SDK does, and without any at 31 December of today's year, never at no end), each with its own parser and stream table, sharing no code with the SDK. **Days past the page's window are checked only against that same JSON route**: an independent parser, but the same data, so an error in Reinis's route itself past the window would not be caught (since 17 December 2026 the window covers the whole range Kliko is asked for);
- every home Kliko answers "no kerbside pickups" has no days on the route either (`emptyInKlikoOnly` must be 0);
- every home Reinis has no published day for, without saying it has no rounds, is answered by Kliko as "not answering right now" (temporary, as Reinis itself says), never "no pickups", and its page shows no days either (`noData`);
- every address Kliko answers "not found" is unknown to the site as well (`siteFindsKlikoMisses` must be 0);
- every stream Reinis dates is mapped, or knowingly left as "check with your collector".

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=… bunx vitest run --project reinis test/live.test.ts`, through the full stack (the PDOK locator, the `Calendar`, the Reinis collector), four seconds between addresses and a second between the oracle's requests.

### Voorne aan Zee: the admission run (15 December 2026, JSON calendar route)

| | Random addresses | Units with an addition |
| --- | ---: | ---: |
| Tried | 29 | 25 |
| With a letter or addition | 6 | 25 |
| Regular pickups after January 2027 | 25 | 3 |
| Pickups in 2026 but none in 2027 | **0** | **0** |
| No rounds at the door (`noKerbsideRounds`; empty on both) | 0 | 11 |
| No published day, no word (`noData`; "not answering right now") | 4 | 11 |
| Not found (the site: not found either) | 0 | 0 |
| Resolved at another collector | 0 | 0 |
| Lookups failed | 0 | 0 |
| Same days and streams as the calendar page | 25 of 25 | 14 of 14 |
| Same days and streams as the calendar route (coming year) | 25 of 25 | 14 of 14 |
| Unmapped streams with days | none | none |

The earlier runs on 14 December 2026 read the calendar file (iCalendar) Reinis offers instead of the route; Voorne aan Zee passed them too: 29 random addresses (24 with 2027 pickups, 2 without rounds, 2 without data, 0 this year only, 27 of 27 the same as the page and the file, 1 lookup answered on a retry) and 27 units (6 with 2027 pickups, 7 without rounds, 14 without data, 13 of 13 the same).

### Neighbours

Each 4 random addresses, on both days: all "not found".

| Municipality | Tried | Not found |
| --- | ---: | ---: |
| Rotterdam (0599) | 4 | 4 |
| Albrandswaard (0613) | 4 | 4 |
| Hoeksche Waard (1963) | 4 | 4 |
| Goeree-Overflakkee (1924) | 4 | 4 |

A made-up house number (99999) and a made-up addition (ZZ9) at a real Voorne aan Zee address were both "not found".

### Exact address

Bogus additions are refused (`ADDRESS_NOT_FOUND`). In the feasibility probes Reinis answered a bare number where only units exist with one of its units in 2 of 3 cases; the SDK reads the address Reinis chose (`scoop_address`) and answers "not found" unless postcode, number and addition all match. In the live runs no address Kliko answered "not found" was found by the site (`siteFindsKlikoMisses` 0), and Reinis never chose another unit for a sampled address (`siteChoosesOtherUnit` 0).

### Breaking the rules once

Each rule's test was checked by breaking the rule: accepting the chosen address with another addition, postcode or number; dropping the municipality check; reading a stale action id (409) as "not found"; reading a refusal other than Reinis's "not found" codes as "not found"; skipping the cut at `publishedThrough`; not reading the years after a silent far year (`FURTHER` 0: 3 tests fail); reading an empty year as "no pickups"; asking for 367 days; reading only the range asked for instead of the coming year; accepting days for an address said to have no rounds, a pickup filed under another day, or a day outside the range; and dropping the "no collection data" detail. Each made unit tests fail. Shifting every day by a week in the SDK made the live test fail against the calendar page (2 of 2 homes).

## Nissewaard: left out

Reinis collects there, and Kliko agreed with Reinis's page and calendar for every Nissewaard home it checked. But not every home has 2027:

- **14 December 2026, live test** (calendar file): random addresses 29 tried, 19 with 2027 pickups, **3 with pickups in 2026 but none in 2027**, 5 without rounds, 2 without data, 0 failed, 27 of 27 the same as the page and the file. Units with an addition: 28 tried, 1 with 2027 pickups, **1 this year only**, 18 without rounds, 8 without data, 20 of 20 the same.
- **15 December 2026, counts-only probe** (the calendar route, coming year): 36 homes, 24 with 2027 pickups, 5 with no published day, and **7 with only the Christmas-tree round** (`kerstbomen`), published through January 2027 (`publishedThrough` in January 2027 for all 7), nothing after. By town: Spijkenisse 5, Simonshaven 1, Geervliet 1. In the 14 December live test the page agreed with the file for the short homes.
- **15 December 2026, live test** (the calendar route, 30 samples, Nissewaard served locally only): random addresses 28 tried, 14 with 2027 pickups, **11 with pickups in 2026 but none in 2027**, 1 without rounds, 2 without data, 0 failed; 19 of 26 the same as the page (7 differ, 12 days missing in Kliko each), 26 of 26 the same as the route. The far year came back with days but no `publishedThrough` for 7 of 21 homes; the earliest end seen was 9 January 2027. Units with an addition: 26 tried, 0 with 2027 pickups, **1 this year only**, 16 without rounds, 9 without data, 17 of 17 the same as page and route.
- **15 December 2026, counts-only recheck** (9 homes): 6 with 2027 pickups, 3 with no published day, 0 with only the Christmas-tree round. Too few to admit on: at the earlier rate, 0 in 9 happens about one time in seven.
- **18 December 2026, live test** (the calendar route, `KLIKO_LIVE_SAMPLES=30`, seed `3797931654`, Nissewaard served locally only, reverted after): random addresses 30 tried (4 with an addition), 18 with 2027 pickups, **10 with pickups in 2026 but none in 2027**, 0 without rounds, 2 without data (answered "not answering right now", as in Voorne aan Zee), 0 elsewhere, 0 failed; **21 of 28 the same as the page** (7 differ, each with 63 days on the page that Kliko does not show, none extra), 28 of 28 the same as the route. The far year came back with days but no `publishedThrough` for 7 of 25 homes, as many as differ from the page: for those homes no answer says where Reinis's calendar ends, so Kliko shows only days through 31 December 2026 while the page lists later ones (Kliko fails closed). The earliest end seen was 9 January 2027. Units with an addition: 30 tried, 0 with 2027 pickups, **2 this year only**, 15 without rounds, 13 without data, 15 of 17 the same as the page (2 differ, 63 days missing each, as many as the 2 silent far answers), 17 of 17 the same as the route. Every stream was mapped; no 429 or block page. Two rules fail (this year only, and the page), so Nissewaard stays excluded.
- **23 December 2026, publication watch** (Kliko alone, no comparison with the page): the nightly run 51236360417 (seed `100211812`) found a clean four, then on 60 fresh homes 42 with regular pickups after January 2027 and **6 without**. The planned recheck at 09.00 (seed `122547413`) found 2 of 4 with and **2 without**, 0 failed. No 30-home survey was run, since the watch was not due.
- **23 December 2026, live test, second try** (the calendar route, `KLIKO_LIVE_SAMPLES=30`, seed `3495263531`, Nissewaard served locally only, reverted after, main at `eedc11b5` with #210's reading past a silent far year): random addresses 30 tried (8 with an addition), 21 with 2027 pickups, **5 with pickups in 2026 but none in 2027**, 1 without rounds (empty on both), 3 with no published day in the coming year (`noData`, answered "not answering right now"), 0 elsewhere, 0 failed; **27 of 27 the same as the page** and 27 of 27 the same as the route; 21 far probes, 0 silent; the earliest end seen was 9 January 2027. Units with an addition: 30 tried, 4 with 2027 pickups, **2 this year only**, 12 without rounds (empty on both), 12 without data, 18 of 18 the same as the page and the route, 4 far probes, 0 silent, earliest end 9 January 2027. Every stream was mapped; no 429 or block page. The page gap of 18 December is gone (Kliko now shows every published day); only "this year only" fails, Reinis's own publication: those homes are published through 9 January 2027. Nissewaard stays excluded. Next try: once the nightly watch is due, and otherwise on Monday 11 January 2027, the first working day after that end.
- The homes with 2027 had `gft`, `opk`, `pmd` and `kerstbomen`, almost never `rest` (1 of 24): residual waste in Nissewaard goes to underground containers.

So "no sampled home has pickups this year but none next year" fails, and Nissewaard is listed under `excluded`: Kliko says Reinis collects there and points to its calendar. It can be admitted once a live run finds every sampled home with next year's days, and Kliko shows the page's days for every home (on 18 December 2026, 7 of 28 homes' answers never said where the calendar ends, so Kliko showed only 2026 for them; since #210 Kliko reads on and showed the page's days for 27 of 27 and 18 of 18 homes on 23 December 2026). The nightly check watches it (`test/watches.ts`): four homes through Kliko alone, "not yet" while any has no regular pickup after January 2027, or (from 10 January 2027, the day after the earliest end seen) no published day at all. Four homes would pass by chance often (about 1 home in 3 was short on 18 December 2026), so a clean four is rechecked at 30 fresh homes and judged on those alone; only then is it "due", and the admission still needs the full 30-sample run.

For comparison, the same probe in Voorne aan Zee (20 homes): 17 with 2027 pickups, 2 with no published day, none short; streams `gft`, `opk`, `pmd`, `rest`.

## No rounds at the door, and no data

- **`noKerbsideRounds`.** Reinis's page: "Voor dit adres zijn geen vaste ophaaldagen bekend. Gebruik je ondergrondse containers? Dan klopt dat." Kliko answers those "no kerbside pickups"; every one in the live runs had no days on the route either (`emptyInKlikoOnly` 0).
- **No published day and no word.** Mostly units with an addition. Reinis's page shows no days and no notice; its calendar file answers `503 FEED_UNAVAILABLE` ("Geen inzamelgegevens beschikbaar; de agenda wordt niet leeggemaakt. Probeer het later opnieuw."), seen for these addresses in the 14 December runs; the route lists no days and no flag (4 of 4 such units in a probe got the file's 503 too). Kliko answers "Reinis's calendar service is not answering right now" (temporary, as Reinis's own "try again later"), never "no pickups": an empty calendar is not proof there is nothing to collect.

## Waste types

Streams seen with days on the route and the page: `rest`, `gft`, `opk`, `pmd`, `kerstbomen`, the five Reinis's site lists as collected at the door, titled in its calendar file "Restafval inzameling", "GFT inzameling", "OPK / Oud papier inzameling", "PMD inzameling" and "Kerstbomen inzameling". Each is mapped (`src/schemas/PickupType.ts`); any other id stays "check with your collector", and the live test fails on one with a day.

## When the action id changes

Reinis's address form is a server action whose id is part of each build of its site; Kliko pins it (`ACTION_ID` in `src/Config.ts`). When Reinis deploys a new form, the old id is answered `409` with `x-nextjs-action-not-found: 1`.

- **What a user sees.** Every lookup and every calendar opens its session through the form, so both fail closed, never "not found" and never "no pickups". The SDK reads the 409 as an upstream error that asking again will not fix, and the MCP tools answer: "Kliko cannot read Reinis's calendar for this address.", telling the assistant that trying again will not help, to point the user to Reinis's own calendar (https://reinis.nl/kalender), and to the issues page to report it (since 17 December 2026; before, the answer said Reinis's service "answered in a way Kliko does not understand"). Answers Kliko already holds stay in use only while fresh: an address found in the last 30 days still resolves, and a calendar read in the last 12 hours is still shown. The stale copies kept for outages are not used, because this is not a temporary outage.
- **What the nightly check shows.** Every Reinis test fails, every sampled home counted as `failed:choose: unreadable response` (Kliko's lookup fails before the test asks the site; the test's own form request, `FORM_ACTION` in `test/live.test.ts`, would fail on the same 409 as `failed:oracle form HTTP 409`). The run opens a `live-check` issue.
- **How to fix it.** Follow the row in `.github/live-check.md`: open https://reinis.nl/postcode, find the script chunk that holds `ensureAnonSessionAction`, and read the id in its `createServerReference("<id>", …)`. Put it in `ACTION_ID` (`src/Config.ts`) and `FORM_ACTION` (`test/live.test.ts`), run the live test for Voorne aan Zee, and deploy. If the id has not changed, the form's answer changed shape: compare it with `src/schemas/Wire.ts` (shape only; never record the address, Reinis's address id or a cookie). No headless browser, ever.

## The page's window, 17 December 2026

The nightly check of 17 December (run 50025181478, seed 276442313) failed both Voorne aan Zee tests on `differentFromPage`: 5 of 5 homes with days in the first sample and 1 of 3 in the units sample seemed to miss one to three days, never with an extra one. The calendar route agreed with Kliko for every home (5 of 5, 3 of 3). The same seed drew the same homes locally and failed the same way. The missing days were all in December, one per stream (residual waste, GFT, paper or packages), and none was in the route: the page's window (`months.to`) runs to the end of December 2027, while Kliko and the route were asked for 365 days, through 17 December 2027. That was the oracle comparing days Kliko was never asked for, not a Kliko fault. The page is now compared only up to the earlier of the two (`overlapEnd` in the live test). With the same seed: 5 of 5 and 3 of 3 homes the same as the page and the route, both tests passing. The same code had passed at 03:18 that morning on other homes; why the window first reached past the asked range then is not known.

## Put-out rules

None recorded: no stream has a put-out rule in Kliko, so Kliko states no time. Reinis's pages give a time only for bulky waste, which is by appointment and not on the calendar; Kliko does not assume one for the other streams.

### Voorne aan Zee: the nightly failures of 17 and 18 December 2026

- **17 December, run 50025181478** (seed `276442313`): the page window reaching past the asked range (above). An oracle defect, fixed by `overlapEnd`; 0 homes this year only.
- **18 December, runs 50216081100** (seed `926732292`) **and 50268129770** (seed `489372504`): the random-address test failed (6 tried each: 3 and 5 with 2027 pickups, **2 and 1 with pickups in 2026 but none in 2027**, 1 and 0 without data); the units test passed both times. Each seed rerun once locally, the whole test file, drew the same counts and failed on the page: 3 of 5 and 5 of 6 homes the same as the page; the others had 89, 62 and 62 days on the page that Kliko did not show, none extra. The route, read the oracle's way, agreed with Kliko for every home (5 of 5, 6 of 6): it made the same assumption.
- **Cause.** For each of the 3 homes the year after the coming one came back with days but without `publishedThrough`, asked a second time too (3 of 3 silent again), while the two years after it each said June 2028 (3 of 3). So Kliko stopped at 31 December 2026 although Reinis had published through June 2028. The calendar file Reinis offers listed 89, 62 and 62 events in 2027 for these homes, as many as the page's missing days; it runs to December 2027 for every home, those that state an end too, so it supports the days but does not say where publication ends. Of 2 control homes whose far year stated June 2028, one had a silent year after it: the field is left out per range, not per home.
- **Classification.** An SDK defect (Kliko read a silent far year as "no end said" and fell back to this year, hiding published days; it never invented any) and an oracle defect (the live test's route read made the same assumption, so only the page caught it). Not a gap in Reinis's publication: every short home was published through June 2028. Fixed by reading at most two more years while each answer is silent, in the SDK and the oracle alike; the 31 December fallback stays for when every answer is silent. No 429 or block page.
- **Nissewaard.** The same cause explains the 7 homes of the 18 December run whose far year was silent; its 3 homes published only through 9 January 2027 are a real gap, so Nissewaard stays excluded.

## Risks

- **The action id** changes with Reinis's builds. Until it is updated, Kliko says Reinis's calendar can't be read (never "not found"), and the nightly check fails (`.github/live-check.md`).
- **`publishedThrough` is not always sent.** In one probe 3 of 12 ranges past it came without it, and on 18 December 2026 the year after the coming one came back without it for 3 of 12 sampled Voorne aan Zee homes (see below). Kliko reads the coming year; when its answer lacks the field, the year after it; when that lacks it too, at most two more years, one at a time, stopping at the first that states an end. The earliest end among the answers wins, so every day Kliko shows is on or before an end Reinis itself stated. Only if every answer lacks it does Kliko show days through 31 December of the year the window starts in, never the route's repeats without end; that hides published days, and the nightly check then fails with "due". The nightly check compares every sampled home with the calendar page and with the route read the same way, and fails with "due" when the earliest `publishedThrough` a sample sees is 30 days or less away: Reinis must publish its next year before Kliko runs out of days. Once per run, and for every home whose coming year is silent, the test asks the route for the year after the coming one, and while that is silent the two years after it; a silent far year is counted (`farSilent`), and the test fails only when the far year has days and no answer states an end (`farAllSilent`); for a home whose coming year states one, Kliko never reads the far year, so the probe counts as saying.
- **No data for many units.** Those addresses are answered "Reinis's calendar service is not answering right now" until Reinis has data for them; Kliko has no wording of its own for "the collector has no data for this address" (that would be a core change).

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Voorne aan Zee | 1992 | 2312237 | 20 | 20 | 17 | 0 | 3 | 0 | 0 | 19 | Passed |

No schedule includes one home the route had no data for (`noData`).
