# @kliko/circulus

An Effect-native SDK for [Circulus](https://www.circulus.nl)'s public waste calendar, and the Circulus `WasteCollector` for `@kliko/core`. Circulus collects household waste for 13 municipalities in Gelderland and Overijssel: Apeldoorn, Bronckhorst, Brummen, Deventer, Doesburg, Duiven, Epe, Lochem, Rheden, Rozendaal, Voorst, Westervoort and Zutphen.

```ts
import { Circulus } from "@kliko/circulus"

const program = Effect.gen(function*() {
  const circulus = yield* Circulus
  const { address } = yield* circulus.findAddresses(query) // query from Address.toQuery
  return yield* circulus.schedules({ addressId: address.id, from, to })
}).pipe(Effect.provide(Circulus.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly: `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality Circulus serves.

## Transport

Circulus's calendar page (`https://www.circulus.nl/afvalkalender/`) sends residents to `https://mijn.circulus.nl`, where they enter a postcode and house number and see their calendar. That site keeps the chosen address in a session cookie (`CB_SESSION`). It needs no account, key or CAPTCHA. The SDK uses the same three steps as the site, all on `mijn.circulus.nl`:

| Step | Request | Answer |
| --- | --- | --- |
| Register the number | `POST /register/zipcode.json`, JSON `{ zipCode, number }` | One unit: `{ success: true, customData: { municipality, … } }`, with the address now in the session. Several units: `customData.addresses`, each `{ address: "Teststraat 1 A, 0000ZZ TESTDORP", authenticationUrl }`. Unknown: `{ success: false, flashMessage: "Het opgegeven adres is niet bij ons bekend." }` |
| Choose a unit (several only) | `GET` the unit's `authenticationUrl`, a path on the same host | `302` to a page on `www.circulus.nl`. Not followed: the session already holds the unit |
| Confirm the address | `GET /afvalkalender/` | HTML whose heading names the address in the session (`Kalender: <span>Teststraat 1 A, 0000ZZ Testdorp</span>`) and `data-municipality-id` on the calendar element |
| Read the calendar | `GET /afvalkalender.json?from=YYYY-MM-DD&till=YYYY-MM-DD` | `{ success: true, customData: { response: { garbage: [{ code, dates }], … } } }` |
| Is a later year published? | `GET /afvalkalender.ics?year=YYYY` | `text/calendar`. An unpublished year answers with the rest of the current year instead. Only whether it holds a day in the year asked is read |

The site also offers residents the calendar as a file to import (`/afvalkalender.ics`, "Importeer afvalkalender") and as a PDF. The SDK reads its days from the JSON, and from the file only whether a later year is published; the live test reads the file's days as its oracle (see "Trusting the data").

No code was copied from anyone; the contract here was observed directly in December 2026. Circulus publishes no API terms. Its only terms (`Algemene voorwaarden digitale verkoop`) cover distance sales; the site has no disclaimer or terms of use. `robots.txt` on `www.circulus.nl` disallows only `/icontent/`, and `mijn.circulus.nl` has none. The calendar page says the calendar is put together with care but gives no rights ("kunnen hieraan geen rechten worden ontleend"). The owner decided (December 2026) to use the public calendar as Circulus's own site does. Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent.

**Safeguards.**

- **One host.** Every request goes to `https://mijn.circulus.nl` (`Config.HOST`). A unit link is followed only if it is a path on that host (`operations/session.ts`, `pathOf`); a link to another host, `//`, or a scheme is refused. Redirects are never followed.
- **One cookie jar per lookup.** Every operation opens a new session with its own cookie jar (a `Ref` through `HttpClient.withCookiesRef`) and drops it when done. No jar is shared between requests, stored, cached or logged, so two households asked about at once never meet (`test/client.test.ts`, "keeps two households apart"; breaking it fails that test and `test/http.test.ts`, "start every lookup with an empty cookie jar").
- **No address in traces or logs.** The request bodies, the page and the calendar name the address, so the HTTP client's own tracing is off. Errors keep no body, and decode errors name where a response broke without quoting it. Circulus's own ids (`arisId`, `objectCode`) and the unit links are never kept.
- **Timeouts and retries.** 10 s per request; 3 retries with jittered backoff from 250 ms for network errors, timeouts, 408, 429 and 5xx (a timeout retried once at most, `Upstream.budgeted`); `Retry-After` honoured up to 3 s, never waited out longer.
- **Fails closed.** An outage, an unexpected status, a refusal other than "niet bij ons bekend", a page that names another address, and a calendar answered without a session (`success: false`) are all `CollectorUnavailable`, never "not found" and never "no pickups".

## Addresses

Circulus knows a home by postcode and house number. It takes no letter or addition: a number with several units answers with the list of units, and the SDK chooses the one whose letter and addition (compared together in capitals: `A2`) are exactly the ones asked for. None or several is not found. Every unit label must be written for the postcode and number asked for, or the list is unreadable.

Then the calendar page must name exactly the address asked for: number, letter and addition, and postcode. Where its street part ends in a number, the heading could also be read as another number (`Teststraat 1 2`: number 1 with addition 2, or number 2 on "Teststraat 1"), so there the street must also be the one Circulus gave when registering. Elsewhere the street is not compared: Circulus does not always write it the same way in both places, and postcode, number and suffix together are unique. This matters: Circulus sometimes holds a number PDOK lists with a letter or addition as one bare unit, and its page then names the number without the letter. In the verification runs, between half and two thirds of random addresses with a letter or addition were found as typed (final run: 40 of 69). Kliko never drops a letter or addition to find a calendar, so such an address is not found. Asking for the bare number finds it.

The page also gives Circulus's number for the municipality. The collector accepts an address only if `Registry.ts` serves that municipality.

The address id Kliko keeps is `postcode:number:suffix` (`0000ZZ:1:A2`), built by the SDK. It is an address: never log it.

## Calendar

- **Any range at once.** `from` and `till` take any dates; the answer lists the days in that range per code. Each call to `schedules` registers and confirms the address again in a new session before reading it, so the days are always those of the address asked for.
- **Publication.** Circulus publishes a year as a whole, as the calendar file residents import (`/afvalkalender.ics?year=`); the 2027 files were online in December 2026. Its JSON runs ahead of that: in December 2026 it listed days in January 2028 for every home, and paper collections through 2029 for some, while the 2028 file was still empty. So for each year after the current one that a range touches, the SDK asks that year's file in the same session, at the same time as the calendar (at most three requests in flight), and shows the year's days only if the file holds a day in that year. For a year it has not published, Circulus's file holds the rest of the current year instead, so any event would not do. A file that is not a calendar, or a session lost there, makes the calendar unavailable. The SDK never extends a pattern; `calendar_known_until` in the core is the last pickup shown.
- **No `garbage`.** A home with only shared (underground) containers is answered without a `garbage` list. The session was confirmed first, so this is "no kerbside pickups", not a lost session. The nearby containers (`dumpLocations`) are not pickup days and are ignored.
- **No session.** Without an address in the session the calendar answers `200 { success: false, flashMessage: "Er heeft zich een onverwachte fout voorgedaan" }`. That is unavailable, never an empty calendar.

## Waste types

The calendar gives only a code per stream. Each code was matched to Circulus's own name for it, the event title in its calendar file on the same days (the live test checks this match for every sampled home, every night). What each stream is was then read from Circulus's own pages:

| Code | Circulus's name | Kliko |
| --- | --- | --- |
| `REST` | Restafval | `GREY` |
| `GFT` | GFT | `GREEN` |
| `PAP` | Papier & karton | `PAPER` |
| `PMD` | PMD | `PACKAGES` |
| `KERST` | Kerstboom | `TREE` |
| `BEST` | BEST-tas | Put out, under Circulus's name: the bag for books, electronics, toys and textiles, at the road before 7.30 ([circulus.nl/best-tas](https://www.circulus.nl/best-tas)) |
| `BESTAFR` | BEST-tas op afroep | Check with Circulus: collected only after the resident books it |
| `GFTAFR`, `RESTAFR` | GFT op maat, Restafval op maat | Check with Circulus. Circulus's Bronckhorst page describes "Inzamelen op maat": at selected addresses in the outlying area the green and grey containers are emptied only after the resident registers them for a round, up to two working days ahead ([circulus.nl/bronckhorst/iom](https://www.circulus.nl/bronckhorst/iom/)). These codes were also seen in Apeldoorn and Lochem, where Circulus publishes no description; reading them the same way there is an inference |

Any other code is `Unknown` under its code: Kliko says to check with Circulus and never to put something out. The live test fails on any name not mapped or listed in `KNOWN_UNMAPPED`.

## Trusting the data

The live test (`test/live.test.ts`, `KLIKO_LIVE=1`) compares every sampled home with Circulus's calendar file (`/afvalkalender.ics?year=…`), read with nothing of the SDK's: its own session, its own reading of the unit list, another endpoint and another format. Every day Kliko shows must be in the file under the name Circulus gives it, and the file must hold no other day; a file with repeat rules (`RRULE`, `EXDATE`) or an event it cannot read fails the test. This checks both the days and the code-to-type rules. Its limits: the file comes from the same collector, so it is not a second source; and the SDK also asks it whether a later year is published, so for that one question the two are not independent. The days themselves come from the JSON and are compared one by one.

## Registry

`src/Registry.ts` lists the served municipalities with Circulus's own number for each (`data-municipality-id`), and the exclusions with their reason (none so far). `VERIFICATION.md` has the proof.

To add a municipality: find Circulus's number for it from its calendar page, add it to `served`, run `KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 bunx vitest run --project circulus test/live.test.ts`, record the counts in `VERIFICATION.md`, and run `bun run coverage`.

## What the live site does

- The register endpoint takes `number` as digits only. A letter or addition in it is ignored or refused.
- A unit list can be long (up to 156 units seen for one number). Its labels are `Street N[ L][ T], 0000ZZ TOWN`, the town in capitals.
- Some unit labels hold more than a letter and addition after the number: in Voorst (14 December 2026), 1 of 15 units at one number had a word, a token with a slash, and digits with a letter there. Such a unit is written for the same postcode and number but can't be any letter or addition asked for, so the SDK chooses among the other units. If none of them matches, the answer is unavailable, never "not found": the unit asked for may be the odd one. Two or more readable units that match next to an odd one are "not found", as with several matches anywhere (see Addresses above).
- Choosing a unit answers `302` to `https://www.circulus.nl/api/visitor.php?…`. The session holds the unit without following it (the page named the chosen unit in 12 of 12 tries).
- Municipality numbers: Apeldoorn 2, Bronckhorst 3, Brummen 4, Deventer 5, Doesburg 6, Epe 7, Lochem 8, Zutphen 9, Voorst 10, Duiven 11, Westervoort 12, Rheden 13, Rozendaal 14.
- `/afvalkalender.ics` without a session answers `302` to `/login`; without `year` it holds only the rest of the current year.
- Once the address is in the session, the calendar and the year files can be asked at once: in 5 of 5 homes (14 December 2026) the answers were the same as asked one after another, and the session held for later requests. Cold, the three took 1,059 to 1,119 ms one after another and 345 to 528 ms at once; asked again, Circulus answers the files from a cache (about 25 ms each).
- No CAPTCHA, bot check or rate limit was met with an ordinary user agent.

## Layers

| Layer | Use |
| --- | --- |
| `Circulus.layer` | Live. Needs an `HttpClient`. Reads `CIRCULUS_USER_AGENT` and `CIRCULUS_REQUEST_TIMEOUT` from `Config`. |
| `Circulus.layerWith(options)` | Live with fixed options. |
| `Circulus.layerTest(homes?)` | The real SDK over an in-memory Circulus (`Testing.ts`), at the postcode `0000ZZ`. |
| `Retry.layer(policy)` | Replaces the retry policy (`Retry.noRetries` in tests). |
