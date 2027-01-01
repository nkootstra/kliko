# Verification

How the organisations in `src/Registry.ts` were checked, as counts only. No address, address id, BurgerPortaal `addressId`, token, uid, API key or response is recorded here or anywhere else. Every number below comes from surveys that printed counts and shapes only, on 15 December 2026.

**No municipality is served yet.** Each one is admitted in its own change, after the live test proves it against an independent oracle (see "Admission" below).

## Permission and terms: PERMITTED_WITH_CONDITIONS (the owner's decision)

| Question | Finding |
| --- | --- |
| Who runs it? | 21south B.V. (Barendrecht), on its 21QUBZ platform. The citizen side is a web portal (`21burgerportaal.mendixcloud.com/p/<organisation>/landing/`, linked as "de afvalkalender online" by utrecht.nl and rmn.nl) and white-label apps (`nl.qubz21.burgerportaal.<organisation>.prod`). |
| Is the calendar public? | Yes. The portal and the apps show it for a postcode and house number, without an account. |
| What does the API ask for? | A Firebase ID token from an anonymous account in 21south's Firebase project (`burgerportaal-production`). The account is made with a Firebase Web API key; 21south's apps carry it. The public web portal does not use the API from the browser (its pages talk only to their own server), so no public page sends the key. |
| Where Kliko's key comes from | The key is published in a public open-source project's source (Home Assistant's `hacs_waste_collection_schedule`, `burgerportaal_nl.py`). Kliko did not take it from an app. It is never in this repository. |
| API terms of use? | **None published.** 21south's privacy policy has no clause on the API or reuse. `21burgerportaal.mendixcloud.com/robots.txt`: `User-agent: *` / `Disallow:` (everything allowed). |
| Rate limit? | None published or observed (a few dozen requests in December 2026). |
| Classification | Not permitted on the evidence alone (a key the apps carry, no terms either way), taken to the owner. |
| Decision | **The owner's decision (15 December 2026): proceed as PERMITTED_WITH_CONDITIONS, with the app key. If 21south objects, the collectors are removed** (`KLIKO_DISABLED_PROVIDERS=burgerportaal` pauses them at once). |

The owner's conditions, and where the code keeps each:

- **The key never goes in the repository.** It is read through `Config` as a `Redacted` value (`BURGERPORTAAL_API_KEY`: a Worker secret bound by Alchemy, `.env` for local and live runs, a GitHub secret for CI), sent only to Google's sign-in hosts in the `X-Goog-Api-Key` header (never in a URL), and never logged. With no key set the collectors are withdrawn: their municipalities are answered as not covered, never as an error, and nothing is asked (`collectors` in `src/Client.ts`; tested in `test/client.test.ts` and the workerd check).
- **No browser impersonation.** Every request carries Kliko's own user agent (`kliko-burgerportaal/0.1.0 (+https://github.com/nkootstra/kliko)`). If Google or 21south blocks or rate-limits Kliko, Kliko stops and the owner is told; it never works around it.
- **The late-October "403" was a user-agent block, not a block on non-browser clients.** In late October 2026 BurgerPortaal refused requests carrying python-requests' default user agent. xirixiz/homeassistant-afvalwijzer fixed it on 2026-10-28 (commit `b23b75d`, #729, "Fix Burgerportaal requests blocked by default User-Agent") by sending its own honest user agent, `Afvalwijzer (+https://github.com/xirixiz/homeassistant-afvalwijzer)`, with no browser impersonation. Kliko works the same way: its own user agent above, never a browser's.
- **Minimal anonymous sign-ups.** One account per isolate, made on the first lookup that needs one. Its ID token (an hour) is kept in memory, one lookup at a time reading or renewing it (lookups waiting for a renewal look every 10 ms on their own timer, never woken by another Worker request: `bun run test:workerd` shows three of five such lookups hanging with a lock; a turn still held after 21 s, its lookup's request gone, passes to the next, and the late lookup's result is dropped but for a refusal's cooldown), and renewed with the refresh token five minutes before it expires; a new account only when Google refuses the refresh token. After a failed sign-in (a refusal, a 429, a timeout, or a lookup interrupted while signing in) every lookup fails at once for a minute, or for a 429's `Retry-After` when longer, instead of asking again. A sign-up is never retried after a timeout or a broken connection, since the account may have been made, and a 429 from Google is never retried. A token BurgerPortaal refuses after renewal starts the same cooldown, so a lasting refusal costs no refresh per lookup. Four concurrent cold lookups make one sign-up (tested). Never a sign-up per lookup (`src/operations/token.ts`; `test/http.test.ts` counts them). Live tests are paced.
- **Never logged:** the token, the anonymous account's uid, BurgerPortaal's `addressId`. The uid is not even read.
- **Exact addresses.** Postcode, number, letter and addition, or "not found". Never the last row of the list, the way the Home Assistant source does.
- **An empty calendar is never "no pickups" until proven.** An address with no pickup at all is unavailable until the registry's `emptyCalendar` says `NoKerbside` for that organisation, which the live test must prove first.
- **The day is an Amsterdam day, checked.** A pickup's `collectionDate` must be midnight UTC of the day its `year`, `month` and `day` name; anything else fails the answer, so a time-zone shift is never every day off by one.
- **Oisterwijk moves to BAT on 4 January 2027**: a dated start (BAT `starts` on 4 January; until then Afvalstoffendienst is named with Oisterwijk's afvalkalender page, and no day from either is shown), added with BAT's admission. A handover from Afvalstoffendienst on Opzet would need Oisterwijk admitted there first, and its last days could not be (`packages/opzet/VERIFICATION.md`). Either way no BAT day before 4 January is shown.
- **Admission: 30 random homes per municipality against an independent oracle**, never the same API.

## Paused, then turned on (the owner's decisions, 16 and 17 December 2026)

On 16 December 2026 the owner raised a concern about access to BurgerPortaal's API and paused it in code (`Registry.paused`): no collector, nothing asked, the live test skipped (a local admission lifted that skip with `KLIKO_LIVE_ADMIT=1`), and the README listed its municipalities as "paused (not served)". On 17 December the owner resumed it: the pause, the admission override and its guards are gone from the code, and `collectors` serves exactly what passed admission:

- **RMN**: Baarn, Bunnik, IJsselstein, Nieuwegein, Soest and Zeist, and Houten from 1 January 2027 (see "RMN").
- **Gemeente Assen**: Assen (see "Gemeente Assen").
- **BAT**: Tilburg, and Oisterwijk from 4 January 2027 (see "BAT").
- Every other organisation serves nothing. Utrecht and Groningen stay left out, each with its reason, and Nijkerk too (see "Gemeente Nijkerk").

`client.test.ts` checks that `collectors` serves exactly these, and that every organisation answers an address with no pickup at all as "unavailable", never "no pickups". The live test now runs on every nightly check with `KLIKO_LIVE=1` and the `BURGERPORTAAL_API_KEY` secret.

## The organisations

The organisation ids are the ones 21south's apps and portal use, as published in the Home Assistant source, checked against the live API on 15 December 2026: five anonymous accounts in all (four survey runs, and one check of the current sign-in endpoint with the key in a header, which also renewed its token once), and at most seven requests to the data API per organisation (BAT: seven; Breda and RMN: five; the others three):

| Organisation (registry id) | Municipalities (CBS) | `0000ZZ 1` | One random home: municipality | Pickups listed (of which 2027) | Codes seen |
| --- | --- | --- | --- | --- | --- |
| BAR-Afvalbeheer (`bar-afvalbeheer`) | Barendrecht 0489, Albrandswaard 0613, Ridderkerk 0597 | `[]` | 0489 = PDOK's | 80 (77) | `MAAS` |
| Gemeente Assen (`gemeente-assen`) | Assen 0106 | `[]` | 0106 | 56 (51) | `PAPIER`, `PMD` |
| BAT (`bat`) | Tilburg 0855, Goirle 0785; Oisterwijk 0824 from 4 January 2027 | `[]` | 0855; 0824 | Tilburg: 56 (53); a Tilburg flat: 1 (1); Oisterwijk: 78 (78, January to December 2027 only) | `REST-GFTe`, `PAPIER-PMD`, `KERSTBO`; Oisterwijk `REST-O`, `GFT-O`, `PAPIER-O`, `PMD-O` |
| Gemeente Breda (`gemeente-breda`) | Breda 0758, Altena 1959, Moerdijk 1709 | `[]` | 0758 | 68 (65) | `GFT+E`, `OPK`, `PBD` |
| Gemeente Groningen (`gemeente-groningen`) | Groningen 0014 | `[]` | 0014 | a flat: 12 (12) | `KCA`, `KERSTBOMEN` |
| RMN (`rmn`) | Baarn 0308, Bunnik 0312, IJsselstein 0353, Nieuwegein 0356, Soest 0342, Zeist 0355 | `[]` | 0356 | a home: 69 (66); a flat: none (204) | `REST`, `GFT`, `PAPIER`, `Grof Groen` |
| Gemeente Utrecht (`gemeente-utrecht`) | Utrecht 0344 | `[]` | 0344 | 55 (52) | `GFT`, `KERST` |

- **What the answers look like.** The address lookup lists every unit under a number (1 to 22 rows in the sample), the letter or addition in one field: `""`, a letter (`A`), or a number (`1`, `12`). The calendars listed 475 pickups. The 272 whose time was printed were all at `T00:00:00.000Z`, and all 420 whose date was compared with their `year`, `month` and `day` agreed. Each calendar ran to December 2027 (Oisterwijk's from January 2027). The first listed day is today or later: in 6 more Utrecht homes the first day was today in 1 and later in 5, and in 26 homes compared with 21south's own portal the API listed none of the 7 earlier December days the portal still shows.
- **Flats.** A flat with shared containers had only seasonal entries (a Christmas-tree day, a chemical-waste drop-off) or none at all (204). Groningen's `KCA` is a drop-off point at a shopping centre at set times, not a pickup at the door.
- RMN's members are the six on rmn.nl's own "Over ons" page. BAT's area beyond Tilburg, Goirle and Oisterwijk is not yet checked. CBS codes are checked against PDOK in each admission.
- **Left out at other platforms.** Ridderkerk is listed as left out under HVC (Opzet), because BAR-Afvalbeheer collects there; Oisterwijk as left out under Afvalstoffendienst (Opzet) from 4 January 2027. Since 17 December 2026 BAR-Afvalbeheer answers for Ridderkerk here (see "BAR-Afvalbeheer"). Oisterwijk stays left out at Opzet, with that reason, and BAT answers for it from 4 January 2027 (see "BAT").


## How the data API writes a unit

The address lookup gives a unit's letter and addition in one field. Kliko compares it with the letter and addition asked for, joined, with case, spaces and hyphens ignored. Two different units can read the same that way: a letter with an addition, and an addition alone made of the same characters. In Albrandswaard's admission run, 4 units the portal shows were "not found" for that reason (see "BAR-Afvalbeheer").

**The evidence (17 December 2026).** An opt-in pass of the live test (`KLIKO_LIVE_SHAPES=1`; seed 941629687; one lookup every 3 seconds) took 5 random numbers per municipality from each of the three unit groups. For every unit PDOK lists under those numbers it counted the data API's rows written exactly one way: a letter and an addition parted by one space, anything else as it is. Shapes are notation, never values: `L` is any letter, `D` any digit, so the two forms are `L DD` and `LDD`. Counts only:
- 255 numbers and 11,833 units, at BAR-Afvalbeheer, Gemeente Assen, BAT, Gemeente Groningen, RMN (with Houten) and Gemeente Utrecht.
- 11,831 units were written that way in exactly one row: 5,249 with a letter and an addition, 5,772 with an addition alone, 630 with a letter alone, 180 bare numbers.
- No unit matched only once spaces and hyphens were removed.
- The other 2, both at RMN: 1 unit with an addition that the data API does not list, and 1 bare number listed in two rows. Neither is another way of writing a unit; both stay "not found".
- Breda's organisation was not in this pass.
- The first attempt asked about 30 numbers in 35 seconds and the data API answered 429 (too many requests). It was stopped and rerun at one lookup every 3 seconds, with no 429. Since then the whole live test pauses 3 seconds after every address, neighbour and diagnostic lookup (`PACE` in `test/live.test.ts`). Since 24 December the live test also stops asking 21south at its first HTTP 429: the refused home is not asked again, and every later home, neighbour and own-answer lookup fails unasked (`test/refusal.ts`). Since 25 December a 403 stops it the same way, as PDOK's draws already stop at both, and a home after the refusal no longer waits a pace for a second try that would ask nothing.

**The rule (team-lead's decision, 17 December 2026: stricter matching inside the owner's exact-unit condition).** One row that matches the unit is the unit, as before. Of several, only the one written exactly as above (case and surrounding spaces aside) is the unit; none or several of those is "not found", never the first, the last or the bare number. `test/client.test.ts` gives a letter with an addition and an addition alone that read the same each its own row and calendar, and keeps two rows written the same way "not found"; breaking the preference, or taking the first of several, fails them.

## Admission

Per organisation, in its own change, with the shared PDOK sampler and paced requests: 30 random homes per municipality; every one resolves at this organisation with its own municipality's CBS code and nowhere else; next year's calendar is present; no home has this year only; every sampled home's days equal those of an independent oracle that shares no code or transport with the SDK; every dated code is mapped or knowingly left as "check with your collector"; and, before `emptyCalendar` becomes `NoKerbside`, each sampled home without pickups is shown to have none in the oracle either, while its neighbours' calendars are published. The oracle is to be agreed with the owner (candidates: the public portal's own pages, and breda.nl's own form for Breda).

## Homes with no days: the live test's bound

Every accepted share of homes with no days at all is bounded in the live test (`test/emptyShare.ts`), on every run, the nightly check included. The bound covers homes with no days in Kliko or on the portal (`emptyOnBoth`), and homes with none against a printed calendar (`emptyUnreadable`). The owner accepted these shares in the admissions recorded below: RMN, Assen, BAT (Goirle), Breda, BAR-Afvalbeheer (Albrandswaard included), Leiden (its tree-only shares), and Nijkerk's placeholder.

- **The table.** The share is kept per collector, municipality and stratum, from the run the owner accepted, as each admission recorded it. A municipality whose run had none is listed with 0. A stratum a run skipped allows none, unless the owner accepted it unproven: IJsselstein's units with an addition (skipped, 6 addresses with a postcode) are listed as accepted unproven, reported in their counts line and never asserted or summed. Albrandswaard's are from the run the owner accepted (seed 941629687), not the earlier rerun.
- **Per collector and stratum, over the night: asserted on every run.** The empty homes are summed over the collector's municipalities. The sum is tested against the sum of their binomials, each at the recorded share plus a margin of 3 homes in 30 (never above 1). It fails when the sum is above the fewest homes whose chance of being exceeded is at most α. Each row counts with the homes it tried.
- **Per cell (one municipality and stratum): asserted on every run, at every size (the owner's decision, 18 December 2026).** The same binomial bound for the cell alone, also in the counts line (`noScheduleAllowed`). At the nightly sample it has teeth only for the random homes of the nine municipalities whose admission recorded at most 3 of 30 empty: Baarn (0308) and Zeist (0355), 5 of 6 allowed; Houten (0321), Tilburg (0855), Oisterwijk (0824), Goirle (0785), Moerdijk (1709) and Barendrecht (0489), 4 of 6; Altena (1959), 5 of 6. One of them with every random home empty fails the night (tested offline). Every other random cell allows all 6, and every unit cell both its units, at the nightly sample (a unit stratum samples a third of `KLIKO_LIVE_SAMPLES`: 2 nightly, 10 in an admission run). Asserting the cells costs a healthy night at most 7.4 in 10,000 of going red, cells and sums together, at every share plus its margin (1 in a million at the shares as recorded): within the 1 in 100, which α already spreads over every cell.
- **α.** The night's 1 in 100 is spread over every check the table makes: 72 cells and 25 collector-stratum sums, so 0.01 / 97. Adding Leiden's cells lowered α from 0.01 / 89. No nightly bound changed, nor any at 30 random homes. At an admission run's 10 units, three bounds went from 9 to 10: Soest's (0342) and Altena's (1959) units with a letter, and Nijkerk's (0267) units with an addition. An offline test (`test/emptyShare.test.ts`) takes every municipality and stratum the nightly samples, from the registry (served and starting municipalities), not from the table. It fails if one is neither recorded nor accepted unproven. It then computes a healthy night's chance of going red at the nightly sample (6 random homes, 2 units), with every share as recorded, over the checks a night asserts (every cell and every sum), and asserts it is under 1 in 100; it is about 1 in a million, and at most 7.4 in 10,000 with every share at its recorded value plus the margin. The per-30 bound of this change's first version, never merged, went red on 86% of healthy nights by the same computation.
- **What the nightly check can detect, at 6 random homes and 2 units.** Every random home empty fails the summed check for RMN, BAT, Breda and BAR-Afvalbeheer (tested offline). Short of that, a rise in empty homes is seen only when it is large: the uniform share at which RMN's random homes fail 9 nights in 10 is 59%; BAT's is 62%, Breda's and BAR-Afvalbeheer's 77%.
- **What it cannot detect.** One municipality whose every home has no days, outside the nine above: its 6 random homes stay within its own cell and its collector's sum even when every other municipality has none (RMN's sum allows 20 of 42, BAT's 8 of 18, Breda's and BAR-Afvalbeheer's 11 of 18; tested offline). A doubled share, at any collector. Assen serves one municipality, so it passes even with every home empty (6 of 6 random homes, 2 of 2 units allowed; tested offline). Leiden, also one municipality, passes with every home empty even at an admission run's sample. IJsselstein's units with an addition are never judged, accepted unproven. At the nightly sample units have no teeth per municipality, and their sums allow every unit at Breda and BAR-Afvalbeheer and nearly every one at RMN and BAT. An admission run's 10 units per stratum are judged per municipality, at the bounds in the table.
- **Anything not in the table allows none, at any sample size.** That covers another collector, another municipality or another stratum, unless the owner accepted it unproven.
- **Unchanged.** A home with no days in Kliko but days on the portal (`emptyInKlikoOnly`) fails everywhere, as before.
- **The nightly summary.** Its "No schedule" column shows these homes per municipality and stratum, the ones Kliko answers "unavailable". Homes with Christmas-tree days only are not included.

The rows of the three nightly runs before this change (17 and 18 December 2026) did not report empty homes. Homes without next year's days there include those with Christmas-tree days only, so those rows cannot show whether the bound would have held. The first nightly run with the column will show it.

## RMN (`rmn`)

**Status: served since 17 December 2026**, proven on 16–17 December 2026 except two unit strata (IJsselstein's units with an addition, Houten's units with a letter), which the owner accepted unproven (see "Turning it on" below): the six members now, and Houten from 1 January 2027.

### Municipalities

- The six members on rmn.nl's own "Over ons" page: Baarn (0308), Bunnik (0312), IJsselstein (0353), Nieuwegein (0356), Soest (0342) and Zeist (0355).
- **Houten (0321) from 1 January 2027.** rmn.nl/houten: "Vanaf 1 januari 2027 verzorgt RMN de afvalinzameling in gemeente Houten. Tot en met 31 december 2026 blijft de huidige afvalinzamelaar het afval ophalen". The same page names that collector as PreZero. Kliko does not cover Houten today: it is in no registry, and Opzet's `prezero` deployment does not list it. So it is a plain dated start (`starts`, first day 2027-01-01). Before that day RMN's days are never shown, and PreZero is named, with Houten's own calendar page (`houten.nl/afval/afvalkalender`, which points to MijnAfvalwijzer) as where to look. It was admitted on the condition that BurgerPortaal already lists Houten addresses with 2027 days. It does: 27 of 30 random Houten homes have them, the other 3 the yearly tree day only (see below).

### Codes

RMN's page on collection at the door (rmn.nl/over-afval/huis-aan-huis-inzameling) lists four kinds of bin: "Papier en karton", "PMD", "GFT" and "Restafval".

| Code | Mapped to | Source |
| --- | --- | --- |
| `REST` | residual waste (`GREY`) | "Restafval" on the page above |
| `GFT` | GFT (`GREEN`) | "GFT" on the page above |
| `PAPIER` | paper (`PAPER`) | "Papier en karton" on the page above |
| `PMD` | packaging (`PACKAGES`) | "PMD" on the page above; rmn.nl/baarn-pmd: "PMD staat voor plastic, metaal en drankkartons" |
| `Grof Groen` | not mapped: "check with your collector", shown under RMN's own label "Kerstboom" (`{ unverified: "Kerstboom" }`) | The label is RMN's own: its BurgerPortaal calendar names this code's one day a year "Kerstboom" (the live test compares them as the same day). No rmn.nl page describes the code or a Christmas-tree collection, and RMN's pruning-wood rounds are by appointment only. |

RMN's portal names the streams "Restafval", "GFT", "Papier & Karton", "PMD" and "Kerstboom" (a four-home probe on 15 December 2026, which printed stream names and counts only).

### Put-out time and empty calendars

- **No put-out rule.** RMN states no time for its bins. "Vóór 07:30" on rmn.nl applies only to pruning wood and bulky waste, both collected by appointment.
- **Empty calendars stay `Unproven`.** RMN's Houten FAQ says every low-rise home's calendar shows paper days, even without a paper bin, so a home with no days at all is most likely a flat with shared containers. The 15 December survey's flat had none (204). It stays "unavailable", never "no pickups": the admission did not prove the rule above (see below).

### Live admission

Run on 16–17 December 2026 under `locks/burgerportaal`, locally with `KLIKO_LIVE=1 KLIKO_LIVE_ADMIT=1` (production was paused then), with `KLIKO_LIVE_SAMPLES=30`, the shared oracle as of #120 (`test/oracle.ts`, which reads RMN's portal at `p/rmn` without the SDK; it takes a unit refused in RMN's form from the bare number's unit list), #123's sampler and, for the last run, #136's (only addresses with a postcode; a stratum with fewer than its sample is skipped). Counts only. It replaces the 15–16 December admission, which ran under this change's own earlier oracle.

Five runs:

1. **16 December, 30 random homes per municipality.** All seven samples were drawn and compared. IJsselstein failed 1 home (below). The run was then cut off by a timeout on the command, before any unit stratum or neighbour.
2. **17 December, the 21 unit strata (10 units each), the 4 neighbours, and IJsselstein's 30 random homes again.** 21 passed and 5 failed: 3 strata ran short of draws (`SampleShort`, PDOK rows without a postcode, fixed by #136) and 2 Houten strata each had 1 home differ (the `RESTHB` stream, below).
3. **17 December, the 5 strata that failed.** Baarn's two passed; IJsselstein's additions were skipped (6 addresses with a postcode); Houten's additions passed; Houten's letters had the same 1 home differ by `RESTHB`'s name alone.
4. **17 December, Houten's units with a letter again**, with `RESTHB` compared under the portal's name. It failed: 1 of 10 units, which Kliko found, the portal did not know (`no unit list`: RMN's form refused the unit, and its bare number listed no units). The other 9 showed the portal's days (7 next year, 2 the tree day only; all 9 through the bare number's unit list). The `RESTHB` home was not drawn this time.
5. **17 December, Houten's units with a letter once more, at a fresh draw**, with the bare-number comparison in the oracle (`bareNumberDays`, `test/bare.ts`). It passed: 10 of 10 units showed the portal's days (6 next year, 4 the tree day only; all 10 through the bare number's unit list), including a `RESTHB` home, now compared equal under "Restafval HoogBouw" (52 of 52 days). No unit had `no unit list`, so the bare-number comparison was not exercised.

A home counted under "same days" was compared day by day and stream by stream, from today on (for Houten, from 1 January 2027). A home with no days on either side is counted apart.

**Random homes** (run 1; IJsselstein's second sample from run 2 in its own row):

| Municipality | Homes | With a letter or addition | Next year's days | Only the yearly tree day | Same days as the portal | No days on either side | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baarn (0308) | 30 | 5 | 27 | 0 | 27 | 3 | 0 |
| Bunnik (0312) | 30 | 3 | 26 | 0 | 26 | 4 | 0 |
| IJsselstein (0353) | 30 | 1 | 22 | 0 | 22 | 7 | 1 |
| IJsselstein (0353), again | 30 | 4 | 25 | 0 | 25 | 5 | 0 |
| Nieuwegein (0356) | 30 | 12 | 18 | 5 | 23 | 7 | 0 |
| Soest (0342) | 30 | 9 | 24 | 0 | 24 | 6 | 0 |
| Zeist (0355) | 30 | 11 | 29 | 0 | 29 | 1 | 0 |
| Houten (0321) | 30 | 2 | 27 | 3 | 30 | 0 | 0 |

**Units**, 10 per stratum, as next year / only the tree day / no days on either side / same days. Each cell is from run 2 unless marked (run 3):

| Municipality | Letter | Addition | Both |
| --- | --- | --- | --- |
| Baarn (0308) | 6 / 0 / 4 / 6 | 3 / 0 / 7 / 3 (run 3) | 8 / 0 / 2 / 8 (run 3) |
| Bunnik (0312) | 6 / 0 / 4 / 6 | 5 / 0 / 5 / 5 | 0 / 0 / 10 / 0 |
| IJsselstein (0353) | 5 / 0 / 5 / 5 | **skipped, not proven** (6 addresses with a postcode) | 0 / 0 / 10 / 0 |
| Nieuwegein (0356) | 1 / 2 / 7 / 3 | 0 / 8 / 2 / 8 | 0 / 10 / 0 / 10 |
| Soest (0342) | 7 / 0 / 3 / 7 | 2 / 1 / 7 / 3 | 2 / 2 / 6 / 4 |
| Zeist (0355) | 10 / 0 / 0 / 10 | 8 / 1 / 1 / 9 | 1 / 0 / 9 / 1 |
| Houten (0321) | **not proven**: run 3 6 / 4 / 0 / 9, 1 differs by `RESTHB`'s name; run 4 7 / 2 / 0 / 9, 1 unit the portal does not know | 6 / 4 / 0 / 10 (run 3) | 9 / 1 / 0 / 10 |

- **Not found.** No sampled address was "not found" in Kliko (0 of 440: 240 random homes, 200 units), none was answered by another organisation, and none the portal knows was missed by Kliko.
- **Next year.** No home had days this year but none in 2027 (`thisYearOnly` 0 everywhere). 27 of 30 random Houten homes already have RMN's 2027 days, and the other 3 the yearly tree day only.
- **Units the portal lists under their bare number** (RMN's form refuses a letter or addition): 69 were found that way (9 random homes, 60 units), and Kliko showed the portal's days for every one of them but the `RESTHB` home.
- **Neighbours.** RMN's API refused all 4 sampled homes in each of Utrecht (0344), De Bilt (0310), Amersfoort (0307) and Lopik (0331).
- **IJsselstein's additions: skipped, not proven.** PDOK lists 472 such addresses in IJsselstein, 6 of them with a postcode. Kliko looks every address up by postcode, so the stratum cannot be sampled at 10; it is not proven.
- **`RESTHB`: Houten's "Restafval HoogBouw".** In 1 Houten unit with a letter (runs 2 and 3) and 1 with an addition (run 2 only), BurgerPortaal dates a code `RESTHB` that no rule maps; the portal names the same 52 days of 52 "Restafval HoogBouw" (the live test's pairing, stream names and counts only). It is high-rise residual waste, and Houten's Afvalstoffenverordening 2024 has households with underground collection put their biowaste in with it (https://zoek.officielebekendmakingen.nl/gmb-2024-127288.pdf): a container or a combined stream, not a grey bin. It stays unmapped, "check with your collector", and the live test accepts it (`KNOWN_UNMAPPED`) and compares it under the portal's name (`ORACLE_LABELS`, `test/labels.ts`). The days are the same; only the name differed.
- **Houten's units with a letter: not proven.** Run 4 failed on 1 unit Kliko found that the portal does not know (`no unit list`); run 5, a fresh draw, passed 10 of 10. A pass after a failure is not taken as proof (a rerun until one passes would prove nothing). Run 5 did prove, live, that `RESTHB` now compares equal. Kliko answers it from BurgerPortaal's data API, which lists that unit under its number; the portal, asked for the bare number, lists no units. Whether that unit is a real home RMN collects for, and so whether Kliko's answer is right, is open.
- **IJsselstein, 1 home unexplained.** On 16 December 1 random IJsselstein home failed twice as "the portal does not know an address Kliko found". The run kept no more than that. The oracle now says which path gave up and whether the home is a unit; IJsselstein's second 30 random homes, with that in place, had no such home. It did not recur, and why it happened is not known.
- **Codes.** The only unmapped codes seen were `Grof Groen` (the portal's "Kerstboom", as expected) and `RESTHB` (above).
- **No days on either side.** Kliko and the portal agree on these, and Kliko answers them "unavailable" (`emptyCalendar: "Unproven"`), never "no pickups" and never "not found": 33 of 240 random homes (14%), and 82 of 200 units (41%): 73 in the 16 strata from run 2 (160 units) and 9 in the 4 from run 3 (40 units). Run 2 as a whole had 73 of 180 (Houten's letters and additions had none; an earlier report of 76 was a miscount). All 10 units with a letter and an addition in Bunnik and in IJsselstein. The owner decides whether that share is accepted (see below).

### Turning it on (the owner's decisions, 17 December 2026)

- [x] **A fresh admission.** Done on 16–17 December 2026 (above), run locally while BurgerPortaal was paused (`KLIKO_LIVE_ADMIT=1`, since removed). A unit stratum with fewer PDOK addresses with a postcode than its sample is skipped by the live test itself (`LiveSample.tooFew`): marked skipped, never passed, its count reported (the nightly summary lists it under "Skipped, not proven").
- [x] **Two strata not proven, accepted by the owner.** Houten's units with a letter (run 4 failed on 1 unit the portal does not know; run 5, a fresh draw, passed 10 of 10) and IJsselstein's units with an addition (skipped: 6 addresses with a postcode). The owner accepted both unproven.
- [x] **Units the data API knows and the portal does not, accepted by the owner.** Three single cases: Tilburg (1 in 90), IJsselstein (1 random home, 16 December) and Houten (run 4). Kliko answers such a unit from BurgerPortaal's data API, as 21south's own apps do; the portal's address form cannot reach it. The live test implements this acceptance: a home whose bare number's form lists no unit to choose (`no unit list`) and that Kliko answers is counted as `apiOnly`, not failed, at most 1 in 30 of each collector's homes per night, summed over all its tests (a night under 30 homes one, `test/apiOnly.ts`); above that the collector's night check fails. The bound was decided on 17 December 2026 (the owner delegated the call to the team lead). The nightly summary lists each run's `apiOnly` count apart. Any other reason the portal gives up still fails.
- [x] **Empty calendars, accepted by the owner.** 33 of 240 random homes (14%) and 82 of 200 units (41%) have no day at all. Kliko answers them "unavailable", which since #137/#138 reads "Kliko cannot read this calendar", with the issues link, and never "no pickups" (`emptyCalendar: "Unproven"`).
- [ ] **Utrecht.** Left out, the owner's decision pending (see below).

## Gemeente Utrecht (0344): excluded, two owner decisions open

**Status: left out** (`excluded` in the registry), the owner's decision pending. The run below did not meet admission: 3 of 56 homes list days this year only, above the 1 in 30 allowed, and its 5 empty calendars would be answered "unavailable". The code table (`GFT`, `PK`, `RST`, `KERST`) and the oracle's labels stay, for when it is admitted. This run used #86's oracle, before #120 changed it; an admission reruns it under #120's.

Admission run on 15 December 2026 (`KLIKO_LIVE_SAMPLES=30`, `test/live.test.ts`), counts only. The run made one anonymous account and was paced at one portal request a second.

**The oracle.** This is 21south's public Mendix portal (`21burgerportaal.mendixcloud.com/p/utrecht/landing/`), read by `test/oracle.ts`.
- It is a different transport from the data API (the portal's own backend), with its own parser and its own label table (`ORACLE_LABELS`), and no SDK code.
- It uses one anonymous session per address, never stored.
- The organisation id is confirmed independently: the portal's session names Utrecht's organisation as `452048812597339479`, the registry's id.
- Each portal day is checked twice within the portal itself: the Amsterdam date of its start time must equal its own `d-m-yyyy` match key, or the oracle fails.
- The portal also lists past days, so both sides are compared from today.

**What the oracle cannot prove.**
- Both read 21south's data, so a day missing from 21south's own records is missing from both.
- An empty calendar looks the same on the portal whether the home uses shared containers or its calendar is not published yet. The portal's location and free-text fields were blank for every sampled home.

| Sample | Homes | Next year | Christmas tree only | This year only | Empty on both | Same days as the portal |
| --- | --- | --- | --- | --- | --- | --- |
| Random homes | 30 | 25 | 3 | 1 | 1 | 29 of 29 |
| Units with a letter | 10 | 6 | 0 | 2 | 2 | 8 of 8 |
| Units with an addition | 10 | 8 | 1 | 0 | 1 | 9 of 9 |
| Units with both | 6 | 5 | 0 | 0 | 1 | 5 of 5 |
| **All** | **56** | **44** | **4** | **3** | **5** | **51 of 51** |

- No home was found at another municipality or collector. No home Kliko missed was found by the portal. There were no failures and no unmapped codes.
- Neighbours: De Bilt (0310), Stichtse Vecht (1904) and Nieuwegein (0356) were each 4 of 4 not found at Utrecht's organisation.
- Codes: Utrecht's portal template lists 15 stream codes. Only `GFT`, `PK`, `RST` and `KERST` were dated in any sampled calendar, and they are mapped. The others are drop-off points or by appointment, and are "check with your collector" if ever dated.

**Open, for the owner.**
- **This year only: 3 of 56 homes** (1 of 30 random homes, 2 of 10 units with a letter). All three have paper and residual-waste days through December 2026 and none in 2027. The portal shows the same. Admitted today, Kliko would answer them "no pickups" for 2027. The rule "no home has this year only" fails.
- **`KERST` as `TREE`: the source.** Utrecht's public page [Ophalen kerstbomen](https://www.utrecht.nl/wonen-en-leven/afval/ophalen-kerstbomen) (read on 26 December 2026) says that from 11 to 22 January trees are collected on special days, that residents see their day in the Utrechtse Afvalapp, and that they put the tree "op de plek waar u normaal uw afval aanbiedt", where they normally put out their waste. Trees are collected there on a dated day, so `KERST` maps to `TREE`. The page names no address.
- **Empty calendars: 5 of 56 homes** (1 of 30 random homes). Neither the API nor the portal lists any day, and the portal gives no container or text. With `emptyCalendar: "Unproven"`, Kliko answers these "unavailable", never "no pickups". Admitted today, about 3% of random Utrecht homes (1 of 30) would get "unavailable", rising to about 9% across the unit-weighted sample.

### Proposed partial coverage (not in effect, for the owner's decision)

Utrecht stays under `excluded`. If the owner approves the exceptions listed in the pull request that added this section, Utrecht's admission change would add two declarations to its entry and nothing else: `treeDayOnly` and `endsBeforeTree`. `apps/mcp/test/utrechtPartial.test.ts` pins what every pickup tool would answer, using a fixture copy of Utrecht's entry that serves a test municipality. It also asserts that Utrecht's own entry serves and declares nothing.

- **Code table:** unchanged. `KERST` maps to the tree on the portal's name; #507 adds the utrecht.nl collection period. **Put-out rule:** none is recorded for Utrecht, so pickups carry no time.
- **No regular bin day ahead** (only a tree day or a drop-off): `no_bin_day_confirmed`. **Nothing listed:** `noDays`, as today.
- **Bins that end before the tree day** (on 27 December: 1 home with residual waste and paper in 2026 only, 1 unit with bins only through January, 1 unit whose paper stopped): each such bin is `no_further_days` ("check with the collector or the municipality"), so a day between the last bin day and the tree day is never a bare "nothing". This holds from a calendar stored in December too. Fresh in January, a home with only its tree day left gets `no_bin_day_confirmed`. A home without a tree day gets no such schedule; every sampled home with days had one.
- **Known gap: paper that stopped while other bins go on.** Fresh from 31 December, such a home lists exactly what a home without a paper bin lists (12 of 30 random homes had paper in 2027 against 17 with GFT), and Kliko says nothing about paper. Marking every home without paper would tell the assistant the collection exists, which is false where there never was one.

## Gemeente Assen (`gemeente-assen`): Assen 0106

**Served since 17 December 2026.** The admission run of 17 December 2026 passed (see "Admission run" below). An address with no pickup at all stays unavailable, never "no pickups" (see "Empty calendars").

### Sources

- **assen.nl refused Kliko.** It answered 403 to automated reads. On 15 December 2026 it was then read once through a browser, and that was stopped. Nothing read that way is used here or anywhere in Kliko. The sources below are CVDR and the portal only.
- **Assen's Uitvoeringsbesluit Afvalstoffenverordening 2022** (CVDR671880 on lokaleregelgeving.overheid.nl, in force since 1 February 2022 and still current on 15 December 2026):
  - art. 4: the collection means, including e (blue bin for paper and PMD), f (orange-lid bin for PMD) and g (PMD bags);
  - art. 6: how often each stream is collected;
  - art. 6 under f: the put-out rule.
- **Nothing on 2027 in CVDR.** CVDR has no newer Assen waste rules, and the official gazette has no 2027 Assen waste publication (checked 15 December 2026).
- **PMD in 2027, as published (17 December 2026).** A count of 8 random homes, through the SDK and the portal, counts only. 7 homes had PMD days, 9 days in all, and every one of them falls in 2026. 0 homes and 0 days had PMD in 2027. The other streams do run through 2027: residual waste 131 days over 5 homes, GFT 115 over 5, paper 167 over 7. 1 home was empty on both. The next section explains it.

### PMD in the grey bin from 2027

**The source is news reporting on the council's decision, not the council's own text.** Assen's pages refuse Kliko (above), and no 2027 rule is in CVDR yet. Four news reports, read on 23 December 2026 (assen.nl was not fetched), say the same:

- RTV Drenthe, 27 November 2026 ("Assen gooit oranje afvalcontainer eruit"): a council majority agreed "gisteravond" (so the evening of 26 November). From 1 January PMD "mogen … weer in de grijze container", and the grey bin is emptied "eenmaal per twee weken, wat nu nog één keer per vier weken is".
- assenstad.nl, 28 November 2026 (15069, "Oranje container verdwijnt in Assen, restafval straks elke twee weken opgehaald"): residents may put PMD "vanaf 1 januari 2027 … bij het restafval"; a sorting plant takes it out afterwards; residual waste "eens per twee weken … tegenover eens per vier weken nu".
- regioonline.nl, 29 November 2026 ("PMD bij het restafval: oranje container verdwijnt uit Assen"): "De gemeenteraad van Assen heeft besloten om met ingang van 1 januari 2027 over te stappen op nascheiding van PMD."
- afvalgids.nl, 30 November 2026 ("Assen stapt vanaf 2027 over op nascheiding van PMD"): the same, citing the municipality.

None of them mentions PMD bags, underground containers or flats; all speak of residents and households. Art. 4 under e (blue bin for paper and PMD) is the rule for 2026: RTV Drenthe describes the blue bin as paper and cardboard only. `PAPIER` is shown as paper in both years.

The published calendar agrees: no PMD day in 2027 in the 8-home count above, and about 26 residual waste days a year per home in 2027 (131 over 5), every two weeks.

So from 1 January 2027 the code `REST` is shown as residual waste and packaging together (`GREY_PACKAGES`, "restafval en pmd"); its 2026 days stay residual waste (`GREY`). This is in the registry entry's `codesFrom`. A `PMD` day the portal still lists is still shown as packaging; none is listed in 2027. The put-out rule (art. 6 under f) is unchanged: the reports name no new rule. The live test's own table follows the same day (`ORACLE_LABELS_FROM` in `test/labels.ts`). If Assen's own publication says otherwise, it wins.

The nightly summary's "Collections that stop while the home's others go on" therefore lists Assen's `GREY` and `PACKAGES` for homes with 2026 days of both: from 2027 their days are `GREY_PACKAGES`, a type of its own, which goes on. This is the merge above, expected and not a new gap.

### Code table

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `REST` | Restafval | residual waste (`GREY`) through 31 December 2026; residual waste and packaging together (`GREY_PACKAGES`) from 1 January 2027 | art. 4 under a (grey bin); from 2027 the council's decision as reported in the news (see "PMD in the grey bin from 2027") |
| `GFT` | Groente, Fruit en Tuinafval | GFT (`GREEN`) | art. 4 under b (green bin) |
| `PAPIER` | Papier en karton | paper and cardboard (`PAPER`) | art. 4 under e (blue bin, for paper and PMD) |
| `PMD` | PMD | packaging (`PACKAGES`) | art. 4 under e (blue bin, for paper and PMD), f (orange-lid bin) and g (PMD bags) |
| any other code | | "check with your collector" | no source names it |

The portal's names come from a survey of 8 random homes on 16 December 2026, which paired each dated code with the portal's name one-to-one. Those names are the oracle's own table (`ORACLE_LABELS`), not the SDK's. Dated codes seen in the admission run: `REST`, `GFT`, `PAPIER`, `PMD`. None was unmapped.

**Put-out time** for all four codes: from 20.00 the evening before (`EveningBefore`, earliest `20:00`), quoting art. 6 under f.

### Admission run

Admission run, 17 December 2026. `test/live.test.ts` ran with `KLIKO_LIVE_SAMPLES=30` and `KLIKO_LIVE_ADMIT=1`, on a local run only, under the oracle as fixed in #120. All 7 tests passed.

| Sample | Tried | Next year | Same days as the portal | Empty on both | Empty in Kliko only |
| --- | --- | --- | --- | --- | --- |
| Random homes | 30 | 23 | 23 | 7 | 0 |
| Units with a letter | 10 | 6 | 6 | 4 | 0 |
| Units with an addition | 10 | 3 | 3 | 7 | 0 |
| Units with a letter and an addition | 10 | 5 | 5 | 5 | 0 |

- No lookup failed, and none was flaky.
- No home had this year only, resolved at another collector, or was not found. No home was found by the portal but missed by Kliko.
- No home's days or streams differed from the portal's, and no dated code was unmapped.
- Neighbours refused: Aa en Hunze 4 of 4, Midden-Drenthe 4 of 4, Tynaarlo 4 of 4.

An earlier run on 16 December, under the oracle from before #120, failed on the oracle alone: 11 homes got "portal changed: no group operation". It is superseded by this one.

**Empty calendars (team-lead's rule).** A home is "no kerbside pickups" only where BurgerPortaal's own portal shows it with no kerbside streams. That is the collector's own answer, compared by the oracle. A home where the portal errors or gives nothing is not proven.

In this run, 23 of 60 homes had no days in Kliko and none on the portal either. That is far more than 1 in 30, and both answers come from 21south's data, so the run cannot tell shared containers from an unpublished calendar. `emptyCalendar` therefore stays `Unproven`: those homes are answered as unavailable, never "no pickups". **The owner's decision (17 December 2026): accepted.** Assen is served with these homes answered as unavailable, about 38% in this sample. The decision may be revisited. Art. 4 above is context only, not proof.

## Gemeente Groningen (`gemeente-groningen`): Groningen 0014

**Left out (`excluded`).** The admission run of 17 December 2026 failed (see "Admission run" below): 6 of 60 homes list days in 2026 and none in 2027, and 20 of 60 have only chemical-waste or Christmas-tree days. The code table and put-out rules below stay in the registry, so a later admission can reuse them.

### Sources

- **gemeente.groningen.nl refused Kliko.** It answered 403 to automated reads. On 15 December 2026 it was then read once through a browser, and that was stopped. Nothing read that way is used here or anywhere in Kliko. The sources below are CVDR and the portal only.
- **Groningen's Uitvoeringsbesluit Afvalstoffenverordening 2025** (CVDR731221 on lokaleregelgeving.overheid.nl):
  - art. 6.2: the collection means:
    - residual waste and GFT: a household's own bin at a ground-level home, otherwise a shared container;
    - paper: a household's own bin at a ground-level low-rise home, otherwise a neighbourhood container;
    - glass and textiles: neighbourhood containers only.
  - art. 6.3: the afvalwijzer says which means apply to each address.
  - art. 6.4: the afvalwijzer lists the addresses where small chemical waste can be handed in.
  - art. 7: how often each stream is collected.
  - art. 9.2: the put-out rule. Collections go out before 07.00 on the day and may go out from 21.00 the evening before. Bags for underground containers are exempt.

### Code table

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `RESTAFVAL` | Restafval & Plastic | under the portal's own name, "Restafval & Plastic", collected at the door | art. 6.2 a (residual waste), and the portal's name (plastic) |
| `GFT` | Groente-, fruit- en tuinafval | GFT (`GREEN`) | art. 6.2 b |
| `PAPIER` | Papier en karton | paper and cardboard (`PAPER`) | art. 6.2 c |
| `KCA` | Klein chemisch afval | "check with your collector" | art. 6.4 says it is handed in at listed addresses; nothing says a truck comes |
| `KERSTBOMEN` | Kerstbomen | "check with your collector" | art. 5 says only that Christmas trees are not GFT; the name alone does not say they are collected at the door |
| any other code | | "check with your collector" | |

**Why `RESTAFVAL` is shown under Groningen's own name (team-lead's decision, 17 December 2026).** The portal calls the stream "Restafval & Plastic": one bin for residual waste and plastic. Two other mappings were rejected:
- `GREY` (residual waste) would drop the plastic that the collector itself states.
- `GREY_PACKAGES` (residual waste and packaging together) would claim all packaging, so a resident could put cans or drink cartons in on Kliko's word.

So Kliko shows exactly what Groningen says and nothing more. `test/groningen.test.ts` pins this: mapping the code to `GREY` or `GREY_PACKAGES` fails the test, and so does dropping its put-out rule.

**Put-out time** for `RESTAFVAL`, `GFT` and `PAPIER`: from 21.00 the evening before (`EveningBefore`, earliest `21:00`), quoting art. 9.2. The rule also sets a deadline of 07.00 on the day; that lives only in the quoted text.

**The portal's names** come from a survey of 8 random homes on 17 December 2026, under #120's oracle. Each dated code paired one-to-one with a portal name on its days. 5 homes had days and 3 were empty on both. Codes per home: `KCA` 5, `KERSTBOMEN` 5, `PAPIER` 5, `GFT` 3, `RESTAFVAL` 3. Those names are the oracle's own table (`ORACLE_LABELS`), not the SDK's. An earlier survey of 8 homes on 16 December could not compare any home, because the oracle then missed Groningen's calendar group ("Containerlocaties, afvalkalender, afvalwijzer"); #120 fixed that.

### Admission run

Admission run, 17 December 2026. `test/live.test.ts` ran with `KLIKO_LIVE_SAMPLES=30` and `KLIKO_LIVE_ADMIT=1`, on a local run only, under the oracle as fixed in #120. It **failed** in all four samples, on one rule: no home may have pickups this year but none next year.

| Sample | Tried | Next year | This year only | Only `KCA`/`KERSTBOMEN` | Empty on both | Same days as the portal |
| --- | --- | --- | --- | --- | --- | --- |
| Random homes | 30 | 14 | 3 | 6 | 7 | 23 |
| Units with a letter | 10 | 3 | 1 | 4 | 2 | 8 |
| Units with an addition | 10 | 5 | 1 | 3 | 1 | 9 |
| Units with a letter and an addition | 10 | 0 | 1 | 7 | 2 | 8 |

- **This year only: 6 of 60 homes.** Each has paper days through December 2026 and no day in 2027.
- **No kerbside stream: 20 of 60 homes.** These homes have only chemical-waste or Christmas-tree days, both "check with your collector".
- **Empty on both: 12 of 60 homes.** Neither Kliko nor the portal lists any day for them.
- **Kliko matched the portal everywhere.**
  - No home's days differed from the portal's.
  - No lookup failed, and none was flaky.
  - No home was missed, found only by the portal, empty in Kliko only, or resolved at another collector.
- **Unmapped codes:** only `KCA` and `KERSTBOMEN` were dated and left unmapped.
- **Neighbours refused:** Westerkwartier 4 of 4, Tynaarlo 4 of 4.

**Empty calendars (team-lead's rule).** A home is "no kerbside pickups" only where BurgerPortaal's own portal shows it with no kerbside streams. That is the collector's own answer, compared by the oracle. A home where the portal errors or gives nothing is not proven. If more than 1 in 30 homes are not proven, Groningen stays out and goes to the owner with these counts and the CVDR references. Art. 6.2 and 6.3 above are context only, not proof. In this run 12 of 60 homes were empty on both, far above 1 in 30, so `emptyCalendar` stays `Unproven`; a later admission must settle it too.

## BAT (`bat`): Tilburg 0855, Goirle 0785, and Oisterwijk 0824 from 4 January 2027

**Served since 17 December 2026.** The one Tilburg home the oracle did not find was accepted by the owner on 17 December 2026 (see "Tilburg: one home the oracle did not find" below). Before 4 January 2027 Oisterwijk's days are a gap naming Afvalstoffendienst, which Opzet still leaves it out at, with the move to BAT as its reason. An address with no pickup at all stays unavailable, never "no pickups".

### Sources

- **Who collects.** Tilburg's Uitvoeringsbesluit 2026 Afvalstoffenverordening gemeente Tilburg 2019 (CVDR763291), art. 2, names the Brabants Afval Team (BAT) as its collection service. oisterwijk.nl/afval/afvalkalender, read 15 December 2026, says BAT collects in Oisterwijk from 4 January 2027. Until then Afvalstoffendienst collects "tot en met 3 januari 2027", through its own app.
- **The portal.** The same page links "Afvalkalender BAT - Afval Thuis" to `21burgerportaal.mendixcloud.com/p/tilburg/landing/`. The AfvalThuis app is 21south's Tilburg app, `nl.qubz21.burgerportaal.tilburg.prod`.
- **The bins.** Tilburg's Uitvoeringsbesluit 2026, art. 4:
  - under a and b: low-rise homes have a two-compartment bin for residual waste and GFT;
  - under f: a two-compartment bin for paper and PMD;
  - under d: on request, an extra container for garden waste.
  Each two-compartment bin is emptied as one.
- **Put-out time.** Tilburg's Uitvoeringsbesluit 2026, art. 8, quoted for both bins: "inzamelmiddelen mogen de avond voor de vastgestelde inzameldag vanaf 20.00 uur op de juiste wijze worden aangeboden" (b), and by "uiterlijk 07.30 uur" on the day (a). The rule is recorded for Tilburg (0855) only. Kliko found no rule for BAT in Oisterwijk, so none is shown there, even for a home BurgerPortaal lists under Tilburg's codes (`test/bat.test.ts`).

### Dated start: Oisterwijk

BAT `starts` Oisterwijk on 4 January 2027, with `previous` Afvalstoffendienst and Oisterwijk's afvalkalender page. BurgerPortaal already lists Oisterwijk days from 1 January, and none of them before the 4th is shown.

A handover from Afvalstoffendienst (Opzet) on 3 January would need Oisterwijk admitted there first. 8 random Oisterwijk homes asked at Afvalstoffendienst alone on 15 December 2026 gave:
- 4 with days only in 2026, the last on 30 December;
- 4 with none;
- none with a day in 2027.
So Oisterwijk stays left out at Opzet, and the Calendar starts with both (`apps/mcp/test/bat.test.ts`).

Each start (Oisterwijk at BAT, Houten at RMN) is a reminder in the nightly summary ("BAT (Brabants Afval Team) starts in Oisterwijk on 2027-01-04"), from `test/starts.ts`. It needs no key. From the day after the first day it is listed as switched, never due: the `starts` entry stays, so a past day before it is a gap pointing to the previous collector, never BurgerPortaal's listing for that day (`.github/live-check.md`).

### Code table

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `REST-GFTe` | Rest/GFTe | its own kerbside collection, "Rest/GFTe" | art. 4 under a and b (one two-compartment bin) |
| `PAPIER-PMD` | Papier/PMD | its own kerbside collection, "Papier/PMD" | art. 4 under f (one two-compartment bin) |
| `KERSTBO` | Kerstbomen | "check with your collector", under the portal's name "Kerstbomen" | the portal's name only: no Tilburg rule says the trees are collected at the door |
| `REST-O` | Restafval Oisterwijk | residual waste (`GREY`) | the portal's name |
| `GFT-O` | GFT Oisterwijk | GFT (`GREEN`) | the portal's name |
| `PAPIER-O` | Papier Oisterwijk | paper and cardboard (`PAPER`) | the portal's name |
| `PMD-O` | PMD Oisterwijk | packaging (`PACKAGES`) | the portal's name |
| any other code | | "check with your collector" | no source names it |

The portal also shows a stream it calls "Groenafval" (the garden-waste container under art. 4 d), seen on one Tilburg home in a survey on 16 December 2026. Its API code never came up in 188 sampled addresses, so it is not mapped, and if it is dated it is "check with your collector". Dated codes seen in the admission run: the seven above. None was unmapped. `Kerstbomen` was first mapped to Christmas trees (`TREE`, a kerbside type), and changed in review: like RMN's "Kerstboom" and Assen's Christmas trees, it has no source saying the trees go to the door, and many sampled Tilburg flats list only that stream.

### Admission run

16 December 2026. `test/live.test.ts` ran with `KLIKO_LIVE_SAMPLES=30` and `KLIKO_LIVE_ADMIT=1`, on a local run only, under the oracle as fixed in #120. 10 of 11 tests passed.

| Sample | Tried | Next year | Christmas trees only | Same days as the portal | Failed |
| --- | --- | --- | --- | --- | --- |
| Tilburg, random homes | 30 | 26 | 3 | 29 | 1 |
| Tilburg, units with a letter | 10 | 4 | 6 | 10 | 0 |
| Tilburg, units with an addition | 10 | 1 | 9 | 10 | 0 |
| Tilburg, units with a letter and an addition | 10 | 2 | 8 | 10 | 0 |
| Oisterwijk, random homes | 30 | 30 | 0 | 30 | 0 |
| Oisterwijk, units with a letter | 10 | 10 | 0 | 10 | 0 |
| Oisterwijk, units with an addition | 10 | 10 | 0 | 10 | 0 |
| Oisterwijk, units with a letter and an addition | 10 | 10 | 0 | 10 | 0 |

- No home had this year only or resolved at another collector, and none was found by the portal but missed by Kliko.
- No home was empty, in Kliko or on the portal. A home whose only days are Christmas trees is the same on the portal: these are flats with shared containers.
- No dated code was unmapped.
- Oisterwijk is compared from 4 January 2027. The portal itself shows nothing for Oisterwijk before that day.
- Neighbours refused: Heusden 4 of 4, Vught 4 of 4.

### Tilburg: one home the oracle did not find (accepted by the owner, 17 December 2026)

In the admission run, 1 of 30 random Tilburg homes failed with "oracle: the portal does not know an address Kliko found": Kliko found the home at BAT, and the portal's pages did not lead to its calendar. The run does not say which step gave up.

Two more passes over Tilburg's random homes were run with a local copy of the oracle that names the step it gives up on (never committed):
- 16 December: 30 tried, 20 next year, 10 Christmas trees only, 30 the same as the portal, 0 failed;
- 17 December: 30 tried, 24 next year, 6 Christmas trees only, 30 the same as the portal, 0 failed.
Neither reproduced the failure. Over the three passes that is 1 in 90 Tilburg homes, with the cause unknown.

It is not proven to be a fault in the oracle rather than in Kliko or BurgerPortaal. Its direction is that BurgerPortaal's data API knows a unit the portal's pages do not lead to, with Kliko's exact unit match.

**The owner's decision (17 December 2026): accepted.** It is one of three single cases of this kind across BurgerPortaal's admissions, and is taken as that pattern, not as a fault in BAT's entry.

### For the owner: flats with only Christmas-tree days

In the admission run, 3 of 30 random Tilburg homes, and 23 of 30 Tilburg units, had only "Kerstbomen" days on the portal and in Kliko. These are flats whose residual waste, GFT, paper and PMD go to shared containers (Tilburg's Uitvoeringsbesluit 2026, art. 4 a, c and f). Kliko answers them with those days alone, shown as "check with your collector", and no note says the other streams go to shared containers. That is faithful to the portal. A note like Rotterdam's `partial_calendar` would say more, and is left to the owner.

### Goirle (0785)

**Sources**, read 17 December 2026:
- **Who collects.** goirle.nl, "Afval ophalen": "Het Brabants Afval Team (BAT) haalt uw restafval, GFT-afval, papier en PMD op". It points to AfvalThuis for the days, the same app and portal as Tilburg.
- **The bins.** Goirle's Uitvoeringsbesluit Afvalstoffenverordening 2025 (CVDR737615), art. 5.1 under a. Low-rise homes have:
  - a green bin for GFT (i);
  - a grey 140-litre bin for residual waste (ii);
  - a grey two-compartment bin (duobak) for paper and PMD (iii).
  Residents of a high-rise block get access to shared containers instead (iv).
- **Put-out time.** CVDR737615, art. 8 lid 9, quoted as written: "De rolcontainers worden aangeboden op de in het eerste lid aangegeven inzameldag tussen 20:00 uur op de dag onmiddellijk voorafgaand aan de inzameldag en het tijdstip van komst van de inzamelaar op de inzameldag, doch in ieder geval vóor 07:30 uur." It is recorded for Goirle (0785) only, as `EveningBefore` with `earliest` `20:00`, on `REST`, `GFTe` and `PAPIER-PMD`. goirle.nl's "Afval ophalen" agrees: "Zet uw container vóór 7.30 uur aan de weg. U mag de container de avond vóór de ophaaldag buiten zetten." Tilburg's text is never shown in Goirle (`test/bat.test.ts`).

**Codes.** Goirle's homes list Tilburg's `PAPIER-PMD` (the duobak), Goirle's own `REST` (the portal's "Restafval") and `GFTe` ("GFTe"), and `KERSTBO`. The organisation's table gains two codes:

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `REST` | Restafval | residual waste (`GREY`) | art. 5.1 a ii |
| `GFTe` | GFTe | GFT (`GREEN`) | art. 5.1 a i |

`PAPIER-PMD` stays one kerbside collection, "Papier/PMD", as in Tilburg (art. 5.1 a iii). `KERSTBO` stays "check with your collector".

**Admission run.** 17 December 2026, local, with `KLIKO_LIVE_SAMPLES=30` and `KLIKO_LIVE_ADMIT=1`, under `locks/burgerportaal` at the 3-second pace. Seed 238359862; 14 of 14 tests passed.

| Sample | Tried | Next year | Christmas trees only | Empty in Kliko and on the portal | Same days as the portal |
| --- | --- | --- | --- | --- | --- |
| Random homes | 30 | 25 | 5 | 0 | 30 |
| Units with a letter | 10 | 5 | 4 | 1 | 9 |
| Units with an addition | 10 | 4 | 6 | 0 | 10 |
| Units with a letter and an addition | 10 | 0 | 9 | 1 | 9 |

- No home had this year only or resolved at another collector.
- No home was found by the portal but missed by Kliko, or known only to the data API.
- Every dated code was mapped (`KERSTBO` as "check with your collector").
- 22 of the units were taken by the oracle from the bare number's unit list (a unit refused in the portal's form); all 22 showed the same days.
- Neighbours refused: Hilvarenbeek 4 of 4, Alphen-Chaam 4 of 4.

**Empty units: the owner's decision (17 December 2026): accepted**, as for RMN, Assen and BAR-Afvalbeheer. 2 of 60 sampled Goirle homes and units list nothing in Kliko or on the portal (0 of 30 random homes, 1 of 10 units with a letter, 1 of 10 units with a letter and an addition). The run cannot tell shared containers from an unpublished calendar, so `emptyCalendar` stays `Unproven`: those homes get the lasting answer that Kliko cannot read this calendar, with the issues link, never "no pickups". The decision may be revisited.

## Gemeente Breda (`gemeente-breda`): Breda 0758, Altena 1959, Moerdijk 1709

**Served since 17 December 2026.** The admission run of 17 December 2026 passed, and the owner accepted its share of empty calendars (see "Empty calendars" below). An address with no pickup at all stays unavailable, never "no pickups".

### Sources

- **Who collects.** Breda's organisation lists homes in three municipalities. In a survey of 3 random homes per municipality on 17 December 2026, every Breda, Altena and Moerdijk home resolved at `gemeente-breda` with its own municipality's CBS code. Altena's Uitvoeringsbesluit 2026 (CVDR763103) names the Gemeente Breda as its collection service. Moerdijk's own afvalkalender page (moerdijk.nl/direct-regelen/afval/afvalkalender, read 17 December 2026) sends residents to the Afvalservice app and "het portaal van Afvalservice Breda".
- **The bins.**
  - Breda's Nadere regels afvalstoffen Breda 2016 (CVDR398257), art. 2: residual waste (a), GFT (b), paper and cardboard (c), and plastic packaging and drink cartons together (g, "plastic verpakkingsafval en drankenkartons"). It does not name tins; they come from the portal's name ("Plastic verpakkingen, blik en drinkpakken") and Altena's art. 4 g.
  - Altena's Uitvoeringsbesluit 2026, art. 4: a grey bin for residual waste (a), a green bin for GFT (b), a blue-lid bin for paper (e), and see-through bags for plastic and metal packaging and drink cartons (g).
  - Moerdijk's waste ordinance (CVDR655874) names no bins. Moerdijk's codes are the ones the other two name, and its homes show the same streams on the portal.
- **Put-out time.** Recorded per municipality, read 17 December 2026:
  - **Altena:** Uitvoeringsbesluit Afvalstoffenverordening gemeente Altena 2026 (CVDR763103), in force since 1 January 2026, art. 6.1, quoted:
    - (b): "inzamelmiddelen mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf 20.00 uur op de juiste wijze worden aangeboden";
    - (a): "… vóór 7.30 uur".
    It covers every `inzamelmiddel`, a minicontainer or a PBD bag (art. 1 b), so it applies to `REST`, `GFT+E`, `OPK` and `PBD`. It is recorded as `EveningBefore`, earliest `20:00`, and never applies to the trees.
  - **Breda: none.** Its Nadere regels afvalstoffen Breda 2016 (CVDR398257, version 4, in force since 1 January 2023) allow bins out "vanaf 21.00 uur op de avond voor de inzameldag" (art. 5 a). But art. 5 d says: "Voor het BAB-gebied geldt dat de inzameltijden worden vermeld op het inzamelschema van de inzameldienst". The BAB-gebied is the city centre, on the map in Bijlage I. Kliko cannot tell a city-centre address from another, and even `EveningBefore` would be a claim about those homes, so no rule is shown in Breda.
  - **Moerdijk:** Nadere regels afvalstoffen gemeente Moerdijk (CVDR657851, version 3, in force since 18 September 2025), art. 6.1, quoted:
    - (b): "Op bij sub a van dit artikel bedoelde percelen mogen de daarvoor aangewezen inzamelmiddelen niet worden aangeboden vóór 21.00 uur de avond voor de vastgestelde inzameldag";
    - (a): "Inzamelmiddelen moeten worden aangeboden op de voor het betreffende perceel vastgestelde inzameldag zoals aangegeven in de afvalwijzer uiterlijk om 07.00 uur."
    The rule holds for every home, with no area exception; art. 6.1 e frees only residents who use shared containers. An `inzamelmiddel` is a bag or a (mini)container, among others (Afvalstoffenverordening gemeente Moerdijk, CVDR655874, art. 1). So the rule applies to `REST`, `GFT+E`, `OPK` and `PBD`. It is recorded as `EveningBefore`, earliest `21:00`, and never applies to the trees. The 2025 policy rules on central collection points (CVDR743988) set where bins go, not when.

### Code table

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `REST` | Restafval | residual waste (`GREY`) | Breda art. 2 a; Altena art. 4 a (grey bin) |
| `GFT+E` | Groente, fruit, tuinafval en etensresten | GFT (`GREEN`) | Breda art. 2 b; Altena art. 4 b (green bin) |
| `OPK` | Papier en karton | paper and cardboard (`PAPER`) | Breda art. 2 c; Altena art. 4 e (blue-lid bin) |
| `PBD` | Plastic verpakkingen, blik en drinkpakken | packaging (`PACKAGES`) | Breda art. 2 g (plastic packaging and drink cartons); Altena art. 4 g (plastic and metal packaging and drink cartons, see-through bags); tins from the portal's name |
| `KERSTBOMEN` | Kerstbomen | "check with your collector", under the portal's name "Kerstbomen" | the portal's name only: no rule says the trees are collected at the door |
| any other code | | "check with your collector" | no source names it |

The portal's names come from the survey of 17 December 2026, which paired each dated code with one portal name. Those names are the oracle's own table (`ORACLE_LABELS`), not the SDK's. Dated codes seen in the admission run: the five above. None was unmapped.

### The oracle at Breda's portal

Breda's portal differs from the others in two ways, and the oracle handles both by reading every candidate and requiring that they agree, never by picking one (team-lead's decision, 17 December 2026):
- Breda's and Moerdijk's groups list **two calendar templates with the same name** ("Afvalkalender", and "Gemeente Moerdijk Afvalkalender"). The oracle reads both. If their days differ it fails with "portal changed".
- Breda's group can open its calendar at once, with **two result sets**. The oracle reads each one. If their days differ it fails with "portal changed".

Both rules are tested offline in `test/oracle.test.ts`. Each was broken once (comparison skipped, first template only, any names taken as one, direct opening removed), and each break failed its test. In the admission run, no two readings disagreed.

### Admission run

17 December 2026, seed 985145528. `test/live.test.ts` ran with `KLIKO_LIVE_SAMPLES=30`, on a local run only. All 22 tests passed.

| Sample | Tried | Next year | Christmas trees only | Empty on both | Same days as the portal |
| --- | --- | --- | --- | --- | --- |
| Breda, random homes | 30 | 15 | 0 | 15 | 15 |
| Breda, units with a letter | 10 | 4 | 0 | 6 | 4 |
| Breda, units with an addition | 10 | 1 | 0 | 9 | 1 |
| Breda, units with a letter and an addition | 10 | 0 | 0 | 10 | 0 |
| Altena, random homes | 30 | 29 | 0 | 1 | 29 |
| Altena, units with a letter | 10 | 7 | 0 | 3 | 7 |
| Altena, units with an addition | 10 | 6 | 0 | 4 | 6 |
| Altena, units with a letter and an addition | 10 | 1 | 0 | 9 | 1 |
| Moerdijk, random homes | 30 | 27 | 3 | 0 | 30 |
| Moerdijk, units with a letter | 10 | 5 | 4 | 0 | 9 |
| Moerdijk, units with an addition | 10 | 3 | 6 | 0 | 10 |
| Moerdijk, units with a letter and an addition | 10 | 1 | 9 | 0 | 10 |

- No lookup failed. One Moerdijk lookup timed out once and succeeded on retry (flaky, counted).
- No home had this year only, resolved at another collector, or was not found. No home was found by the portal but missed by Kliko. No home had days in Kliko but none on the portal, or the reverse.
- No home's days or streams differed from the portal's, and no dated code was unmapped.
- **Known to the data API only:** 1 Moerdijk unit with a letter. The portal lists no unit to choose for it, and its days are the same as its bare number's (84 days). That is 1 of the collector's 360 homes in this run, within the owner's bound of 1 in 30 per collector per night.
- Neighbours refused: Etten-Leur, Oosterhout, Gilze en Rijen, Alphen-Chaam, Gorinchem, Drimmelen and Halderberge, 4 of 4 each.

### Empty calendars

**The owner's decision (17 December 2026): accepted**, as for RMN, Assen and BAR-Afvalbeheer. In this run 57 of 360 homes had no days in Kliko and none on the portal: Breda 40 of 60 (15 of 30 random homes), Altena 17 of 60 (1 of 30 random homes), Moerdijk 0 of 120. The run cannot tell shared containers from an unpublished calendar, so `emptyCalendar` stays `Unproven`: those homes get the lasting answer that Kliko cannot read this calendar, with the issues link, never "no pickups". The decision may be revisited.

Why so many in Breda, from the data already in hand (no new traffic): Breda's art. 2 a, b and c send homes assigned a shared container (an "inzamelvoorziening") there for residual waste, GFT and paper, and its art. 2 g allows shared containers for packaging; the empty share is highest among units (25 of 30), which are mostly flats. The run does not record a home's building type, so this is a likely reading, not a proven one.

### Nightly: Alphen-Chaam's neighbour timeout (18 December 2026)

"gemeente-breda: Alphen-Chaam is not its own" failed on two nights running (seeds 630943320 and 489372504): 3 of 4 neighbour addresses refused, the 4th `CollectorUnavailable` (a timeout). Class: temporary upstream slowness (insufficient evidence of a defect).

- **Timings at seed 489372504, the same home each time.** In the whole-file repro it was refused after 9,096 ms, under the SDK's 10 seconds per attempt. In a probe of both Alphen-Chaam neighbour tests in file order (so the draws equal the nightly's), it timed out after 20,267 ms (two attempts). BAT's 4 Alphen-Chaam lookups took 272 to 1,814 ms. Every other neighbour lookup in the repro (22 municipalities, 4 each) took at most 1,988 ms.
- **BurgerPortaal never claimed the address.** Kliko answers a lookup over the timeout as unavailable, never "found" or "not found", as designed.
- **No user is affected.** PDOK routes Alphen-Chaam addresses to their own collector, never to Breda's organisation.
- **The test stays a loud failure** (team-lead's decision, 18 December 2026). Treating a timeout as unjudged would be a new tolerance. If it recurs on several nights, it is revisited with evidence. The neighbour row now records each lookup's time (`ms`) and a failure's fixed detail.

## BAR-Afvalbeheer (`bar-afvalbeheer`): Barendrecht 0489, Albrandswaard 0613, Ridderkerk 0597

**Barendrecht and Ridderkerk served since 17 December 2026.** Their admission run of 17 December 2026 passed, and the owner accepted their share of empty calendars (see "Empty calendars" below). Albrandswaard passed its own run on 17 December 2026, under the SDK's rule for units written two ways (see "Albrandswaard: two units with the same joined suffix"); the owner accepted its share of empty calendars on 17 December 2026 (see "Empty calendars" below).

### Sources

- **Who collects.** The Uitvoeringsbesluiten Afvalstoffenverordening 2026 of Barendrecht (gmb-2025-563299), Albrandswaard (CVDR752727) and Ridderkerk (CVDR752587) each name NV BAR-Afvalbeheer as the collection service (art. 2). In Ridderkerk, HVC runs the Milieustraat only. Kliko found no change of collector for 2027 in any of the three, so there is no handover. bar-afvalbeheer.nl answered 403 to automated reads, so it is not read.
- **The bins.** Art. 6 of each: GFT and paper each in their own minicontainer, and residual waste in a minicontainer that takes PMD too. Art. 5 sorts PMD out of residual waste afterwards, so the portal's "PMD + restafval" is one bin.
- **Put-out time.** Recorded per served municipality, quoted from art. 8 of each Uitvoeringsbesluit, for minicontainers:
  - (b): "minicontainers mogen, mits goed gesloten, de avond voor de vastgestelde inzameldag vanaf … uur op de juiste wijze worden aangeboden";
  - (a): "… voor 7.30 uur".
  Barendrecht's (gmb-2025-563299) gives 20.00 and Ridderkerk's (CVDR752587) gives 22.00. Each is `EveningBefore`, with earliest `20:00` and `22:00`, on the three minicontainer codes (`GFT`, `OPK`, `PMDREST`), never on the drop-off station. No rule holds for the whole organisation. Albrandswaard's (CVDR752727, version 1, in force since 1 January 2026) has the same text with 20.00, read 17 December 2026, and is recorded the same way. Its art. 8 has no area exception (8 d and e concern shared containers, 8 g bulky waste).
- **Ridderkerk at HVC.** Ridderkerk stays left out under HVC (Opzet), and its reason now names BAR-Afvalbeheer.

### Code table

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `GFT` | GFT | GFT (`GREEN`) | art. 6 |
| `OPK` | Papier en karton | paper and cardboard (`PAPER`) | art. 6 |
| `PMDREST` | PMD + restafval | residual waste with packaging (`GREY_PACKAGES`) | art. 5 and 6 |
| `MAAS` | Mobiel afvalaanbiedstation (zie afvalwijzer) | "check with your collector", as "Mobiel afvalaanbiedstation" | no rule says where or when it stands |
| any other code | | "check with your collector" | no source names it |

The portal's names come from a survey on 17 December 2026 that paired each dated code with one name. Those names are the oracle's own table (`ORACLE_LABELS`), not the SDK's. No dated code in the admission run was unmapped.

### Admission run

17 December 2026, seed 941629687. `test/live.test.ts` ran with `KLIKO_LIVE_SAMPLES=30`, on a local run only. The run was stopped by machine load after five tests, and its remaining groups were run on the same seed.

| Sample | Tried | Next year | Only "check with your collector" days | Empty on both | Same days as the portal (homes with days) | Portal finds, Kliko misses |
| --- | --- | --- | --- | --- | --- | --- |
| Barendrecht, random homes | 30 | 28 | 2 | 0 | 30 | 0 |
| Barendrecht, units with a letter | 10 | 5 | 5 | 0 | 10 | 0 |
| Barendrecht, units with an addition | 10 | 0 | 10 | 0 | 10 | 0 |
| Barendrecht, units with a letter and an addition | 10 | 0 | 8 | 2 | 8 | 0 |
| Ridderkerk, random homes | 30 | 15 | 9 | 5 | 24 | 0 |
| Ridderkerk, units with a letter | 10 | 3 | 1 | 6 | 4 | 0 |
| Ridderkerk, units with an addition | 10 | 0 | 0 | 10 | 0 | 0 |
| Ridderkerk, units with a letter and an addition | 10 | 0 | 0 | 10 | 0 | 0 |
| Albrandswaard, random homes | 30 | 24 | 0 | 6 | 24 | 0 |
| Albrandswaard, units with a letter | 10 | 1 | 0 | 9 | 1 | 0 |
| Albrandswaard, units with an addition | 10 | 0 | 0 | 7 | 0 | 3 |
| Albrandswaard, units with a letter and an addition | 10 | 0 | 0 | 9 | 0 | 1 |

- No home had this year only or resolved at another collector, and no home's days differed from the portal's. The only stream left as "check with your collector" was the mobile drop-off station.
- **Earlier runs.** A first run that day, whose seed was not kept, had 1 Albrandswaard random home the portal found and Kliko missed. A rerun of Albrandswaard's random homes on seed 51681362 gave 30 tried, 23 next year, 7 empty on both, and 0 missed.
- **Known to the data API only:** 1 Ridderkerk home, unavailable in Kliko, with a bare number with no days. That is 1 of the 180 homes tried for the collector in this run, within the owner's bound of 1 in 30 per collector per night.
- Neighbours refused: Rotterdam, Zwijndrecht, Hoeksche Waard and Hendrik-Ido-Ambacht, 4 of 4 each.

### Nightly: Albrandswaard's calendar group listed twice (18 December 2026)

Scheduled run 50268129770 (seed 489372504) failed Albrandswaard's units with a letter with `failed:oracle portal changed: no single calendar group` (2 tried, 1 next year). The whole-file repro at that seed gave the same. On the portal's page after a unit choice, 2 of 8 groups are named as a calendar, both under one name and both in the answer that opened the page. Class: oracle defect. The oracle now reads each listing of one name and requires the same days, as it already did for templates of one name; different names, or listings that disagree, still fail. After the fix, the same stratum at the same seed had 2 tried, 2 next year and 2 the same as the portal. Kliko's answers were never wrong.

### Albrandswaard: two units with the same joined suffix

The 4 Albrandswaard units the portal found and Kliko did not (3 with an addition, 1 with a letter and an addition) are in one building. A count-only diagnostic (`test/rows.ts`: counts, field names and character shapes, never a value; seed 941629687) gave the same for each. The shapes below are notation, not values: `L` stands for any letter, `D` for any digit, and a space for a space.
- PDOK lists 42 units under the number. Two of them join to the same suffix: one has a letter and an addition (letter `L`, addition `DD`), the other an addition only (`LDD`).
- The data API lists 41 rows under the number, under one postcode. It writes these two units differently: the letter-and-addition unit as `L DD` (with a space), the addition-only unit as `LDD`. The two rows have different coordinates and different address ids.
- Kliko compares the data API's field with the letter and addition joined and with spaces and hyphens removed, so both rows match either unit. Two matching rows are "not found", by design. The portal reaches the unit through the bare number's list, and shows it with no days.

Answering a unit the portal shows with "not found" is a wrong answer (team-lead's decision, 17 December 2026), so Albrandswaard was left out: 4 units the portal shows were not matched exactly by the data API's rows (4 of 20 sampled units with an addition). The SDK now tells the two kinds of unit apart by how the data API writes them (see "How the data API writes a unit").

**Albrandswaard's run under that rule.** 17 December 2026, seed 941629687, `KLIKO_LIVE_SAMPLES=30`, on a local run only; all 10 tests passed:

| Sample | Tried | Next year | Empty on both | Same days as the portal (homes with days) | Portal finds, Kliko misses |
| --- | --- | --- | --- | --- | --- |
| Albrandswaard, random homes | 30 | 24 | 6 | 24 | 0 |
| Albrandswaard, units with a letter | 10 | 1 | 9 | 1 | 0 |
| Albrandswaard, units with an addition | 10 | 0 | 10 | 0 | 0 |
| Albrandswaard, units with a letter and an addition | 10 | 0 | 10 | 0 | 0 |

The units Kliko had missed are now found, and are empty on both sides, as the portal shows them. No home had this year only or resolved at another collector, and no home's days differed from the portal's. Albrandswaard's neighbours are the BAR run's (refused 4 of 4 each).

**Pacing.** The opt-in shapes pass (`KLIKO_LIVE_SHAPES=1`) first asked about 30 numbers in 35 seconds, and the data API answered 429 (too many requests). It was stopped. Every diagnostic lookup now waits 3 seconds, the floor under 21south's conditions, and any further 429 stops the pass at once, before a retry.

### Empty calendars

**The owner's decision (17 December 2026): accepted**, as for RMN and Assen. Barendrecht had 2 of 60 homes empty on both sides (0 of 30 random homes, 2 of 10 units with a letter and an addition), and Ridderkerk 31 of 60 (5 of 30 random homes, and every sampled unit with an addition). The run cannot tell shared containers from an unpublished calendar, so `emptyCalendar` stays `Unproven`: those homes get the lasting answer that Kliko cannot read this calendar, with the issues link, never "no pickups". The decision may be revisited.

**Albrandswaard: the owner's decision (17 December 2026): accepted**, the same way. In its run 35 of 60 homes were empty on both sides (6 of 30 random homes, 29 of 30 units). The run cannot tell shared containers from an unpublished calendar, so `emptyCalendar` stays `Unproven`: those homes get the lasting answer that Kliko cannot read this calendar, with the issues link, never "no pickups". The decision may be revisited.

## Gemeente Leiden (`gemeente-leiden`): Leiden 0546, admission run passed on 27 December 2026

The owner accepted its tree-only share and the empty bound that follows from it on 28 December 2026 (see "Tree-only homes" below).

### Sources

- **The organisation id, `452048812597352136`.** No official Leiden page publishes it, and Kliko did not derive it from the portal or the app. It comes from the public GitHub project GraafG/assen-afvalmonitor, at commit `8b96f8616a9f9a326732b682715fca9d9d26eb39` (24 December 2026). In `docs/api.md`, the table "Organisation IDs" has the row `` `452048812597352136` | Leiden ``, beside the ids Kliko already uses for Assen, BAR-Afvalbeheer, Nijkerk, RMN, Groningen, BAT, Utrecht and Breda, which all match. The table was added on 3 June 2026 (commit `db0748e9`). It was read on 25 December 2026 through GitHub's API; none of that project's code was run.
  - The owner decided on 24 December 2026 that Leiden may be added if the id is published on GitHub. The admission run is what confirms it: every sampled home must resolve under this id with Leiden's CBS code, and every neighbour must be refused.
- **The stream codes `REST`, `GFT`, `PAPIER` and `KERSTBOOM` were assumptions until the pairing survey of 27 December 2026.** At the 3 homes it could compare, no other code was dated, and each fell on exactly the days of one portal name: `REST` on "Restafval" (27 of 27 days), `GFT` on "Groente, fruit en tuinafval" (25 of 25), `PAPIER` on "Papier" (13 of 13), `KERSTBOOM` on "Kerstboom" (1 of 1). A fourth home's portal page opened its calendar in one step, which the test could not read yet. The tree code's pairing rests on that one day; the admission run below then compared every tree day with the portal. No other source names Leiden's codes: GraafG's documentation lists codes for Assen only, and no Leiden page names BurgerPortaal's codes. Leiden's run accepts no unmapped code (`KNOWN_UNMAPPED_BY` in `test/labels.ts`), so a new code fails it.
- **Which bin each stream goes in:** Leiden's Verzameluitvoeringsbesluit (CVDR671427), Besluit IV. GFT, paper and residual waste each have their own minicontainer. Residual waste takes plastic, cans and drink cartons too, which are sorted out afterwards (gemeente.leiden.nl, "Restafval en plastic").
- **Put-out rules** (gemeente.leiden.nl, read on 24 December 2026). Bins: on the collection day, before 7.00 ("Ophaalschema afval"). Christmas trees: on the listed day, before 7.30, at the residual-waste container or the minicontainers' spot ("Ophalen van kerstbomen").

### Admission run (27 December 2026): passed

`KLIKO_LIVE_SAMPLES=30`, seed 2712546, at `f495175c`, counts only. Compared per home with 21south's portal for Leiden (`/p/leiden/landing/`, read by `test/oracle.ts`), days and streams, from today.

| Sample | `holds` | Homes | Bins in 2027 | Bins this year only | Tree day only | Nothing listed | Same as the portal |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Random homes | 76,701 | 30 | 7 | 0 | 23 | 0 | 30 of 30 |
| Units with a letter | 11,352 | 10 | 2 | 0 | 8 | 0 | 10 of 10 |
| Units with both | 1,658 | 10 | 0 | 0 | 10 | 0 | 10 of 10 |
| Units with an addition (`KLIKO_LIVE_SAMPLES=18`) | 6 | 6 | 0 | 0 | 6 | 0 | 6 of 6 |
| **All** | | **56** | **9** | **0** | **47** | **0** | **56 of 56** |

- The admission run skipped the units with an addition: Leiden has only 6 addresses with one and a postcode, fewer than the 10 it asks for. They were sampled an hour later at the same seed, 6 draws.
- No home was missed, placed elsewhere or failed; no code was unmapped. 21south refused nothing.
- Neighbours: Leiderdorp (0547), Oegstgeest (0579), Voorschoten (0626) and Zoeterwoude (0638) were each 4 of 4 not found at Leiden's organisation. This and the 56 resolved homes confirm the organisation id.
- Three smaller runs came first, the same day: two stopped on the test's own portal reader (Leiden names neither its calendar nor its group as others do), the third is the pairing survey above. A run of 4 homes (seed 2026122706) then read both of the portal's layouts, 4 of 4 the same.
- **Most of Leiden has no bin day at 21south.** 23 of 30 random homes list only the Christmas-tree day. Nothing points to days still to be published: all 6 random homes with a December day also have 2027 days, and none has December days alone. Were 2027 missing at many homes, some would show December days only. It does not rule out that the portal lacks a home's bins in both years. Leiden's tree page speaks of underground containers for residual waste ("Ophalen van kerstbomen"), but the portal does not say per home which it uses.

### Tree-only homes

BurgerPortaal lists days from today only. So on 27 December, a home whose 2027 bins are not published yet but which has a tree day in January reads the same as a home with no bins: tree-only (`seasonalOnly`). The owner allows tree-only homes if the portal shows the same for them (24 December 2026), so there is no limit on them. Leiden's run makes the difference visible instead (`test/treeOnly.ts`):

- Every answer for a Leiden home with no regular bin day ahead says Kliko can confirm none (`no_bin_day_confirmed`; the registry's `treeDayOnly`, the owner's decision of 25 December 2026), never that nothing goes out. A home that lists nothing at all stays the collector's "no days" answer (`emptyCalendar` is `Unproven`).
- A home with a bin day left in December and none in 2027 fails the run.
- Each sample reports, for its homes with bins, how many have December days, how many have 2027 days, and how many have both.
- Each sample reports its tree-only homes per stratum. The owner has seen it: 23 of 30 random homes, recorded on 28 December 2026 in `TREE_ONLY_SEEN`. An offline guard (`leiden.test.ts`) fails without that record.
- In mid-January, rerun with the same seed and sample size. That is the same homes only if each area's `draws`, `holds` and `drawn` lines match 27 December's; otherwise it is a fresh sample. Homes are never recorded. After its tree day a tree-only home lists nothing and reads as `emptyOnBoth`, so compare `seasonalOnly + emptyOnBoth` per stratum on 27 December with `emptyOnBoth` and `seasonalOnly` in January. A home that is still empty once 2027 is published counts against the empty share recorded from 27 December.
- **The empty share (the owner's decision, 28 December 2026): the run's tree-only shares.** The run recorded no home without any day. Once the tree days have passed, each tree-only home lists nothing, so about 23 of 30 random homes will be empty on both sides and hear that Kliko can't read the calendar. `test/emptyShare.ts` therefore records 23 of 30 random homes, 8 of 10 units with a letter, 6 of 6 with an addition and 10 of 10 with both. The price: with these shares the live test passes at any sample size even if every sampled Leiden home is empty, so it cannot see Leiden's calendar disappear.

## Gemeente Nijkerk (`gemeente-nijkerk`): Nijkerk 0267, left out

**Left out (`excluded`).** The admission run of 17 December 2026 failed (see "Admission run" below). The code table stays in the registry, and so does the oracle in the live test, for a later admission.

### Sources

- **The organisation id, `138204213565304094`.** No official Nijkerk page publishes it. It comes from two public Home Assistant integrations, and Kliko did not derive it from the portal or the app:
  - pippyn's Home-Assistant-Sensor-Afvalbeheer, `custom_components/afvalbeheer/const.py`, `BURGERPORTAAL_COLLECTOR_IDS['nijkerk']`: `'nijkerk':          '138204213565304094',`
  - xirixiz's homeassistant-afvalwijzer, `custom_components/afvalwijzer/const/const.py`: `"nijkerk": "138204213565304094",`
  - The owner approved admitting Nijkerk on this provenance on 17 December 2026. The live run confirms it: every sampled home resolved under this id with Nijkerk's CBS code, and every neighbour was refused.
- **Nijkerk's page** (`www.nijkerk.eu/afvalkalender`, read on 17 December 2026). It links the app "Afval in Nijkerk" (`nl.qubz21.burgerportaal.nijkerk.prod`, 21south's BurgerPortaal app) and one printed calendar for the whole municipality per year (PDFs "Afvalkalender 2026" and "Afvalkalender 2027"). It links no web portal and no calendar per address.
- **Afvalstoffenbesluit 2014** (CVDR336045, version 4, in force since 9 October 2026), under the Afvalstoffenverordening (CVDR2803, version 4, whose art. 20 leaves days and times to the college). Remondis Nederland B.V. is the inzameldienst (art. 2.1).

### Code table

The data API dates five codes for Nijkerk homes: `REST`, `GFT`, `PMD`, `KST` and `KCA`. Each is mapped, from the Afvalstoffenbesluit unless noted:

- `REST` is `GREY`: residual waste goes in a grey minicontainer or in Nijkerk's own bags (art. 4.2 a).
- `GFT` is `GREEN`: GFT goes in a minicontainer (art. 4.1).
- `PMD` is `PACKAGES`: plastic packaging, drink cartons and tins (art. 3 e), in a PMD container or a PMD bag (art. 4.3).
- `KST` is `TREE`: Nijkerk's printed calendar has "Ophaaldag kerstbomen … op de vaste inzameldag".
- `KCA` is `MOBILE_DROP_OFF`: chemical waste "mag … niet aan de openbare weg worden aangeboden, maar moet persoonlijk worden overhandigd bij de chemokar of bij de milieustraat" (art. 6.2 g).

### Put-out time: none

There is no put-out rule for any stream, GFT included. This is team-lead's decision of 17 December 2026.

Art. 7 a says bins must be out before 7.30 on the day (June to August: 6.30). Art. 7 b allows "inzamelmiddelen anders dan huisvuilzakken" from 20.00 the evening before. But residual waste and PMD may go out in bags (art. 4.2 a, 4.3), which the evening-before rule leaves out. A GFT bin may stand in a shared enclosure on public ground (art. 5.3 b). So no one rule holds for every address. Breda has none for the same reason. The printed calendar's own wording is not used.

### The oracle: Nijkerk's printed calendar (the owner's decision, 17 December 2026)

Nijkerk publishes no calendar per address that Kliko could compare with: only the app, and one printed calendar for the whole municipality. **The owner's decision (17 December 2026):** the oracle is that printed calendar's week pattern. Each ISO week has one stream on every home's fixed weekday ("vaste inzameldag"). The calendar also has a table of holidays and their Saturday replacements, weekly GFT in the dotted summer weeks, the Christmas trees in week 2, and the chemical-waste truck's six Mondays, the same for every home.

`test/weekPattern.ts` holds all of it, transcribed by hand from "Afvalkalender 2027", downloaded and read on 17 December 2026. Week 53 of 2026 holds Friday 1 January 2027, which moves to Saturday 2 January. Its stream (GFT) comes from "Afvalkalender 2026", the PDF the same page links, read the same day.

**Summer GFT: the dots from week 22, cut by the legend at 31 August (the owner's decision, 18 December 2026, reading a).** The PDF dots every day from Monday 31 May to Friday 3 September as weekly GFT. Its legend reads: "Het gft-afval (groene afvalcontainer) wordt in de maanden juni, juli en augustus elke week opgehaald". The two disagree at both ends, and the owner chose:

- **The start follows the dots.** Weekly GFT begins in week 22, so Monday 31 May 2027 is in, although it is in May.
- **The end follows the legend.** Weekly GFT ends on Tuesday 31 August, so Wednesday 1 to Friday 3 September are out, although they are dotted.

The limit: on these two boundaries the oracle agrees with the data API by the owner's choice. In the first run every Monday home had 31 May, and every difference was a missing 1–3 September GFT day. So the oracle is not independent there, only everywhere else.

**Units with an addition that have no days (the owner's decision, 18 December 2026): accepted**, as for Albrandswaard and Goirle. BurgerPortaal lists no day for them. With `emptyCalendar: "Unproven"`, Kliko answers them "unavailable" (it cannot read this calendar right now), never "no pickups". The live test counts them apart (`emptyUnreadable`) and bounds them in that stratum only (`test/emptyShare.ts`, see "Homes with no days: the live test's bound"). The share is the first run's 3 in 10 plus the margin, and the admission run is to record its own. Any other home with no days fails. Every home that has days must still match the printed calendar exactly.

For every sampled home, the test requires all of the following:
- its days on one weekday (more than one fails, and the oracle never picks one);
- every printed week's stream on that weekday, or on its listed replacement Saturday;
- the chemical-waste days exactly;
- no other day.

Days are compared within the days Kliko was asked for. A home with no days left in the year gets its weekday from its days in the next year (Monday to Friday, fixed-day streams aside). It passes only when that is exactly one weekday with no printed day left. Otherwise it fails. From 1 January 2028 the live test fails as "due" before asking anything, until the next printed calendar is transcribed.

**Its limit:** the printed calendar names no address. The home's weekday comes from Kliko's own days, so the oracle cannot check that the weekday is the right one.

### Admission run

Run on 17 December 2026 under `locks/burgerportaal`, locally only, at 21:44. How it was made, so the next run can repeat it:

- **Nijkerk in `served`, in the local working copy only.** The entry had `served: [{ code: "0267", name: "Nijkerk" }]` and no `excluded`, the code table above and no put-out rule. The live test only samples served municipalities.
- **The environment.** `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=<a scratch file>`, with `BURGERPORTAAL_API_KEY` loaded from a local `.env` in the same shell. `KLIKO_LIVE_ADMIT=1` was set too, but it has done nothing since it was removed on 17 December.
- **The command.** `bunx vitest run packages/burgerportaal/test/live.test.ts -t 'gemeente-nijkerk'`. That gives 30 random homes and 10 units in each of the three unit strata, 60 in all, plus the four neighbours.
- **The pause.** `PACE` was 3 seconds. The next run sets it to 5 seconds in the working copy only, never committed, and runs at a quiet hour away from the 02:00 nightly check.
- **The surveys before it.** Two earlier surveys of 4 homes each read the codes.

Counts only:

- **Refused with HTTP 429: 9 of 60 homes, each twice** (6 random homes, 2 units with a letter, 1 with a letter and an addition). The run stopped there and was not repeated. The next run is to pause 5 seconds, at a quiet hour.
- **Placed elsewhere or not found: 0.** Every home resolved under Nijkerk's id with CBS code 0267.
- **Neighbours: 16 of 16 refused** (Putten, Barneveld, Amersfoort and Bunschoten, 4 each).
- **Unmapped codes: none.**
- **No days in Kliko: 3 of 10 units with an addition.** The printed calendar gives every home days, so these fail.
- **Compared with the printed calendar: 48 homes.** 29 were exactly equal, every stream and day, including the holiday Saturdays, the trees and the chemical-waste Mondays. The other 19 differ in one way only: the GFT day of week 35 is missing.
  - The printed calendar dots every day from Monday 30 August to Friday 3 September as weekly GFT, while its legend says "in de maanden juni, juli en augustus".
  - The data API appears to end weekly GFT on 31 August, so homes collected from Wednesday to Friday lack it.
  - Which source is right was with the owner. The owner's decision of 18 December 2026 (above): the dots from week 22, cut at 31 August.
- In this run 2 January was compared by day only. Its stream, from the 2026 PDF, went into the oracle after the run.

### The data disagreed between runs on 17 and 18 December 2026; recheck on 21 December

Three runs of the 30 random homes, each drawing its homes from its own seed (`KLIKO_LIVE_SEED`, printed by the run), so each compared **different homes**. Each ran under `locks/burgerportaal` with Nijkerk in `served` in the working copy only:

| Run | Seed | Pause | HTTP 429 | Equal to the oracle | GFT in week 35 differs | No days |
| --- | --- | --- | --- | --- | --- | --- |
| 17 December, 21:44 (the admission run above, oracle without the 31 August cut) | 1631543377 | 3 s | 6 | 21 of 24 compared | 3 lack it | 0 |
| 18 December, 07:36 (cut at 31 August) | 2939560511 | 5 s | 0 | 16 of 30 | 14 have an extra | 0 |
| 18 December, 07:41 (cut at 31 August, weekday named) | 289451149 | 5 s | 0 | 20 of 27 compared | 7 have an extra: 5 Wednesday, 2 Thursday | 3 |

The 3 homes without days at 07:41 came in a run of different homes, where neither earlier run had an empty home. That shows a disagreement between samples, not a change.

**What the counts show, and what they do not.**

- On 17 December the oracle expected GFT on every day of week 35, as the dots show. Over all 48 compared homes, 29 matched and 19 lacked a GFT day there. About 3 in 5 homes are collected Wednesday to Friday, so roughly 10 of the 29 matching homes had GFT on 1–3 September then too.
- On 18 December homes with GFT on 1 and 2 September appeared again.
- So the data API may list the September GFT day for some routes and not for others, rather than having changed overnight.
- The 31 August cut in the owner's decision above therefore rested on an uncertain reading of the 17 December run. Which homes lack the day, and whether Friday homes have 3 September, is not known: before these changes a weekday was named only for homes that differed.

**Team-lead's decision (18 December 2026).** Nijkerk is not admitted until BurgerPortaal's 2027 data is consistent between runs, and neither the oracle nor the acceptance changes on these counts.

### Recheck on 21 December 2026

**Nijkerk stays excluded.** The live test failed. The first run used seed `21261221`, with 5 seconds between homes. It sampled 30 homes, 7 with a letter or addition. The test enabled Nijkerk in a local working copy only.

| Fixed weekday | Matches the printed calendar with the 31 August cut | Extra GFT day in week 35 |
| --- | ---: | ---: |
| Monday | 9 | 0 |
| Tuesday | 4 | 0 |
| Wednesday | 0 | 5 |
| Thursday | 0 | 4 |
| Friday | 7 | 0 |

One home had no schedule and could not be compared. The report does not say whether it was a plain address or a unit. The data API returned 89 HTTP 200 responses, one 204 and one 429. Requests stopped at the first 429. The second run with the same seed did not start, so consistency between runs remains unproven.

In this sample, the data API listed GFT on 1 and 2 September and omitted it on 3 September. Keep the 31 August cut and the admission rules unchanged.

### The printed calendar re-read on 26 December 2026

"Afvalkalender 2027", as linked from `www.nijkerk.eu/afvalkalender`, was downloaded once and read again on 26 December 2026. Its SHA-256 is `3d365e9b478a18734a77f347e4a8e6a40c38cbadb7728bdcdc4baab8f928c8bf`.

- The summer GFT dots run to Friday 3 September. September's first row has a dot on Wednesday 1, Thursday 2 and Friday 3.
- Monday 30 August to Friday 3 September all fall in ISO week 35. So no transcription error and no week-number error explains the difference.
- `test/weekPattern.ts` follows the owner's reading (a), the cut at 31 August, as written.
- Neither reading matches the data API. On 21 December all 9 Wednesday and Thursday homes listed GFT on 1 or 2 September, which the cut leaves out. All 7 Friday homes lacked it on 3 September, which the dots include.
- Following the dots would be an owner decision, not a correction, and it would still fail on the Friday homes.

Nijkerk stays left out. Nothing here changes the oracle or the admission rules.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Seasonal only | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Assen | 0106 | 2312244 | 25 | 25 | 21 | 0 | 4 | 0 | 0 | 0 | 21 | Passed |
| Tilburg | 0855 | 2312244 | 25 | 25 | 15 | 0 | 0 | 10 | 0 | 0 | 25 | Passed |
| Oisterwijk | 0824 | 2312244 | 25 | 25 | 25 | 0 | 0 | 0 | 0 | 0 | 25 | Passed |
| Baarn | 0308 | 2312244 | 25 | 25 | 24 | 0 | 1 | 0 | 0 | 0 | 24 | Passed |
| Houten | 0321 | 2312244 | 25 | 25 | 20 | 0 | 0 | 4 | 0 | 0 | 24 | Passed |
| Albrandswaard | 0613 | 2312245 | 30 | 30 | 21 | 0 | 9 | 0 | 0 | 0 | 21 | Passed |
| Ridderkerk | 0597 | 2312245 | 30 | 30 | 16 | 0 | 1 | 13 | 0 | 0 | 29 | Passed |
| Altena | 1959 | 2312245 | 30 | 30 | 26 | 0 | 4 | 0 | 0 | 0 | 26 | Passed |
| Moerdijk | 1709 | 2312245 | 30 | 30 | 28 | 0 | 0 | 2 | 0 | 0 | 30 | Passed |
| Soest | 0342 | 2312245 | 30 | 30 | 27 | 0 | 2 | 1 | 0 | 0 | 28 | Passed |
| Zeist | 0355 | 2312245 | 30 | 30 | 22 | 0 | 4 | 4 | 0 | 0 | 26 | Passed |
| Goirle | 0785 | 2312246 | 40 | 40 | 33 | 0 | 0 | 7 | 0 | 0 | 40 | Passed |
| IJsselstein | 0353 | 2312246 | 40 | 40 | 32 | 0 | 8 | 0 | 0 | 0 | 32 | Passed |
| Barendrecht | 0489 | 2312247 | 55 | 55 | 32 | 0 | 1 | 22 | 0 | 0 | 54 | Passed |
| Breda | 0758 | 2312247 | 55 | 55 | 30 | 0 | 25 | 0 | 0 | 0 | 30 | Passed |
| Nieuwegein | 0356 | 2312247 | 55 | 55 | 30 | 0 | 6 | 19 | 0 | 0 | 49 | Passed |

Seasonal only is homes whose only days are seasonal rounds (the Christmas-tree round); Same days compares Kliko's days with the portal's for every home.

## Utrecht and Groningen: what 2026 showed, 27 December 2026

Counted while the portal still listed 2026 (it goes back to January 2026), because this can't be read once 2026 is gone. Both cities stay under `excluded`. Seed 271202, 60 homes per city, counts only, read from the portal for all of 2026 and 2027 and from Kliko from today on. The survey itself is not in the repository. No lookup failed.

| Utrecht (0344) | Homes | Bins in both years | Bins in 2026 only | Christmas tree only | Nothing listed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Random homes | 30 | 17 | 0 | 7 | 6 |
| Units with a letter | 10 | 9 | 0 | 0 | 1 |
| Units with an addition | 10 | 9 | 0 | 0 | 1 |
| Units with both | 10 | 5 | 1 | 0 | 4 |
| **All** | **60** | **40** | **1** | **7** | **12** |

| Groningen (0014) | Homes | Bins in both years | Bins in 2027 only | Bins in 2026 only | `KCA` and tree days only | Nothing listed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Random homes | 30 | 23 | 2 | 3 | 2 | 0 |
| Units with a letter | 10 | 6 | 1 | 3 | 0 | 0 |
| Units with an addition | 10 | 8 | 0 | 0 | 2 | 0 |
| Units with both | 10 | 4 | 0 | 1 | 3 | 2 |
| **All** | **60** | **41** | **3** | **7** | **7** | **2** |

- **Kliko shows the same as the portal at all 120 homes.** Both read 21south's data, so a day missing there is missing from both.
- **Utrecht's `KERST` is confirmed.** All 94 tree days, at 47 homes, fall in 11 to 22 January 2027, the period utrecht.nl gives ("Ophalen kerstbomen").
- **Utrecht, bins that stop: 1 of 60 in this table, 2 of 60 by the admission rule.** One home has residual waste and paper in 2026 and neither in 2027. One unit with a letter has a bin day in 2027, but none of any kind after January; the admission rule counts that as "this year only" too. One unit with a letter also loses its paper round; the counts don't say whether that is the same home. On 15 December the rule counted 3 of 56.
- **Groningen, bins that stop.** All 7 homes had paper only, and its last day in 2026 had already passed. Each still has some day in 2027, but no bin day. This is not the count of 17 December: those 6 homes had paper through December. Here the month of the last paper day was not recorded, so a round that ended earlier in 2026 can't be told from one that waits for its 2027 dates.
- **What the counts can't tell.** A home that uses shared containers looks the same as one whose calendar is missing: the portal lists nothing for either. No portal calendar was unreadable, and no address failed to resolve.
- **`holds` per sample** (random, letter, addition, both), for a rerun at the same seed: Utrecht 202,103, 16,682, 13,641 and 690; Groningen 139,758, 22,315, 16,966 and 2,301. Compare only if they match.
- **Empty and seasonal homes in January.** Once 2026 is gone, a home whose bins stopped looks like one that never had any. Compare a January run with these counts.
