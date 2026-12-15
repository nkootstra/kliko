# @kliko/omrin

An Effect-native SDK for [Omrin](https://www.omrin.nl)'s public waste calendar (Friesland, part of Groningen and the Gelderland Veluwe), and the `WasteCollector` on it for `@kliko/core`.

```ts
import { Omrin } from "@kliko/omrin"

const program = Effect.gen(function*() {
  const omrin = yield* Omrin
  const address = yield* omrin.findAddresses(query) // query from Address.toQuery
  return yield* omrin.schedules({ addressId: address.id, from, to })
}).pipe(Effect.provide(Omrin.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality Omrin serves.

## Collectors

One collector, Omrin (`omrin`), for every municipality in `src/Registry.ts`. Omrin names no municipality on its calendar and answers every address alike.

**Not served yet.** The 20 municipalities where Omrin collects are listed under `excluded` until the live check proves each (see `VERIFICATION.md`), so Kliko says Omrin collects there and that it cannot read the calendar yet:

| Province | Municipalities (CBS code) |
| --- | --- |
| Friesland | Achtkarspelen (0059), Ameland (0060), Harlingen (0072), Heerenveen (0074), Leeuwarden (0080), Ooststellingwerf (0085), Opsterland (0086), Schiermonnikoog (0088), Terschelling (0093), Weststellingwerf (0098), Tytsjerksteradiel (0737), Waadhoeke (1949) |
| Groningen | Pekela (0765), Westerwolde (1950), Het Hogeland (1966), Eemsdelta (1979) |
| Gelderland | Elburg (0230), Ermelo (0233), Harderwijk (0243), Oldebroek (0269) |

Omrin's address lookup knows no address in its Frisian and Groningen neighbours (Dantumadiel, Noardeast-Fryslân, Smallingerland, Súdwest-Fryslân, De Fryske Marren, Vlieland, Groningen, Midden-Groningen, Westerkwartier, Oldambt, Veendam, Stadskanaal): they are not Omrin's and not listed.

## Transport

Omrin's site (Umbraco) shows a calendar through a form on [omrin.nl/zelf-regelen/afvalkalender](https://www.omrin.nl/zelf-regelen/afvalkalender). There is no key, login or CAPTCHA. Omrin's app talks to another API (`api.omrinafvalapp.nl`) that needs app credentials: Kliko never uses it.

| Step | Request | Answer |
| --- | --- | --- |
| Lookup | `GET /api/postcodeapi/{postcode}/{number}[/{suffix}]`, the call the form's own script makes while a resident types | `204`: Omrin does not know the address. `200 { id, street, houseNr, houseNrAddition, zipcode, city }`: it does |
| Form | `GET /zelf-regelen/afvalkalender` | The form, an anti-forgery cookie, and two hidden tokens (`__RequestVerificationToken`, `ufprt`) |
| Send | `POST /zelf-regelen/afvalkalender` (`ZipCode`, `HouseNr`, `HouseNrAddition`, the two tokens) | `302` to `?step=1` and an `UMB_SESSION` cookie |
| Result | `GET /zelf-regelen/afvalkalender?step=1` | The calendar: a tab per year, a block per stream, each with the month tables |

`findAddresses` asks the lookup only (one request). `schedules` runs all four steps in a session of its own.

**What the live site does** (observed December 2026):

- **Suffixes.** The lookup takes a letter and addition in any spelling (`A1`, `A-1` and `A 1` are one unit) and returns Omrin's own form: a letter alone (`A`), an addition alone (`2`), or both with the addition right-aligned to four characters (`A   1`, `A  12`). The form accepts only that exact form: `A1` or `A-1` gives an empty page. A unit is never answered for its bare number, nor the other way round: in the feasibility probe 0 of 28 made-up units fell back to the bare number (lookup `204` and empty form every time, in four municipalities).
- **The result page never names the address in text.** Its PDF download links (`/api/CalendarPdf?zipCode=&houseNumber=&addition=&year=`) repeat exactly what was sent, and the SDK checks every one against the request.
- **Years.** On 15 December 2026 the page had tabs for 2026 and 2027. In some places (Ameland, Schiermonnikoog, Westerwolde) the 2027 tab listed streams with no day yet.
- **Days.** Two mobile tables per stream (January to June, July to December), a column per month and a day number per cell. A day marked `*` ("Let op gewijzigde inzameldag") is a moved day, still a pickup. The page also has a desktop table with the same days; the SDK ignores it.
- **Unknown address.** `204` at the lookup; the form, sent anyway, gives a page with empty tabs.
- **Known address without a calendar.** Rarely, the lookup knows an address and the form still gives the page with empty tabs (seen only in Eemsdelta, 15 December 2026). The SDK answers it as unreadable, never "no pickups", until it is known what Omrin means by it.
- Omrin publishes no rate limit.

**The SDK fails closed.** A lookup answering for another number or postcode, a form without its tokens, a send that is not redirected to `?step=1`, a result page without the calendar section, with links that disagree with each other or with the request, with no year, a month it does not know, a cell that is not a day, or a day that does not exist: each is an upstream error. So a block page, an outage or a changed page is never read as "not found" or "no pickups". An address the lookup knew but the form no longer does is an upstream error too.

**Years with no day.** A year whose tab lists streams but no day at all is not published for that address yet, never "no pickups": Kliko shows the calendar only through the last year with a day.

**Safeguards.**

- **One host.** Every request goes to `https://www.omrin.nl` (`Config.HOST`). No host or URL comes from a caller or a response, and redirects are never followed: the form's redirect is checked and the result page asked for by its fixed path.
- **One session per lookup.** Each `schedules` call opens a cookie jar of its own (a `Ref`) and drops it at the end. Cookies, tokens and pages are never stored, shared, cached or logged.
- **No address in traces or logs.** The client's own tracing is off for every request (URLs and bodies hold the address). Errors keep no body; decode errors say where a page broke without quoting it.
- **Honest user agent.** `kliko-omrin/0.1.0 (+https://github.com/nkootstra/kliko)`, changeable with `OMRIN_USER_AGENT`. The SDK never imitates a browser.
- **Bounded.** A timeout per attempt (`OMRIN_REQUEST_TIMEOUT`, 10 seconds by default), at most three retries for transient failures only, and a 2 MiB cap on every body.

## Terms and permission

- **`robots.txt`** (read 15 December 2026): `User-Agent: *`, `Disallow: /bin/`, `Disallow: /umbraco/`. The calendar page and the lookup are not disallowed.
- **The [disclaimer](https://www.omrin.nl/disclaimer) forbids reuse without written permission:** "Het beschikbaar stellen van deze informatie houdt geen licentie in voor het verveelvoudigen en/of verspreiden van deze informatie. Dergelijke handelingen zijn niet toegestaan zonder de voorafgaande schriftelijke toestemming van Omrin, haar klanten of de betreffende derde, behoudens ingeval van wettelijk toelaatbare handelingen zoals het printen en downloaden van informatie op deze website voor persoonlijk, niet commercieel gebruik."
- **`PERMISSION_REQUIRED`. The owner's decision: proceed,** as with DeAfvalApp. Kliko asks Omrin only about the address a person asked about, with its own user agent, then answers from its encrypted cache; it stores no address and credits Omrin on every answer.
- **The collectors come out if Omrin objects.** `KLIKO_DISABLED_PROVIDERS=omrin` pauses them at once.

## Waste types

| Omrin's stream | Kliko type | Why |
| --- | --- | --- |
| Sortibak | `GREY_PACKAGES` | "Plastic, blik, drinkpakken en restafval stop je in je grijze bak (Sortibak)" ([omrin.nl/zelf-regelen/scheiden](https://www.omrin.nl/zelf-regelen/scheiden)) |
| Restafval | `GREY` | The residual-waste container at the door |
| Biobak, Biobak extra route, GFT afval, GFTe afval | `GREEN` | Vegetable, fruit and garden waste (`GFTe`: with food scraps, the Gelderland name) |
| Oud papier en karton | `PAPER` | Paper and cardboard |
| Kerstbomen | `TREE` | Christmas trees, collected in January |
| Chemisch afval, Klein chemisch afval | `MOBILE_DROP_OFF` | A chemical-waste vehicle at a stop: bring it, nothing at the door |

Names are matched with case, spaces and hyphens ignored (`GFT-afval`, `GFT Afval`). Any other dated stream (Grofvuil, Grofvuil aanmelden, Grofvuil en elektrische apparaten, Elektrische apparaten, Snoeiafval, Grof tuinafval en takken, Takken en snoeiafval, Klein tuinafval, Klein tuinafval zomer, Restafvalcontainers, and Textiel, dated in the Gelderland municipalities) stays `Unknown` under Omrin's name: "check with your collector", never a bin to put out. Streams with no day (Kringloopgoederen, and Textiel elsewhere) are not shown.

## Put-out rules

Not recorded yet. The result page's tooltip on a stream says "Zet de bak op de aangegeven datum voor 7.00 uur aan de weg." (on the day, by 07:00). It is a deadline, not an earliest time, and whether a bin may go out the evening before is not said. Until the owner decides how to quote it, Kliko says Omrin states no time.
