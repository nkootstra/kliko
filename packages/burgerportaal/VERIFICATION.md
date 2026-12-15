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
- **Minimal anonymous sign-ups.** One account per isolate, made on the first lookup that needs one. Its ID token (an hour) is kept in a `SynchronizedRef` and renewed with the refresh token five minutes before it expires; a new account only when Google refuses the refresh token. After a failed sign-in (a refusal, a 429, a timeout, or a lookup interrupted while signing in) every lookup fails at once for a minute, or for a 429's `Retry-After` when longer, instead of asking again. A sign-up is never retried after a timeout or a broken connection, since the account may have been made, and a 429 from Google is never retried. A token BurgerPortaal refuses after renewal starts the same cooldown, so a lasting refusal costs no refresh per lookup. Four concurrent cold lookups make one sign-up (tested). Never a sign-up per lookup (`src/operations/token.ts`; `test/http.test.ts` counts them). Live tests are paced.
- **Never logged:** the token, the anonymous account's uid, BurgerPortaal's `addressId`. The uid is not even read.
- **Exact addresses.** Postcode, number, letter and addition, or "not found". Never the last row of the list, the way the Home Assistant source does.
- **An empty calendar is never "no pickups" until proven.** An address with no pickup at all is unavailable until the registry's `emptyCalendar` says `NoKerbside` for that organisation, which the live test must prove first.
- **The day is an Amsterdam day, checked.** A pickup's `collectionDate` must be midnight UTC of the day its `year`, `month` and `day` name; anything else fails the answer, so a time-zone shift is never every day off by one.
- **Oisterwijk moves to BAT on 4 January 2027**: a dated switch (Afvalstoffendienst, on Opzet, hands over on 3 January; BAT starts on the 4th), added with BAT's admission.
- **Admission: 30 random homes per municipality against an independent oracle**, never the same API.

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

**Status: admitted on 16 December 2026**: the six members, and Houten from 1 January 2027 (see "Live admission" below).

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
| `Grof Groen` | not mapped: "check with your collector" | No RMN page describes the code. RMN's own portal shows its one day a year as "Kerstboom" (the live test compares them as the same day), but no rmn.nl page describes a Christmas-tree collection, and RMN's pruning-wood rounds are by appointment only. |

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
- **Fewer than 30 random homes in Baarn (29) and IJsselstein (28).** The shared sampler (`LiveSample.randomAddresses`) makes one PDOK draw per home and skips a draw that fails or comes back empty, without an error or a retry. Baarn lost 1 draw that way and IJsselstein 2. No lookup failed: every home drawn was classified. A capped rerun tops these two up to 30 (see "Rerun" below).
- **Next year.** No sampled home had days this year but none in 2027: `thisYearOnly` is 0 in every row. Houten's homes already have RMN days from 2027, so Houten is admitted with its start on 1 January 2027.
- **Neighbours.** RMN's API refused all 4 sampled homes in each of Utrecht (0344), De Bilt (0310), Amersfoort (0307) and Lopik (0331).
- **Codes.** The only unmapped code seen was `Grof Groen`, as expected (the portal's "Kerstboom").
- **The oracle on RMN's portal.** RMN's portal differs from Utrecht's in two ways. Both are handled in `test/oracle.ts` (#120):
  - It has no group step.
  - It refuses a letter or an addition in its address form. The oracle takes the unit from the bare number's unit list instead.
  - The first 30-home run, made before that change, failed 2 Bunnik and 4 IJsselstein units as "the portal does not know an address Kliko found". The whole admission was rerun after the change.

### Rerun

Pending, after review: 30 unit homes across RMN's municipalities and one Utrecht home, plus random homes to bring Baarn and IJsselstein up to 30. It runs under the lock, after gad.

The counts above came from this change's own earlier oracle, before #120 replaced it with the shared oracle now on main. The rerun uses #120's oracle. Where its unit counts differ from those above, the rerun's counts supersede them.
