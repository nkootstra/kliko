# @kliko/amsterdam

An Effect-native SDK for the Gemeente Amsterdam's open waste data (the Afvalwijzer table of [Amsterdam's data API](https://api.data.amsterdam.nl/v1/docs/datasets/afvalwijzer.html)), and the Amsterdam `WasteCollector` for `@kliko/core`. The table covers every address in the municipality of Amsterdam, Weesp included.

```ts
import { Amsterdam } from "@kliko/amsterdam"

const program = Effect.gen(function*() {
  const amsterdam = yield* Amsterdam
  const [home] = yield* amsterdam.findAddresses(query) // query from Address.toQuery
  return yield* amsterdam.schedules({ addressId: home.id, from, to })
}).pipe(Effect.provide(Amsterdam.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly: `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in Amsterdam (CBS code `0363`).

**Unlike every other provider, Amsterdam publishes rules, not dates.** A row says "Tuesday and Friday", "odd weeks" or "the 2nd Monday of the month", and Kliko works out the days. The MCP tools still answer with plain dates, as for every other collector; the rules never reach a user. Where a rule is not stated clearly enough to date, Kliko leaves that schedule out rather than guess (see [Rules Kliko does not date](#rules-kliko-does-not-date)).

## Transport

One endpoint, `GET https://api.data.amsterdam.nl/v1/afvalwijzer/afvalwijzer/`, which answers HAL JSON (`{ _embedded: { afvalwijzer: [...] }, _links: { next? }, page }`). The SDK asks with exact filters for one address and a projection of the fields it reads:

| Parameter | Value |
| --- | --- |
| `postcode` | `0000ZZ`: no space, capitals |
| `huisnummer` | the number |
| `huisletter` / `huisletter[isnull]=true` | the letter, or "none" |
| `huisnummertoevoeging` / `huisnummertoevoeging[isnull]=true` | the addition, or "none" |
| `_fields` | only the address and waste fields the SDK reads |
| `_pageSize`, `page` | 1000 rows a page, at most 5 pages |

The address lookup leaves out letter and addition when none was typed, so all units at a number come back (an address has 6 rows, one per waste stream; a large building can need two pages). The SDK never downloads the table, never follows a `next` link as given (it asks for the next page number on the fixed host), and never uses `acc_afvalwijzer`, the acceptance copy.

**Licence.** Amsterdam publishes the table as open data ("Autorisatie: Geen"; licence Creative Commons, Naamsvermelding, CC BY 4.0 on data.overheid.nl). Kliko credits it in the collector's attribution: "Source: Gemeente Amsterdam, Afval en Grondstoffen (Afvalwijzer, open data, CC BY 4.0). Collection days worked out by Kliko from the published rules."

**API key.** Optional. Amsterdam's API answers without one; a key ([register](https://keys.api.data.amsterdam.nl/clients/v1/register/)) tells Amsterdam who is calling and will be required once Amsterdam sets a date. Set `AMSTERDAM_API_KEY` and the SDK sends it as `X-Api-Key`; leave it unset (or blank) and no header is sent at all. A refused key is `CollectorUnavailable` ("API key refused"), never retried, and never quietly dropped to retry without it. The key is a `Redacted` value: it is never logged, traced, put in an error or sent anywhere but Amsterdam's API.

**Safeguards.**

- **One host.** Every request goes to `https://api.data.amsterdam.nl` (`Config.HOST`). No URL comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The query string is the address, so the HTTP client's tracing is off for these requests. Amsterdam's 400 answers echo the full request URL (`instance`); the SDK keeps no response body in any error.
- **Timeouts and retries.** 10 s per attempt; 3 retries with jittered backoff from 250 ms for network errors, timeouts, 408, 429 and 5xx (a timeout retried once at most, `Upstream.budgeted`); `Retry-After` honoured up to 3 s.
- **Fails closed.** An outage, an unexpected status, an unreadable answer or an answer about another address is `CollectorUnavailable`, never "not found" and never "no pickups".

## Addresses

Kliko's address id is `postcode:number:letter:addition` with Amsterdam's own letter and addition (`0000ZZ:2::H`), never the BAG id the table carries. The SDK:

- sends exactly what was typed and never drops a letter or addition to find a calendar;
- accepts a lone letter that Amsterdam holds as an addition, and the reverse (`2H` finds the ground floor `2-H`), and shows it as typed;
- drops units Amsterdam marks as not residential (`gebruiksdoelWoonfunctie: false`: shops, offices), so they are not found. A lone letter finds the unit with that addition (and the reverse) only when the typed unit does not itself exist as a non-home: if `7H` is a shop, `7H` is not found, even with a home at `7-H`, which is found as `7-H`;
- lists every residential unit at a bare number, so the `Calendar` asks which one; a bare number with one home resolves to it;
- checks that every row is about the address asked for, and that a unit's rows all carry one BAG id.

## Rules

Each row is read into one of three things (`src/schemas/Rule.ts`):

| Reading | When |
| --- | --- |
| No pickup | No route type (neighbourhood containers), `GROFAFSPR` and `THUISAFSPR` (by appointment), `BIJREST` and `OGRSTAT` (listed every day, but not collections at the door), and any row with no days in `afvalwijzerOphaaldagen2` (underground systems, businesses), as Amsterdam's own apps show none |
| Dated | A kerbside route whose days, frequency and put-out time it can read |
| Unresolved | Anything else, with a fixed reason: no days, never guessed; named under `unresolved_schedules` when its type is known |

Dated rules:

| Frequency (`afvalwijzerAfvalkalenderFrequentie`, interval 1) | Days |
| --- | --- |
| none or blank | every week, on the listed days |
| `even weken`, `oneven week(en)`, `op de even weken.` | ISO weeks of that parity (see below) |
| `1e/2e/3e/4e van de maand` | the nth such weekday of each month |
| `om de 4 weken` | every 28 days from the start date in the route name (`…_vanaf_27januari_2023_…`) |
| a day-month list (`2-1 / 30-1 / …`, interval 4, Weesp) | exactly those dates, in the year where they all fall on the listed weekday |
| a day-month list with its year (`Data 2027 : 1-1 / 29-1 / …`, interval 4, since 24 December 2026) | exactly those dates, in the year it states (this year or next), only if every date is a real day on the listed weekday, in order; any other form is `frequency` |

These match Amsterdam's own app (see `VERIFICATION.md`, "Compared with Amsterdam's own apps"), which reads the same table.

Waste types: `Rest` on `ROLCONTAIN` (wheelie bin), `ZAKKENRT` (bags), `ZAKWITROOD`/`ZAKKENROOD` (the centre's white and red bags) or `ZAKKENRT24` (bin or bag) is grey; `GFT` on `ROLCONTAIN` green; `Papier` on `ROLCONTAIN` or `PKPAKKET` (bundles, blank frequency read as weekly, as Amsterdam's app does) paper; `GA` on `GROFVAST` is bulky waste on a fixed day ("grof afval"), which skips Christmas, Boxing Day and New Year's Day (Amsterdam collects household waste on those days, but not bulky waste). Easter, Ascension and Whit Monday are not known to change anything.

**Put-out time.** Every dated schedule carries Amsterdam's own instruction (`putOut`: how, from `afvalwijzerInstructie2`, then when and where), with whether it means the evening before ("Dinsdag vanaf 21.00 tot woensdag 07.00 uur") or the day itself ("Tussen 06.00 en 07.30 uur"). The bins tool lists same-day collections under `put_out_tomorrow`, never `put_out_tonight`.

**How far ahead.** A calendar only runs as far as every rule is known:

- weekly, nth-weekday and four-weekly rules: until the end of next year;
- a date list: until the end of its year. A list for next year (stated or not) says nothing about the bin's last days of this year, so it is dated before its year starts only when every listed weekday left this year is a day the row's own notice skips (as on 24 December 2026: no rolcontainers on 25 December), or none is left, and otherwise left undated until then; and a list for a year that has ended (or is further off) is left undated, since its end would cut every collection of the address;
- even/odd weeks (ISO week numbers, as Amsterdam's own app reads them; see `VERIFICATION.md`): up to two ISO week-years ahead, as far as `parity.turns` in `src/Registry.ts` says how the weeks after a 53-week year are numbered. After 2026's week 53, numbering restarts (week 1 of 2027 is odd), as in Amsterdam's app. The next 53-week year is 2032; the nightly live check fails with "due" five days before it ends.

An address's calendar is cut at the earliest of its schedules' limits, so no type silently runs out before another. A schedule whose days are not known from today on at all (an even/odd bin past a 53-week year with no `turns` entry) gets no days, like any rule Kliko does not date, and the address's other bins still show.

## Rules Kliko does not date

These schedules get no days, ever. When the row's waste type is known (only its days are not), the collector returns it as an unresolved schedule (`@kliko/core`'s `unresolvedSchedule`): the tools list it under `unresolved_schedules`, with reason `start_date_unknown` for a missing start week and `rule_not_understood` for anything else, and tell the resident to check Amsterdam's calendar. A row whose fraction and route type are unknown is not named. The address's other bins still show. Seen in the live table (counts in `VERIFICATION.md`), each with a reason the live test accepts:

| Reason | Rows |
| --- | --- |
| `4-weekly without a start date` | Residual waste in Weesp every 4 weeks, with "oneven week" or no frequency and no dates: which 4th week is not said (Amsterdam's own app ignores the 4 and shows it every odd week or every week) |
| `date list for next year` | Paper every 4 weeks on a list for next year, before that year starts, while a listed weekday of this year is left that the row's own notice does not skip: the list has no days before its first, so that day is not known (reason `rule_not_understood` in the tools). Dated once no such day is left, or from 1 January. Not accepted by the live check |

Any other reason (a new route type with days listed, frequency text, notice or put-out text) fails the nightly check. A row with no days in `afvalwijzerOphaaldagen2` is no pickup whatever its route, as in Amsterdam's own apps.

## What the live API does

- Unknown address: `200` with no rows. An address in the table has 6 rows (Glas, Textiel, Rest, Papier, GFT, GA).
- Letters and additions are in capitals; postcodes have no space.
- `_fields` projects fields, but `_links` and `id` always come back.
- Page numbers past 100 are refused (`403 permission_denied`).
- A refused key: `400 {"message": "invalid API key"}`. Bad input: `400` with the full request URL in `instance`.
- Notices (`afvalwijzerAfvalkalenderMelding`): "Gebruik 1 rolcontainer voor restafval." is informational. From 18 December 2026 every residual-waste bag route among homes (`ZAKKENRT`, `ZAKKENRT24`, `ZAKWITROOD`; Kliko reads the notice on `ZAKKENROOD` too) also carries a dated notice, "Op 25 en 26 december en 1 januari halen we geen afvalzakken op.", with `afvalwijzerAfvalkalenderVan` 2026-12-16 and `…Tot` 2027-01-01 (until then both were always empty). From 19 December grof afval (`GROFVAST`) carries "Op 25 en 26 december en 1 januari halen we geen grof afval op. Zet uw grof afval op de eerstvolgende ophaaldag weer buiten.", and rolcontainers (`ROLCONTAIN`) carry "Op 25 en 26 december en 1 januari legen we geen rolcontainers.", over the same window. Kliko reads each exact text, on its own route types only, as the usual schedule without the named days that fall in the row's own window (`DATED_NOTICES` in `Rule.ts`). Any other dated notice leaves the schedule out (`dated notice`). That includes the Christmas-tree notice on some GFT rolcontainers (to 17 January), which does not say whether GFT is collected on 1 January. A notice whose window (`…Tot`) ended before today no longer leaves a schedule out, even while the table still lists it (the owner's decision of 19 December 2026): from 18 January 2027 those rolcontainers show their usual GFT days. A text Kliko reads keeps skipping its (past) days, which can still be asked about.
- Planned runs are not published. The `v2` tables (`planningen`, one row per planned run) were always empty and were withdrawn by 23 December 2026 (404). The live check reads the dataset's own list of tables and asks for the withdrawn one, and fails with "due" once a new table appears or the old one answers: real dates could then be compared.

## Layers

| Layer | Use |
| --- | --- |
| `Amsterdam.layer` | Live. Needs an `HttpClient`. Reads `AMSTERDAM_API_KEY`, `AMSTERDAM_USER_AGENT` and `AMSTERDAM_REQUEST_TIMEOUT` from `Config`. |
| `Amsterdam.layerWith(options)` | Live with fixed options. |
| `Amsterdam.layerTest(table?)` | The real SDK over an in-memory table (`Testing.ts`), at the postcode `0000ZZ`. |
| `Retry.layer(policy)` | Replaces the retry policy (`Retry.noRetries` in tests). |
