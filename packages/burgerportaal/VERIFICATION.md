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
- **Minimal anonymous sign-ups.** One account per isolate, made on the first lookup that needs one. Its ID token (an hour) is kept in a `SynchronizedRef` and renewed with the refresh token five minutes before it expires; a new account only when Google refuses the refresh token. After a failed sign-in (a refusal, a 429, a timeout, or a lookup interrupted while signing in) every lookup fails at once for a minute, or for a 429's `Retry-After` when longer, instead of asking again. A sign-up is never retried after a timeout or a broken connection, since the account may have been made, and a 429 from Google is never retried. A token BurgerPortaal refuses after renewal starts the same cooldown, so a lasting refusal costs no refresh per lookup. Four concurrent cold lookups make one sign-up (tested). Never a sign-up per lookup (`src/operations/token.ts`; `test/http.test.ts` counts them). Live tests are paced.
- **Never logged:** the token, the anonymous account's uid, BurgerPortaal's `addressId`. The uid is not even read.
- **Exact addresses.** Postcode, number, letter and addition, or "not found". Never the last row of the list, the way the Home Assistant source does.
- **An empty calendar is never "no pickups" until proven.** An address with no pickup at all is unavailable until the registry's `emptyCalendar` says `NoKerbside` for that organisation, which the live test must prove first.
- **The day is an Amsterdam day, checked.** A pickup's `collectionDate` must be midnight UTC of the day its `year`, `month` and `day` name; anything else fails the answer, so a time-zone shift is never every day off by one.
- **Oisterwijk moves to BAT on 4 January 2027**: a dated switch (Afvalstoffendienst, on Opzet, hands over on 3 January; BAT starts on the 4th), added with BAT's admission.
- **Admission: 30 random homes per municipality against an independent oracle**, never the same API.

## Paused (the owner's decision, 16 December 2026)

The owner raised a concern about access to BurgerPortaal's API and decided not to go ahead for now. The code is merged but switched off in code, not by a missing secret: `Registry.paused` holds the pause.

- **Answers.** While paused, `collectors` yields no collector, with or without `BURGERPORTAAL_API_KEY`. Every municipality below is answered as not covered, and nothing is asked of BurgerPortaal or of Google's sign-in hosts. `client.test.ts` checks this with a key set: 0 collectors, 0 requests.
- **Nightly check.** The live test skips as a whole, even with `KLIKO_LIVE=1`; it cannot fail on a missing key. The project stays in `live.yml`. The `BURGERPORTAAL_API_KEY` secret is set (16 December 2026), but nothing uses it while paused.
- **Admissions while paused.** A local run with `KLIKO_LIVE_ADMIT=1` lifts the live test's skip, so a municipality can be proven before unpausing. Only the live test reads it; `collectors` in `src` stay paused, and no workflow sets it (`test/pause.test.ts` checks both).
- **README.** The coverage list shows RMN's municipalities as "paused (not served)", not counted in the totals.
- **Turning it on** is a change that sets `paused` to `null`, after every item under "RMN: before unpausing" below.

## The organisations

The organisation ids are the ones 21south's apps and portal use, as published in the Home Assistant source, checked against the live API on 15 December 2026: five anonymous accounts in all (four survey runs, and one check of the current sign-in endpoint with the key in a header, which also renewed its token once), and at most seven requests to the data API per organisation (BAT: seven; Breda and RMN: five; the others three):

| Organisation (registry id) | Municipalities (CBS) | `0000ZZ 1` | One random home: municipality | Pickups listed (of which 2027) | Codes seen |
| --- | --- | --- | --- | --- | --- |
| BAR-Afvalbeheer (`bar-afvalbeheer`) | Barendrecht 0489, Albrandswaard 0613, Ridderkerk 0597 | `[]` | 0489 = PDOK's | 80 (77) | `MAAS` |
| Gemeente Assen (`gemeente-assen`) | Assen 0106 | `[]` | 0106 | 56 (51) | `PAPIER`, `PMD` |
| BAT (`bat`) | Tilburg 0855; Oisterwijk 0824 from 4 January 2027 | `[]` | 0855; 0824 | Tilburg: 56 (53); a Tilburg flat: 1 (1); Oisterwijk: 78 (78, January to December 2027 only) | `REST-GFTe`, `PAPIER-PMD`, `KERSTBO`; Oisterwijk `REST-O`, `GFT-O`, `PAPIER-O`, `PMD-O` |
| Gemeente Breda (`gemeente-breda`) | Breda 0758 | `[]` | 0758 | 68 (65) | `GFT+E`, `OPK`, `PBD` |
| Gemeente Groningen (`gemeente-groningen`) | Groningen 0014 | `[]` | 0014 | a flat: 12 (12) | `KCA`, `KERSTBOMEN` |
| RMN (`rmn`) | Baarn 0308, Bunnik 0312, IJsselstein 0353, Nieuwegein 0356, Soest 0342, Zeist 0355 | `[]` | 0356 | a home: 69 (66); a flat: none (204) | `REST`, `GFT`, `PAPIER`, `Grof Groen` |
| Gemeente Utrecht (`gemeente-utrecht`) | Utrecht 0344 | `[]` | 0344 | 55 (52) | `GFT`, `KERST` |

- **What the answers look like.** The address lookup lists every unit under a number (1 to 22 rows in the sample), the letter or addition in one field: `""`, a letter (`A`), or a number (`1`, `12`). The calendars listed 475 pickups. The 272 whose time was printed were all at `T00:00:00.000Z`, and all 420 whose date was compared with their `year`, `month` and `day` agreed. Each calendar ran to December 2027 (Oisterwijk's from January 2027). The first listed day is today or later: in 6 more Utrecht homes the first day was today in 1 and later in 5, and in 26 homes compared with 21south's own portal the API listed none of the 7 earlier December days the portal still shows.
- **Flats.** A flat with shared containers had only seasonal entries (a Christmas-tree day, a chemical-waste drop-off) or none at all (204). Groningen's `KCA` is a drop-off point at a shopping centre at set times, not a pickup at the door.
- RMN's members are the six on rmn.nl's own "Over ons" page. BAT's area beyond Tilburg and Oisterwijk is not yet checked. CBS codes are checked against PDOK in each admission.
- **Not in Kliko yet, all fifteen.** Ridderkerk is listed as left out under HVC (Opzet), because BAR-Afvalbeheer collects there; Oisterwijk as left out under Afvalstoffendienst (Opzet) from 4 January 2027. Both move here with their organisation's admission.

## Admission

Per organisation, in its own change, with the shared PDOK sampler and paced requests: 30 random homes per municipality; every one resolves at this organisation with its own municipality's CBS code and nowhere else; next year's calendar is present; no home has this year only; every sampled home's days equal those of an independent oracle that shares no code or transport with the SDK; every dated code is mapped or knowingly left as "check with your collector"; and, before `emptyCalendar` becomes `NoKerbside`, each sampled home without pickups is shown to have none in the oracle either, while its neighbours' calendars are published. The oracle is to be agreed with the owner (candidates: the public portal's own pages, and breda.nl's own form for Breda).

## RMN (`rmn`)

**Status: proven on 16 December 2026, paused** (see "Paused" above): the six members, and Houten from 1 January 2027, are in `served` but answered as not covered until BurgerPortaal is unpaused. See "Before unpausing" below.

### Municipalities

- The six members on rmn.nl's own "Over ons" page: Baarn (0308), Bunnik (0312), IJsselstein (0353), Nieuwegein (0356), Soest (0342) and Zeist (0355).
- **Houten (0321) from 1 January 2027.** rmn.nl/houten: "Vanaf 1 januari 2027 verzorgt RMN de afvalinzameling in gemeente Houten. Tot en met 31 december 2026 blijft de huidige afvalinzamelaar het afval ophalen". The same page names that collector as PreZero. Kliko does not cover Houten today: it is in no registry, and Opzet's `prezero` deployment does not list it. So it is a plain dated start (`starts`, first day 2027-01-01). Before that day RMN's days are never shown, and PreZero is named, with Houten's own calendar page (`houten.nl/afval/afvalkalender`, which points to MijnAfvalwijzer) as where to look. It was admitted on the condition that BurgerPortaal already lists Houten addresses with 2027 days. It does: 25 of 30 random Houten homes have them (see below).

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

Run on 15–16 December 2026 under `locks/burgerportaal`, with `KLIKO_LIVE_SAMPLES=30` and the shared oracle (`test/oracle.ts`), which reads RMN's portal at `p/rmn` without the SDK. These are counts only.

- **Result:** 56 tests passed, 0 failed.
  - 24 of those 56 were repeats. The live test then ran each neighbour check once per served municipality (7 × 4 = 28 checks), not once per organisation.
  - The test now runs them once per organisation. Counted that way, the run is 32 passed and 0 failed: 7 random samples, 21 unit strata and 4 neighbour checks.
- **How homes were compared.** A home counted under "same days" was compared day by day and stream by stream, from today on (for Houten, from 1 January 2027). A home with no days on either side is counted apart.

Random homes, 207 in all:

| Municipality | Homes | With a letter or addition | Next year's days | Only the yearly tree day | Same days as the portal | No days on either side | Not found in Kliko, nor on the portal (plain / unit) | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baarn (0308) | 29 | 4 | 27 | 0 | 27 | 2 | 0 / 0 | 0 |
| Bunnik (0312) | 30 | 7 | 27 | 0 | 27 | 3 | 0 / 0 | 0 |
| IJsselstein (0353) | 28 | 1 | 21 | 0 | 21 | 7 | 0 / 0 | 0 |
| Nieuwegein (0356) | 30 | 8 | 17 | 9 | 26 | 4 | 0 / 0 | 0 |
| Soest (0342) | 30 | 5 | 25 | 1 | 26 | 4 | 0 / 0 | 0 |
| Zeist (0355) | 30 | 9 | 30 | 0 | 30 | 0 | 0 / 0 | 0 |
| Houten (0321) | 30 | 7 | 25 | 5 | 30 | 0 | 0 / 0 | 0 |

Units with a letter, an addition or both, 174 in all (each stratum takes what PDOK has, at most 10):

| Municipality | Letter | Addition | Both | Same days as the portal | No days on either side | Not found in Kliko, nor on the portal | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baarn (0308) | 10 | 2 | 5 | 13 | 4 | 0 | 0 |
| Bunnik (0312) | 9 | 10 | 10 | 16 | 13 | 0 | 0 |
| IJsselstein (0353) | 10 | 0 | 10 | 5 | 15 | 0 | 0 |
| Nieuwegein (0356) | 10 | 10 | 10 | 20 | 10 | 0 | 0 |
| Soest (0342) | 10 | 6 | 10 | 12 | 14 | 0 | 0 |
| Zeist (0355) | 10 | 10 | 9 | 21 | 8 | 0 | 0 |
| Houten (0321) | 10 | 6 | 7 | 23 | 0 | 0 | 0 |

- **Every unit not counted as "same days" had no days on either side.** That is 64 of 174 units and 20 of 207 random homes. Kliko and the portal agree on these: neither lists a day.
  - Kliko answers such an address as "unavailable" (`emptyCalendar: "Unproven"`), never as "no pickups" and never as "not found".
  - The share is high among units, from 0 of 23 in Houten to 15 of 20 in IJsselstein. These are most likely flats that use shared containers, though the counts cannot show that.
- **"Not found".** No sampled address, plain or unit, was "not found" in Kliko: 0 of 381.
  - No home was answered by another organisation.
  - No home the portal knows was missed by Kliko.
  - No home Kliko found was unknown to the portal.
- **Fewer than 30 random homes in Baarn (29) and IJsselstein (28).** The shared sampler (`LiveSample.randomAddresses`) made one PDOK draw per home then and skipped a draw that failed or came back empty, without an error or a retry (since #123 it draws again and fails a sample it cannot fill). Baarn lost 1 draw that way and IJsselstein 2. No lookup failed: every home drawn was classified. A capped rerun tops these two up to 30 (see "Rerun" below).
- **Next year.** No sampled home had days this year but none in 2027: `thisYearOnly` is 0 in every row. Houten's homes already have RMN days from 2027, so Houten is admitted with its start on 1 January 2027.
- **Neighbours.** RMN's API refused all 4 sampled homes in each of Utrecht (0344), De Bilt (0310), Amersfoort (0307) and Lopik (0331).
- **Codes.** The only unmapped code seen was `Grof Groen`, as expected (the portal's "Kerstboom", now its label).
- **The oracle on RMN's portal.** RMN's portal differs from Utrecht's in two ways. Both are handled in `test/oracle.ts` (#120):
  - It has no group step.
  - It refuses a letter or an addition in its address form. The oracle takes the unit from the bare number's unit list instead.
  - The first 30-home run, made before that change, failed 2 Bunnik and 4 IJsselstein units as "the portal does not know an address Kliko found". The whole admission was rerun after the change.

### Before unpausing

Every item must be done, in a reviewed change, before `Registry.paused` is cleared:

- [ ] **A fresh admission.** 30 random homes per municipality, plus the unit strata, under the shared oracle now on main (#120), with its default pace and under `locks/burgerportaal`, run locally with `KLIKO_LIVE=1 KLIKO_LIVE_ADMIT=1` (the override lifts the live test's skip only; production stays paused). Run vitest directly (`bunx vitest run packages/burgerportaal/test/live.test.ts`), never `bun run test`: Turborepo's strict environment mode passes only the variables `turbo.json` lists, and `KLIKO_LIVE_ADMIT` is not one, so through turbo the live block stays skipped (`test/pause.ts`, `liveRuns`). A unit stratum with fewer PDOK addresses with a postcode than its sample is skipped by the live test itself (`LiveSample.tooFew`): marked skipped, never passed, its count reported (the nightly summary lists it under "Skipped, not proven"). An admission records each skipped stratum here as not proven, with that count. Its counts replace the ones above: those came from this change's own earlier oracle, which #120 replaced, and the capped rerun planned on 16 December was never run. Baarn (29) and IJsselstein (28) must reach 30.
- [ ] **Empty calendars.** The fresh admission gives the share of homes and units with no days at all, which Kliko answers "unavailable" (the run above: 64 of 174 units, 37%, and 20 of 207 random homes, under the replaced oracle). The owner accepts that share, or RMN states a rule that lets them be "no pickups at the door" (`emptyCalendar: "NoKerbside"`).
- [ ] **Utrecht.** The owner decides on Utrecht (see below): admit it with its two open points accepted, or keep it left out.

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
- **Empty calendars: 5 of 56 homes** (1 of 30 random homes). Neither the API nor the portal lists any day, and the portal gives no container or text. With `emptyCalendar: "Unproven"`, Kliko answers these "unavailable", never "no pickups". Admitted today, about 3% of random Utrecht homes (1 of 30) would get "unavailable", rising to about 9% across the unit-weighted sample.

## Gemeente Assen (`gemeente-assen`): Assen 0106

**Served once BurgerPortaal is unpaused.** The admission run of 17 December 2026 passed (see "Admission run" below). While BurgerPortaal is paused (`Registry.paused`), Assen is answered as paused, like every other organisation on it. An address with no pickup at all stays unavailable, never "no pickups" (see "Empty calendars").

### Sources

- **assen.nl refused Kliko.** It answered 403 to automated reads. On 15 December 2026 it was then read once through a browser, and that was stopped. Nothing read that way is used here or anywhere in Kliko. The sources below are CVDR and the portal only.
- **Assen's Uitvoeringsbesluit Afvalstoffenverordening 2022** (CVDR671880 on lokaleregelgeving.overheid.nl, in force since 1 February 2022 and still current on 15 December 2026):
  - art. 4: the collection means, including e (blue bin for paper and PMD), f (orange-lid bin for PMD) and g (PMD bags);
  - art. 6: how often each stream is collected;
  - art. 6 under f: the put-out rule.
- **Nothing on 2027.** CVDR has no newer Assen waste rules, and the official gazette has no 2027 Assen waste publication. Any change to PMD in 2027 is unsourced. The calendar is shown as published, with nothing claimed beyond it.
- **PMD in 2027, as published (17 December 2026).** A count of 8 random homes, through the SDK and the portal, counts only. 7 homes had PMD days, 9 days in all, and every one of them falls in 2026. 0 homes and 0 days had PMD in 2027. The other streams do run through 2027: residual waste 131 days over 5 homes, GFT 115 over 5, paper 167 over 7. 1 home was empty on both. Kliko shows the calendar as published. No source explains the missing 2027 PMD days, so none is claimed.

### Code table

| Code | The portal's name | Shown as | Source |
| --- | --- | --- | --- |
| `REST` | Restafval | residual waste (`GREY`) | art. 4 under a (grey bin) |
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

**Left out (`excluded`).** The admission run of 17 December 2026 failed (see "Admission run" below): 6 of 60 homes list days this year only, because Groningen has not published 2027 for every home, and 20 of 60 have no kerbside stream. The code table and put-out rules below stay in the registry, so a later admission can reuse them.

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
