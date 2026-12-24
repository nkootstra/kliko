# @kliko/rova

An Effect-native SDK for [ROVA](https://www.rova.nl)'s public waste calendar API, and the ROVA `WasteCollector` for `@kliko/core`. ROVA collects household waste for 22 municipalities, 21 of them answered by Kliko (Oost Gelre is left out after GRIP rejected a home on 22 December 2026; De Bilt and Leusden too from 1 January 2027, Arnhem from 1 July 2027) in Overijssel, Gelderland, Utrecht, Flevoland and Drenthe.

```ts
import { Rova } from "@kliko/rova"

const program = Effect.gen(function*() {
  const rova = yield* Rova
  const { address } = yield* rova.findAddresses(query) // query from Address.toQuery
  return yield* rova.schedules({ addressId: address.id, from, to })
}).pipe(Effect.provide(Rova.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly: `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality ROVA serves.

## Transport

ROVA's own calendar page (`https://www.rova.nl/inzamelkalender`, an Angular app under `/mijn-rova/`) reads a JSON API on the same host. It needs no key, cookie or header. The SDK uses two of its endpoints, both `GET`:

| Endpoint | Parameters (exact casing) | Answer |
| --- | --- | --- |
| `/api/address` | `postalCode`, `housenumber`, `addition` | The address, ROVA's number for its municipality (`municipalityId`) and its own address id (`koad`, never kept). Unknown: `404 {"error":"adres_niet_gevonden"}` |
| `/api/waste-calendar/year` | `postalcode`, `houseNumber`, `addition`, `year` | `[{ date, wasteType: { code, title }, isIrregular }]`. Unknown address: `200 []` |
| `/api/my-rova/grip/location` | `postalCode`, `housenumber`, `addition`, `token` (empty) | The nearest GRIP-wagen stop: `{ nextDate: { date }, fullSchedule: [date], … }`. No GRIP-wagen in the municipality: `204`. Unknown address: `500 {"code":"ADDRESS_INVALID"}` |

An older API at `api.inzamelkalender.rova.nl`, which ROVA called "never intended for public use" (pippyn's integration, issue #501), is not used. The current endpoints are the ones ROVA's own public site calls today, and the ones the open-source Home Assistant integrations switched to (mampfes, MIT; xirixiz, MIT; pippyn, Apache-2.0; trashchecker and GarbageCalendar, GPL-3.0). No code was copied from them; the contract here was observed directly. `robots.txt` allows everything; ROVA publishes no API terms. The owner decided (December 2026) to use these public endpoints as ROVA's own site does. Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent.

**Safeguards.**

- **One host.** Every request goes to `https://www.rova.nl` (`Config.HOST`). No host or URL ever comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The query string is the address, so the HTTP client's own tracing is off for these requests. Errors keep no body, and decode errors name where a response broke without quoting it.
- **Timeouts and retries.** 10 s per attempt; 3 retries with jittered backoff from 250 ms for network errors, timeouts, 408, 429 and 5xx (a timeout retried once at most, `Upstream.budgeted`); `Retry-After` honoured up to 3 s, never waited out longer.
- **Fails closed.** An outage, an unexpected status or an unreadable response is `CollectorUnavailable`, never "not found" and never "no pickups".

## Addresses

ROVA knows a unit by postcode, house number and one `addition` holding the house letter and the addition together, in capitals: `A`, `2`, `A2`. The SDK sends exactly what the person typed and never drops a letter or addition to find a calendar. ROVA refuses additions it does not know (64 of 64 made-up additions at real numbers were refused), so a found address is real.

`/api/address` is the lookup. Its answer must name the address asked for (postcode, number and addition), or the response is unreadable. ROVA also says which of its municipalities the address is in: the collector accepts the address only if `Registry.ts` serves that municipality, so an address ROVA knows elsewhere (De Bilt, before it is added) is not this collector's.

The address id Kliko keeps is `postcode:number:addition` (`0000ZZ:1:A2`). It is an address: never log it.

## Calendar

- **A year at a time.** `year=2026` returns 2026 and, once published, 2027; `year=2027` returns 2027 only. The SDK asks for every year the range touches and merges entries per type and day.
- **Publication.** ROVA publishes a whole year at once: the 2027 calendars went online on 9 December 2026 for every address. A year not yet published is an empty list, and the SDK reports exactly the days ROVA lists, never extending a pattern. `calendar_known_until` in the core is the last listed pickup.
- **Empty is not "no pickups" on its own.** ROVA answers `[]` for an address it does not know too. When every year comes back empty, the SDK asks `/api/address` again: if ROVA no longer knows the address, the calendar is unavailable, not empty.
- **Days.** A day is written `2027-01-13T00:00:00Z`. Despite the `Z` it is the local calendar day (weekly pickups keep their weekday all year), so the SDK takes the date part. Any other time fails to decode, rather than risk a shifted day.
- **Holidays.** Moved pickups are already on their new day in the list (`isIrregular: true` marks them; the SDK does not need it).

## Waste types

`schemas/PickupType.ts` maps a code together with the name it was seen with in the live calendars (December 2026, all 22 municipalities):

| Code | ROVA's name | Kliko |
| --- | --- | --- |
| `RST` | Restafval | `GREY` |
| `GFT`, `GFT-EM` | Gft, Gft in emmers | `GREEN` |
| `PMD`, `PMDZAK` | Pmd, Pmd in zakken | `PACKAGES` |
| `PAP`, `LOSPAP` | Oud papier en karton, Los papier | `PAPER` |
| anything with `GRIP` | GRIP-wagen | `MOBILE_DROP_OFF` |

Everything else is `Unknown` with ROVA's own name, shown as ROVA names it. "Medisch afval" (Westerveld) is the one such stream seen so far. No Christmas tree, branch or textile round appeared in any sampled calendar; if one appears it is shown under ROVA's name until its code is mapped.

**The GRIP-wagen** ("Grondstoffen Inleverpunt") is a truck that parks nearby for residents to bring small electrical appliances, chemical waste, hard plastics and the like, in 14 of ROVA's municipalities. Its stops do not come from the calendar API: ROVA's own site asks the GRIP endpoint for the stop nearest the address and adds its days to the calendar as `{ code: "grip", title: "GRIP-wagen" }`. Kliko does the same:

- It lists only the days ROVA lists (`fullSchedule`, a few weeks ahead, and `nextDate`), never days worked out from the schedule text ("Zaterdag (oneven weken)").
- They are a `MOBILE_DROP_OFF`: `get_bins_to_put_out` lists them apart and never says to put a bin out for them. Any stream whose code or name contains GRIP is one, wherever it comes from.
- The stop's name, place and hours are not passed on: the tools have no field for them yet.
- A municipality without a GRIP-wagen answers 204: no drop-off days. Any failure of the endpoint makes the whole calendar unavailable, never a calendar that silently lacks the truck.

An unknown type would count as a bin, so the live test fails on any stream no rule maps.

## Registry

`src/Registry.ts` lists the served municipalities with ROVA's own number for each (from `/api/address` and `/api/municipalities`), the exclusions with their reason, `starts`: served municipalities ROVA takes over on a known date (none of its days before then shown; answers before then name the collector until then, `previous`, unless a collector in Kliko hands it over), and `upcoming`: municipalities announced to move to ROVA that it cannot answer for yet, with their date. `VERIFICATION.md` has the proof.

- **Kampen** is excluded. ROVA lists it, but the municipality collects household waste itself; ROVA collects only glass and chemical waste there. Kliko answers for Kampen through MijnAfvalwijzer.
- **De Bilt** moves to ROVA on 1 January 2027 and is `upcoming`, not served: the owner's decision of 18 December 2026. It was served with a dated start until then, but ROVA knows homes there with no 2027 day (see `VERIFICATION.md`, "De Bilt"), and such a home would read as "no pickups" once GRIP answers 204 for it. Its addresses are answered as not covered until a 30-home recheck finds every home with 2027 days; the nightly check fails with "due" from 1 January.
- **Leusden** moves to ROVA on 1 January 2027. Its dated start names Remondis and links to the municipal calendar page for earlier dates. The December publication gap is documented in `VERIFICATION.md`.
- **Upcoming:** De Bilt from 1 January 2027 and Arnhem from 1 July 2027. They are not routed to ROVA and not counted. One without ROVA's number (Arnhem) fails the live test with "due" as soon as ROVA's `/api/municipalities` lists it, so it can be proven and given a `starts` entry before its date. From its date on, the live test samples each one at ROVA and fails with "due", so the nightly check opens an issue to verify it and move it to `served` (for Arnhem, also taking it off PreZero in `packages/opzet/src/Deployment.ts`).

To add a municipality: find ROVA's number for it (`GET /api/municipalities`), add it to `served` (and to `starts` when ROVA takes it over on a later date; the live test then compares its days from that date), run `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bunx vitest run --project rova test/live.test.ts`, record the counts in `VERIFICATION.md`, and run `bun run coverage`.

## What the live API does

- Unknown address: `/api/address` answers `404 {"status":404,"error":"adres_niet_gevonden"}`; the calendar answers `200 []`.
- A letter must be in capitals and joined to the addition: `addition=A2`. A lower-case letter is not found.
- The address answer's `postalCodeFull` has no space; `city` is in capitals (`ZWOLLE`); `addition` is `null` without one.
- The calendar for the current year includes next year's entries once they are published.
- The GRIP endpoint answered 200 for homes in Zwolle, Hardenberg and Steenwijkerland, 204 in Amersfoort and Raalte, and `500 ADDRESS_INVALID` only for addresses `/api/address` did not know either (39 sampled addresses).
- Leusden (25) and De Bilt (26) are in ROVA's API with 2027 calendars ahead of their move; Arnhem is not yet. ROVA lists Leusden homes it knows with no day at all more often than anywhere it serves, and lists some De Bilt homes that way too (December 2026).

## Layers

| Layer | Use |
| --- | --- |
| `Rova.layer` | Live. Needs an `HttpClient`. Reads `ROVA_USER_AGENT` and `ROVA_REQUEST_TIMEOUT` from `Config`. |
| `Rova.layerWith(options)` | Live with fixed options. |
| `Rova.layerTest(addresses?)` | The real SDK over an in-memory ROVA (`Testing.ts`), at the postcode `0000ZZ`. |
| `Retry.layer(policy)` | Replaces the retry policy (`Retry.noRetries` in tests). |
