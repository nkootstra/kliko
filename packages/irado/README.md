# @kliko/irado

An Effect-native SDK for [Irado](https://www.irado.nl)'s public waste calendar, and the `WasteCollector`s on it for `@kliko/core`. Irado collects household waste in Capelle aan den IJssel, Schiedam and Vlaardingen; Kliko serves all three.

```ts
import { Irado } from "@kliko/irado"

const program = Effect.gen(function*() {
  const irado = yield* Irado
  const address = yield* irado.findAddresses(query) // query from Address.toQuery
  return yield* irado.calendar({ addressId: address.id, from, to }) // Irado's entries: a day and a stream name
}).pipe(Effect.provide(Irado.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality Irado serves.

## Collectors

| Collector (id) | Municipality | Calendar residents use |
| --- | --- | --- |
| Irado (`irado-schiedam`) | Schiedam | [irado.nl/afvalkalender](https://www.irado.nl/afvalkalender), the Irado App |
| Irado (`irado-vlaardingen`) | Vlaardingen | the same |
| Irado (`irado-capelle`) | Capelle aan den IJssel | [irado.nl/capelle/afvalkalender](https://www.irado.nl/capelle/afvalkalender) (the page the municipality links), the Irado App |

Irado answers for every address alike and names no municipality. There is one entry per municipality only because Irado's put-out rules differ between them (see "Put-out rules"); residents see Irado in each.

**Capelle aan den IJssel: most sampled homes have an empty calendar.** Many of its homes use neighbourhood containers ("In de wijken zijn boven- en ondergrondse restafvalcontainers geplaatst", [capelle/afvalsoorten/restafval](https://www.irado.nl/capelle/afvalsoorten/restafval)): 5 of 90 random homes had days in the live check of 24 December 2026, and every known home matched Irado's own Capelle page. On 14 December none of 32 had days, and Capelle was left out until then (see `VERIFICATION.md`). An empty calendar is answered "no kerbside pickups", as in Schiedam and Vlaardingen (the owner's decision of 24 December 2026); in January "Kliko does not know" (see below).

**Voorne aan Zee is not Irado's.** Irado works there since 2026, but only in the public space ("onkruid verwijderen", "zwerfafval opruimen", "bovengrondse afvalbakken legen in Hellevoetsluis en Oudenhoorn", [irado.nl/voorne-aan-zee](https://www.irado.nl/voorne-aan-zee)); it collects no household waste, and its calendar knows no address there. The municipality's own calendar page sends residents to the Reinis-app ([voorneaanzee.nl/afvalkalender](https://www.voorneaanzee.nl/afvalkalender)): Reinis collects there. It is not listed even as left out, because Kliko answers a left-out municipality with "Irado collects in Voorne aan Zee", which would be untrue. Kliko answers it through Reinis (`@kliko/reinis`).

## Transport

Irado's site is WordPress. Its public REST namespace `wsa/v1` (`GET https://www.irado.nl/wp-json/wsa/v1` lists its routes) answers a calendar for a postcode and house number, with no key, login or cookie. The SDK uses one route:

| Endpoint | Parameters | Answer |
| --- | --- | --- |
| `GET /wp-json/wsa/v1/location/address/calendar/pickups` | `zipcode` (`1234AB`), `number`, `extention` (Irado's spelling; letter and addition together, `A`, `2`, `A-2`, empty for none) | `200 {"valid":false}`: Irado does not know the address |
| | | `200 { valid: true, calendar_data: { pickups: { "2027": { "1": { "12": [{ date: "12/01/2027", type: "papier", year, month, day, … }] } } } } }`: the days from today on |
| | | `200 { valid: true, calendar_data: { pickups: [] } }`: an address without a bin at the door |

Irado's own website does not call this route: its calendar page (`/afvalkalender`, and per municipality, such as `/capelle/afvalkalender`) is a form posted back to WordPress (with a one-time `wsa_calendar` token), which draws the same calendar as a month grid. The REST route is the one machine-readable form of it. The live test reads the website's month grid as its oracle (see `VERIFICATION.md`).

**What the live endpoint does** (observed December 2026):

- It answers 200 for a known and an unknown address alike. Only `valid` tells them apart.
- The calendar runs from today to the end of the last published year (2027, complete, on 14 December 2026). There is no day before today, so a range in the past has none.
- Days are grouped by year, month and day with unpadded keys. Each pickup repeats its date as `DD/MM/YYYY` and as `year`, `month`, `day`. `time` is midnight UTC, not Amsterdam: the SDK ignores it.
- PHP writes an empty array as `[]`, so an address without pickups gets `pickups: []` where a calendar is an object. The SDK reads it as an address without pickups at the door. In January (Amsterdam) the SDK's collectors declare `emptyInJanuary`, so the Calendar answers such an address "Kliko does not know, check with your collector" (`empty_in_january`) instead, since this year may not be published yet (the owner's decision of 23 December 2026).
- The answer also holds the address as one line of text (`ServiceAddressFull`), Irado's area codes and a list of stream names. The SDK reads none of them.
- **Suffixes.** Irado keeps its own address list, not the national register. The extension is matched exactly with case and separators ignored (`A-2`, `A2` and `a 2` are one unit); a bare number never answers for a unit, nor a unit for its bare number, nor a letter for a letter with an addition. Many units with an addition in the national register are unknown to Irado in every spelling, and Irado's website form does not find them either.
- Answers took about two seconds. Irado publishes no rate limit.
- The response sets a `PHPSESSID` cookie, which the calendar does not need. The SDK sends no cookie and keeps none.

**The SDK fails closed.** Anything that is not a 200 with Irado's JSON in one of the shapes above (another status, a redirect, a page that is not JSON, a non-empty list where the calendar goes, a date that is not `DD/MM/YYYY`, not a real day, or disagrees with where it is filed) is an upstream error. So a block page, an outage or a changed format is never read as "not found" or "no pickups".

**Safeguards.**

- **One host.** Every request goes to `https://www.irado.nl/wp-json/wsa/v1` (`Config.HOST`, `Config.BASE_PATH`). No host or URL ever comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The query string is the address, so the HTTP client's own tracing is off for these requests. Errors keep no body, and decode errors name where a response broke without quoting it.
- **Honest user agent.** `kliko-irado/0.1.0 (+https://github.com/nkootstra/kliko)`, changeable with `IRADO_USER_AGENT`. The SDK never imitates a browser.
- **Bounded.** A timeout per attempt (`IRADO_REQUEST_TIMEOUT`, 15 seconds by default), at most three retries for transient failures only (a timeout retried once at most, `Upstream.budgeted`), and a 2 MiB cap on the body.
- **One request per question.** The lookup and the calendar ask for the same URL. Until December 2026 the SDK kept no state and asked twice; now the lookup's answer is kept for 30 seconds in the Worker's memory (`operations/answers.ts`, over `Upstream.keepAnswers`: never in a store, never logged, a failure never kept) and the calendar reads it, so a cold question is one request to Irado, not two. Halving the load on a host with no published limit was worth that small state; it holds up to 32 answers (`CAPACITY`), each for 30 seconds at most, shared by every question in the Worker isolate and including not-found answers (`findAddresses.ts` keeps an answer before checking it).

**Network blocks.** Irado answered from Cloudflare Workers and from GitHub's runners as it does from a home connection (14 December 2026: the PR preview's smoke test and the live check). That can change. If Irado blocks a network Kliko runs on, Kliko answers "can't be read right now" for Irado's municipalities (cached calendars keep answering for up to seven days). Kliko never works around a block.

## Terms and permission

- **No restrictions published.** The site's [disclaimer](https://www.irado.nl/disclaimer) says the information is general and no rights can be derived from it ("Aan deze algemene gegevens kunnen dan ook op geen enkele wijze rechten worden ontleend"); it has no clause on reuse. Irado's general terms ([Algemene Voorwaarden NV IRADO](https://www.irado.nl/files/IRADO_Algemene_voorwaarden.pdf)) govern its services to business clients, and the shop terms the web shop. The [privacy statement](https://www.irado.nl/privacyverklaring) says the postcode and house number are used "om de juiste afvalkalender of containerlocaties te tonen".
- **`robots.txt`** allows every agent everywhere but `/wp-admin/` and the shop's paths. The endpoint sends `x-robots-tag: noindex`, which is about indexing.
- **The owner's decision (14 December 2026):** proceed. Kliko asks Irado only about the address a person asked about (one lookup and one calendar request, then the encrypted cache), with its own user agent, and stores no address.
- **Credit:** every answer carries a source line naming Irado, saying Kliko reads it and is not affiliated. No licence is claimed.
- **If Irado objects:** remove the collectors, or pause them at once with `KLIKO_DISABLED_PROVIDERS=irado`.

## Waste types

| Irado's name | Kliko type | Why |
| --- | --- | --- |
| `rest` | `GREY` | The residual-waste kliko or minicontainer at the door |
| `gft` | `GREEN` | The GFT kliko or minicontainer |
| `papier` | `PAPER` | The paper and cardboard kliko or minicontainer |
| `kunststof` | unmapped | Listed among an address's streams, but never with a day: plastic, metal and drinks cartons go in the residual waste ("Pmd mag voortaan bij het restafval worden weggegooid", Schiedam; the same on Vlaardingen's page) |

Any other name stays `Unknown` under its own name: "check with your collector", never a bin to put out. The live test fails on a dated name it does not know.

## Put-out rules

Only from Irado's own text, per municipality (`src/Registry.ts`):

| Municipality | Streams | Rule | Source |
| --- | --- | --- | --- |
| Vlaardingen | `gft`, `papier` | On the day, from 06:00: "Zet de minicontainer(s) op de ophaaldag tussen 6.00 en 7.30 uur ’s ochtends aan de stoeprand of op de verzamelplaats." | [vlaardingen/afvalwijzer](https://www.irado.nl/vlaardingen/afvalwijzer) |
| Capelle aan den IJssel | `papier` | On the day, no earliest time stated: "Bied de container voor 7.30 uur op de ophaaldag aan de straat of aanbiedplaats aan." | [capelle/afvalsoorten/oud-papier](https://www.irado.nl/capelle/afvalsoorten/oud-papier) |
| Schiedam | none | Paper is emptied in the evening by schools and associations in some districts ("Maandagavond: Sveaparken en Woudhoek", …) and by Irado in the morning elsewhere, and the calendar doesn't say which an address is | [schiedam/afvalsoorten/oud-papier](https://www.irado.nl/schiedam/afvalsoorten/oud-papier) |

Irado publishes no time for residual waste or GFT in Schiedam and Capelle aan den IJssel, or for residual waste in Vlaardingen: those go out the evening before, as residents expect, and Kliko says Irado states no time.
