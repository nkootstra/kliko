# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (`postcode:number:suffix`), session cookie, form token, page heading, calendar file URL or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or from the feasibility survey, as counts.

## Permission and terms: none published; the owner's decision

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. `mijn.afvalhulp.nl` shows it for a postcode and house number, with no account. Terneuzen sends residents there: "Heeft u geen smartphone? Bekijk dan de webpagina mijn.afvalhulp.nl en vul uw postcode en huisnummer in." (`www.terneuzen.nl/direct-regelen/de-afvalapp-afvalhulp/`) |
| Is it the municipality's own channel? | Yes: "De gemeente Terneuzen gebruikt enkel de app Afvalhulp." (same page) |
| Is it original data? | Yes: "De getoonde informatie is ingevoerd door uw gemeente via ons afvalbeheersysteem" (`mijn.afvalhulp.nl/privacy-policy`, updated 29 May 2025). Not an aggregator of a provider Kliko already reads: Opzet's ZRD deployment knows Terneuzen's addresses but has no calendar for them. |
| Who runs it? | "Afvalhulp is ontwikkeld door Fruitcake B.V. in opdracht van OMS en SSI Schäfer Plastics Benelux B.V. De informatie in de app wordt verzameld en beheerd door OMS." (`mijn.afvalhulp.nl/gemeenten`) |
| Terms of use? | None published: no terms, API terms or licence. The disclaimer (`/gemeenten`): "Afvalhulp is geen officiële overheidsapp en vertegenwoordigt geen gemeente, overheidsinstantie of publieke autoriteit" and "Aan de informatie in Afvalhulp kunnen geen rechten worden ontleend." Terneuzen's copyright clause (`www.terneuzen.nl/copyright/`) covers the municipality's own website only. |
| Does the calendar need a key, login, cookie or CAPTCHA? | No key or CAPTCHA. The form is titled "Inloggen met uw adres": the address is kept in a session cookie with a CSRF token, as any Laravel form. The same session offers reports and requests for the household; Kliko never uses them. |
| `robots.txt`? | `User-agent: *` with an empty `Disallow:`: everything allowed. |
| Rate limit? | None published or observed. The site sits behind Cloudflare; a plain request with Kliko's own user agent is answered. |
| Classification | **UNCLEAR.** No terms of use, API terms or licence were found on `mijn.afvalhulp.nl` (December 2026): nothing grants reuse and nothing forbids it. The only statements are the disclaimer quoted above and the privacy policy. |
| Decision | **The owner's decision, confirmed explicitly (14 December 2026): proceed for Terneuzen although `mijn.afvalhulp.nl` publishes no terms of use.** Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent, and credits Afvalhulp, OMS and SSI Schäfer, and the Gemeente Terneuzen on every answer. |

## Who the municipality belongs to

- **Terneuzen (0715): Gemeente Terneuzen.** The only municipality Afvalhulp lists (`/gemeenten`, December 2026). ZRD runs Terneuzen's recycling centres and collects bulky and electrical waste, chemical waste and the like; the containers' calendar is the municipality's, in Afvalhulp.
- **No overlap.** Terneuzen was listed under Opzet's ZRD deployment as excluded ("no calendars"); that exclusion is removed. No other collector in Kliko serves it. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves that no municipality is claimed twice.

The CBS code was checked against PDOK.

## Waste types: why there is no separate residual waste

Afvalhulp lists three products for Terneuzen: `GFT`, `Papier` and `PMD+`. The grey container carries residual waste and PMD together and they are separated after collection: "Nu worden PMD en restafval na inzameling nog van elkaar gescheiden. Straks scheiden inwoners hun PMD thuis, waarna het apart wordt opgehaald." with "PMD apart inzamelen vanaf 2028" (`www.terneuzen.nl/nieuws/minder-restafval-meer-hergebruik-van-waardevolle-grondstoffen/`, 3 December 2026). Afvalhulp's own page for Terneuzen (Scheidingsinformatie, `mijn.afvalhulp.nl/waste-flows`) says what the product is: "In uw grijze bak hoort PMD+. PMD betekent plastic verpakkingen, metalen verpakkingen en drinkpakken. De + staat voor restafval. […] De grijze bak heeft een PMD+ sticker. Deze bak wordt elke 2 weken geleegd. […] PMD+ afval gaat naar de nascheidingsinstallatie in Rotterdam." So `PMD+` is `GREY_PACKAGES` (the residual-and-packaging bin), and no residual stream is missing. The live test fails on any product no rule maps.

## Addresses

Feasibility survey, December 2026 (random PDOK addresses, counts only):

| Asked | Result |
| --- | --- |
| A real address with a made-up addition | 2 of 2 refused ("We kunnen dit adres niet vinden") |
| The fake postcode `0000ZZ` | Refused as a postcode Afvalhulp does not serve |
| A real postcode with a number no address has | Refused as unknown |
| Units with a letter | 1 of 4 matched its bare number's days, 2 of 4 accepted without days, 1 of 4 refused |
| Units with an addition | 2 of 4 accepted without days, 2 of 4 refused |
| A bare number BAG does not list (only its units) | Accepted once |
| Plain addresses (no letter or addition) | Refused at times: Afvalhulp's list is not BAG (2 in the feasibility survey; 0 in the live runs) |

Afvalhulp's address list is not BAG. So the SDK accepts an address only when the calendar page's heading names exactly the unit asked for; a unit the page names bare, or with another suffix, is "not found", never the bare number's days.

**An address Afvalhulp names but lists no days for has no kerbside pickups** (**the owner's decision, confirmed explicitly, 14 December 2026**), a unit too, even when its bare number has days. Unlike DeAfvalApp, where an unknown address is an empty answer as well, Afvalhulp refuses an address it does not know with its own text, and names the one it knows on the page, showing "(geen ophaaldagen)" for every month. Its Terneuzen text says flats share containers: "Woont u in een flat of appartement? Dan staan daar PMD+ verzamelcontainers." (`mijn.afvalhulp.nl/waste-flows`). So an exactly named address without days is no kerbside collection. The strict rules stay: a page that names another address, or a unit without its letter or addition, is "not found", never the bare number's days.

## The rule

The same rule as Rd4, ROVA and Circulus. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at the expected collector, never at another, and no lookup fails, except that at most 1 in 30 sampled homes may be shown Afvalhulp's other page in place of their calendar (the allowance below);
- addresses with regular bins have pickups past the live check's reach (two weeks ahead; in December, the end of next January);
- no sampled home has pickups now but none past the reach;
- every sampled home shows exactly the days and products of the calendar file Afvalhulp's own calendar page links. The oracle opens its own session, reads the form and the page with its own code, fetches the file and reads it with its own parser (UTC starts converted to the day in Amsterdam), sharing nothing with the SDK's Livewire reading. The file's URL is held in memory for one comparison only;
- every product is mapped, or knowingly left as "check with your collector".

**The allowance** (**the owner's decision, 16 December 2026**): Terneuzen gets a 1 in 30 allowance, as MijnAfvalwijzer, DeAfvalApp and Opzet's RWM and Venray do. In the owner's words, it covers "the intermittent non-calendar page, which is missing calendar data for specific addresses" (classified under 15 December below). So at most 1 in 30 sampled homes (homes with next year's calendar, plus those without a calendar) may be without a calendar, judged by `LiveSample.nextYearVerdict` (`test/allowance.ts`, tested in `test/allowance.test.ts`); a nightly sample under 30 that breaks it is rechecked at 30 fresh homes and judged on those alone, and every other rule still fails at once. A home counts as without a calendar only when Afvalhulp accepted the address and then showed the page that is not a calendar page (`NOT_A_CALENDAR_PAGE`: neither the address heading nor the "Ledigingsschema" title), in a new SDK session at once and again 30 seconds later. Any other unreadable page (a heading in another form, a title without a municipality, another address on the page), a page that reads 30 seconds later, and a home with pickups this year but none next year still fail at once. The recheck draws from all of Terneuzen, for the units suite too: few units have a calendar (8 of 31 in runs 1 to 4), so 90 drawn units could not yield the 30 homes a recheck judges. The allowance is the live check's only: Kliko keeps answering such a home as unavailable, never "no pickups", "not listed" or another home's days. The tests in `test/allowance.test.ts` failed when the count was widened to any unreadable page, and when the page was left out of the count.

The live test does not fail on a single address Afvalhulp refuses: such an address is `NotListed` when it is real (below) and "not found" otherwise, never another household's days, and counted (`notListedPlain`, `notListedSuffix`, `missedPlain`, `missedSuffix`). It fails on their share instead: the outage alarm, below.

## Addresses Afvalhulp does not list

Afvalhulp's address list is not the national one: across runs 1 to 5, Afvalhulp refused 5 of 79 sampled plain addresses and 11 of 38 sampled units, all of them real (drawn from PDOK). Telling such a resident "No address found" is wrong (there is no typo to fix), and "no pickups" would be worse. So Terneuzen is listed in `unlisted` (`src/Registry.ts`): a real address Afvalhulp refuses is `NotListed`, with Afvalhulp's reasons and where to look instead.

| | |
| --- | --- |
| Share listed | About 94% of plain addresses (98 of 104) and 67% of units (28 of 42) in runs 1 to 6. |
| How | Every miss (Afvalhulp's two refusals, or another municipality on the page) is checked against PDOK's address register by postcode alone (`Collector.confirmUnlisted` in `@kliko/core`). The exact unit, number, letter and addition, placed in Terneuzen by PDOK, is `NotListed`; one PDOK lacks or places elsewhere stays "not found"; a PDOK outage is unavailable. A listed address never asks PDOK. |
| Decision | **The owner's decision, 16 December 2026:** NotListed for a real address Afvalhulp refuses, "not found" for one PDOK lacks. In their own words: "I think this is the right call." The outage alarm's threshold (below) is the team lead's call, made in wave 3. |

**Outages look like refusals.** On the evening of 14 December 2026 Afvalhulp refused every address, in its ordinary "We kunnen dit adres niet vinden" words: two preview smokes and 10 local lookups were all refused, 4 direct form checks too, with the form unchanged; on 15 December 4 of 5 were accepted again. One refusal cannot be told from the next, so with `NotListed` every real Terneuzen address would have been told it is not listed that evening. Two things bound that:

- `NotListed` is never cached (`ResponseCache` stores found addresses and `AddressNotFound` only), so the answer ends when the outage does. `AddressNotFound` is cached for an hour, as for every collector.
- **The nightly outage alarm** (`test/outage.ts`, tested in `test/outage.test.ts`): the main suite fails when Afvalhulp refuses (not found or not listed) more than half of the sampled plain addresses, judged only from four plain addresses up. The threshold: on ordinary days about 1 in 17 plain addresses is refused (6 of 104 in runs 1 to 6; probes on 15 December that mixed in units: 3 of 40, 6 of 60 and 14 of 60), so at the nightly sample of 6 a false alarm (4 or more of 6 refused) has odds of about 1 in 4,600 a night at that rate, and still under 1 in 750 if 1 in 10 were refused, while an outage like 14 December's (every address refused) always trips it. Units are left out (refused 3 in 10), and only first answers count. A total outage also fails "random addresses here resolve with next year's pickups"; the alarm says why, and catches a partial one.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=n KLIKO_LIVE_REPORT=… bunx vitest run --project mijnafvalhulp test/live.test.ts`, through the full stack: the PDOK locator, the `Calendar` and the collector. One address at a time, every request a second after the last.

## Runs

### 14 December 2026

Run 3 passed the rule, with the oracle's boundary in place. Run 4 (30 asked per suite, on the reviewed code) did not: one lookup was refused a calendar page (below). Run 5 (30 asked, the main suite only, to diagnose that page) passed, and the page did not appear.

| Run | Area | Tried | With suffix | Next year | No schedule | Elsewhere | Not found (plain / suffix) | Failed | Same days as the file |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Terneuzen | 9 | 0 | 8 | 1 | 0 | 0 / 0 | 0 | 9 of 9 |
| 1 | Terneuzen, units only | 4 | 4 | 1 | 1 | 0 | 0 / 2 | 0 | 2 of 2 found |
| 2 | Terneuzen | 11 | 1 | 10 | 0 | 0 | 0 / 0 | 1 | 9 of 10 |
| 2 | Terneuzen, units only | 7 | 7 | 4 | 2 | 0 | 0 / 1 | 0 | 6 of 6 found |
| 3 | Terneuzen | 12 | 1 | 9 | 0 | 0 | 2 / 1 | 0 | 9 of 9 found |
| 3 | Terneuzen, units only | 8 | 8 | 1 | 4 | 0 | 0 / 3 | 0 | 5 of 5 found |
| 4 | Terneuzen | 28 | 4 | 24 | 2 | 0 | 0 / 1 | 1 | 26 of 26 found |
| 4 | Terneuzen, units only | 12 | 12 | 2 | 6 | 0 | 0 / 4 | 0 | 8 of 8 found |
| 5 | Terneuzen | 26 | 3 | 19 | 4 | 0 | 3 / 0 | 0 | 23 of 23 found |

Days the file lists past its last full year, not compared: 1 in run 3, 54 in run 4 (`fileDaysAhead`). Kliko showed none of them (`shownAhead` 0 in every suite of both runs). From run 4 on, the next-year column counts pickups past the live check's reach (`CoreTesting.reach`).

Not found, across the five runs: 5 of 79 sampled plain addresses (2 in run 3, 3 in run 5) and 11 of 38 sampled units. Afvalhulp refused them with its own "We kunnen dit adres niet vinden" or named another unit on the page, so Kliko answers them "not found", never another household's days. Afvalhulp's address list is not BAG; those residents have to look up their calendar with the municipality.

Fewer addresses were tried than asked for: until 23 December 2026 a PDOK draw that failed or came back empty was skipped. Since then the test samples with the shared `randomAddresses`, which draws again after a failed or empty draw, fails a sample that still comes up short, and stops at once when PDOK refuses a draw (HTTP 403 or 429); `drawsMissed` is gone. Runs 4 and 5 counted why (`drawsMissed`): no draw failed; 2 and 4 of 30 came back empty in the main suite, 18 of 30 in run 4's units suite. An empty draw is PDOK answering the sampler's random offset without an address with a postcode and number; why PDOK does so that often for the units filter is not established (it is the shared sampler, not Afvalhulp). Runs 1 to 3 did not count it.

Runs 2 and 4 did not pass:

- One lookup each (1 in 11 in run 2, 1 in 28 in run 4) failed, and failed again when asked a second time: Afvalhulp accepted the address, but `/pickup-schedule` then answered with a page that is not a calendar page (run 4's error, in fixed words: "not a calendar page", neither the address heading nor the "Ledigingsschema" title). The SDK answered it as unavailable, never as no pickups. The cause is not established: what the page is was not recorded (it may hold the address), and the addresses were not kept. A pass over 11 other addresses after run 2 (shapes only) found the heading and title on every accepted page. Both times the lookup failed again when retried two seconds later in a new session. Run 5 would have recorded the page's shape (status, content type, length, title with letters and digits masked, where a redirect goes) and asked again in a new session 30 seconds later, but no lookup hit it (0 of 26). So far it is 2 of 86 main-suite lookups; whether it is transient or tied to the address is not established. The live test keeps that diagnosis (shapes only), so a nightly run that meets the page records what it is.
- One home differed by one day: its calendar file lists a `PMD+` day in 2028, a year the page does not offer. That is the oracle reading further than the page publishes, not a missing day in Kliko. The oracle now compares through 31 December of the last year the file lists December days for, and counts the days after it (`fileDaysAhead`); the live test fails if Kliko shows any day there (`shownAhead`).

### 15 December 2026

Run 6 (30 asked, the main suite and Afvalhulp's own answers, on the code with `NotListed` and the outage alarm) did not pass: one lookup met the page that is not a calendar page, and this time the diagnosis recorded it. Afvalhulp's own answers passed (`0000ZZ` not found; a real number with `ZZ9` not found, not "not listed").

| Run | Area | Tried | With suffix | Next year | No schedule | Elsewhere | Not listed (plain / suffix) | Not found | Failed | Same days as the file |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 6 | Terneuzen | 29 | 4 | 23 | 1 | 0 | 1 / 3 | 0 | 1 | 24 of 24 found |

`drawsMissed` empty:1, `fileDaysAhead` 33, `shownAhead` 0, `differentDays` none. The outage alarm held: 1 of 25 plain addresses refused.

**The page that is not a calendar page, classified.** Recorded in shapes only (`pageShape` in the live test), in the test's own new session after the SDK failed: the form accepted the address (`302` to the root); `/pickup-schedule` answered `200`, no redirect, `text/html`, 104,284 characters (a calendar page is about 100 KB), with a Livewire snapshot, without the address heading, and with a title of the shape `aaaaaa aaaaaaaa – aaaaaaaa aaaaaaaaa – aaaaaaaaa`: the calendar page's is `Ledigingsschema – Gemeente Terneuzen – Afvalhulp`, so the last two parts fit "Gemeente Terneuzen" and "Afvalhulp", and the first is two words of 6 and 8 letters, not "Ledigingsschema". A new SDK session 30 seconds later got it again. So, against the five candidates:

- **Session handling: no.** Three independent sessions (the SDK's, the diagnosis's, the SDK's again 30 s later) got the same page; the session held (the form accepted, no redirect to `/postcode`).
- **Redirects: no.** `200`, no `Location`.
- **Upstream availability: no.** The same run read 28 other addresses; the page persisted for this address over 30 seconds; a probe looking up each of 3 addresses 6 times in a row (18 lookups, new session each) got the calendar every time, so it is no throttle on repeated lookups.
- **Parser assumptions: no.** It is another page, not the calendar page in another form: neither the heading nor the "Ledigingsschema" title is there, and reading it as a calendar would be a guess.
- **Missing calendar data: most likely.** Afvalhulp shows some accepted Terneuzen addresses another page in place of their calendar, steadily, about 3 in 115 main-suite lookups (runs 2, 4 and 6). What that page says is not recorded: its text may hold the address. The live test now also records its Livewire component names and which of a fixed list of Afvalhulp's words it has, so the next nightly hit says which page it is.

Not reproduced outside the live test: probes with a separate client (3 requests per address, shapes only) met it in 0 of 181 random Terneuzen addresses. At 3 in 115, about 5 were expected, so either chance (about 1 in 100) or something about the live test's draws not established.

**What Kliko does.** It stays unavailable (`page: unreadable response`), not transient, never "no pickups" and never "not listed": the address was accepted, and what the page says is not known. The regression test "a page after an accepted address that is not a calendar page is unavailable, never 'no pickups'" (`test/http.test.ts`) pins it, and failed when the check was broken. The nightly check failed on it ("no lookup failed"), at the nightly 6 samples on roughly 1 night in 6, until the owner admitted it under the 1 in 30 allowance (16 December 2026, under "The rule" above). It is still answered as unavailable.

`thisYearOnly` and `elsewhere` were 0 in every run. No product without a rule was seen. Afvalhulp's own answers: `0000ZZ` is `PostcodeNotServed` (the collector: not found), and a real number with the addition `ZZ9` is not found.

An earlier attempt the same day (12 addresses) failed every comparison in the oracle, not in Kliko: the file's starts are UTC times, which the first oracle refused to read. The oracle now converts them to the day in Amsterdam.

### 16 December 2026

Run 7 (30 asked per suite, the main suite, the units suite and Afvalhulp's own answers, on the code with the owner's 1 in 30 allowance, rebased on main) passed: 4 of 4 tests, 720 seconds. The first samples were within the allowance, so no recheck ran.

| Run | Area | Tried | With suffix | Next year | No schedule | Elsewhere | Not listed (plain / suffix) | Not found | Without a calendar (allowance) | Failed | Same days as the file |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7 | Terneuzen | 25 | 1 | 23 | 1 | 0 | 0 / 1 | 0 | 0 | 0 | 24 of 24 found |
| 7 | Terneuzen, units only | 19 | 19 | 5 | 6 | 0 | 0 / 8 | 0 | 0 | 0 | 11 of 11 found |

`drawsMissed` empty:5 (main) and empty:11 (units); `thisYearOnly` 0, `shownAhead` 0, `differentDays` none, no unmapped product; `fileDaysAhead` 167 (main) and 0 (units). The outage alarm held: 0 of 24 plain addresses refused. Afvalhulp's own answers passed (`0000ZZ` not found; a real number with `ZZ9` not found, not "not listed").

### 18 December 2026

The nightly run at seed 926732292 (6 asked per suite) failed the units suite on "Kliko shows exactly the days, under the names, of Afvalhulp's calendar file": 6 units tried, 2 with next year, 1 with no schedule, and one home whose days differed from its calendar file (the public log masks the counts). The plain suite passed. The scheduled run the same day (another seed) passed both suites.

**Code review: no way for another unit's days to reach a unit.** Every lookup and every calendar read opens its own session with its own cookie jar. The form's redirect is only compared, never followed. Days are read only from a page whose heading names exactly the unit asked for; any other unit, or the bare number, is "not found" or unreadable.

**The oracle did not check its own page's unit.** It took the calendar-file link from its session's page without checking that the page named the unit it asked for. It now asserts that the heading names exactly that unit (`headingUnit`, `test/oracle.ts`). A home whose days differ now records, as classes and counts only:

- whether that session's page and its calendar file agree;
- whether Kliko and the page agree;
- how many missing days are one day off.

The page is read by the oracle's own snapshot reader, which shares nothing with the SDK. The offline test failed when the suffix check was broken.

**Since 26 December 2026 the calendar reads the lookup's page.** A lookup still opens its own session, and reads days only from a page whose heading names exactly the unit asked for. It now keeps those days, decoded, for 30 seconds in memory under the postcode, number and suffix (`src/operations/answers.ts`), and the calendar that follows reads them instead of a session of its own: 3 Afvalhulp requests per uncached question instead of 6, counted in the offline tests. No cookie, token, page or calendar file URL is kept. A unit's kept days never answer for another unit or the bare number: the offline test "one unit's calendar never answers for another unit or the bare number" failed when the key dropped the suffix. A lookup never reads a kept calendar, so the allowance's diagnosis (`api.findAddresses` in a new session at once and again 30 seconds later) still asks Afvalhulp both times. Every lookup first drops the days an earlier lookup kept for its address, so a lookup that fails, or whose page does not read, leaves nothing for the calendar to read: the calendar then reads a page in its own session, and keeps those days for 30 seconds the same way, for the next calendar read of that address. A retried home's calendar therefore reads the page its own lookup just read, or a page in a new session when that one does not read, never days the diagnosis or the first attempt kept. The offline test "a later lookup of the address drops what an earlier one kept" failed (2 page reads instead of 3) when the lookup did not drop them. Not yet seen in a live run.

**The one seeded repro did not reproduce it.** It used the same seed and 6 asked per suite, on the code above, at 11:47 the same day. All 4 tests passed:

| Area | Tried | Next year | No schedule | Not listed (plain / suffix) | Failed | Same days as the file |
| --- | --- | --- | --- | --- | --- | --- |
| Terneuzen | 6 | 4 | 0 | 1 / 1 | 0 | 4 of 4 |
| Terneuzen, units only | 6 | 3 | 0 | 0 / 3 | 0 | 3 of 3 |

The units counts moved from 2 next year and 1 without a schedule to 3 next year and none without a schedule. So, at the same seed, one sampled unit answered differently eight hours later. `fileDaysAhead` was 0 in both suites; in run 7 on 16 December it was 167. The calendar files no longer run into the year after the last one the page shows, so Afvalhulp changed its calendar files between 16 and 18 December. Classification: **insufficient evidence**. What fits best is Afvalhulp republishing its calendars while the nightly ran, which would leave a unit's page and its file disagreeing for a while, but it is not established. The next nightly difference will say whether page and file disagreed within one session.

## Result

| Code | Municipality | Collector | Status |
| --- | --- | --- | --- |
| 0715 | Terneuzen | Gemeente Terneuzen | served |

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Terneuzen | 0715 | 2312241 | 40 | 40 | 29 | 0 | 5 | 0 | 0 | 34 | Passed |
