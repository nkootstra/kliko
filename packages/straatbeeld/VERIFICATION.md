# Verification

This file records how each municipality in `src/Registry.ts` was proven or left out, as counts only. Nothing here or anywhere else records an address, an address id (`postcode:number`), a response's echoed address, or a response. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or from the feasibility probes, made between 14 and 20 December 2026 (each count names its date).

## Access: the owner's decision

| Question | Finding |
| --- | --- |
| Who supplies it? | Straatbeeld Online, by Solid Digital (`soliddigital.nl`, named in the deployment's privacy link). It is a public-space and waste platform with one set of hosts per municipality. |
| Is the calendar public? | Yes. Drimmelen's own page ([drimmelen.nl/afval/afvalkalender](https://drimmelen.nl/afval/afvalkalender)) sends residents to `drimmelen.afvalkalender.straatbeeld.online` and the Drimmelen app. Both show the calendar for a postcode and house number, with no login. |
| Does it need a key, login, cookie or CAPTCHA? | No. `POST https://drimmelen.api.straatbeeld.online/v1/waste-calendar` answers without any. It also needs no `Origin` header. |
| Terms of use, API terms, licence? | None published that allow or forbid reuse. Rechecked on 20 December 2026: the Drimmelen calendar's own bundle carries no terms, disclaimer or copyright text, and Solid Digital's general terms (`soliddigital.nl/algemene-voorwaarden`, PDF version 1.1 of 1 April 2024) are a supplier contract with its customers (the "Wederpartij"), silent on residents using the public calendar. |
| Rate limit? | None published or signalled. |
| Decision | **The owner's decision (14 December 2026): proceed** with the API that Straatbeeld's own calendar page and app use. Only what is publicly reachable without credentials is used. Nothing is extracted from the app, and there is no impersonation: no browser user agent, no `Origin` header, no app secret. Kliko makes one request per question for a plain address and two for a unit (its bare number and the unit itself; the calendar reuses the lookup's answers for 30 seconds), then answers from its encrypted cache, and every answer credits Straatbeeld and the municipality. If Straatbeeld or Drimmelen objects, the collector comes out; `KLIKO_DISABLED_PROVIDERS=straatbeeld` pauses it at once. Confirmed by the owner's decision of 20 December 2026 on providers an established Home Assistant integration reads (`xirixiz/homeassistant-afvalwijzer` reads this same endpoint with a plain JSON POST; `mampfes/hacs_waste_collection_schedule` reads it with a forged `Origin`, which Kliko does not copy). Permission is settled. |

Nothing private is asked for: no report, account or waste pass.

## Deployments

Certificate transparency logs (via certspotter) list the hosts `drimmelen.*`, `geertruidenberg.*` and `demo.*` under `straatbeeld.online`. Nothing else was looked for: the only names tried by hand were six neighbouring municipalities and one made-up name, and none of them resolve.

- **Drimmelen (1719): served** (admitted on 24 December 2026, see "Admission, 24 December 2026"). `drimmelen.api.straatbeeld.online` serves the calendar. Its `v1/public/default-organisation` names "Gemeente Drimmelen", and the live test checks that.
- **Geertruidenberg (0779): not on Straatbeeld for its calendar.** `geertruidenberg.api.straatbeeld.online` serves Geertruidenberg's organisation, but its calendar endpoint answers 500 (twice). Geertruidenberg's waste calendar is on Opzet, which Kliko already serves (`packages/opzet`). Straatbeeld is its public-space reporting app only. It is not in this registry, so Opzet stays the one collector there.
- **demo**: no API host.

## Admission, 24 December 2026

After the unit fix (#427), two runs of the full live test with Drimmelen served locally, on fresh seeds, from a home connection, about one request a second (`KLIKO_LIVE_SAMPLES=30`, 8 of 8 tests passed each time):

| Seed | Stratum | Tried | Next year | This year only | Not found (Straatbeeld none either) | Units same as bare | Withheld | Withheld, addition only | Letter+addition same / differ | Same days as Straatbeeld | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2412281 | random | 30 | 29 | 0 | 1 | 3 of 3 | 0 | 0 | 1 / 0 | 29 of 29 | 0 |
| 2412281 | units | 30 | 29 | 0 | 1 | 29 | 0 | 0 | 6 / 0 | 29 of 29 | 0 |
| 2412282 | random | 30 | 28 | 0 | 2 | 5 of 5 | 0 | 0 | 0 / 0 | 28 of 28 | 0 |
| 2412282 | units | 30 | 25 | 0 | 5 | 25 | 0 | 0 | 1 / 0 | 25 of 25 | 0 |

In both runs: `noSchedule`, `runOut`, `elsewhere`, `unitDiffers` and `oracleFindsKlikoMisses` 0; the only unmapped stream `kerstboom`; last listed days 2027-12-27 to 2027-12-31; neighbours Geertruidenberg, Oosterhout, Breda and Moerdijk 4 of 4 each with no calendar at Drimmelen's host; made-up number and addition "not found"; the host names Drimmelen. No unit was withheld in 60 sampled, against 1 in 30 on 24 December before the fix. Seven units with a letter and an addition got the same days with both together as with the letter alone, so the SDK's choice to send the letter alone held for every such unit sampled.

**The owner's decision (24 December 2026): serve Drimmelen** on these two runs. The owner accepted that real addresses Straatbeeld does not know (3 of 60 random homes and 6 of 60 units above) read "not found" for now, as described below.

**Real addresses Straatbeeld does not know.** 3 of 60 random homes and 6 of 60 units in these two runs are real addresses: the national register lists each of them exactly, in Drimmelen. Straatbeeld has no calendar for their postcode (its 422 "no data" answer). Kliko answers them "No address found … check the postcode and house number". That wording is misleading for them: the address is right, and the hint sends the resident to look for a typo that is not there. It is not "no pickups", but nor does it say where to look. This PR changes no code for it. The alternative is the core's `NotListed` wording ("… is an address in Drimmelen, but Gemeente Drimmelen's calendar does not list it", with a reason that says where to look), through an approved `unlisted` rule. It would take:

- an `unlisted` entry for Drimmelen in `src/Registry.ts` (`listed`, `reason`, `note`), wired into the collector's `coverage`, with the owner's approval as AGENTS.md requires;
- the SDK answering `NotListed` (through `Collector.confirmUnlisted`, or directly) where the register matches exactly and Straatbeeld answers 422;
- accepting two side effects: the `note` is shown with every Drimmelen answer (`partial_calendar`), and the coverage list shows Drimmelen as listing some addresses only;
- a reason Kliko can stand behind. Why Straatbeeld lacks these postcodes is unknown (no source read), so it could only say that Drimmelen's calendar does not list the address and to ask the municipality.

AGENTS.md's condition, an exact register match in the municipality, can be met: the SDK already asks the register first and asks Straatbeeld only for an exact match, and the register places these addresses in Drimmelen (1719).

## 2027 published, then held for the unit fix

Seen on 24 December 2026: Drimmelen's 2027 calendar is in Straatbeeld. In that day's admission run (seed 2412272), 30 of 30 random homes had 2027 days, all equal to Straatbeeld's. Drimmelen stays left out: 1 of 30 units got other days than its bare number (see "Addresses"), and Kliko does not answer for Drimmelen until the unit fix is merged and two runs on fresh seeds pass. Its reason in the registry says Kliko is still checking the calendar.

## Before 2027: Drimmelen left out

On 14 December 2026 every sampled Drimmelen home's calendar ran from today through 30 December 2026, under `"2026": { "December": … }` only. Seven variants of an optional year or date parameter, in the body and the query, changed nothing. Straatbeeld's admin tool (its public bundle, read only) keeps calendar "datasets" per year with an "activate" action, so 2027 should appear once Drimmelen activates it. Drimmelen's own site gives no date. Rechecked on 20 December 2026 (1 home drawn from PDOK, 1 request): 3 days listed, all in 2026.

Kliko serves a municipality only once its next year is there, so Drimmelen is `excluded` with that reason. The live test still samples it through the full stack, with its entry promoted to served, and holds it to every other part of the rule below. Once a sampled home has pickups after January 2027, the test fails with "due". The steps are in `.github/live-check.md`.

## Addresses: the national register, and units

Straatbeeld keeps one calendar per postcode. Feasibility probe (14 December 2026, Drimmelen):

| Check | Result |
| --- | --- |
| Other real numbers in the same postcode | 39 of 39 got the same (day, stream) set |
| A made-up number (9999) in the postcode | 20 of 20 got the same set as the real number |
| A made-up letter `Q` | 12 of 12 got the bare number's answer |
| A unit's real letter or addition | 12 of 12 got the bare number's answer; `address.house_letter` only echoes what was sent |
| Random addresses answered 422 (no calendar) | 0 of 20 plain; 2 of 12 in the addition sample (both postcodes whole) |

So Straatbeeld is no address check, and the SDK asks the national register (PDOK, by postcode only) first. It accepts exactly the unit asked for.

**Units: the owner's decision (15 December 2026).** When the national register lists the exact unit (number, letter and addition), Kliko answers it with its postcode's calendar, as Drimmelen's own calendar page shows it. Anything the register does not list exactly is "not found", and Straatbeeld is asked nothing. The evidence that the calendar belongs to the postcode, not the house: in the probe above, 39 of 39 other numbers in a postcode and 20 of 20 made-up numbers got identical (day, stream) sets, and 12 of 12 units got exactly their bare number's answer. The unit keeps its own address id (`postcode:number:letter:addition`), so it is never cached as its bare number. About 1,828 of Drimmelen's addresses have a letter and 319 an addition, roughly 14% of the 14,999 PDOK lists.

That evidence covers only what was sampled from 14 to 15 December 2026.

**Units, 24 December 2026: the rule no longer holds.** In the admission run (seed 2412272), 30 units with a letter or addition: 28 got the same answer with their letter or addition as their bare number, 1 had no calendar either way, and 1 (a letter, no addition) got different days (81 against 80, with GFT and packaging on other days), the same again when asked a second time. In that postcode, the bare number and the numbers two above and two below got one calendar. The real letter (upper or lower case), the letter with "-1", a made-up letter and a made-up number with or without a letter all got the other. That looks like a default for whatever Straatbeeld does not recognise (inferred). Which calendar is right for that unit is unknown. Drimmelen's own calendar page posts the letter, so it shows that resident the second calendar. Drimmelen is held, left out, until the SDK no longer answers such a unit with either calendar (the unit fix) and two runs on fresh seeds pass.

**Units: the unit fix (24 December 2026; the owner decides whether it replaces the decision of 15 December).** A unit with a letter or addition the register lists is asked of Straatbeeld twice: as its bare number, and with its letter (upper case, without the addition, as Drimmelen's page posts it) or, with no letter, its addition. Both the same days: the unit gets them. Other days, or a calendar from one and a 422 from the other: Kliko shows neither, as unavailable (`unitUnclear`), telling the resident to ask the municipality which days apply; never "not found", never "no pickups", never one of the two. Both 422: "not found". A failed request is an outage, as anywhere. Why the letter alone: it is all the page can post, and the one unit asked with its letter and "-1" got the default, so adding the addition would ask for the default rather than the unit. For a unit with both, the letter alone has no live evidence yet (inferred): the 24 December sample sent letter and addition together, so its 28 "same" say nothing about the letter-alone form. The live test now also asks such units with both together, counted only (`letterAdditionSame`, `letterAdditionDiffers`). Why the addition alone when there is no letter: it is the only way to ask Straatbeeld about such a unit, and the 24 December sample sent it the same way. Where Straatbeeld does not recognise it and its default differs from the bare number's, the unit is refused, never given wrong days. A plain number Straatbeeld does not recognise gets the default too, as on Drimmelen's page; Kliko cannot see that without a second request per plain address (comparing with a neighbouring number would not tell a real calendar of its own from the default), so it is not checked.

Until the decision of 15 December 2026 (from 14 December 2026), units were "not found". The live test asks Straatbeeld, through its own oracle, for every unit it draws with the letter (or addition) and as the bare number. Where they agree, Kliko must show exactly those days (`unitSameAsBare`). Where they differ, Kliko must show nothing and say `unitUnclear` (`unitWithheld`). Kliko showing days for such a unit (`unitDiffers`), or withholding a unit whose two answers agree, fails the test.

## The rule

The same rule as Rd4, ROVA, Circulus and Irado, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at the expected collector, never at another, and no lookup fails;
- addresses with a bin at the door have pickups after January next year;
- every resolved address has a bin at the door and days from today on (`noSchedule` and `runOut` must be 0: Straatbeeld lists no past days, so a home with none from today is "not published", never "no pickups");
- **no** sampled home has pickups this year but none next year;
- every sampled home shows exactly the days and streams Straatbeeld lists for it from today, as read by the live test's own oracle. The oracle builds a request from the address PDOK gave, not from Kliko's id, and has its own JSON reading and stream table, sharing no code with the SDK. No second public source exists: the calendar page and the app call the same API, and offer no file to download;
- no address Straatbeeld has a calendar for is "not found" in Kliko (`oracleFindsKlikoMisses` must be 0);
- every unit with a letter or addition shows exactly its bare number's days where Straatbeeld gives both the same, and nothing (`unitUnclear`) where it does not (`unitDiffers` must be 0). The oracle asks as Drimmelen's page posts (one letter, upper case; a unit with an addition only as its bare number), not with the SDK's rule. At least one sampled unit shows its bare number's days (`unitSameAsBare` above 0), and Kliko withholds at most one in ten sampled units, at least one (`unitWithheld`: at most 3 of 30, 1 of 6; more fails with "look at it"). At the 1 in 30 seen on 24 December, that bound fails a passing municipality in about 1.7% of runs of 30 units and 1.5% of the nightly 6 (`test/units.ts`);
- every stream Straatbeeld dates is mapped, or knowingly left as "check with your collector".

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bunx vitest run test/live.test.ts`, 15 December 2026 (after the owner's decision on units), from a home connection: 8 of 8 tests passed. The pace was one address every three seconds, at most three Straatbeeld requests per address, about one a second. The first run, on 14 December with units "not found", also passed 8 of 8 (27 drawn, 22 of 22 same days; 19 of 19 units "not found", each with its bare number's answer).

### Random addresses (Drimmelen, sampled as if served)

30 draws asked, 29 addresses drawn (PDOK returned no postcode for 1 draw; it is skipped, not counted).

| Tried | With a letter or addition | Resolved, this year only | Next year | No bin at the door | Elsewhere | Not found (Straatbeeld has no calendar either) | Units: same as bare | Units: differ | Straatbeeld finds, Kliko misses | Failed | Unknown streams | Same days as Straatbeeld |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 29 | 6 | 26 | 0 | 0 | 0 | 3 | 5 | 0 | 0 | 0 | none | 26 of 26 |

Every address that resolved did so at Drimmelen and showed exactly Straatbeeld's days and streams, units included. The 3 not found are addresses whose postcode gets Straatbeeld's 422 "no data" answer, as the oracle confirmed for each (2 of 12 in the 14 December probe). Every home's last listed day fell between 2026-12-24 and 2026-12-31, and none had a 2027 day: this is why Drimmelen stays left out. A later probe (15 December 2026, evening, 4 draws, 3 homes) found the same: 3 of 3 this year only, last days 2026-12-29 to 2026-12-31, and the watch read "not yet".

### Units with a letter or addition

30 draws among addresses with a letter or addition, 19 drawn. 17 resolved with their postcode's calendar and showed exactly Straatbeeld's days for the unit (17 of 17), and for all 17 Straatbeeld gave the unit exactly its bare number's answer (`unitSameAsBare` 17, `unitDiffers` 0). The other 2 were "not found" in Kliko and Straatbeeld had no calendar for them either (its 422). Last listed days fell between 2026-12-19 and 2026-12-31.

### Neighbours

4 random addresses each in Geertruidenberg (0779), Oosterhout (0826), Breda (0758) and Moerdijk (1709), asked of Drimmelen's host by the oracle: 16 of 16 got the 422 "no data" answer.

### Made-up addresses and the host

The number 99999 and the addition `ZZ9` in a sampled Drimmelen postcode are "not found": the register lists neither, although Straatbeeld would answer for any number. Drimmelen's host names "Drimmelen" as its organisation's municipality.

### Breaking the rules once

Each rule was broken once and its test failed, then the change was undone:

| Broken | Failed |
| --- | --- |
| A unit the register does not list matched without its letter and addition | 3 tests in `client.test.ts` (15 December) |
| Units refused again (the rule before the owner's decision) | 1 test in `client.test.ts`, 1 in `http.test.ts` (15 December) |
| A unit given its bare number's id | 1 test in `client.test.ts` (15 December) |
| A unit asked as its bare number only (the rule before the unit fix) | 4 tests in `client.test.ts`, 4 in `http.test.ts`, and the MCP server test (24 December) |
| Kept answers keyed without `house_letter` | 2 tests in `client.test.ts`, 1 in `http.test.ts` (24 December) |
| A unit whose two calendars differ given the unit's days | 4 tests in `client.test.ts` (24 December) |
| The units judgement without its bound, with the bound one higher, or without "some unit shows its days" (`test/units.ts`) | 3, 2 and 2 tests in `units.test.ts` (24 December) |
| The `unitUnclear` wording dropped (the generic "cannot read" message) | 2 tests in `apps/mcp/test/handlers.test.ts` (24 December) |
| The watch counting homes with nothing to judge as "not yet" | 2 tests in `watches.test.ts` (15 December) |
| A calendar with no day from today read as no pickups | `http.test.ts`: no day from today is not published (15 December) |
| Every sampled home "not found" (the watch judging nothing) | the live test (3 samples): the pending watch and the units test both fail, "some sampled home has a calendar to judge" (15 December) |
| Any 422 read as "not found" | `http.test.ts`: only the exact message is not found |
| The register check skipped | `client.test.ts`: nothing asked of Straatbeeld for an address the register lacks |
| `pbd` mapped as paper | 3 tests in `client.test.ts`, 1 in `registry.test.ts`, and the live test (3 samples): `differentDays` "1 missing, 1 extra" |
| Dates not checked against their year and month | 4 tests in `http.test.ts` |

## Waste types

`rest` (Restafval), `gft` (GFT), `pbd` ("Plastic afval": plastic, blik en drinkpakken, PMD on drimmelen.nl) and `papier` (Papier) are the only names Straatbeeld listed for any sampled home. They are mapped to `GREY`, `GREEN`, `PACKAGES` and `PAPER`. The 2027 calendar, first seen on 24 December 2026, adds `kerstboom` on one day in January. It is unmapped and shown as "check with your collector", because Drimmelen's waste pages read that day (`/afval` and `/afval/afvalkalender`) do not say whether trees are collected at the door. The live test accepts it by name and fails on any other new stream.

## Put-out rules

Drimmelen's text, quoted for every stream: "Zorg ervoor dat uw afval voor 7.00 uur aan de straat staat met de handvatten naar de straat gekeerd." It names a deadline only, so `EveningBefore` with no `earliest`.

## Workers

Not checked yet from Cloudflare: until this admission the Worker never asked Straatbeeld. The SDK runs inside workerd against the local fixture (`bun run test:workerd`). Whether Straatbeeld answers Cloudflare's network is checked by the PR preview's smoke test once Drimmelen is served.
