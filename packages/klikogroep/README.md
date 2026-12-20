# @kliko/klikogroep

An Effect-native SDK for the waste calendar in [Kliko Groep](https://www.klikogroep.nl)'s Container Manager residents' portals ("Bewonersportaal"), and the `WasteCollector`s on it for `@kliko/core`. Kliko Groep makes waste containers and the software that manages them. Some municipalities run their residents' waste calendar on its portal, each on its own host: Oude IJsselstreek ([oude-ijsselstreek.nl/afvalportaal](https://www.oude-ijsselstreek.nl/afvalportaal), the Afvalportaal app) and Maassluis ([maassluis.nl/afval-app](https://www.maassluis.nl/afval-app), the Afval-app Maassluis).

**Both are served for the homes their calendars list** (`unlisted`, the owner's decision of 20 December 2026; admitted by a fresh 30-home run each, see `VERIFICATION.md`). Each calendar leaves out real addresses: Oude IJsselstreek's did not know 11 of 90 sampled homes in the first runs, and Maassluis's dates only the minicontainers of homes at street level. A real address the portal does not know, and every unit with a letter or addition, is told so with where to look instead (`NotListed`), never "not found"; every answer for a listed address carries the calendar's note (`partial_calendar`).

```ts
import { KlikoGroep, Registry } from "@kliko/klikogroep"

const program = Effect.gen(function*() {
  const oudeIJsselstreek = (yield* KlikoGroep).deployment(Registry.entries[0])
  const address = yield* oudeIJsselstreek.findAddresses(query) // query from Address.toQuery
  return yield* oudeIJsselstreek.calendar({ addressId: address.id, from, to }) // the portal's entries: a day and a stream code
}).pipe(
  Effect.provide(KlikoGroep.layer),
  Effect.provide(Pdok.layerRegister()),
  Effect.provide(FetchHttpClient.layer)
)
```

The Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality a Kliko Groep entry serves: Oude IJsselstreek and Maassluis.

## Collectors

| Collector (id) | Municipality | Portal (client id) | Calendar residents use | Status |
| --- | --- | --- | --- | --- |
| Gemeente Oude IJsselstreek (`klikogroep-oude-ijsselstreek`) | Oude IJsselstreek (1509) | `cp-oudeijsselstreek.klikocontainermanager.com` (454) | the Afvalportaal website and app | served, `unlisted` |
| Gemeente Maassluis (`klikogroep-maassluis`) | Maassluis (0556) | `cp-maassluis.klikocontainermanager.com` (505) | the Afval-app Maassluis | served, `unlisted` |

Remondis collects in Oude IJsselstreek for the municipality; in Maassluis the municipality's Stadsbedrijf empties the minicontainers. The collectors are named after the municipalities, whose calendars these are.

## Transport

Each portal has its own host and Kliko Groep's own client id for it, pinned together in the registry:

| Request | Answer |
| --- | --- |
| `GET https://cp-<portal>.klikocontainermanager.com/MyKliko/wasteCalendarJSON/{clientId}/{postcode}/{number}` | `200 { calendar: { "2026-12-21": { "rest": { isException: false }, … }, … }, translations: [] }`: the address's days |
| | `412 {"attribute":"jsonInput","error":"invalidValue","messageImportant":false,"message":null}`: an unknown address, a made-up number, or another client's id |

The route needs no login, key, token or cookie. It is not in the portal's bundle: it is the route the Home Assistant afvalwijzer integration reads (its code was a reference only, nothing was copied). It is keyed like the calendar subscription link the portal builds for a logged-in resident (`download.php?see=1&r=MyKliko/wasteCalendarICS/{clientId}/{zipCode}/{streetNumber}/{lang}`), which answered 412 for a home the JSON route knew, the one time it was tried (Oude IJsselstreek, `nl` and `NL`). The portal's own pages, behind its address "login" (`MyKliko/loginWithAddress`, a postcode and number, no secret; Oude IJsselstreek's page calls it "inloggen met uw postcode, huisnummer en huisnummertoevoeging"), call `MyKliko/getMyWasteCalendar` with a session token: the SDK uses neither.

**What the live site does** (observed in Oude IJsselstreek and Maassluis, December 2026):

- **The whole current year and the next.** Every sampled home with days listed all of 2026 and 2027, ending between 21 and 31 December 2027, past days included.
- **Days are keyed by `YYYY-MM-DD`**, each an object of the portal's own stream codes: `rest`, `gft+e`, `pbd`, `papier` in Oude IJsselstreek; `GFT`, `PMD`, `OPK` and, at a few homes, `Rest` in Maassluis. Each carries `isException`, a day moved from the usual one. `translations` was empty in every answer.
- **Unknown addresses get a 412** with the exact body above, and so do a made-up house number (`99999`) and the other portal's client id. It held: none of 7 unknown homes was known when asked again 30 seconds later. A changed client id would therefore look like every home being unknown; the live test raises an outage when more than half of at least four plain homes are.
- **Some real addresses are unknown or have no days.** Over three runs of 30 sampled plain homes, Oude IJsselstreek: 11 of 90 unknown, 3 of 90 known with no day. Maassluis: 7 of 90 unknown, 27 of 90 known with no day. Both municipalities say flats have no containers of their own; in Maassluis residual waste and flats go to underground containers, which the calendar does not date.
- **Letters and additions are read in an undocumented way.** The route takes one house-number segment. A lettered number (`12A`) was sometimes known where its bare number was not (2 of 10 units), and a number with its addition after a dash (`12-1`) sometimes had other days than the bare number (1 of 10). The portal models a letter and addition (`streetNumberAddition`) but builds its own calendar link from the postcode and number alone.
- **Neighbours are unknown**: 16 of 16 homes in Doetinchem, Aalten, Vlaardingen and Westland got the 412.
- No key, cookie or login is needed. No rate limit is published or signalled.

**Addresses.** The SDK first asks the national register (PDOK's `AddressRegister`, by postcode only) for the exact unit: the same number, letter and addition, none dropped or added. Then:

- anything the register does not list exactly is "not found", and Kliko Groep is asked nothing;
- a unit with a letter or addition is never asked for and never answered with its bare number's days. In both municipalities a real unit is `NotListed` with the entry's unit reason (`Unlisted.unitReason`): Kliko asks the portal by house number alone and cannot tell from its answer which unit it is, so the answer never says the calendar leaves the unit out (14.1% of Oude IJsselstreek's addresses in PDOK, 11.0% of Maassluis's);
- a plain address the register lists is asked once, by postcode and number. Kliko Groep's exact 412 is, in both municipalities, `NotListed` with the municipality's reasons and where to look instead, never "not found" or "no pickups";
- the street and town come from the register.

**No day is never "no pickups".** A known address with an empty calendar is one collection Kliko cannot date (`no_days_published`, under the portal's words, e.g. "Afvalportaal Oude IJsselstreek (Kliko Groep): geen ophaaldagen voor dit adres"): the resident is told to check with the collector, with Kliko's issues link, as for Goes (the owner's decision of 20 December 2026). One with no day from today is unavailable as not published. Days are shown only through 31 December of the last year with December days, so a year listed only at its start is never shown as a year with fewer pickups.

**The SDK fails closed.** Anything else is an upstream error, so an outage, a block page or a changed format is never read as "not found" or "no pickups". That covers another status, another 412, a redirect, a page that is not JSON, a non-empty list where the calendar goes, a day key that is not a real `YYYY-MM-DD` date, a day without a stream, and a stream without its flag.

**Safeguards.**

- **One host and client id per portal.** Each registry entry's `portal` must be one of the pairs seen live when the registry loads. No host or URL ever comes from a caller or a response, and redirects are never followed.
- **No address in traces or logs.** The address is in the URL path, so the HTTP client's own tracing is off. Errors keep no URL or body, and decode errors name where a response broke without quoting it.
- **One request per question.** The lookup's answer is kept for 30 seconds in the Worker's memory (`Upstream.keepAnswers`), so the calendar that follows reads it instead of asking again; then Kliko's encrypted cache.
- **Honest user agent.** `kliko-klikogroep/0.1.0 (+https://github.com/nkootstra/kliko)`, changeable with `KLIKOGROEP_USER_AGENT`.
- **Bounded.** A timeout per attempt (`KLIKOGROEP_REQUEST_TIMEOUT`, 10 seconds by default), retries for transient failures only, and a 256 KiB cap on the body.

## Terms and permission

The residents' portal's own terms ("Algemene voorwaarden & privacybeleid", in the portal's bundle) say: "Het is niet toegestaan om [...] de werking of beveiliging van het Bewonersportaal te verstoren of te omzeilen, of geautomatiseerd gegevens uit het Bewonersportaal op te halen." Proceeding is the owner's decision of 20 December 2026, on the precedent of the Home Assistant afvalwijzer integration, which reads the same route without a login. Kliko asks only for the address it was asked about, with its own user agent, and credits Kliko Groep and the municipality on every answer. **The collectors come out if Kliko Groep objects** (`KLIKO_DISABLED_PROVIDERS=klikogroep` pauses them at once). See `VERIFICATION.md`.

## Waste types

| Portal | Code | What it is (the municipality's own words) | Kliko |
| --- | --- | --- | --- |
| Oude IJsselstreek | `rest` | "Een 140L container met grijze deksel voor het restafval." | `GREY` |
| Oude IJsselstreek | `gft+e` | "Een 240L container met groene deksel voor groente-, fruit- en tuinafval + etensresten (gft+e)." | `GREEN` |
| Oude IJsselstreek | `pbd` | "Een 240L container met oranje deksel voor plastic verpakkingen, blik en drinkpakken (pbd)." | `PACKAGES` |
| Oude IJsselstreek | `papier` | "Een 240L container met blauwe deksel voor papier en karton." | `PAPER` |
| Maassluis | `GFT` | groente-, fruit-, tuinafval en etensresten (gft+e), minicontainer | `GREEN` |
| Maassluis | `PMD` | plastic, metalen verpakkingen en drinkpakken (pmd), minicontainer | `PACKAGES` |
| Maassluis | `OPK` | oud papier en karton (opk), the minicontainer with the blue lid | `PAPER` |
| Maassluis | `Rest` | the grey minicontainer for residual waste, where a home still has one ("minicontainers voor gft+e, pmd rest- en gft-afval", maassluis.nl/afval-huishoudelijk-afval; 1 of 35 known homes in a probe, every 7 to 15 days) | `GREY` |

Codes are matched exactly, case included. Any other code is `Unknown` under its own name ("check with your collector"), never a bin to put out. The live test fails on one it has not seen.

## Put-out rules

Maassluis: "U mag de minicontainer op de avond voor de ophaaldag vanaf 20.00 uur buiten zetten. Op de dag dat de minicontainer wordt geleegd dient u deze voor 7.00 uur 's ochtends buiten te zetten." ([maassluis.nl/afval-huishoudelijk-afval](https://www.maassluis.nl/afval-huishoudelijk-afval)): `EveningBefore`, earliest 20:00, quoted for every minicontainer (`Rest` included).

Oude IJsselstreek publishes no time or evening on its pages, so Kliko gives none.
