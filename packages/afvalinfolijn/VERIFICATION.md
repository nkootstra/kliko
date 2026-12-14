# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (`adm_id:adr_id`), GSD id from an answer, session cookie, portal page or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or from surveys that printed counts only, on 14 December 2026.

## Permission and terms: PERMITTED_WITH_CONDITIONS (the owner's decision)

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. The municipalities' portals (`bergen.afvalinfolijn.nl`, `afvalinzicht.nl`) and apps show it for a postcode and house number. Bergen (L)'s and Oosterhout's own pages send residents there. |
| Is the address lookup authentication? | No. Command 1 is public address selection: a postcode and house number, the same fields as the portals' sign-in ("Aanmelden" with postcode, huisnummer and toevoeging). No account, password, key, token or embedded credential is involved. The portals' accounts (username and password) are for other services and are never used. |
| Key, cookie or CAPTCHA? | None for the API. The portals keep the chosen address in a session cookie; Kliko's SDK never uses the portals. |
| API terms of use? | **None published.** GSD publishes no terms, licence or rate limit for `api.afvalinfolijn.nl`. |
| GSD's disclaimer | `https://www.gsd-ictservices.nl/disclaimer`, verbatim: "Op deze pagina vindt u de disclaimer van https://www.gsd-ictservices.nl/ … In deze disclaimer geven wij aan onder welk voorbehoud wij de informatie op onze website aan u aanbieden." and "Zonder uitdrukkelijke schriftelijke toestemming van GSD ICT-Services B.V. is het niet toegestaan tekst, fotomateriaal of andere materialen op deze website her te gebruiken." Its scope is GSD's own website, not the API or the municipalities' calendars. |
| The municipalities' terms | Bergen (L)'s proclaimer (`https://www.bergen.nl/proclaimer`) is about its website's own content and media; Oosterhout's (`https://www.oosterhout.nl/bestuur-en-organisatie/over-de-gemeente/over-deze-website/proclaimer`) has no reuse clause. Neither says anything about the waste calendar. |
| `robots.txt`? | None on `api.afvalinfolijn.nl`, `bergen.afvalinfolijn.nl` or `afvalinzicht.nl`. |
| Rate limit? | None published or observed. |
| Classification | UNCLEAR on the evidence alone (no API terms; a reuse clause scoped to GSD's own website), taken to the owner. |
| Decision | **The owner's decision (14 December 2026): proceed as PERMITTED_WITH_CONDITIONS.** Kliko asks only about the address a person asked about, behind its encrypted cache, with its own honest user agent (`kliko-afvalinfolijn/0.1.0 (+https://github.com/nkootstra/kliko)`), and stores no address. Every answer credits the municipality's Afvalinfolijn or Afvalinzicht and GSD ICT-Services. Only Bergen (L) and Oosterhout are served. **If GSD or a municipality objects, the collectors are removed** (`KLIKO_DISABLED_PROVIDERS=afvalinfolijn` pauses them at once). |

A lookup Kliko has not cached costs three requests (command 1 for the address, then 3 and 4 for the calendar); the encrypted cache keeps the calendar, so asking again within the cache window costs none.

Nothing private is ever asked for: no account, waste pass, container request, report or payment.

## Who the municipalities belong to

- **Bergen (L) (0893): Gemeente Bergen (L)**, GSD id 42. bergen.nl's calendar page sends residents to the Afvalinfolijn (`bergen.afvalinfolijn.nl`) and its app.
- **Oosterhout (0826): Gemeente Oosterhout**, GSD id 57. oosterhout.nl's "Ophaaldagen afval" sends residents to Afvalinzicht (`afvalinzicht.nl`) and its app.
- **No overlap.** Neither is served or excluded by another collector in Kliko. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves that no municipality is claimed twice.

The CBS codes were checked against PDOK.

### On GSD's platform, not claimed

- **Gennep (0907), GSD id 43: served by Dar (Opzet).** Gennep's own page (`https://www.gennep.nl/dar-regelt-vanaf-2027-uw-afvalinzameling`) says Dar collects from 1 January 2027. Yet in December 2026 GSD's API still listed 2027 and 2028 days for Gennep (3 of 3 addresses surveyed). That is the evidence for two rules here: GSD's rolling window is not a published calendar, so days are shown only through 31 December of the last year with December days; and a collector answers only for its own GSD id. Gennep is not registered.
- **Texel (0448): stays excluded under HVC (Opzet).** 0 of 4 sampled Texel addresses resolve on GSD's API. Texel announces a personal calendar on texel.nl from 21 December and a new app from 1 January 2027. The live test fails with "due" once Texel addresses resolve on GSD's platform; HVC's exclusion is left as it is.
- **Venray (0984): excluded under Opzet, not claimed.** Venray's portal on `afvalinfolijn.nl` exists, but 0 of 2 sampled Venray addresses resolve on GSD's API, and `venray.nl` answers 403 to Kliko's user agent. Recorded only.
- **Landsmeer (0415):** reported by another agent as on `landsmeer.afvalinfolijn.nl` (collector Remondis). Not surveyed or claimed here.

## Addresses: exact units only

Survey counts, December 2026:

| Asked | Result |
| --- | --- |
| A made-up letter or addition on a real number | 5 of 5: no rows |
| A unit (letter or addition) | that unit's row or nothing, never the bare number's row |
| The bare number | only the bare row, never a unit's |
| A postcode alone | no rows |

The SDK still checks every row itself: it accepts only a row whose postcode, number, letter and addition all equal the request (spaces, dashes and case aside), and never the first or only row when it differs. Two different exact rows are an unreadable answer. `test/http.test.ts` covers each way a row can differ, and `test/client.test.ts` the case where the bare number exists and the unit does not.

**Misses.** Some units PDOK lists are unknown to GSD (see the counts below). For every such miss the live test asks the municipality's portal too: in every run so far the portal also refused it ("onbekend"), so "not found" is the truthful answer, and the person can ask for the bare number.

## The rule

The same rule as Rd4 and DeAfvalApp, with no allowance for homes without next year. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at the expected collector, at its own GSD id, never at another, and no lookup fails;
- addresses with regular bins have pickups in 2027;
- no sampled home has pickups in 2026 but none in 2027;
- every sampled home shows exactly the days and streams the municipality's own portal shows;
- no unit Kliko answers "not found" is known to the portal;
- every stream name is mapped, or knowingly left as "check with your collector".

## The oracle: the portal's month view

The live test compares every sampled home with the municipality's portal (`bergen.afvalinfolijn.nl`, `afvalinzicht.nl`), read with code that shares nothing with the SDK:

- one session per address, its own cookie jar (never logged), postcode, number and letter or addition only;
- sign-in as the portal's own form does: a known address answers 302 to `/portaal`, an unknown one 200 with "onbekend";
- one postback per month to `/portaal/kalender`, from this month through December of next year, about one request a second;
- its own parser of the month view (the heading must name the month asked for) and its own table of stream labels.

**This is GSD's own data through a different transport.** Both the API and the portal read GSD's platform, so the oracle proves that the SDK reads, matches, maps and cuts the calendar right, not that GSD's data is right. It is the only independent reading available: the municipalities publish no other per-address calendar, and the portals' `.ics` export is broken (every event's `DTSTART` is 0001-01-01, in December 2026). Before the live test was written, a one-off check of all twelve months of 2027 for one address each agreed with the API pair for pair: Bergen (L) 65 of 65, Oosterhout 78 of 78.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=30 KLIKO_LIVE_REPORT=… bunx vitest run --project afvalinfolijn test/live.test.ts`, through the full stack: the PDOK locator, the `Calendar` and the collectors. One address at a time, two seconds apart.

RESULTS

## Waste types

Every stream name in the sampled answers is mapped (README, "Waste types"), from the names GSD's command 3 lists and the municipalities' own descriptions (`bergen.nl/afvalsoorten`, `oosterhout.nl/afval/ophaaldagen-afval`). Bergen (L)'s KCA (chemical waste) is collected once a year at stops where residents bring it ("op standplaatsen in de gemeente"), so it is `MOBILE_DROP_OFF`, never a bin to put out.

## Put-out rules

Bergen (L)'s rule for its grey and green containers is quoted from `bergen.nl/afvalsoorten` (14 December 2026): "Plaats uw container aan de weg met gesloten deksel en de handvatten naar de straatzijde, zodat de medewerkers de container gemakkelijk kunnen aanpakken. In de maanden juli en augustus start de inzameling om 6.30 uur. In de overige maanden om 7.30 uur." The time is when the collection starts, a deadline on the day, so the rule is `SameDay` with no `earliest`. Oosterhout publishes no time; its collections go out the evening before, as usual.

## Known limits

- **No written terms** (above): the collectors come out if GSD or a municipality objects.
- **Units GSD doesn't know** are "not found"; the portal refuses them too. Ask for the bare number.
- **Bergen (L)'s paper** goes to collection containers from 1 January 2027 ("Vanaf 1 januari 2027 wordt oud papier niet meer huis-aan-huis opgehaald", bergen.nl); the calendar lists no paper from then, which is right.
- **The next January** appears only once GSD's window reaches December of that year.
