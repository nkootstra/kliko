# @kliko/mijnafvalwijzer

An Effect-native SDK for MijnAfvalwijzer (AfvalWijzer, by MV Infoprojects B.V.): one public website on which many Dutch municipalities publish their waste calendar. It reads an address's public calendar page, checks it and decodes it, types every failure and retries what is transient. It runs on Cloudflare Workers, Node and Bun. Its peer dependencies are `effect` and [`@kliko/core`](../core).

- `MijnAfvalwijzer` is the raw SDK: an address lookup and its calendar (`sdk.forEntry(entry)`).
- `collectors` is one `WasteCollector` per entry in the registry (`Registry.ts`), with the municipalities it serves, which is what `@kliko/core`'s `Calendar` asks.

```ts
import { Calendar, ResponseCache } from "@kliko/core"
import { collectors, MijnAfvalwijzer } from "@kliko/mijnafvalwijzer"
import { Pdok } from "@kliko/pdok"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"

const Live = Calendar.layer(collectors).pipe(
  Layer.provide(MijnAfvalwijzer.layer.pipe(Layer.provide(Pdok.layerRegister()))),
  Layer.provide(Pdok.layer()),
  Layer.provide(ResponseCache.layerNone),
  Layer.provide(FetchHttpClient.layer)
)

const program = Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const home = yield* calendar.resolve({ postCode: "0000ZZ", houseNumber: 1 })
  return yield* calendar.upcoming(home, { days: 14 })
})
```

## Transport decision (ADR)

**Status:** accepted, December 2026.

**Context.** MijnAfvalwijzer offers three possible transports:

| Transport | What it is | Verdict |
| --- | --- | --- |
| JSON API (`api.mijnafvalwijzer.nl/webservices/appsinput/`) | The API behind the AfvalWijzer app | **Not used.** It needs an API key; without one it answers "API KEY doesn't exist". A key that circulates in public integrations belongs to MV Infoprojects' own app. Kliko does not use credentials it was not given. |
| iCalendar (`POST /site/getcalendar`, then a feed on the API host) | The page's "add to your calendar" button: the site mints a feed URL for the address in the visitor's session | **Not used: incomplete.** Checked 12 December 2026 against the page for random addresses: in Veldhoven the feed held only 2026 while the page already showed 2027 (none of 2027's dates in the feed); in Meppel 52 of 176 dates were missing; in Amstelveen 7 of 96. The feed never had a date the page lacked. It also takes a session and two extra requests, and creates a feed on the server for every address asked about. |
| HTML calendar page (`www.mijnafvalwijzer.nl/nl/{postcode}/{number}/{suffix}`) | The public page residents open in a browser | **Used.** No login or key; it is what the site shows anyone. The site has no `robots.txt` and no terms of use; the [Home Assistant integration by mampfes](https://github.com/mampfes/hacs_waste_collection_schedule) (MIT) reads the same page. |

**Decision.** Read the public HTML page, as little of it as needed, with the safeguards below. If MV Infoprojects grants Kliko its own API key, switch to the JSON API: only `operations/request.ts` and `schemas/Page.ts` change.

**Consequences.**

- *A markup change breaks reading.* The parser relies on four anchors: the `<title>`, the `id="jaar-YYYY"` year sections, the `#waste-{code}` entry links, and the `span-line-break` date spans. Attribute order, quotes, extra classes and attributes don't matter (tested). Anything else fails the page with `UpstreamDecodeError`, which reaches people as "MijnAfvalwijzer can't be read right now". Wrong dates never reach them: every date's weekday must agree with its year, every date in a section must belong to an entry the parser read, and the heading must name the requested postcode and number. During an outage the core's `ResponseCache` keeps serving the last good calendar. The live test (`test/live.test.ts`) catches a change; run it on a schedule.
- *Pages are large* (0.3 to 7.7 MB). The calendar ends within the first ~650 KB, so the body is streamed and reading stops at the first `id="waste-` anchor, or at 2,000,000 characters at most. In three pages read on 25 December 2026 (three municipalities) the year sections ended 127 to 198 KB in, and that anchor (`waste-info-sections`) followed at 199 to 345 KB, after the month grid. A cut by the cap inside a year section fails to decode. A cut exactly between two year sections, or inside the next section's opening tag, is not detected: it would read as a calendar a year short. That needs a calendar part longer than 2,000,000 characters: three times the ~650 KB bound above, ten times the three pages of 25 December. Neither the parser nor the live test checks for it.
- *The URL is the address.* The HTTP client's own tracing is off for these requests (its spans would record the URL). Logs carry error tags only, and errors carry no page content.
- *Units.* The site knows addresses by postcode and number, with the letter or addition as typed (`12A`, `12-2`, `12A-2`). It cannot list the units at a number, and its heading never repeats the letter or addition. The SDK asks for the letter and addition the person typed: the site answers for that address or redirects to its `/error` page (`AddressNotFound`). A unit with both is asked as `12A-2` and, only when the site redirects that to `/error`, once more as `12A2`: the site knows some such units by the joined spelling only (a Rotterdam home, 20 December 2026). Any other failure on either spelling is an upstream error, never "not found". It never drops a letter or addition to find a calendar. The heading cannot confirm the unit, only the postcode and number, and `12A2` is also how the site would spell number 12 with addition `A2`. So `12A2` is asked only when PDOK's address register (postcode only) lists no unit at that number with no letter and addition `A2`; otherwise the unit is "not found" (in Rotterdam, `NotListed` when the register lists it). A register outage there is an outage, never "not found" or an unguarded `12A2`. The register is read only on that second step; in Rotterdam once per lookup, shared with the `NotListed` check. (`12A` has the same ambiguity, letter or addition, and is not guarded.) Most addresses with a letter or addition were not found in the admission runs, before the joined spelling: 55% of those sampled (see `VERIFICATION.md`).

## Operations

| | Request | Notes |
| --- | --- | --- |
| `findAddresses(query)` | `GET /nl/{postcode}/{number}/{suffix}` | One address, as typed (a letter with an addition: `A-2`, then `A2` when the site does not know `A-2` and the register has no unit whose addition alone is `A2`). Its id is the path the site answered. A redirect to `/error` (on both spellings, for such a unit) is `AddressNotFound`; any other redirect is an `UpstreamHttpError`, never followed. |
| `schedules({ addressId, from, to })` | The same page | The year sections on the page (this year's remaining dates and next year's, as far as published), grouped by type within the range. An id the SDK did not build is `InvalidParameters`. A page that is now unknown is unavailable, never "no pickups". |

A lookup and the calendar that follows it share one request: decoded pages are kept for 30 seconds in the Worker's memory (`PAGE_TTL`, at most 32 pages, `Upstream.keepAnswers`), never in a store, and failures are never kept. Only a finished page is shared: a page still being read is never joined by another request, because on Workers a request woken by another request's read hung on its own next fetch (seen in workerd, `bun run test:workerd`). Two requests asking for one page at the same moment each read it.

## Registry

`Registry.ts` lists who publishes each municipality's calendar on the site. The address alone selects the calendar, so an entry configures nothing about the platform: it records a municipality that the live test proved, the collector residents know (Cure for Eindhoven, Geldrop-Mierlo and Valkenswaard; otherwise the municipality itself), where residents can check, and any waste-type rules only that municipality needs. Municipalities on the site that failed the proof are under `excluded`, with the reason. See `VERIFICATION.md`.

### Rotterdam: a calendar that lists some addresses only

Rotterdam publishes days on the site only for homes with their own bins (kliko's). Homes on neighbourhood containers (wijkcontainers, emptied by sensor on no fixed days) and businesses are not on it. Its entry carries `unlisted` (the owner's decision, 15 December 2026), and the SDK needs the `AddressRegister` (`@kliko/pdok`, asked by postcode only):

- A redirect to `/error` there is checked against the register (`Collector.confirmUnlisted` in `@kliko/core`). The exact unit (number, letter and addition) is `NotListed`, with Rotterdam's reasons. One the register lacks is `AddressNotFound`. A register outage is `CollectorUnavailable`.
- A listed home's answers carry Rotterdam's note: glass, textiles and any type the calendar does not list go to neighbourhood containers, so a missing type is never "not collected".
- In January a listed Rotterdam home whose page has no day at all is answered "Kliko does not know, check with your collector" (`empty_in_january`), with Rotterdam's note, as on every MijnAfvalwijzer entry (`emptyInJanuary`). An unlisted home stays `NotListed` with Rotterdam's reasons, in January too.

Every other entry lists every address, so a redirect to `/error` stays `AddressNotFound` and the register is never asked. See `VERIFICATION.md` for the counts.

## Waste types

`schemas/PickupType.ts` maps an entry by its code **and** label, never by the code alone: `takken` is branches in one municipality and a drop-off truck ("Mobiel Scheidingsstation") or a chemical-waste truck ("KCA Wagen") in others. Only pairs seen in live calendars and checked by hand are mapped. Anything else is `Unknown` with the collector's own label, so it is shown as the collector names it. A few entries are not collections at the address and are left out: a chemical-waste depot (`kcalocatie`), a closed recycling centre (`milieustraat_gesloten`), and days to bring garden waste somewhere.

## What the live site does

- An unknown postcode and number: `302` to `https://www.mijnafvalwijzer.nl/error`.
- Dates are written `donderdag 10 december` without a year; the year comes from the section.
- Each date appears twice: in the year sections and in a month grid outside them.
- Some municipalities trim this year's past dates; others show the whole year.
- An address without kerbside pickups (container homes) gets its normal page, heading included, with the whole calendar block left out: no year sections, no month grid, and no notice saying so. Such a page can run past the read cap before its first waste-guide anchor, so it is read to the cap. In January (Amsterdam) the SDK's collectors declare `emptyInJanuary`, so the Calendar answers such an address "Kliko does not know, check with your collector" (`empty_in_january`) instead, since this year may not be published yet (the owner's decision of 23 December 2026).
- The heading names the town in capitals (some show the municipality instead), and never the letter or addition. Some name no town at all (a Tynaarlo home, 20 December 2026): the address then has a blank town, never a guessed one, and such a page is read only when it has a calendar. One with no day at all stays unreadable, never "no kerbside pickups" (Tynaarlo, the decision of 17 December 2026), and so does one that names neither street nor town (only the house number and postcode), with or without days; its issue says which. Only in Tynaarlo are such pages without a day bounded rather than failed (the owner's decisions of 24 December 2026, see VERIFICATION.md).

## Layers

| | |
| --- | --- |
| `MijnAfvalwijzer.layer` | Live; needs an `HttpClient` and an `AddressRegister`. `MIJNAFVALWIJZER_USER_AGENT` and `MIJNAFVALWIJZER_REQUEST_TIMEOUT` (default 10 s) from `Config`. No credential. |
| `MijnAfvalwijzer.layerWith(options)` | Live with fixed options. |
| `MijnAfvalwijzer.layerTest(site?)` | The real SDK over an in-memory site (`Testing.ts`), with pages in the live markup at `0000ZZ`. |
| `Retry.layer(policy)` | Replaces the retry policy (default: exponential from 250 ms, 3 retries, honouring a short `Retry-After`; `Upstream.send` retries a timeout once at most). |
