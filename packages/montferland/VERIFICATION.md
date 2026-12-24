# Verification

How Montferland and Zevenaar were checked, as counts only. No address, address id, session cookie, form field, page, PDF, key or response is recorded here or anywhere else. Every number below comes from probes and live tests that printed counts and shapes only, on 17 December 2026.

**No municipality is served.** Montferland is listed under `excluded`; Zevenaar is not in the registry (see below).

## Permission and terms: PERMITTED

PERMITTED: written permission from Montferland/De Liemers, as stated by the owner on 17 December 2026 (not reproduced here)

The owner states that this permission also covers the municipality's digital afvalwijzer website (`montferland.afvalwijzer.net`), as stated by the owner on 17 December 2026 (not reproduced here).

| Question | Finding |
| --- | --- |
| Who runs it? | The Gemeente Montferland's digital afvalwijzer, linked from the municipality's site (`montferland.info/afvalwijzer` redirects to an `http://` host whose certificate had expired; Kliko uses only `https://montferland.afvalwijzer.net` and follows no redirect), built by GSD ICT-Services (the PDF's creator). Reinigingsdienst De Liemers collects the waste. |
| Is it public? | Yes: an address is all it asks for. No login, account or key. |
| What does Kliko call? | The address form, the calendar page, a year tab's postback and that year's printable PDF, as a resident's browser does, in one session per lookup. |
| Rate limit? | None published or signalled. `robots.txt` answers 404. Live tests wait two seconds before every request. |
| The app's key | `MONTFERLAND_API_KEY` (the Gemeente Montferland app's token, under the same permission) is read only by the live test, for its second oracle. The Worker never reads it. It is never in this repository, never logged, and sent only to the app's API host as `authToken`. |

## The oracles

1. **The afvalwijzer's month views** (`kalender.aspx`, a month at a time), read by the live test in its own session (cookie jar in memory, never stored or logged), with its own form handling, row parser and label table (`Restafval`, `GFT afval`, `Papier`, `PMD`), sharing no code with the SDK, which reads the printable PDF instead. Every sampled home is compared from today through 31 December next year. Each month view's heading must name the month asked for, every day row must be read, and each row's weekday must be its date's.
2. **The Gemeente Montferland app's API** (its next three to seven collections per home), compared with Kliko's days over the weeks it lists. Before this SDK, the app and the month views agreed on 7 of 8 compared homes (the eighth, a unit, showed 2 days the month views did not; not explained).

Before the live run, the PDF and the month views listed the same days for every month from December 2026 through May 2027 (2 of 2 homes).

## What the site does (probes, 17 December 2026)

| Probe | Count |
| --- | --- |
| Plain addresses the site knows | 11 of 12 (the twelfth also has no collections in the app) |
| Addresses with a letter the site knows | 5 of 6 |
| Addresses with an addition the site knows | 2 of 4 (typed after the number, with or without a space; a dash is refused) |
| Addresses with a letter and an addition | 0 of 2 in the first probe; a later probe found 1 known, named `N L A` |
| 2027 paper only through February | 8 of 12 sampled homes; the other 4 have about 13 paper days in each year |
| Rest, GFT and PMD in 2027 | through December for every sampled home |
| Zevenaar addresses | 3 of 4 known; 5 of 5 and 3 of 3 checked with no day in 2026 or 2027 |
| Doetinchem, Oude IJsselstreek addresses | 0 of 4 and 0 of 4 known |

## Montferland (1955): excluded

AGENTS.md admits a municipality only when every sampled home shows next year's days. For most homes the afvalwijzer lists 2027's paper only on two Saturdays in January and February, while 2026 has paper every month: next year is not published in full. The municipality says so itself, in an undated notice on [montferland.info/afval](https://www.montferland.info/afval): "Het volledige jaaroverzicht van papierinzameling is nog niet voor alle adressen in onze gemeente compleet. We verwachten de jaaroverzichten in de laatste week van januari compleet te hebben." A home without its 2027 paper is a publication gap, never "no paper pickups", so no home is admitted until it is published. Recheck: from 1 February 2027, and the nightly watch fails with "due" as soon as no sampled home's paper stops by February.

Live test, the collector promoted to served through the full stack (PDOK locator, Kliko's collector), every home compared with both oracles:

Run of 17–18 December 2026 (seed 381361485), 30 homes per stratum:

| Count | Random homes | Units (a letter or an addition) |
| --- | --- | --- |
| Sampled | 30 (9 with a letter or addition) | 30 |
| Refused by the afvalwijzer, and "not found" in Kliko (real addresses, in PDOK) | 5 | 5 |
| Known, with 2027 days | 25 | 24 |
| Known, with no day in 2026 or 2027 (unavailable in Kliko; the month views list none either) | 0 | 1 |
| The same days and streams as the month views, today through 31 December 2027 | 25 of 25 | 24 of 24 |
| The same days as the app over the weeks it lists | 23 | 19 |
| The app lists no collection | 1 | 5 |
| The app differs | 1 (Kliko shows 1 day the app does not list; see below) | 0 |
| 2027 paper past February | 12 | 9 |
| 2027 paper only through February | 13 | 15 |
| Resolved at another collector, the afvalwijzer knows but Kliko does not, a stream no rule maps, a failed lookup | 0 | 0 |

Neighbours, 4 random homes each, asked through the SDK: Zevenaar 3 known with no day, 1 refused; Doetinchem 4 refused; Oude IJsselstreek 4 refused. A made-up house number and the test postcode were both refused.

**The app and the afvalwijzer disagree for one random home.** Rerun with the same seed on 18 December, it was the same home: the afvalwijzer (its PDF and its month views alike) lists a PMD day 17 days ahead that the app does not list, while the app's list runs 21 days ahead. Which source is right is not known. Kliko shows what the afvalwijzer publishes, so the live test fails on it (`appDiffers`); no exception is added. Before this SDK, one unit home showed the same kind of difference (2 days on the afvalwijzer only).

The same rerun, 30 homes again: 24 of 24 the same as the month views, 22 the same as the app, the same home differing, and one home whose PDF timed out twice (`printable: timeout`). The test's two-second pause then counted against the SDK's 10-second timeout per attempt; the live test now adds the pause to it. The site generates each PDF on request.

This is an **admission blocker**: Montferland is not served until every such home is explained. While Montferland is pending, the nightly check counts these homes (`appDiffersCount`) and names them in the watch's message rather than failing on them; once served, any difference with the app fails the check. A difference with the month views (`differentDays`) fails it always.

The nightly check keeps asking Montferland as if it were served and fails with "due" once no sampled home's 2027 paper stops by February (the watch judges 2027 on every night, before and after the year turns, and during 2027 reads each home's days from 1 January, so paper that stopped in February is still seen as short in March; `Watches.readFrom`), rechecked at 30 fresh homes when the nightly sample is smaller. The recheck reads only each home's paper next year, through PDOK and Kliko's collector, and asks neither oracle (they ran on the nightly sample): about nine requests a home, some 15 minutes for 30. It says "due" only when no home is short, no lookup failed, and at least 20 of the 30 homes have paper past February; failed lookups or fewer full homes make it "could not judge", never "due". Forced once on 18 December, with one nightly home whose paper was complete: the recheck's 6 homes found 4 full and 2 short, so the watch said "not yet", not a false "due".

**A lighter nightly watch until late January (24 December 2026).** The full nightly sample (both strata, the month views from today through 2027 and the app) costs about 51 paced requests a home in December, about 612 for its 12 homes, and took most of Montferland's 27.1 minutes on 24 December (run 51565175330). The watch itself needs only each home's 2027 paper. So until 25 January 2027 (`Watches.FULL_FROM`, the week the municipality expects every home's paper to be complete), nights other than Mondays' weekly run sample 6 random homes through the full stack for 2027 and compare each with the afvalwijzer's month view of March 2027, every stream (`watchOnly`): about 21 requests a home, about 126 a night instead of about 612. That watch is a test of its own (`…, lighter paper watch`). On those nights the full sample's two tests are skipped, never passed, so a check the full sample failed stays open, not rechecked, until the next full night (the summary keys a check by its test's name). Mondays, every night from 25 January, and any run at 30 homes (`KLIKO_LIVE_SAMPLES=30`, an admission run) take the full sample. The watch's verdict and its 30-home recheck are unchanged, and nothing here admits Montferland.

What the lighter nights do not see, until the next Monday or 25 January: a difference with the month views in any month but March 2027; anything about units; the app's disagreements (`appDiffersCount`, an admission blocker) and homes the app lists nothing for. What they still catch: a printable calendar Kliko stops reading after February. That would keep every home "short" and the watch "not yet" for good, but the March month view then lists days Kliko lacks, and the night fails on `differentDays`. Every home with its paper in full on 17 December had about 13 paper days a year, so March has paper for each. They also still catch a home the afvalwijzer signs in that Kliko calls "not found", a home resolved at another collector, a home with no day in Kliko that has days in March, and a stream no rule maps.

**Refused real addresses: an admission blocker.** About 1 in 6 real homes (10 of 60 sampled, every one in PDOK) are refused by the afvalwijzer's own address list, so Kliko would answer them "not found". Before Montferland is served, the owner decides either `unlisted` (a real address, confirmed through PDOK, answered as not listed) or that "not found" is acceptable. Until then the live test allows no refused home once served (`MAX_MISSED = 0`). `unlisted` is not implemented.

Put-out rules: none recorded, and none found. A rule is quoted only when the municipality states one for every address; the regulation published as gmb-2025-505089 is the afvalstoffenheffing (the waste tax), not a put-out rule.

## Zevenaar (0299): not in the registry

Zevenaar shares the collector, Reinigingsdienst De Liemers, and the afvalwijzer knows many of its addresses, but lists no day for them in 2026 or 2027. `zevenaar.afvalwijzer.net` does not resolve, and `zevenaar.nl` answered 403 (left unread). Listing it under `excluded` would tell its residents the Gemeente Montferland collects there, so it is left out of the registry altogether. The nightly check fails with "due" if the afvalwijzer starts listing days there, or in Doetinchem or Oude IJsselstreek.

Zevenaar's calendar is on MijnAfvalwijzer, and Kliko serves it there since 18 December 2026 (`packages/mijnafvalwijzer/VERIFICATION.md`). Should this afvalwijzer start listing days for Zevenaar too, compare the two before changing anything: one municipality has one collector in Kliko.

**A known limit of the address match.** `matches` takes the first split where the number stands on its own whose suffix is the unit's. So a page naming `Teststraat 12 12`, asked as bare `12`, is read as the street `Teststraat 12` with no suffix. It could equally be `Teststraat`, number 12, addition 12. No such name has been seen on the site so far.
