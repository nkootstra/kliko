# Verification

How the Kliko Groep collectors were checked against the live portals. Counts only: no address, upstream response, cookie or token was recorded.

## Access: the owner's decision

| | |
| --- | --- |
| Terms | The residents' portal's own terms ("Algemene voorwaarden & privacybeleid", served in the portal's bundle `bundle.564c255d92cd.js`, the same at both portals; read 20 December 2026 at `cp-maassluis.klikocontainermanager.com`): "Het is niet toegestaan om [...] de werking of beveiliging van het Bewonersportaal te verstoren of te omzeilen, of geautomatiseerd gegevens uit het Bewonersportaal op te halen." |
| Classification | **Restricted by the provider**: the terms forbid automated retrieval from the portal. |
| Decision | **The owner's decision (20 December 2026): proceed despite the terms**, on the precedent of the Home Assistant afvalwijzer integration (`xirixiz/homeassistant-afvalwijzer`, MIT, `collector/klikogroep.py`), which reads the same calendar route without a login. Recorded the way Omrin's, DeAfvalApp's and Area's decisions are. Kliko Groep has not given permission. |
| How Kliko proceeds | Only the address it was asked about, one request per uncached question (the lookup's answer is kept 30 seconds for the calendar that follows), then Kliko's encrypted cache; an honest user agent (`kliko-klikogroep/0.1.0 (+https://github.com/nkootstra/kliko)`); no browser imitation; Kliko Groep and the municipality credited on every answer. **The collectors come out if Kliko Groep objects** (`KLIKO_DISABLED_PROVIDERS=klikogroep` pauses them at once). |
| What the decision does not cover | Bypassing authentication or access controls. None is bypassed: Kliko's reading, confirmed by the team lead on 20 December 2026 (a public GET that needs no credential, token, cookie or session; the owner's Home Assistant precedent covers exactly this route; the portal's "inloggen" is address entry with no secret, and the route asks for no more than that). The route needs no login, key, token or signed request, and none is taken from the portal, its bundle or an app. But the portal's own pages sit behind an address "login" (see below), and the route is not one the portal's bundle calls. |

**The route, and what is known about it.** `GET /MyKliko/wasteCalendarJSON/{clientId}/{postcode}/{number}` answers without a session. It is not in the portal's bundle; its only source is the Home Assistant integration. It is keyed like the calendar subscription link the bundle builds from a logged-in resident's details (`download.php?see=1&r=MyKliko/wasteCalendarICS/{clientId}/{zipCode}/{streetNumber}/{lang}`), but that link, asked without a session, answered 412 for a home the JSON route knew (tried once, at Oude IJsselstreek, with `nl` and `NL`), so it is not evidence that the portal means its calendar to be read without a session. The portal's pages sit behind an address "login" (`MyKliko/loginWithAddress`: Oude IJsselstreek's page says one enters "door in te loggen met uw postcode, huisnummer en huisnummertoevoeging"), which is the address itself, with no secret; those pages then call `MyKliko/getMyWasteCalendar` with a session token. Kliko uses neither. The client ids (454, 505) are the ones the Home Assistant integration lists (`const/const.py`), and each answered only on its own portal.

## Feasibility (20 December 2026)

Minimal, paced requests (one in flight, 1 to 2 seconds apart), Kliko's own user agent, addresses drawn from PDOK and held in memory only:

- calendar route: 2 homes per portal, then a made-up house number, `0000ZZ`, and the other portal's client id: 200 calendars, and the 412 above for each of the rest;
- the Maassluis portal's page and bundle (2 requests), for the terms and the routes it calls;
- a survey of 5 more homes per portal for stream codes and empty calendars, and the calendar subscription link asked for one Oude IJsselstreek home the JSON route knew, with `nl` and `NL` (412 both times; Maassluis's was not tried, its only home with a 200 in that survey had an empty calendar);
- a units probe: 5 lettered and 5 added units per portal, each asked as `12A` or `12-1` and as `12` (counts of outcome classes only).

No 401, 403, 429 or block page was seen.

## Addresses: the national register, and units

The route takes one house-number segment. How it reads a letter or addition written into it is undocumented and not consistent (units probe, 20 December 2026):

| Portal | Units | Same days as the bare number | Unit known, bare number unknown | Unit unknown, bare number known | Both known, other days | Both unknown |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Oude IJsselstreek | 5 lettered (`12A`) | 4 | 1 | 0 | 0 | 0 |
| Oude IJsselstreek | 5 added (`12-1`) | 0 | 0 | 0 | 0 | 5 |
| Maassluis | 5 lettered | 2 | 1 | 0 | 0 | 2 |
| Maassluis | 5 added | 0 | 0 | 3 | 1 | 1 |

**How many residents this reaches.** PDOK lists 2,765 of Oude IJsselstreek's 19,577 addresses (14.1%) and 2,037 of Maassluis's 18,552 (11.0%) with a letter or addition (20 December 2026, all address kinds, not homes only); each would be told to check with their collector.

An earlier single lettered home got its bare number's days, which first suggested the letter is ignored; the probe shows it is not. So the SDK checks every address against the national register (PDOK, by postcode only), accepts only the exact unit, and never asks for, or answers, a unit with a letter or addition: such a unit is "not found" (or `NotListed` where a served municipality is `unlisted`), never its bare number's days.

## How it was checked

The live test (`test/live.test.ts`, `KLIKO_LIVE=1`) samples random plain addresses per municipality from PDOK, asks the full stack (PDOK locator, the collectors with their municipality promoted to served), and compares every home with Kliko Groep's own answer, read by its own oracle: a request built from PDOK's address (not Kliko's id), its own reading of the JSON, its own stream table and its own reading of how far a calendar runs, sharing no code with the SDK. The oracle is built the way Straatbeeld's is: its own raw fetch and its own parser, no code shared with the SDK, the answer held in memory only. It reads the same route as the SDK, so it proves Kliko shows what Kliko Groep answers, not that the answer is right. The team lead suggested the portal's session-less calendar subscription link (`wasteCalendarICS`) as the oracle; it cannot be one, because it answered 412 for a home the JSON route knew, and the portal's own calendar sits behind its address login, which Kliko does not use. A units stratum checks that every sampled unit with a letter or addition is NotListed with the unit reason, the portal asked nothing; a neighbours check that 4 homes in each of two neighbouring municipalities are unknown to the portal.

### Random addresses before the decision (20 December 2026)

Three runs of 30 plain addresses per municipality (`KLIKO_LIVE_SAMPLES=30`); from run c on, every address Kliko Groep did not know was asked again 30 seconds later:

| Municipality | Run | Next year's days | Same days as Kliko Groep | Unknown to the portal (412) | Known, no day | Units refused | Failed |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Oude IJsselstreek | a | 26 | 26 of 26 | 3 | 1 | 30 of 30 | 0 |
| Oude IJsselstreek | b | 26 | 26 of 26 | 4 | 0 | (not run) | 0 |
| Oude IJsselstreek | c | 24 | 24 of 24 | 4 (all still unknown 30 s later) | 2 | (not run) | 0 |
| Maassluis | a | 18 | (oracle lacked `OPK`) | 4 | 8 | 30 of 30 | 0 |
| Maassluis | b | 20 | 20 of 20 | 0 | 10 | (not run) | 0 |
| Maassluis | c | 18 | 18 of 18 | 3 (all still unknown 30 s later) | 9 | (not run) | 0 |

Run a's Maassluis comparison is void: the oracle's own table lacked `OPK`, so each home's paper days differed by name only (13 or 15 missing and as many extra); fixed before run b. Last days: 21 to 31 December 2027 in Oude IJsselstreek, 27 to 30 December 2027 in Maassluis. No stream code beyond the tables. Neighbours: 16 of 16 homes in Doetinchem, Aalten, Vlaardingen and Westland unknown.

### The owner's decision of 20 December 2026: unlisted, and no day as "check with your collector"

The first runs left both out: Oude IJsselstreek's calendar did not know 11 of 90 sampled real plain addresses, which Kliko would have answered "not found", and Maassluis's dates the minicontainers of homes at street level only (56 of 90 with days, 27 known with no day, 7 unknown; residual waste and flats use underground containers, maassluis.nl/aanbiedplaatsen). The owner decided on 20 December 2026 ("Yeah sure add the these", through the team lead) to serve both:

- **`unlisted`**, as Rotterdam and Terneuzen: a real address Kliko Groep does not know (an exact match in PDOK's register in that municipality, `Collector.confirmUnlisted`) is `NotListed` with a reason pointing residents to the municipality's own calendar, never "not found"; every listed address carries the calendar's note as `partial_calendar`.
- **Units**: every real unit with a letter or addition is `NotListed` too, with its own reason (`Unlisted.unitReason`, new in `@kliko/core`): Kliko asks the portal by house number alone and cannot tell from its answer which unit it is. The answer never says the calendar leaves units out (it may list them: 5 of 5 sampled lettered units in Oude IJsselstreek were known to the portal), and its first sentence says Kliko does not answer for the unit (`NotListed.unit`), not that the calendar does not list it (the team lead's wording).
- **A known address with no day** is one collection Kliko cannot date (`no_days_published`, under the portal's own words), "check with your collector" with Kliko's issues link, as for Goes (#288); never "no pickups", no longer "unavailable".

The same upstream answer now gives another result (an empty calendar, an unknown address, a unit), so `cacheRevision` is 2.

### Admission (20 December 2026)

A fresh run of 30 random homes per municipality, its seed drawn from `/dev/urandom`, judged alone, under the rules for an unlisted municipality: every home with days must equal the oracle, every address Kliko Groep does not know must be `NotListed` with its 412 confirmed by the oracle again 30 seconds later and the exact address in PDOK, every unit `NotListed` with the unit reason, and no lookup may fail.

The first fresh run (seed 828478555) failed and was not judged: Maassluis's portal dated a stream the table lacked (`Rest`, the grey minicontainer for residual waste where a home still has one, maassluis.nl/afval-huishoudelijk-afval; a probe found it at 1 of 35 known homes, dated every 7 to 15 days through December 2027, a regular emptying rather than a removal day; now `GREY`, with Maassluis's put-out rule), and every unit came back `NotListed` with the municipality's reason, because the `Calendar` rebuilds `NotListed` from the registry (now `Unlisted.unitReason`, read by `notListedFor`). Its counts otherwise: Oude IJsselstreek 26 next year (26 same days), 2 confirmed unknown, 2 no day; Maassluis 20 (20 same), 3 unknown, 7 no day.

The admission run (seed 3460566634), after both fixes:

| Municipality | Plain homes | Next year's days | Same days as Kliko Groep | Unknown, NotListed (412 held 30 s later) | Known, no day (`no_days_published`, the oracle agreeing) | Not found | Failed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Oude IJsselstreek | 30 | 29 | 29 of 29 | 0 | 1 | 0 | 0 |
| Maassluis | 30 | 22 | 22 of 22 | 2 | 6 | 0 | 0 |

| Municipality | Units sampled | NotListed with the unit reason | Units in PDOK (all address kinds) |
| --- | ---: | ---: | ---: |
| Oude IJsselstreek | 30 | 30 | 2,765 of 19,577 (14.1%) |
| Maassluis | 30 | 30 | 2,037 of 18,552 (11.0%) |

No stream code beyond the tables, none answered elsewhere, no 412 flipped. Last days 21 to 31 December 2027 (Oude IJsselstreek), 27 to 30 December 2027 (Maassluis). Neighbours: 16 of 16 homes in Doetinchem, Aalten, Vlaardingen and Westland unknown to the portals. Both moved to `served`, `unlisted`.

**Nightly cost.** Per municipality `KLIKO_LIVE_SAMPLES` plain homes (2 requests each, 3 for an unknown one), as many units (none asked), 4 homes in each of two neighbours (1 each) and one made-up number: about 20 requests per portal at the default of 4 samples, paced 2 seconds apart.

### Breaking the rules once

Each guard was broken once and its test failed: accepting any 412 as "not found" (`test/http.test.ts`, "only Kliko Groep's exact 412 answer is not found"), answering a unit from its bare number (`test/client.test.ts`, units), reading an empty calendar as no pickups (`test/http.test.ts`, "no day at all is one collection Kliko cannot date"), and a unit given the municipality's reason (`packages/core/test/notListed.test.ts`, "with a unit reason").

## Waste types

From the municipalities' own pages (20 December 2026): Oude IJsselstreek's standard set of containers at the door (oude-ijsselstreek.nl/huishoudelijke-afvalinzameling): `rest` grey lid, `gft+e` green lid, `pbd` orange lid, `papier` blue lid. Maassluis's minicontainers (maassluis.nl/afval-app): `GFT` gft+e, `PMD` pmd, `OPK` oud papier en karton (blue lid, maassluis.nl/afval-oud-papier-en-karton), `Rest` the grey minicontainer for residual waste where a home still has one (maassluis.nl/afval-huishoudelijk-afval: "minicontainers voor gft+e, pmd rest- en gft-afval"; first seen in the admission's first run, then at 1 of 35 known homes in a probe, every 7 to 15 days).

## Put-out rules

Maassluis (maassluis.nl/afval-huishoudelijk-afval, 20 December 2026): "U mag de minicontainer op de avond voor de ophaaldag vanaf 20.00 uur buiten zetten. Op de dag dat de minicontainer wordt geleegd dient u deze voor 7.00 uur 's ochtends buiten te zetten." `EveningBefore`, earliest 20:00, for every minicontainer, `Rest` included. Oude IJsselstreek: none published.

## Workers

`bun run test:workerd` runs both collectors inside workerd against the in-memory portals (`Testing.respond`), with no network.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Maassluis | 0556 | 2312238 | 40 | 40 | 21 | 0 | 13 | 6 | 0 | 21 | Passed |
| Oude IJsselstreek | 1509 | 2312239 | 15 | 15 | 14 | 0 | 0 | 1 | 0 | 14 | Passed |

No schedule includes homes the portal lists without any day (`noDays`).
