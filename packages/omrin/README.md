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

**Served**, each admitted by the live check at 30 compared homes (see `VERIFICATION.md`, "Admission: Friesland", "Admission: Groningen" and "Admission: Gelderland"): Achtkarspelen (0059), Ameland (0060), Harlingen (0072), Heerenveen (0074), Leeuwarden (0080), Ooststellingwerf (0085), Opsterland (0086), Weststellingwerf (0098), Tytsjerksteradiel (0737) and Waadhoeke (1949) in Friesland; Pekela (0765), Westerwolde (1950), Het Hogeland (1966) and Eemsdelta (1979) in Groningen; Elburg (0230), Ermelo (0233), Oldebroek (0269) and Nunspeet (0302) in Gelderland.

**Not served yet.** The other municipalities where Omrin collects are listed under `excluded` until the live check proves each, so Kliko says Omrin collects there and that it cannot read the calendar yet:

| Province | Municipalities (CBS code) |
| --- | --- |
| Friesland | Schiermonnikoog (0088), Terschelling (0093) |
| Gelderland | Harderwijk (0243) |

Omrin knows no address in its Frisian and Groningen neighbours (Dantumadiel, Noardeast-Fryslân, Smallingerland, Súdwest-Fryslân, De Fryske Marren, Vlieland, Groningen, Midden-Groningen, Westerkwartier, Oldambt, Veendam, Stadskanaal), nor in Putten and Hattem next to its Gelderland ones: they are not Omrin's and not listed.

## Transport

Omrin's site (Umbraco) shows a calendar through a form on [omrin.nl/zelf-regelen/afvalkalender](https://www.omrin.nl/zelf-regelen/afvalkalender). There is no key, login or CAPTCHA. Omrin's app talks to another API (`api.omrinafvalapp.nl`) that needs app credentials: Kliko never uses it.

| Step | Request | Answer |
| --- | --- | --- |
| Lookup | `GET /api/postcodeapi/{postcode}/{number}[/{suffix}]`, the call the form's own script makes while a resident types | `204`: Omrin does not know the address. `200 { id, street, houseNr, houseNrAddition, zipcode, city }`: it does |
| Form | `GET /zelf-regelen/afvalkalender` | The form, an anti-forgery cookie, and two hidden tokens (`__RequestVerificationToken`, `ufprt`) |
| Send | `POST /zelf-regelen/afvalkalender` (`ZipCode`, `HouseNr`, `HouseNrAddition`, the two tokens) | `302` to `?step=1` and an `UMB_SESSION` cookie |
| Result | `GET /zelf-regelen/afvalkalender?step=1` | The calendar: a tab per year, a block per stream, each with the month tables |

`findAddresses` asks the lookup, then, for an address it knows, runs the form in the same session and reads the result page (four requests; one when the lookup does not know the address). When that page is Omrin's unknown-address page, it asks once more in a new session (four more requests) before answering "not found". The calendar it read is kept, decoded, for 30 seconds in memory (`src/operations/pages.ts`), and `schedules` reads that one. Without it, `schedules` runs all four steps in a session of its own; no cookie or token is ever shared between sessions.

**What the live site does** (observed December 2026):

- **Suffixes.** The lookup takes a letter and addition in any spelling (`A1`, `A-1` and `A 1` are one unit) and returns Omrin's own form: a letter alone (`A`), an addition alone (`2`), or both with the addition right-aligned to four characters (`A   1`, `A  12`). The form accepts only that exact form: `A1` or `A-1` gives an empty page. A unit is never answered for its bare number, nor the other way round: in the feasibility probe 0 of 28 made-up units fell back to the bare number (lookup `204` and empty form every time, in four municipalities).
- **The result page never names the address in text.** Its PDF download links (`/api/CalendarPdf?zipCode=&houseNumber=&addition=&year=`) repeat exactly what was sent, and the SDK checks every one against the request. One spelling differs: for some homes with no letter or addition the lookup writes blanks as their suffix (Nunspeet), the form sends them back, and the links name no addition; the SDK takes that as the same home, as its suffix reader does, and nothing else (a letter or addition must be echoed exactly). A page that breaks this is an upstream error, never the address's days, and the SDK says which way it broke, in fixed words: no download link at all, a link not in that form, links that disagree, or links that name another address than was sent.
- **Years.** On 15 December 2026 the page had tabs for 2026 and 2027. In some places (Ameland, Schiermonnikoog, Westerwolde) the 2027 tab listed streams with no day yet.
- **Days.** Two mobile tables per stream (January to June, July to December), a column per month and a day number per cell. A day marked `*` ("Let op gewijzigde inzameldag") is a moved day, still a pickup. The page also has a desktop table with the same days; the SDK ignores it.
- **Unknown address.** `204` at the lookup; the form, sent anyway, gives the unknown-address page: the calendar section and both PDF links, but an empty tab list (`<div class="tabs"></div>`) and no text in the section.
- **Known to the lookup, not to the calendar.** Rarely, the lookup knows an address and the form gives that same unknown-address page (Eemsdelta and Heerenveen, December 2026). A probe on 17 December 2026 found 2 such addresses in 56 Eemsdelta addresses the lookup knew; for both the page's tags and classes were identical to the page for a made-up number in the same postcode, and Omrin's own PDF refused the address (one checked). `findAddresses` answers them "not found", as Omrin's calendar does (the team lead's decision and the owner's of 18 December 2026), but only after a second session of its own shows the same page: one bad render during an outage must never become a cached "not found". A calendar in the second session is the address; anything else there is an upstream error. Only that exact page counts: a page listing a year, with days or without, is a known address, and any other page without a year is an upstream error.
- Omrin publishes no rate limit.

**The SDK fails closed.** A lookup answering for another number or postcode, a form without its tokens, a send that is not redirected to `?step=1`, a result page without the calendar section, with links that disagree with each other or with the request, with no year, a month it does not know, a cell that is not a day, or a day that does not exist: each is an upstream error. So a block page, an outage or a changed page is never read as "not found" or "no pickups". An address found before whose calendar the form no longer knows is an upstream error too, never "no pickups".

**Years with no day.** A year whose tab lists streams but no day at all, while another year has days, is not published for that address yet, never "no pickups": Kliko shows the calendar only through the last year with a day. A page with no day in any year is a home without kerbside days: Kliko lists no pickup for it and `calendar_known_until` is null, as for Heerenveen's one home that was empty in both Kliko and the PDF in its admission run.

**Safeguards.**

- **One host.** Every request goes to `https://www.omrin.nl` (`Config.HOST`). No host or URL comes from a caller or a response, and redirects are never followed: the form's redirect is checked and the result page asked for by its fixed path.
- **A deadline per operation.** Each request has its own timeout (`OMRIN_REQUEST_TIMEOUT`, 10 s) and is retried at most once after it hangs (`Upstream.budgeted`), so one request can take about 20 s. A find chains up to 8 requests and a calendar 4, which could run far past the 30 s a caller waiting on a shared load waits (`InFlight`), and would hold the caller that started it all that time. So the whole operation has a deadline of 25 s (`OPERATION_DEADLINE`): past it, the operation is a transient outage, never "not found" or "no pickups".
- **One session per lookup.** Each find, and each `schedules` call that reads the page itself, opens a cookie jar of its own (a `Ref`) and drops it at the end. Cookies, tokens and raw pages are never stored, shared, cached or logged. Only a known address's decoded lookup and calendar are kept, in this Worker's memory, for 30 seconds: the address as Omrin's lookup gives it (street, number, Omrin's spelling of the letter and addition, postcode, town), the address the result page's PDF links echo (postcode, number, addition), and the calendar's streams, days and notes, at most 32 addresses at once; no Omrin id, cookie, token or raw page; nothing in KV; never logged (the owner's decision of 24 December 2026, see `VERIFICATION.md`).
- **No address in traces or logs.** The client's own tracing is off for every request (URLs and bodies hold the address). Errors keep no body; decode errors say where a page broke without quoting it.
- **Honest user agent.** `kliko-omrin/0.1.0 (+https://github.com/nkootstra/kliko)`, changeable with `OMRIN_USER_AGENT`. The SDK never imitates a browser.
- **Bounded.** A timeout per attempt (`OMRIN_REQUEST_TIMEOUT`, 10 seconds by default), at most three retries for transient failures only, and a 2 MiB cap on every body.

## Terms and permission

- **`robots.txt`** (read 15 December 2026): `User-Agent: *`, `Disallow: /bin/`, `Disallow: /umbraco/`. The calendar page and the lookup are not disallowed.
- **The [disclaimer](https://www.omrin.nl/disclaimer) forbids reuse without written permission:** "Het beschikbaar stellen van deze informatie houdt geen licentie in voor het verveelvoudigen en/of verspreiden van deze informatie. Dergelijke handelingen zijn niet toegestaan zonder de voorafgaande schriftelijke toestemming van Omrin, haar klanten of de betreffende derde, behoudens ingeval van wettelijk toelaatbare handelingen zoals het printen en downloaden van informatie op deze website voor persoonlijk, niet commercieel gebruik."
- **`PERMISSION_REQUIRED`. Proceeding under these terms is the owner's decision (16 December 2026), as with DeAfvalApp; Omrin has not given permission.** Kliko asks Omrin only about the address a person asked about, with its own user agent, then answers from its encrypted cache; it stores no address and credits Omrin on every answer.
- **The collectors come out if Omrin objects.** `KLIKO_DISABLED_PROVIDERS=omrin` pauses them at once.

## Waste types

Each stream on the page carries Omrin's note (its tooltip): how to put it out, or where to bring it. The SDK reads the name and the note. The notes were surveyed in all 20 municipalities on 15 December 2026, and their wording differs between homes in one municipality (paper by 8.30 or by 18.00 in Waadhoeke, say).

| Omrin's stream | Kliko type | Why |
| --- | --- | --- |
| Sortibak | `GREY_PACKAGES` | "Plastic, blik, drinkpakken en restafval stop je in je grijze bak (Sortibak)" ([omrin.nl/zelf-regelen/scheiden](https://www.omrin.nl/zelf-regelen/scheiden)) |
| Restafval, Restafvalcontainers | `GREY` | The grey container at the door ("Zet de grijze container op de aangegeven datum … aan de weg") |
| Biobak, Biobak extra route, GFT afval, GFTe afval | `GREEN` | Vegetable, fruit and garden waste (`GFTe`: with food scraps, the Gelderland name) |
| Oud papier en karton | `PAPER` | Paper and cardboard |
| Kerstbomen | `TREE` | Christmas trees, collected in January |
| Chemisch afval, Klein chemisch afval, when the note names the truck | `MOBILE_DROP_OFF` | "Lever chemisch afval op de aangegeven datum in bij de inzamelauto in de buurt": bring it to a truck, nothing at the door |

- **Chemical waste without the truck** stays `Unknown` under Omrin's name. Elsewhere the same name means booking a pickup at home ("Meld chemisch afval minimaal 2 werkdagen … aan", "Kca kan aan huis worden gehaald") or bringing it to a recycling centre.
- **A shared container is never a bin at the door.** A stream whose note sends residents to one ("kan in de dichtstbijzijnde verzamelvoorziening", "verzamelcontainer") is `Unknown` under its name, whatever the name is. In the survey such streams had no days.
- **Nor is a drop-off.** A stream whose note tells residents to bring it somewhere (a sentence that starts "Breng" and says "naar", such as Elburg's "Breng oud papier en karton op de aangegeven datum naar … waar een container … staat") is `Unknown` under its name: dated, but nothing is collected at the door. A note that also has a put-out sentence ("Zet … aan de weg.") stays a bin with that rule. A sentence ends at ".", "!" or "?" followed by a space or the note's end, so a time such as "9.00" stays inside it. Some Elburg homes list "Oud papier en karton" twice a year, once dated with such a note and once undated at a shared container; each is read by its own note.
- **Names** are matched with case, spaces and hyphens ignored (`GFT-afval`, `GFT Afval`).
- **Everything else** stays `Unknown` under Omrin's name: "check with your collector", never a bin to put out. That covers bulky waste (Grofvuil, Grofvuil aanmelden, Grofvuil en elektrische apparaten, Elektrische apparaten), garden waste (Snoeiafval, Grof tuinafval en takken, Takken en snoeiafval, Klein tuinafval, Klein tuinafval zomer), the BEST-tas (Leeuwarden), Biobak op afroep (Opsterland: a GFT bin emptied only on request, so never told to go out), and Textiel, dated in the Gelderland municipalities.
- **Streams with no day** (Kringloopgoederen, Textiel elsewhere) are not shown.
- **Paper left out of 2027 (Ermelo).** Some homes have other days in 2027 but none for paper, though the municipality does not say it ends for them. The registry lists this under `leftOut`, and the home gets paper as a collection without further days (`no_further_days`): "check with the collector or the municipality", never silence. See `VERIFICATION.md`, "Ermelo's paper in 2027".

## Put-out rules

Where the note of a bin at the door says when it goes out, the schedule quotes that sentence as `SameDay` (the owner's decision, 16 December 2026), following Afvalinfolijn's Bergen (L):

- "Zet de Sortibak op de aangegeven datum voor 7.00 uur aan de weg."
- "Zet de GFTe container op de aangegeven datum voor 7:30 uur aan de weg."
- "Zet stevig verpakt papier en karton op de aangegeven datum voor 18.00 uur aan de weg."

Only the sentence is quoted: what follows it (costs, "Het legen van de Biobak is gratis") is not. Kliko reads no time from it, so `earliest` stays empty. A stream whose note has no such sentence gets no rule, and neither does a drop-off or an `Unknown` stream. When two streams of one type both state a rule (Biobak and Biobak extra route), both sentences are quoted. When one of them states none, the type gets no rule.
