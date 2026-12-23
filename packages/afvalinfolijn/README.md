# @kliko/afvalinfolijn

An Effect-native SDK for the waste calendar API of GSD ICT-Services (`api.afvalinfolijn.nl`), and the `WasteCollector`s on it for `@kliko/core`. GSD's platform sits behind the Afvalinfolijn app and portals (Bergen (L), among others) and Afvalinzicht (Oosterhout).

```ts
import { Afvalinfolijn } from "@kliko/afvalinfolijn"

const program = Effect.gen(function*() {
  const gsd = yield* Afvalinfolijn
  const found = yield* gsd.findAddresses(query) // query from Address.toQuery
  return yield* gsd.calendar({ addressId: found.address.id, from, to }) // a day, a stream name and GSD's stream id
}).pipe(Effect.provide(Afvalinfolijn.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality one of the collectors serves.

## Collectors

| Collector (id) | Municipality | GSD's id (`adm_id`) | Calendar residents use |
| --- | --- | --- | --- |
| Gemeente Bergen (L) (`bergenlimburg`) | Bergen (L) (0893) | 42 | [bergen.afvalinfolijn.nl](https://bergen.afvalinfolijn.nl), the Afvalinfolijn app |
| Gemeente Oosterhout (`oosterhout`) | Oosterhout (0826) | 57 | [afvalinzicht.nl](https://afvalinzicht.nl), the Afvalinzicht app |
| Gemeente Landsmeer (`landsmeer`) | none: Landsmeer (0415) is left out until its 2027 calendar is published | 38 | [landsmeer.afvalinfolijn.nl](https://landsmeer.afvalinfolijn.nl) |

Each municipality is its own entry on GSD's platform, with its own stream names and ids. A collector answers only for addresses the API places in its own `adm_id`; an address in another of GSD's municipalities is an upstream error, never an answer.

## What the live API does

Observed in December 2026, with Kliko's own user agent and plain HTTPS.

- **One endpoint.** `POST https://api.afvalinfolijn.nl/` with a JSON body `{"Request":{"cmd":N,"info":{…}}}` and `Content-Type: application/json`. No key, cookie or login.
- **Always HTTP 200.** The answer's `response.ResponseCode` says how it went: `"00"` is OK. An empty or unreadable body gets `"404"`; an unknown command gets the request echoed without a `response`. The SDK reads anything but `"00"` as an unreadable answer, never as "not found".
- **Command 1, the address.** `info { adr_postcode, adr_huisnr }`, where `adr_huisnr` is the number, letter and addition separated by spaces (`"12 A 2"`). It answers `adressen`: rows with `adm_id`, `adr_id`, the postcode (`0000ZZ` in Bergen (L), `0000 ZZ` in Oosterhout), number, letter, addition, street and town. It is public address selection, the same as the portal's sign-in, not authentication.
  - Asked for a unit, it returns that unit or nothing. Asked for the bare number, it returns only the bare row, never the units. A made-up letter or addition returns no rows (5 of 5 in the survey), and a postcode alone returns none.
- **Command 3, the streams.** `info { adm_id, adr_id }`: `afvalstromen`, each with `fra_id` and `fra_name`.
- **Command 4, the days.** `info { adm_id, adr_id }`: `inzameldagen`, each with `fra_id` and `rtd_datum` (`YYYY-MM-DDT00:00:00`).
  - A rolling window from today to about a year ahead, not a published calendar year: in December 2026 Oosterhout's ran into January 2028.
  - Unknown ids get no streams and no days with `"00"`, so the SDK treats no streams as an unreadable answer.
- **The portals' calendar export is broken.** The `.ics` download on the portals gives every event `DTSTART` 0001-01-01. Kliko doesn't use it.

A cold lookup makes 3 POSTs to api.afvalinfolijn.nl (find address, stream names, days); repeats are served from the encrypted cache (the owner's decision; `apps/mcp/test/afvalinfolijn.test.ts` counts them).

## Terms and permission

- **No API terms published.** GSD publishes no terms of use, licence or rate limit for the API. Its disclaimer (`gsd-ictservices.nl/disclaimer`) is about GSD's own website. Bergen (L)'s proclaimer covers its website's media; Oosterhout's has no reuse clause. Neither API host nor the portals serve a `robots.txt`.
- **The owner's decision (14 December 2026): proceed, with conditions.** Kliko asks only about the address a person asked about, behind its encrypted cache, with its own honest user agent, and stores no address. See `VERIFICATION.md` for the quotes.
- **Credit:** every answer carries a source line naming the municipality's Afvalinfolijn or Afvalinzicht and GSD ICT-Services, saying Kliko reads it and is not affiliated. No licence is claimed.
- **If GSD or a municipality objects:** remove the collectors, or pause them at once with `KLIKO_DISABLED_PROVIDERS=afvalinfolijn`.

## Safeguards

- **One host.** Every request goes to `https://api.afvalinfolijn.nl/` (`Config.HOST`). No host or URL comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The address travels in the JSON body, and the HTTP client's own tracing is off anyway. Errors keep no body, and decode errors name where an answer broke without quoting it.
- **Timeouts and retries.** 10 s per attempt (`AFVALINFOLIJN_REQUEST_TIMEOUT`). Network errors, timeouts, 408, 429 and 5xx are retried with jittered backoff (`Retry.ts`); a 4xx or a redirect is not.
- **Size cap.** Answers are read with `Upstream.readJson`, which stops the download at its cap.
- **Fails closed.** An outage, an unexpected status, a `ResponseCode` other than `"00"` or an unreadable answer is `CollectorUnavailable`, never "not found" and never "no pickups".

## Addresses

The SDK sends the number with the person's letter and addition, and accepts only a row whose postcode, number, letter and addition all equal the request (spaces, dashes and case aside). It never takes the first or only row when it differs. No such row is "not found"; two different exact rows are an unreadable answer. So `3B` is never answered with `3`, even when `3` exists.

In the live runs some units PDOK lists are unknown to GSD. The portal's own sign-in refuses the same units ("onbekend"), and the live test checks that for every miss: Kliko answers "not found", and the person can ask for the bare number.

The address keeps the street and town from GSD's row. The address id Kliko keeps is `adm_id:adr_id` (GSD's municipality and address ids). Both are address ids: never log them.

## Calendar

- **Through the end of the last year with December days.** GSD's window runs about a year ahead. The SDK shows days only through 31 December of the last year with December days, never the window's run-over into the next January, so a year is never shown half-published. An answer without December days is shown as listed.
- **Exactly as listed.** The SDK reports the days GSD lists and never extends a pattern. Bergen (L) stops collecting paper at the door on 1 January 2027 (bergen.nl: "Vanaf 1 januari 2027 wordt oud papier niet meer huis-aan-huis opgehaald"), so its calendar lists no paper collection at the door in 2027, and that is right, not unpublished. Bergen (L) also says the monthly days at its paper collection containers are in the 2027 calendar ("De dagen waarop u op deze locaties terechtkunt, vindt u in de afvalkalender van 2027", bergen.nl/afvalsoorten), but on 18 December 2026 GSD listed no 2027 paper day for any of 7 Bergen (L) homes read, and none of its 12 streams carries them (see `VERIFICATION.md`). Those would be drop-off days, never a bin at the door.
- **Empty is a real answer.** An address GSD knows, in a municipality with streams, without days is an address without pickups at the door. In January (Amsterdam) the SDK's collectors declare `emptyInJanuary`, so the Calendar answers such an address "Kliko does not know, check with your collector" (`empty_in_january`) instead, since this year may not be published yet (the owner's decision of 23 December 2026).
- **Fails closed.** A day whose stream is not in command 3's list is an unreadable answer.

## Waste types

Each registry entry maps its own stream names, as its calendar shows them:

| Collector | Stream name | Kliko |
| --- | --- | --- |
| Bergen (L) | Restafval | `GREY` |
| Bergen (L) | GFT+E afval | `GREEN` |
| Bergen (L) | PMD afval | `PACKAGES` |
| Bergen (L) | Oud papier | `PAPER` |
| Bergen (L) | KCA | `MOBILE_DROP_OFF`: once a year, at stops where residents bring it ("op standplaatsen in de gemeente"), never a bin to put out |
| Oosterhout | Fijn huishoudelijk restafval | `GREY` |
| Oosterhout | Groente, fruit en tuinafval | `GREEN` |
| Oosterhout | Plastic, Blik en Drankenkartons | `PACKAGES` |
| Oosterhout | Papier | `PAPER` |
| Oosterhout | Kerstbomen | `TREE` |

Any other name is shown under the name itself as "check with your collector", never as a bin to put out. The nightly live check fails on a new one.

## Put-out rules

| Collector | Streams | From | The municipality's text, quoted |
| --- | --- | --- | --- |
| Bergen (L) | Restafval, GFT+E afval | evening before | "Plaats uw container aan de weg met gesloten deksel en de handvatten naar de straatzijde, zodat de medewerkers de container gemakkelijk kunnen aanpakken. In de maanden juli en augustus start de inzameling om 6.30 uur. In de overige maanden om 7.30 uur." |

Bergen (L)'s 7.30 (6.30 in July and August) is when the collection starts. That is early, and no Bergen (L) text says to put the container out on the day itself, so the rule is the evening before, with the text quoted and no `earliest` (the owner's decision, 14 December 2026). Oosterhout specifies the collection day before 07.30 for Christmas trees. Its four regular streams have no put-out rule.

## Testing

`Afvalinfolijn.layerTest()` runs the real SDK against `Testing.ts`, an in-memory `api.afvalinfolijn.nl` that answers commands 1, 3 and 4 as the live API does (exact units, a rolling window into January 2028, Bergen (L)'s paper ending with 2026). The live test (`KLIKO_LIVE=1`) samples random PDOK addresses in both municipalities and compares each home's days and streams with the municipality's own portal month view, read without the SDK. See `VERIFICATION.md`.
