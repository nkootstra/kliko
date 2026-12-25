# Verification

How Amsterdam (CBS `0363`, Weesp included) was proven, as counts only. No address, address id (Kliko's `postcode:number:letter:addition`), BAG id, `Waar` text or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) on 13 December 2026, or from counting queries against the table (`_count=true`, waste fields only).

## The rule, and the owner's exception

Every other provider is checked against the collector's own published dates. Amsterdam publishes no dates: its table holds rules ("dinsdag, vrijdag", "oneven week", "2e van de maand"), and its planned-runs table (`v2/planningen`) stayed empty until it was withdrawn in December 2026. So the owner decided (December 2026) that Amsterdam is verified against **a second, separate reading of the raw rules**: the oracle in `test/live.test.ts`. It fetches the rows itself with nothing of the SDK, works out the days on its own (day by day, its own ISO week arithmetic, its own regular expressions) and shares no code with `src/schemas/Rule.ts`. For every sampled home Kliko must show exactly the oracle's days, waste types and put-out moments (evening before or same day), over the next 400 days, cut where the calendar is known.

The rest of the usual rule holds:

- every home Amsterdam lists is found, and the routing sends it to Amsterdam, never elsewhere; no lookup fails;
- buildings that are not homes (`gebruiksdoelWoonfunctie: false`) are not found;
- every waste type with a schedule is mapped, or left out with a reason the live test knows (below). A new reason fails the check.

The owner also approved (December 2026): leaving out what can't be dated rather than guessing, and the core change for same-day put-out (`putOut`, `put_out_tomorrow`).

**The oracle earned its keep.** Its first runs disagreed with Kliko three times, and each time the oracle was wrong: its pattern for "oneven week" accepted "weken" only; it compared a bare number against the shop there when Kliko had (rightly) answered for the one home at that number; and it counted "which unit?" as a failure at a bare number whose ground floor is not a home. A real disagreement would have shown the same way. The runs also found a route type no survey had shown (`PKPAKKET`), which Kliko had left out safely; it now has its own reason.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=n KLIKO_LIVE_REPORT=… bunx vitest run --project amsterdam test/live.test.ts`, with the API key set, through the full stack (PDOK locator, `Calendar`, Amsterdam collector). Addresses are drawn at random per stratum, so the rarer rules are tested too: from PDOK (any address in Amsterdam ×3, Weesp), and from Amsterdam's own table filtered by rule (bags, even/odd weeks, nth weekday, every 4 weeks, the four-weekly lists).

| Stratum | Tried | Homes compared | Same days | Different | Not a home | Not found | Failed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Any address (run 1, n=6 ×3) | 18 | 17 | 17 | 0 | 1 | 0 | 0 |
| Any address (run 2, n=10 ×3) | 29 | 26 | 26 | 0 | 3 | 0 | 0 |
| Weesp | 16 | 14 | 14 | 0 | 2 | 0 | 0 |
| Bags | 16 | 13 | 13 | 0 | 3 | 0 | 0 |
| Even/odd weeks | 16 | 16 | 16 | 0 | 0 | 0 | 0 |
| Nth weekday of the month | 15 | 15 | 15 | 0 | 0 | 0 | 0 |
| Every 4 weeks | 15 | 15 | 15 | 0 | 0 | 0 | 0 |
| Four-weekly lists | 16 | 16 | 16 | 0 | 0 | 0 | 0 |
| **Total** | **141** | **132** | **132** | **0** | **9** | **0** | **0** |

(Strata other than "any address" are both runs added up: n=6 and n=10.) Of the homes compared, 12 had no collection at the door (containers only); 1 bare number resolved to the one home with an addition there.

After the last changes (the week-53 behaviour and the oracle's "which unit?" case) a third run (n=6) asked about 52 more addresses: 45 homes compared, all the same days, 7 not homes, nothing missed or failed.

After following Amsterdam's own app (days from `afvalwijzerOphaaldagen2`, paper bundles weekly, ISO numbering into 2027, the centre's bag routes `ZAKWITROOD`, `ZAKKENROOD` and `ZAKKENRT24`, and addresses listed twice read once), a fourth run (n=15, new strata for paper bundles, centre bags and bin-or-bag routes) asked about 168 addresses: 156 homes compared, all the same days, 12 not homes, 0 failed. Weesp again with n=25: 23 addresses, 22 the same, 1 not a home. Three runs at n=50 (December 2026): 1,730 addresses, 1,620 homes compared, all the same days, 0 different. They found the twice-listed cases above (2 refused calendars and 1 home not found, now fixed) and that rare strata need more time at that size (the time limit now grows with `KLIKO_LIVE_SAMPLES`). Underground (`OAT`) and by-appointment (`THUISAFSPR`) homes, n=15 each: 28 compared, all the same (no days). "Any address" five more times at n=20 (290 addresses, 239 homes compared, all the same, 0 failed); before addresses listed twice were read once, 2 of 5 such runs had a failure.

The blank-means-weekly check above holds for the centre's bag routes too: 0 of 3,781 `ZAKWITROOD`, 16 `ZAKKENROOD` and 1,236 `ZAKKENRT24` rows have a route name hinting at another cycle (the same filter finds 9,279 "EVEN" names among `PKPAKKET`).

**Detection limit.** With 132 homes, a problem affecting fewer than about 1 in 45 homes may go unseen. The nightly check samples 6 more per stratum (18 from all of Amsterdam) every night.

## Amsterdam's own answers

- An unknown address (`0000ZZ 1`) is not found (`200` with no rows).
- A made-up addition (`ZZ9`) at a real number is not found.
- The planned-runs table `v2/planningen` had 0 rows until 22 December 2026. On 23 December it answered 404, and the dataset described only `afvalwijzer` and its acceptance copy `acc_afvalwijzer`. The check now fails with "due" when the dataset describes any other table or `v2/planningen` answers again. Whether the description ever listed the `v2` tables is not known, so both are asked.

## Blank frequency means every week

On wheelie-bin, bag and bulky-waste routes a blank frequency is read as weekly, because their route names say so ("…Elke…"). Checked against every such route (`ROLCONTAIN`, `ZAKKENRT`, `GROFVAST` with a null or empty frequency): 0 rows have a route name containing "even", "EVEN", "Even", "eken", "EKEN", "om_de", "omde" or "2_week"/"2week".

The centre's paper bundles (`PKPAKKET`, 18,047 rows) also have a blank frequency, but route names such as "PapierCentrum_wo_EVEN". Kliko reads them as weekly, as Amsterdam's own app does (below): the owner's decision, December 2026. If the route really runs every other week, Kliko and Amsterdam's app are wrong in the same way.

## Rules Kliko does not date

| Reason | Shape | Rows in the table | Seen in samples |
| --- | --- | --- | --- |
| `4-weekly without a start date` | Rest, `ROLCONTAIN`, every 4 weeks, "oneven week" (Weesp, Tuesdays): which odd weeks is not said | 1,278 | 11 homes |
| `4-weekly without a start date` | Rest, `ZAKKENRT`, every 4 weeks, frequency blank, no dates (Weesp, Wednesdays) | 56 | 1 home |
| `date list for next year` | Papier, `ROLCONTAIN`, every 4 weeks, `Data 2027 : …`, before 1 January, where a listed weekday left in 2026 is not skipped by the row's own notice; not accepted by the live check | none of the 6,373 read on 24 December (all carry the notice) | not yet sampled |

Amsterdam's own app shows these every odd week, or every week: it ignores the every-4-weeks field (`afvalwijzerPerXWeken`), so it would show two or four times too many days. Kliko gives them no days (the owner's decision, December 2026). Since December 2026 they are not silently missing either: each answer for such a home lists the stream under `unresolved_schedules` (residual waste, reason `start_date_unknown`) and tells the resident to check Amsterdam's own calendar for it.

Those homes see their other bins with their days; the undated one is named, never given a day. Ask Amsterdam (or wait for it to publish planned runs) to date them.

## Even/odd weeks

"Even weken" and "oneven week(en)" are read as even and odd ISO 8601 week numbers, the convention Dutch calendars use, and the same reading the open-source Amsterdam integrations make. It is **not** cross-checked against a calendar Amsterdam publishes: amsterdam.nl's Afvalwijzer refuses automated clients, and Kliko does not get around that. Both readings in the live test share this assumption, so the comparison above cannot catch it. One look at an even/odd address on amsterdam.nl/afval/afvalwijzer in a browser settles it.

### After week 53

2026 has 53 ISO weeks (28 December 2026 to 3 January 2027). Amsterdam's own app reads even/odd as the ISO week number's parity with no exception for week 53 (`d.isocalendar()[1] % 2` in `waste/interpret_frequencies.py`, below), so week 53 of 2026 and week 1 of 2027 are both odd. Kliko does the same: `parity.turns` in `src/Registry.ts` has `{ isoYear: 2027, parity: "iso" }` (the owner's decision, December 2026), and `PARITY_YEARS` in the live test runs to 2032. Not yet confirmed against collections in January 2027. The nightly check next fails with "due" five days before the end of 2032, the next 53-week year.

The four-weekly routes need no such entry: their start date (`vanaf_27januari_2023` in the route name) plus 28-day steps lands exactly on the published 2026 list (`23-1 / 20-2 / … / 25-12`), so they run straight through the year's end.

## Compared with Amsterdam's own apps

The Gemeente Amsterdam publishes the code of the Amsterdam App backend (`github.com/Amsterdam/aapp_api_services`, `waste/`, MPL-2.0) and of Mijn Amsterdam (`github.com/Amsterdam/mijn-amsterdam-frontend`, `src/server/services/afval/afvalwijzer.ts`), both of which read this table. Checked December 2026:

| | Amsterdam App | Kliko |
| --- | --- | --- |
| Days | `afvalwijzerOphaaldagen2`; none listed, nothing shown | the same |
| Blank frequency | every week | the same |
| `even` / `oneven` | ISO week number's parity, no week-53 exception | the same |
| `Ne van de maand` | the nth such weekday | the same |
| `om de 4 weken` | the dates in `afvalwijzerAfvalkalenderOpmerking` | every 28 days from the route name's start date; the live oracle checks it lands on every date in that note |
| Day-month lists | exactly those dates | the same |
| Not collections | skips `BIJREST` and appointment routes | the same, plus `OGRSTAT` and `THUISAFSPR` (no days listed either way) |
| Put-out | `afvalwijzerBuitenzettenVanaf`/`Tot` | `afvalwijzerBuitenzettenVanafTot`, led by how (`afvalwijzerInstructie2`, "In witte afvalzak") |
| Every 4 weeks without dates (Weesp) | every odd week, or every week | left out |
| How far ahead | 42 days | to the end of next year |
| Holidays | dates entered by hand per route (not public) | bulky waste skips 25 and 26 December and 1 January |

The 37,133 bulky-waste rows with `afvalwijzerOphaaldagen` but no `afvalwijzerOphaaldagen2` are all businesses ("Laat uw grof afval ophalen door een erkend afvalbedrijf"): 0 homes.

### Kept up to date

Every Monday the nightly job also runs two weekly checks (`KLIKO_LIVE_WEEKLY=1`):

- a survey of the whole table: every value of every rule field among homes with days listed, about 75 values in some 120 small requests, each read by Kliko through one example row (never logged). It fails on any value Kliko does not read, even if no sampled address had it. First run, December 2026: 73 dated, 2 left out as `4-weekly without a start date`.
- a watch on the four files of the Amsterdam App backend listed above (`AMSTERDAM_APP_READING` in the live test, with the content hash compared): it fails with "due" when Amsterdam changes one, so the comparison is made again.

## Addresses listed twice

The odd address is in the table twice, under two BAG ids. Kliko treats it as one address:

- both listings say the same: read once;
- one is a home and the other not (each with its own rules, such as white bags for the home and red bags for the business): the home's rules;
- two home listings with different rules: the calendar is unavailable, never a guess (the live test counts this as `conflictingListings` after checking the raw rows, and fails if Kliko answers).

Checked December 2026 on every twice-listed address on the `ZAKWITROOD` and `ZAKKENRT24` routes, through Kliko's own lookup and calendar (counts only): 6 with agreeing home listings answered, 2 home-and-business found with the home's calendar, 1 with disagreeing home listings refused, 5 with no home listing not found. 2 more have no postcode in the table, so nobody can look them up by postcode.

## Holidays

Amsterdam collects household waste on Christmas and New Year's Day; bulky waste is not collected then (vrijetijdamsterdam.nl, 22 December 2025). Kliko skips 25 and 26 December and 1 January for bulky waste only. Nothing found for Easter, Ascension or Whit Monday.

**18 December 2026: a dated notice for bags.** The scheduled live check of 18 December (seed 489372504) failed four strata (bags, centre bags, bin or bag, paper bundles) on "every reason for leaving a schedule out is known": `dated notice`, reproduced locally at the same seed. The table now carries, on every residual-waste row of the bag routes among homes with days (rule fields only, counts):

| Route | Rows with the notice | Rows without |
| --- | --- | --- |
| `ZAKKENRT` | 49,810 | 0 |
| `ZAKKENRT24` | 809 | 0 |
| `ZAKWITROOD` | 2,466 | 0 |

One notice text ("Op 25 en 26 december en 1 januari halen we geen afvalzakken op.", once with a trailing space), one window (`afvalwijzerAfvalkalenderVan` 2026-12-16, `…Tot` 2027-01-01), on the `Rest` fraction only. The night's earlier run (03:18, seed 926732292) passed, so the notice landed in the table between the two. Until it was read, Kliko left these homes' residual-waste schedule out, never with wrong days. Amsterdam's own app shows the notice as an alert and keeps the days (`waste_guide_serializers.py`, `alert`).

Kliko now reads exactly that text: the usual schedule without each named day that falls in the row's own window (25 and 26 December 2026, 1 January 2027), and only when every named day falls in it once. No other year is assumed: 25 December 2027 is collected unless the table says otherwise then. Any other dated notice still leaves the schedule out. The live test's oracle reads the notice separately, parsing the named days from the sentence itself.

Open for the owner: the "Holidays" line above (household waste is collected on these days, bags have no holiday rule) is contradicted for bags this year by Amsterdam's own table; whether bags skip these days every year is not decided. If Amsterdam clears the notice on 1 January, that Friday shows as a collection again on the Tuesday-Friday routes until the table says otherwise.

**19 December 2026: dated notices for grof afval and rolcontainers.** The scheduled live check of 19 December (run 50469573549, seed 552775197) failed seven strata (Amsterdam any address, Weesp, bin or bag, even/odd weeks, nth weekday, every 4 weeks, four-weekly lists) on "every reason for leaving a schedule out is known": `dated notice`. The table had gained dated notices on more kerbside rows since 18 December (home rows, rule fields only, counts; read under a lock, no address fields):

| Fraction and route | Notice | Window | Home rows |
| --- | --- | --- | --- |
| `GA`, `GROFVAST` | "Op 25 en 26 december en 1 januari halen we geen grof afval op. Zet uw grof afval op de eerstvolgende ophaaldag weer buiten." | 2026-12-16 to 2027-01-01 | 80,794 (9,704 of them with different whitespace) |
| `GFT`, `ROLCONTAIN` | "Op 25 en 26 december en 1 januari legen we geen rolcontainers." | 2026-12-16 to 2027-01-01 | 5,481 |
| `Rest`, `ROLCONTAIN` | the same | the same | 2,591 |
| `Papier`, `ROLCONTAIN` | the same | the same | 7,909 (2,446 with different whitespace) |
| `GFT`, `ROLCONTAIN` | "Breng uw kerstboom van 28 december tot en met 17 januari naar een Inleverplek in de buurt. Of naar een Recyclepunt. Op 1 januari halen we geen kerstbomen op." | 2026-12-16 to 2027-01-17 | 3,282 |

The Christmas-tree notice is also on 455,310 `GFT`, `BIJREST` home rows, which are no collection for Kliko. `Glas`, `Textiel` and `Plastic` rows carry no dated notice. `Rest` home rows with a dated notice: 54,778.

Kliko now reads the grof afval and rolcontainer texts the way it reads the bag text, each only on its own route type (`DATED_NOTICES` in `Rule.ts` names the routes): the usual schedule without each named day that falls in the row's own window. Grof afval already skipped these three holidays, and "the next collection day" is its usual one, so nothing is added. The Christmas-tree notice does not say whether GFT itself is collected on 1 January. It stays unresolved, so those rolcontainers show no GFT days through 17 January, the last day of its window, and a nightly sample that draws one fails on `dated notice`. The live oracle reads the same sentences on the same route types with its own parser. At seed 552775197 after the change: 12 of 12 strata pass, every sampled home has the oracle's days, and no schedule is left out for `dated notice`.

**The owner's decision of 19 December 2026: the Christmas-tree notice stays unresolved through 17 January.** On the 3,282 `GFT`/`ROLCONTAIN` home rows that carry "… Op 1 januari halen we geen kerstbomen op.", Kliko leaves the GFT schedule out (`dated notice`) through 17 January 2027, the last day of the notice's window. The sentence does not say whether GFT itself is collected on 1 January, and Kliko does not guess. A nightly sample that draws such a row until then fails on "every reason for leaving a schedule out is known", by design. No tolerance is added. The two other readings, "trees only, GFT as usual" and "no GFT on 1 January", were not taken.

**25 December 2026: the Christmas-tree notice is "due" in the nightly, not failing (the owner's decision).** From 19 to 25 December the stratum "nth weekday of the month" failed in 10 of 11 runs, each time only on "every reason for leaving a schedule out is known" with `dated notice` on GFT rolcontainers: no night had different days or a failed lookup. A rerun at seed 867078600 on 25 December: 6 homes, 6 of 6 the oracle's days, 2 GFT schedules left out for the notice. Since 25 December a stratum whose only fault is this notice is reported as due ("ends 2027-01-17") instead of failing (`test/treeNotice.ts`). Only the notice as recorded counts: GFT on `ROLCONTAIN` every week, the window 2026-12-16 to 2027-01-17, a text about Christmas trees until 17 January, and exactly as many such rows in the homes as Kliko left out for `dated notice`. Every other check runs first and fails as before (a wrong day, a failed lookup, a missed home), any other undated schedule fails, and from 18 January the same notice fails again. A reminder line ("Amsterdam Christmas-tree notice on GFT rolcontainers, ends 2027-01-17") is shown every night until then and is due from 18 January, to remove the exception. The notice's full text since 21 December is not recorded, so its wording between those phrases is not pinned. `KNOWN_UNRESOLVED` is unchanged. A notice row counts only when it lists days: without them Kliko reads no pickup, so such a row can never cover another undated schedule. The weekly whole-table survey treats the notice the same way through 17 January: a value whose example row is this notice, read as `dated notice`, leaves the unknown list; if no other value is unknown, the survey is due, and any other value still fails and is listed. Until 18 January a new weekday or frequency value whose example row carries the notice is therefore not judged; the weekly summary shows how many values the notice covered ("Christmas-tree notice (due until 2027-01-17): N values").

**19 December 2026: a notice is over when its window is (the owner's decision).** The owner chose to leave those GFT rolcontainers out until 17 January, not until Amsterdam removes the notice from its table. So once a row's `afvalwijzerAfvalkalenderTot` is a day before today (Europe/Amsterdam), its notice no longer leaves the schedule out, whatever it says: from 18 January 2027 those rolcontainers show their usual GFT days. A notice Kliko reads keeps its skipped days after its window: they are past by then, but a date can still be asked about (`get_pickups_on_date` takes any date, and the cached window looks back 62 days), so "were bags collected on 1 January?" stays no while the table says so. A known text whose window does not hold all its named days, refused while it applies, reads as the usual schedule once it is over. On the window's last day the notice still applies. A window Kliko cannot read is still refused, however long ago it ends: an end or a start written any other way, or a start after the end. The live oracle does the same with its own check (`lastDay < today`) and keeps its own parsed skip days. `rule.test.ts` reads each notice on its last day and after; break-once: dropping a known notice's skips once over fails 2 tests, `to <= today` 3, dropping the check 3, keeping the notice text once over 6, dropping the start condition 2. The oracle was checked the same way offline (each of the four breaks failed it). Answers change for the same rows, so Amsterdam's `cacheRevision` is 3.

**21 December 2026: the Christmas-tree notice gained a link, and the weekly survey no longer sends values back.** The scheduled live check of 21 December (run 50720196205, seed 955131081) failed the weekly survey with HTTP 403 before it reported. Amsterdam rewrote the Christmas-tree notice on all 3,280 `GFT`/`ROLCONTAIN` home rows (window still 2026-12-16 to 2027-01-17): it is now 296 characters, up from about 170, with an HTML link in it (it holds `<`, `>`, `=`, `"`, `:`, `/`, `?`, `-` and `”`). The survey found each field's values by sending every value already seen back as `field[not]=value`; once it sent this text, Amsterdam's firewall answered 403 (tried alone, each of the five notice values: 200, 200, 200, 403 for the linked one, 200; a 3,069-character query for put-out texts was answered, so it is the content, not the length). The other four notice values are the texts Kliko reads (one grof afval value differs by a space only, which Kliko folds). Kliko's reading does not change: the new text is not one Kliko reads, so those GFT rolcontainers stay unresolved (`dated notice`) through 17 January, as the owner decided on 19 December, and the same day's `nth weekday of the month` failure (two GFT schedules, `dated notice`) is that notice, by design.

The survey now reads every home row once instead, in numbered pages of 10,000 ordered by `id` (`page`, `_sort=id`; Amsterdam serves 100 pages), with only the rule fields Rule.read takes (never the address fields or `Waar`), and finds each value and its first row in what it read: no value is ever sent to Amsterdam. It fails unless it read exactly as many rows as Amsterdam counts, each once, and the count held still during the pass (`test/survey.ts`, tested offline in `test/survey.test.ts`). On 21 December: 585,055 rows in 59 requests, about 4 minutes; 84 rule values, of which 80 dated, 2 `4-weekly without a start date` (known) and 2 `dated notice`: the Christmas-tree notice and its window's end (`afvalwijzerAfvalkalenderTot` 2027-01-17), which fail the survey by design until that day.

**24 December 2026: paper lists with their year, and the days before them.** The nightly live check of 24 December (and its rerun at the same seed) failed the `four-weekly lists` and `Weesp` strata on a new reason, `frequency` (9 schedules in the two strata; about 6,400 addresses had paper unresolved). Amsterdam had replaced its 2026 paper lists. The coordinator read the whole `afvalwijzerPerXWeken=4` table once (rule fields only, 7,707 rows in 8 pages, every page HTTP 200): every dated row is `Papier`/`ROLCONTAIN` on Fridays with one of exactly four texts, `Data 2027 : 1-1 / 29-1 / … / 31-12` (14 dates), `Data 2027 : 8-1 / … / 10-12`, `Data 2027 : 15-1 / … / 17-12` (with a trailing space) and `Data 2027 : 22-1 / … / 24-12` (13 dates each). The other rows are the two undated Weesp shapes above, unchanged. No 2026 date is left in the table.

Kliko now reads `Data <year> : <d-m> / <d-m> / …` (after folding spaces and case, nothing else) as exactly those dates in the stated year, never another. The year must be this one or the next, and every date a real day on the listed weekday, in order. If any of that fails the row is `date list for no current year`, and any other form stays `frequency`. The old list without a year is read in the one year it fits, as before, and the rule for a list for next year below applies to it too.

A list says nothing about the days before its first date, and Kliko works out no date from a list's rhythm (on the fourth route, four weeks before 22 January would be 25 December). The coordinator read the notice fields of all 6,373 `Papier` rows with interval 4 (24 December, about 15:55, 7 pages, counts only): 2,474 on route 1, 1,264 on route 2, 1,146 on route 3 and 1,489 on route 4, and every one carries "Op 25 en 26 december en 1 januari legen we geen rolcontainers", with or without a closing full stop and space, window 2026-12-16 to 2027-01-01. Friday 25 December is the only listed weekday left in 2026, so for such a row Amsterdam itself says nothing more is collected this year. So a list for next year (stated or not) is dated before its year starts only when every listed weekday from today to 31 December is a day the row's own readable notice skips, or none is left. Otherwise it is unresolved until then (`date list for next year`, shown as `rule_not_understood`): never 2027 days with an empty end of December. A notice Kliko cannot read leaves the row unresolved (`dated notice`), as before. Kliko now reads each dated notice with or without its closing full stop. With the notice, route 1's 1 January is skipped as the notice says, so from 24 December the four routes' next paper days are 29 January, 8, 15 and 22 January. A list whose year has ended is unresolved too (`date list for no current year`), so it never cuts the address's other bins at its end.

The source no longer holds any 2026 date: before 24 December its lists were for 2026, and none of them is left. A question about a past day of 2026 that a list does not cover (from 1 January, `get_pickups_on_date` for 25 December 2026, say) gets no paper day and nothing unresolved: the rule depends on today, not on the day asked. No "known from" field is built for this (the coordinator's decision of 24 December).

The answer depends on today. A schedule window cached late on 25 December, while the list was still undated, is served for up to 12 hours after midnight (`scheduleFresh`), so it stays undated until read again, never the other way: the listed weekdays left in the year only shrink. A window from last year is never fresh, so New Year reads afresh.

The live oracle reads the stated year with its own parser and applies the same rule with its own code (the collection weekdays left this year against the skip days it parses from the notice), so the live strata compare paper days before New Year too. No live tolerance is added: `date list for next year` is not in `KNOWN_UNRESOLVED`, so a row that stays unresolved fails the stratum that draws it. Offline, the oracle's days and Kliko's are equal in all 120 cases tried: the four texts and an unlabelled list, with the notice in both spellings, without it, and with a notice that leaves 25 December collected, on 24, 25, 26 and 31 December, 1 January and 1 June 2027. The weekly survey reads rows through `Rule.read` and needed no change.

Offline tests: `test/rule.test.ts` (each route on 1 January and 31 December 2027; with the notice on 24 and 31 December; without it on 24, 25 and 26 December; both spellings of the notice; a notice that leaves 25 December collected; an unreadable notice; a year that has ended or is further off; nine malformed lists; the list without a year) and `apps/mcp/test/amsterdamDatedLists.test.ts` (all five tools that answer with pickups: each route with the notice on 24 and 31 December and 1 January, the other bins' horizon, no put-out advice for route 1 on 31 December; without the notice on 24 December; the notice that leaves 25 December collected on 24, 25 and 26 December; a window cached at 23:30 on 31 December read at 00:30 on 1 January; one cached at 23:30 on 25 December read at 00:30 and 12:00 on 26 December). Break-once: without the stated form 15 rule tests fail; with a list for next year never dated, 11 rule tests and 5 MCP tests; always dated, 6 and 3; without the notice's skip days passed to the rule, 6 and 1; without the notice read with no full stop, 1 rule test (and, with that break widened to frequencies, 3 MCP tests); without the year check, 1; with the cache's year rule removed, the cache test across New Year fails. The same rows now get another answer, so Amsterdam's `cacheRevision` is 4. A list whose dates are real Fridays two years ahead (`Data 2028 : 7-1 / 4-2 / 3-3`, read on 24 December 2026 with the notice) stays `date list for no current year`; with the year check weakened to `listed < year` that test fails (added after review).

Live strata at `fbf5fcbf` (after the change), seed 2412241: `Weesp` 15 homes and `four-weekly lists` 14 homes; 28 of 28 comparisons with the oracle equal, paper days included. The only failure was the known GFT Christmas-tree notice (`dated notice`, the owner's decision of 19 December).

How far these homes' calendars run was measured for 24 December 2026 only: `calendar_known_until` was then no earlier than for a home with residual waste alone. That holds only while the list's year is not over: at the end of a list's year the address's calendar is cut at its 31 December, like any date list's (see "How far ahead" in the README).

**24 December 2026: the weekly survey ran out of time without counts.** The weekly whole-table survey stopped after about 11 minutes without a report, most likely at its fixed 600 s limit: 59 pages, most taking 2 to 3 s and one about 30 s. It now has a limit for its size (`test/survey.ts`): 15 s a page on average for the pages after the first (885 s for 59), never closer than a minute to the test's own limit of 20 minutes. It waits so that no page is asked for sooner than a second after the last began. Cut off, it reports `incomplete` with the pages it read, the pages there are and the rows read, and fails; the public summary then says "cut off after N of M pages". Not run live yet.

## The API key

Amsterdam's table answers without a key; the key (`AMSTERDAM_API_KEY`) is set in CI and the Worker and expires on 12 December 2027. The nightly check reads only its `exp` claim, never prints it, and fails with "due" from 30 days before. It fails with "could not judge" when the secret is empty in CI or its `exp` cannot be read: restore or replace the secret, no code change.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Amsterdam, any address | 0363 | 2312243 | 10 | 30 | 21 |  | 9 | 0 | 0 | 22 | Failed, twice with identical counts, by design: one home's GFT rolcontainer is unresolved (`dated notice`, the Christmas-tree notice; the owner's decision of 19 December) |
| Amsterdam, Weesp | 0363 | 2312243 | 10 | 10 | 2 |  | 8 | 0 | 0 | 7 | Passed |

Next year here is homes with dated collections at the door (`dated`); No schedule is homes at containers, not residential or not in the table; This year only does not apply (Amsterdam publishes rules, not years); the any-address stratum draws three times `KLIKO_LIVE_SAMPLES`; Same days counts homes whose days match the oracle's independent reading of the rules.
