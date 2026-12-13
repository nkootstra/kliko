# Verification

How Amsterdam (CBS `0363`, Weesp included) was proven, as counts only. No address, address id (Kliko's `postcode:number:letter:addition`), BAG id, `Waar` text or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) on 13 December 2026, or from counting queries against the table (`_count=true`, waste fields only).

## The rule, and the owner's exception

Every other provider is checked against the collector's own published dates. Amsterdam publishes no dates: its table holds rules ("dinsdag, vrijdag", "oneven week", "2e van de maand"), and its planned-runs table (`v2/planningen`) is empty. So the owner decided (December 2026) that Amsterdam is verified against **a second, separate reading of the raw rules**: the oracle in `test/live.test.ts`. It fetches the rows itself with nothing of the SDK, works out the days on its own (day by day, its own ISO week arithmetic, its own regular expressions) and shares no code with `src/schemas/Rule.ts`. For every sampled home Kliko must show exactly the oracle's days, waste types and put-out moments (evening before or same day), over the next 400 days, cut where the calendar is known.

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

**Detection limit.** With 132 homes, a problem affecting fewer than about 1 in 45 homes may go unseen. The nightly check samples 6 more per stratum (18 from all of Amsterdam) every night.

## Amsterdam's own answers

- An unknown address (`0000ZZ 1`) is not found (`200` with no rows).
- A made-up addition (`ZZ9`) at a real number is not found.
- The planned-runs table `v2/planningen` has 0 rows (the check fails with "due" once it fills).

## Blank frequency means every week

On wheelie-bin, bag and bulky-waste routes a blank frequency is read as weekly, because their route names say so ("…Elke…"). Checked against every such route (`ROLCONTAIN`, `ZAKKENRT`, `GROFVAST` with a null or empty frequency): 0 rows have a route name containing "even", "EVEN", "Even", "eken", "EKEN", "om_de", "omde" or "2_week"/"2week". `PKPAKKET`, where that does not hold, is left out (below).

## Rules Kliko does not date

| Reason | Shape | Rows in the table | Seen in samples |
| --- | --- | --- | --- |
| `4-weekly without a start date` | Rest, `ROLCONTAIN`, every 4 weeks, "oneven week" (Weesp, Tuesdays): which odd weeks is not said | 1,278 | 11 homes |
| `paper route without a stated frequency` | Papier, `PKPAKKET`: frequency blank (elsewhere: weekly), route names say "EVEN" | 18,047 | 2 homes |

Those homes see their other bins; the left-out one is missing, never wrong. Ask Amsterdam (or wait for `v2/planningen`) to date them.

## Even/odd weeks

"Even weken" and "oneven week(en)" are read as even and odd ISO 8601 week numbers, the convention Dutch calendars use, and the same reading the open-source Amsterdam integrations make. It is **not** cross-checked against a calendar Amsterdam publishes: amsterdam.nl's Afvalwijzer refuses automated clients, and Kliko does not get around that. Both readings in the live test share this assumption, so the comparison above cannot catch it. One look at an even/odd address on amsterdam.nl/afval/afvalwijzer in a browser settles it.

### After week 53

2026 has 53 ISO weeks (28 December 2026 to 3 January 2027). No Amsterdam source found says whether week 1 of 2027 counts as odd (numbering restarts) or whether the alternation runs straight on (week 53 odd, then 2027's week 1 even). Kliko shows even/odd days only to 3 January 2027 and cuts calendars with an even/odd bin there; from 4 January the even/odd bin is left out and the home's other bins still show. `parity.turns` in `src/Registry.ts` is empty; the nightly check fails with "due" from 29 December 2026. Then: look at Amsterdam's own calendar or the first runs in 2027, add `{ isoYear: 2027, parity: "iso" | "alternating" }` and 2027 to `PARITY_YEARS` in the live test, and record the evidence here.

The four-weekly routes need no such entry: their start date (`vanaf_27januari_2023` in the route name) plus 28-day steps lands exactly on the published 2026 list (`23-1 / 20-2 / … / 25-12`), so they run straight through the year's end.

## Holidays

Amsterdam collects household waste on Christmas and New Year's Day; bulky waste is not collected then (vrijetijdamsterdam.nl, 22 December 2025). Kliko skips 25 and 26 December and 1 January for bulky waste only. Nothing found for Easter, Ascension or Whit Monday.

## The API key

Amsterdam's table answers without a key; the key (`AMSTERDAM_API_KEY`) is set in CI and the Worker and expires on 12 December 2027. The nightly check reads only its `exp` claim, never prints it, and fails with "due" from 30 days before.
