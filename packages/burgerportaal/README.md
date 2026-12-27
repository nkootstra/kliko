# @kliko/burgerportaal

An Effect-native SDK for 21south's BurgerPortaal data API, the calendars behind the BurgerPortaal apps and portal (BAR-Afvalbeheer, Gemeente Assen, BAT, Gemeente Breda, Gemeente Groningen, Gemeente Nijkerk, RMN, Gemeente Utrecht), and the `WasteCollector`s on it, one per organisation, for `@kliko/core`.

No organisation serves a municipality yet: each is admitted in its own change once the live test proves it (see `VERIFICATION.md`).

## Using it

```ts
import { Burgerportaal, collectors } from "@kliko/burgerportaal"

// Live: needs an HttpClient, reads BURGERPORTAAL_API_KEY (and _USER_AGENT, _REQUEST_TIMEOUT) from Config.
Burgerportaal.layer
// Tests: the real SDK over an in-memory BurgerPortaal (see src/Testing.ts).
Burgerportaal.layerTest()
```

| Export | What it is |
| --- | --- |
| `Burgerportaal.layer` | Live. Needs an `HttpClient`. Reads `BURGERPORTAAL_API_KEY`, `BURGERPORTAAL_USER_AGENT` and `BURGERPORTAAL_REQUEST_TIMEOUT` from `Config`. |
| `Burgerportaal.layerWith(options)` | Live with fixed options. |
| `Burgerportaal.layerTest(fake?)` | The real SDK over `Testing.fakeHttpClient`, with the fake's key set. |
| `collectors` | One `WasteCollector` per registry entry, each serving only the municipalities its live admission proved; all withdrawn when no key is set. |
| `collectorsOf` | The same for a given list of entries (the live test's stack). |
| `Registry.entries` | The organisations: id, BurgerPortaal's organisation id, calendar page, served municipalities, stream codes, what an empty calendar means. |

**Served.** RMN's seven municipalities (Houten from 1 January 2027), Assen, and BAT's Tilburg, Goirle and Oisterwijk (from 4 January 2027), each after its live admission and the owner's decisions recorded in `VERIFICATION.md`. The owner paused BurgerPortaal from 16 to 17 December 2026 while an access concern was settled; the pause is gone from the code.

**The API key.** `BURGERPORTAAL_API_KEY` is the Firebase Web API key 21south's own apps sign in with. Kliko uses it with the owner's permission, under conditions (see `VERIFICATION.md`). It is a `Redacted` value, sent only to Google's sign-in hosts as `X-Goog-Api-Key`, never in a URL, and never logged, traced or put in an error. Unset or blank: every collector is withdrawn (`Collector.withdraw`), so its municipalities are answered as not covered and nothing is asked.

## What the live API does

Observed December 2026; see `VERIFICATION.md` for the counts.

- **A default library user agent is refused.** In late October 2026 BurgerPortaal answered python-requests' default user agent with `403`; the Home Assistant integration fixed it on 2026-10-28 with its own honest user agent (xirixiz/homeassistant-afvalwijzer #729), no impersonation. Kliko always sends its own (`kliko-burgerportaal/<version> (+https://github.com/nkootstra/kliko)`, `BURGERPORTAAL_USER_AGENT` to change it), never a browser's.
- **Sign-in.** `POST https://identitytoolkit.googleapis.com/v1/accounts:signUp` with the key and `{"returnSecureToken":true}` makes an anonymous account: an ID token (an hour), a refresh token and a uid. `POST https://securetoken.googleapis.com/v1/token` (`grant_type=refresh_token`) renews the ID token. The SDK makes one account per isolate and renews it with the refresh token five minutes before it expires; a new account only when Google refuses the refresh token (400). After a failed sign-in (a refusal, a 429, a timeout, or a lookup that gave up while signing in), lookups fail at once for a minute, or as long as a 429's `Retry-After` when that is longer, instead of asking Google again; a sign-in has 20 seconds in all. A sign-up is never asked again after a timeout or a broken connection (the account may have been made), nor after a 429. A token BurgerPortaal refuses is renewed once; refused again, lookups fail at once for the same minute. The key's header is redacted like `authorization`.
- **Auth.** BurgerPortaal wants the bare ID token in `authorization`. With `Bearer ` in front, or with none, it answers `401 Unauthorized`. The SDK renews a refused token once and asks again; a second 401 is an outage.
- **Address lookup.** `GET /exposed/organisations/{organisationId}/address?zipcode=&housenumber=` on `europe-west3-burgerportaal-production.cloudfunctions.net`: every unit under the number, one row each (`addressId`, `addition`, `zipcode`, `street`, `city`, `housenumber`, `municipalityId`, coordinates). The letter or addition is one field: `""`, `"A"`, `"12"`, and a letter with an addition parted by one space (`"A 12"`), so an addition alone (`"A12"`) is written apart from it (11,831 of 11,833 sampled units; the other 2 were not listed, or listed twice; see `VERIFICATION.md`). `municipalityId` is the municipality's CBS code. An address BurgerPortaal does not know: `[]`.
- **Calendar.** `GET /exposed/organisations/{organisationId}/address/{addressId}/calendar`: every pickup from today through the last published day, each with `year`, `month`, `day`, `collectionDate` (`"2027-01-04T00:00:00.000Z"`) and the stream's code (`fraction`), plus fields Kliko ignores. An address with no pickup at all: `204`, no body.

## How Kliko reads it

- **Exact units.** Only the row whose `addition` equals the letter and addition asked for, together (case, spaces and hyphens ignored), is the unit. Of several such rows, only the one written exactly as BurgerPortaal writes that unit is. No such row, or several even so, is "not found": never the bare number for a unit, a unit for the bare number, or the last row of the list. The row's municipality must be one the collector serves; otherwise the collector is unavailable.
- **BurgerPortaal's own id is never kept.** Kliko's address id is `postcode:number:letter:addition`; each calendar call looks the unit up again: a cold question makes three requests (the lookup, then the lookup and the calendar) after the isolate's one sign-in.
- **Days, checked four ways.** A pickup's `collectionDate` must be midnight UTC of the day its `year`, `month` and `day` name. Anything else (an Amsterdam midnight written as 23:00 UTC the day before, say) fails the whole answer: an error, never every day off by one.
- **Codes per organisation.** Each registry entry has its own code table (a known type, a kerbside collection under the collector's own name, or `SKIP`); any other code is "check with your collector", never a bin to put out. A code that means something else from a known day carries the new meaning in `codesFrom`, for days from then only: Assen's `REST` is residual waste and PMD together from 1 January 2027, when Assen stops collecting PMD apart (see `VERIFICATION.md`).
- **Put-out rules per municipality.** A rule is recorded for one member (its CBS code, from that municipality's own source), or for the whole organisation only where a source says it holds in every member. The municipality BurgerPortaal places the address in picks the rule; a member with no source of its own shows none, never another member's.
- **An empty calendar.** A flat with shared containers and an address whose calendar is not published both come back with no pickups. Until the live test proves which for an organisation, such an address is unavailable ("no days are listed for this address"), never "no pickups".
- **Bins that end before the tree day (`endsBeforeTree`, declared per entry and municipality, the owner's decision).** No entry declares it yet. Where one does, every regular bin whose last listed day comes before the home's last listed Christmas-tree day comes back as a collection without further days (`no_further_days`: "check with the collector or the municipality") beside its days, as Ximmio's and Omrin's `leftOut` do. It reads the listing alone, so it holds once the portal lists from New Year only. A bin left out altogether gets nothing: Kliko can't tell it from one the home never had. If next year's tree day is listed before that year's bins, every bin at every home there is marked until they are published. It is part of the entry's cache version; an entry without it answers as before.
- **Failures.** Anything other than a 200 with the expected JSON (or a 204 for a calendar) is an upstream error; 429, 5xx and network failures are retried (`Retry`), others are not. No error carries the address, a token, the key or a body.
