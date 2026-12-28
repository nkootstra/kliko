# @kliko/reinis

An Effect-native SDK for [Reinis](https://reinis.nl)'s public waste calendar, and the `WasteCollector` on it for `@kliko/core`. Reinis collects household waste in Nissewaard and Voorne aan Zee. Kliko serves Voorne aan Zee and leaves Nissewaard out for now (see below).

```ts
import { Reinis } from "@kliko/reinis"

const program = Effect.gen(function*() {
  const reinis = yield* Reinis
  const found = yield* reinis.findAddresses(query) // query from Address.toQuery
  return yield* reinis.calendar({ addressId: found.address.id, from, to }) // Reinis's pickups: a day and a stream id
}).pipe(Effect.provide(Reinis.layer), Effect.provide(FetchHttpClient.layer))
```

In Kliko the Worker never calls this directly. `collectors` is registered in `apps/mcp/src/Collectors.ts`, and the `Calendar` sends an address here only when PDOK puts it in a municipality Reinis serves.

## Collector

| Collector (id) | Municipalities | Calendar residents use |
| --- | --- | --- |
| Reinis (`reinis`) | Voorne aan Zee | [reinis.nl/kalender](https://reinis.nl/kalender), the Reinis app |

Reinis's site names the municipalities it works for in its own configuration (`gemeenten: ["Nissewaard", "Voorne aan Zee"]`) and in its "out of region" message. Both municipalities send residents to Reinis: [nissewaard.nl, afval](https://www.nissewaard.nl/wonen-en-leefomgeving/beheer-van-de-leefomgeving/afval) ("We laten in Nissewaard het afval gescheiden inzamelen door Reinis") and [voorneaanzee.nl/afvalkalender](https://www.voorneaanzee.nl/afvalkalender) (the Reinis app). Reinis's answer names the municipality of every address (`gemeente`), and the collector accepts an address only in a served one.

**Nissewaard is left out** (listed under `excluded`, so Kliko says Reinis collects there and points to its calendar). In December 2026 Reinis had not published 2027 for every home there: some have only the Christmas-tree round, published through January 2027, and nothing after it, on Reinis's own page as on its calendar route. See `VERIFICATION.md` for the counts. It can be admitted once a live run finds every sampled home with next year's days.

## Transport

Reinis's site runs on Scoop (scoop.systems), a Next.js site, since November 2026. Reinis used to be a Ximmio tenant (its code is now 164, "unknown", on every Ximmio host) and before that an Opzet deployment (its host answers 404); neither has its calendar any more. The Reinis app (v6, November 2026) moved to the new platform too; it publishes no API, and Kliko does not look inside it. There is no public or documented address API: the open-source Home Assistant integrations for Reinis (`pippyn/Home-Assistant-Sensor-Afvalbeheer`, `xirixiz/homeassistant-afvalwijzer`) use the website's own route, as Kliko does.

The SDK does what the site's calendar page does, each time in a session of its own:

| Step | Request | Answer |
| --- | --- | --- |
| Look the address up | `POST /postcode`, header `Next-Action: <id>` (the address form's server action, `ensureAnonSessionAction`), body `[{"postcode":"1234AB","huisnummer":"1","toev":"A2"}]` (`toev` only when there is one: letter and addition together) | `200 text/x-component`: React's flight rows, row `0` pointing at the result: `{"ok":true,"data":{"addressId":…}}`, or `{"ok":false,"error":"ADDRESS_NOT_FOUND"}` (or another code). A found address opens an anonymous session in cookies (`scoop_at`, `scoop_rt`, `scoop_address_id`) and puts the address Reinis chose in `scoop_address` (JSON: postcode, number, addition, street, town, municipality) |
| The calendar | `GET /api/proxy/pickups/calendar?addressId=…&from=YYYY-MM-DD&to=YYYY-MM-DD`, with the session's cookies; at most 366 days, both ends counted | `200 {"ok":true,"data":{"days":[{"date":"2027-01-04","pickups":[{"date":"2027-01-04","streamId":"gft",…}]}]}}`, with `"noKerbsideRounds":true` for an address Reinis says has no rounds at the door, and `"publishedThrough":"YYYY-MM-DD"` when the range runs past the last published day |

A lookup is one request. A calendar is the lookup again (to open its session) and one calendar request for the coming year, plus one per 366 days of the range outside it. The `Calendar` asks for a year from today, which runs one day past Reinis's 366, so a cold question takes four requests: the lookup, then the calendar's lookup and two calendar requests. When the coming year's answer does not say where Reinis's calendar ends (`publishedThrough`), the second calendar request is the whole year after the coming one, which runs past anything published and so says where it ends; the one day past 366 is inside it. When the coming year's answer does say, and that end comes before the extra day, the second request is skipped: it could hold no day Kliko shows. Then a cold question takes three. A shorter range whose coming year is silent takes the far year as an extra request. When the far year's answer is silent too (Reinis leaves the field out of some ranges that run past it), the SDK asks the two years after it, one at a time, and stops at the first answer that says where the calendar ends: at most two more requests. The two form requests are both needed: the lookup and the calendar are separate calls (often in separate questions, with the cache between them), and a session is never kept between them, so the calendar opens its own and checks the address again.

**The action id.** `Next-Action` carries the id of the form's server action, which is part of the site's build (`Config.ACTION_ID`, read from the site's own script). When Reinis deploys a change to the form, the site answers `409` with `x-nextjs-action-not-found: 1`: the SDK fails with an upstream error (never "not found"), Kliko says Reinis's calendar can't be read right now, and the nightly live check fails until the id is updated (see `.github/live-check.md`). The SDK does not read the site's scripts at run time to find it.

**What the live site does** (observed December 2026):

- **Exact address.** An unknown address, an addition Reinis does not know, and an address outside its region are refused (`ADDRESS_NOT_FOUND`, `ADDRESS_OUT_OF_REGION`; `ADDRESS_FORBIDDEN` reads like the latter on its page). But a bare number where only units exist is sometimes answered with one of the units (2 of 3 such probes). So the SDK reads the address Reinis chose (`scoop_address`) and accepts it only when postcode, number and addition (letter and addition together, case and separators ignored) are the ones asked for. A unit chosen for a bare number, or a bare number for a unit, is not found; another postcode or number is an upstream error. The SDK never drops a letter or addition and never answers with another household's calendar.
- **Other refusals** (`RATE_LIMITED`, `BACKEND_UNREACHABLE`) are outages, read as HTTP 429 and 503 so they are retried and reported like one. Any other code (`ADDRESS_NO_TENANT`, `INVALID_POSTCODE`, `INVALID_HUISNUMMER`, a new one) is an upstream error, never "not found".
- **The calendar route repeats rounds without end.** Asked about 2030, it lists a full year of days. Where the published calendar ends is `publishedThrough`: Reinis's page shows every day after it as "nog niet gepubliceerd". On 15 December 2026 it was between 1 and 7 June 2028 for the homes probed, and 9 January 2027 for the Nissewaard homes with only the Christmas-tree round. Reinis sends it only when the range runs past it, and not always then: in one probe 3 of 12 ranges past it came without it, and on 18 December 2026 the year after the coming one came back without it for 3 of 12 sampled Voorne aan Zee homes, asked again too, while the two years after it said June 2028. The SDK drops every day after the earliest `publishedThrough` of the answers it read; when the coming year's answer lacks it the SDK reads the year after the coming one, then, while each answer lacks it, at most two more years, one at a time; only when every answer lacks it does the SDK show days through 31 December of the year the window starts in (never the repeats without end). Every day shown is on or before an end Reinis itself stated. Asked about the coming year, as Kliko asks, it reads days through mid-December 2027, well before June 2028; see "Risks" in `VERIFICATION.md` for later in 2027.
- **Other fields.** Each pickup also carries Reinis's ids for the address, its postcode, town, district, route and an id from Reinis's fleet system; the SDK never reads or keeps them. A range of more than 366 days is `400 RANGE_TOO_LARGE`, one that ends before it starts `400 INVALID_INPUT`, another session's address `403 ADDRESS_FORBIDDEN`, no session `401`.
- **No rounds at the door.** Flats that use underground containers get no days with `noKerbsideRounds: true`; Reinis's page says "Voor dit adres zijn geen vaste ophaaldagen bekend. Gebruik je ondergrondse containers? Dan klopt dat". Kliko answers those as no pickups at the door.
- **No collection data.** For some addresses (in the live checks mostly units with an addition) Reinis has no data at all: its page shows no days and no notice, the route lists no days and no flag, and the calendar file Reinis offers answers `503 FEED_UNAVAILABLE` ("Geen inzamelgegevens beschikbaar"). So the SDK always reads the whole coming year, whatever range it was asked about, and a year without a published day and without `noKerbsideRounds` is its own error, `NoData` ("no collection data"): Kliko says Reinis's calendar service is not answering right now, as Reinis itself says "try again later", and never "no pickups". It is not asked again at once.
- **The calendar page** (`/kalender`), rendered on Reinis's server, shows the same days from the first of last month through the end of its window: until 15 December 2026 the end of the month after next, from 17 December 2026 the end of December of next year (`months.to` in its props). It marks a day as not yet published only where its own answer carries `publishedThrough`. The live test compares it as its oracle (see `VERIFICATION.md`).
- Answers took under a second. Reinis publishes no rate limit. The form's answer is about 120 KB (the page it re-renders).

**The SDK fails closed.** Anything that is not one of the answers above (another status, a redirect, a page that is not the form's flight rows, a result in another form, no chosen address, a calendar in another form, a pickup filed under another day, a day outside the range asked for, a day that does not exist, days for an address said to have no rounds) is an upstream error. So a block page, an outage or a changed site is never read as "not found" or "no pickups".

**Safeguards.**

- **One host.** Every request goes to `https://reinis.nl` (`Config.HOST`), on two fixed paths. No host or URL ever comes from a caller or a response, and redirects are never followed.
- **One session per lookup.** Every lookup and every calendar opens a new session with its own cookie jar (`HttpClient.withCookiesRef` over a fresh `Ref`), dropped when done: two households asked about at once never share one. Cookies and Reinis's address id are never stored, logged or cached; Kliko's address id is the postcode, number and addition (`0000ZZ:1:A2`), which the SDK builds itself.
- **No address in traces or logs.** The form's body and the URLs hold the address, so the HTTP client's own tracing is off for these requests. Errors keep no body, and decode errors name where a response broke without quoting it.
- **Honest user agent.** `kliko-reinis/0.1.0 (+https://github.com/nkootstra/kliko)`, changeable with `REINIS_USER_AGENT`. The SDK never imitates a browser, and uses no app credentials.
- **Bounded.** A timeout per attempt (`REINIS_REQUEST_TIMEOUT`, 10 seconds by default), at most three retries for transient failures only (a timeout retried once at most, `Upstream.budgeted`), and a 2 MiB cap on every body.

## Terms and permission

- **`robots.txt`** allows everything but `/account/`, `/corp/` and `/api/` (with `/api/media/` and `/api/og/` allowed). The calendar route is under `/api/`.
- **No reuse terms published.** The site's [privacy statement](https://reinis.nl/privacy) covers personal data (waste pass, container chips, appointments); the footer says "© 2026 Reinis. Alle rechten voorbehouden". There is no API or reuse clause.
- **The owner's decisions:** on 14 December 2026, to proceed although `robots.txt` disallows `/api/`, using the site as Reinis's own calendar page does (read as a rule for crawlers); on 15 December 2026, to use the address form's server action and the JSON calendar route, with the action id pinned and failing closed. Kliko never crawls or lists addresses: it asks only about the address a person asked about, then the encrypted cache, with its own user agent, and stores no address. No app credentials are used and nothing is brute-forced. See `VERIFICATION.md`.
- **Credit:** every answer carries a source line naming Reinis, saying Kliko reads it and is not affiliated. No licence is claimed.
- **If Reinis objects:** remove the collector, or pause it at once with `KLIKO_DISABLED_PROVIDERS=reinis`.

## Waste types

| Reinis's stream id | Its title (calendar file) | Kliko type |
| --- | --- | --- |
| `rest` | `Restafval inzameling` | `GREY` |
| `gft` | `GFT inzameling` | `GREEN` |
| `opk` | `OPK / Oud papier inzameling` | `PAPER` |
| `pmd` | `PMD inzameling` | `PACKAGES` |
| `kerstbomen` | `Kerstbomen inzameling` | `TREE` |

These are the five streams Reinis's site lists as collected at the door, with its own descriptions. Any other id stays `Unknown` under its own name: "check with your collector", never a bin to put out. The live test fails on a dated id it does not know.

## Put-out rules

Reinis publishes no put-out time for its minicontainers on the pages Kliko read (its FAQ gives a time only for bulky waste, which is by appointment and not on the calendar). So no stream has a put-out rule in Kliko, and Kliko states no time; it does not assume one.
