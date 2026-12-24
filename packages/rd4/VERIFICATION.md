# Verification

How each municipality in `src/Registry.ts` was proven, as counts only. No address, address id (`postcode:number:extension`) or response is recorded here or anywhere else. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`), on 13 December 2026, with Rd4's 2027 calendars already published.

## Permission and terms

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. Rd4's site, app and the MilieuApp Geul en Maas show it for a postcode and house number, with no login. Rd4's app page: "Met alleen je postcode en huisnummer krijg je toegang tot: Jouw kalender …"; the waste card number unlocks the private features. |
| Does the calendar need a key, login, cookie or CAPTCHA? | No. The site's own calls to `data.rd4.nl/api/v1/waste-calendar` carry no key or cookie; `Authorization` is sent only for a signed-in resident. reCAPTCHA loads only with the site's forms and login. |
| Terms of use, API terms, licence? | None published. The proclaimer (`rd4.nl/proclaimer-toegankelijkheid-en-privacy`) covers responsibility for content and links, and "© 2026 Rd4". The privacy statement says nothing about calendar data. |
| `robots.txt`? | `data.rd4.nl`: `User-agent: *` / `Disallow: /`. `rd4.nl`: only `/cpresources/` and `/admin`. `mijn.rd4.nl` and `mijnafval.maastricht.nl` serve the app instead of a robots file. |
| Rate limit? | 60 requests a minute (`x-ratelimit-limit`). |
| Classification | Unclear: no permission and no prohibition, and a robots rule against all agents on the API host. |
| Decision | **The owner's decision (13 December 2026):** use the API as Rd4's own site does, read the robots rule as a rule for crawlers, and credit Rd4 on every answer. Kliko never crawls or lists addresses: it asks only about the address a person asked about, behind its cache, with its own user agent. If Rd4 objects, the collectors are removed. |

Nothing private is ever asked for: no waste card number, account, disposal history, Diftar charges, appointment, container registration or payment.

## Who the thirteen municipalities belong to

- **Rd4** collects for the ten municipalities of the gemeenschappelijke regeling Reinigingsdiensten Rd4. Rd4's own site lists Beekdaelen, Brunssum, Eijsden-Margraten, Gulpen-Wittem, Heerlen, Kerkrade, Landgraaf, Simpelveld, Vaals and Voerendaal. Beekdaelen's former Schinnen came to Rd4 from RWM on 1 January 2025; the live test samples Nuth, Schinveld (Onderbanken) and Schinnen apart.
- **Maastricht, Meerssen and Valkenburg aan de Geul** run the MilieuApp Geul en Maas on Rd4's platform. Rd4: "De Milieu App Geul en Maas is een samenwerking met de gemeente Maastricht, Meerssen en Valkenburg aan de Geul." `app.geulenmaas.nl/kalender` leads to `mijnafval.maastricht.nl/kalender`, the same app; Maastricht's own site links its afvalkalender there and says it collects itself. Maastricht is its own collector in Kliko because its put-out times differ (below).
- **No overlap.** None of the thirteen was served by another collector in Kliko. RWM (Opzet) serves Beek, Echt-Susteren, Sittard-Geleen and Stein; Rd4's API refuses their addresses (4 of 4 in Beek in the survey; the live test checks Beek and Sittard-Geleen every night). The production calendar build (`apps/mcp/test/coverage.test.ts`) proves that no municipality is claimed twice.

The CBS codes were checked against PDOK: Beekdaelen 1954, Brunssum 0899, Eijsden-Margraten 1903, Gulpen-Wittem 1729, Heerlen 0917, Kerkrade 0928, Landgraaf 0882, Simpelveld 0965, Vaals 0981, Voerendaal 0986, Maastricht 0935, Meerssen 0938, Valkenburg aan de Geul 0994.

## The rule

The same rule as ROVA and Circulus, with no allowance. A municipality is served only when, for random addresses there (from PDOK at run time):

- addresses resolve at the expected collector, never at another, and no lookup fails;
- addresses with regular bins have pickups after January 2027;
- **no** sampled home has pickups in 2026 but none in 2027;
- every sampled home shows exactly the days and streams Rd4 publishes. The live test asks Rd4 for each home with its own code, from the address PDOK gave (not Kliko's address id), names each code from its own table (not the SDK's rules), and compares every day and stream. Pruning rounds, by appointment only, are left out on both sides;
- every code Rd4 lists is mapped, or knowingly left as "check with your collector".

Only mapped bins count as regular: a tree round, the BEST-tas and textile rounds don't.

## How it was checked

`KLIKO_LIVE=1 KLIKO_LIVE_SAMPLES=n KLIKO_LIVE_REPORT=… bunx vitest run --project rd4 test/live.test.ts`, through the full stack: the PDOK locator, the `Calendar` and the three collectors. The main run asked about 30 random addresses per municipality and per former Beekdaelen municipality, one address every nine seconds (about 80 minutes). Each run also checks the neighbours and Rd4's own answers (below).

Before that, a survey asked Rd4 about 4 random addresses in each of the thirteen municipalities and in Beek, and 12 in Maastricht's city centre (postcode area 6211): all thirteen answered with full 2027 calendars, Beek's addresses were all refused, and the centre's answers had the same form as elsewhere (no neighbourhood field, `info_text` always empty).

## Served municipalities (13): the main run

`KLIKO_LIVE_SAMPLES=30`, with the current test: the oracle asks Rd4 from PDOK's address, names each stream from its own table, and compares every day and stream; nine seconds per address.

| | Count |
| --- | --- |
| Addresses tried | 464 |
| With a house letter or addition | 104 |
| Regular pickups after January 2027 | 397 |
| Pickups in 2026 but none in 2027 | **0** |
| No regular pickups | 0 |
| Not found, no letter or addition | 26 |
| Not found, with a letter or addition | 41 |
| Resolved at another collector | 0 |
| Lookups failed | 0 |
| Failed once, answered when asked again (`flaky`) | 0 |
| Homes compared with Rd4's raw answer | 397, every day and stream the same |
| Codes no rule maps | 0 |

"Not found" is an address PDOK lists that Rd4 doesn't know as typed. About 1 in 14 addresses without a letter or addition (26 of 360) and about 2 in 5 with one (41 of 104). PDOK lists garages, shops, offices, sheds and new builds as addresses too, and Rd4 keeps calendars for the homes it collects at. Kliko never drops a letter or addition to find a calendar, so these are honest "not found" answers. Rd4 never answered an address with an empty calendar: where it knows an address, it lists pickups.

Beekdaelen's row counts the municipality-wide sample; its three former municipalities were sampled again, apart.

| CBS | Municipality | Collector | Tried | 2027 | 2026 only | None | Not found | Suffix | Same days |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1954 | Beekdaelen | Rd4 | 30 | 28 | 0 | 0 | 2 | 5 | 28 |
| 1954 | Beekdaelen, former Nuth | Rd4 | 28 | 22 | 0 | 0 | 6 | 6 | 22 |
| 1954 | Beekdaelen, former Onderbanken | Rd4 | 29 | 28 | 0 | 0 | 1 | 2 | 28 |
| 1954 | Beekdaelen, former Schinnen | Rd4 | 30 | 25 | 0 | 0 | 5 | 6 | 25 |
| 0899 | Brunssum | Rd4 | 29 | 22 | 0 | 0 | 7 | 5 | 22 |
| 1903 | Eijsden-Margraten | Rd4 | 30 | 27 | 0 | 0 | 3 | 6 | 27 |
| 1729 | Gulpen-Wittem | Rd4 | 30 | 25 | 0 | 0 | 5 | 9 | 25 |
| 0917 | Heerlen | Rd4 | 28 | 20 | 0 | 0 | 8 | 6 | 20 |
| 0928 | Kerkrade | Rd4 | 27 | 23 | 0 | 0 | 4 | 3 | 23 |
| 0882 | Landgraaf | Rd4 | 30 | 29 | 0 | 0 | 1 | 2 | 29 |
| 0965 | Simpelveld | Rd4 | 29 | 27 | 0 | 0 | 2 | 10 | 27 |
| 0981 | Vaals | Rd4 | 28 | 21 | 0 | 0 | 7 | 11 | 21 |
| 0986 | Voerendaal | Rd4 | 30 | 27 | 0 | 0 | 3 | 5 | 27 |
| 0935 | Maastricht | Gemeente Maastricht | 27 | 22 | 0 | 0 | 5 | 11 | 22 |
| 0938 | Meerssen | Geul en Maas | 29 | 25 | 0 | 0 | 4 | 6 | 25 |
| 0994 | Valkenburg aan de Geul | Geul en Maas | 30 | 26 | 0 | 0 | 4 | 11 | 26 |

"Tried" is the addresses PDOK gave (a draw without a postcode is skipped). "2027" counts regular pickups after January 2027. "Suffix" is how many tried addresses had a letter or addition. "Same days" is homes whose every day and stream matched Rd4's raw answer.

## Earlier runs

Two runs with 4 and 8 addresses per group (178 addresses) came before it, with an earlier test: six seconds per address, and an oracle that built its request from Kliko's address id and compared days by the number of streams on each. They found the same: 152 homes with 2027 pickups, 0 with 2026 only, 160 compared and all the same, no unmapped code. Eight lookups were flaky, all the test's own doing: seven oracle requests refused with 429 for going over Rd4's 60 a minute, and one probably the oracle reading such a refusal as a calendar (it checked no status then). That is why the oracle now waits out a 429 as the SDK does, the pace is nine seconds, and the oracle shares nothing with Kliko's address id or mapping.

## Rd4's own answers

Checked by the live test every run:

- A house number that does not exist, and an addition that does not exist at a real number, are both "not found" (Rd4's 422 "We kunnen geen adres vinden").
- A year three years ahead is refused as "not published" (422 "Er is geen kalender gevonden voor dit jaartal"), and the SDK reads it as no days, not an error. In December 2026, 2025, 2026 and 2027 were full years and 2028 was refused.
- Beek and Sittard-Geleen (RWM) addresses are never found.

Observed while building the SDK (survey and probes, counts only):

- The extension is the house letter and addition together (`A2`), in any case; a dash or space fails. Of 20 random addresses with a letter or addition, 12 were found as PDOK writes them. Of the 8 refused, one, with a letter only, was found as the bare number: Kliko never drops part of an address, so that one stays "not found". The other 7, all with an addition, were refused under every spelling tried. A second probe of 15 addresses with an addition and no letter found 6 as typed, 1 only as the bare number, and 8 under neither (likely units Rd4 doesn't collect for separately, such as garages, or doesn't know). Addresses with a letter alone are mostly found; those with an addition mostly not. In the main run 41 of 104 addresses with a letter or addition were "not found": see "Known limits".
- No duplicate entries; many days carry more than one stream.
- Rd4's dates have no fixed rhythm: GFT runs every 14 days, and every 28 days in winter (December to February), as Rd4's winter rule says. Kliko shows the listed days and never extends a pattern.

## Waste types

Every code seen across all runs and the survey is mapped:

| Code | Kliko | Why |
| --- | --- | --- |
| `residual_waste`, `gft`, `paper`, `pmd` | `GREY`, `GREEN`, `PAPER`, `PACKAGES` | Rd4's own pages for each |
| `christmas_trees` | `TREE` | "Kerstboominzameling", at the door |
| `textile` | `TEXTILE` | Geul en Maas only: a grey bag at the door four times a year (Maastricht's and Valkenburg's pages) |
| `best_bag` | Kerbside, shown as "BEST-tas" | Rd4: the BEST-tas takes books, small appliances, toys, textiles and small goods, at the door. Not textiles alone, so never `TEXTILE` |
| `pruning_waste` | Left out | Rd4: "alléén op afspraak", booked at least two working days before. A listed day is not a collection anyone can put waste out for |

## Put-out rules

The official text for each, quoted in `Registry.ts` with its source page:

- **Rd4, BEST-tas:** out by 08.00, near the front door; the evening before is allowed.
- **Rd4, PMD bag:** out by 08.00, not before the evening before.
- **Rd4, Christmas tree:** out by 07.00, not before the evening before.
- **Rd4, residual, GFT and paper:** no quoted rule. The deadline depends on the container (minicontainer 07.00; GFT bucket 08.00; paper container 07.00, evening rounds 18.00, Saturday 08.00; paper boxes and bundles 07.00, evening 17.00), and the code doesn't say which an address has. Every one of them allows the evening before.
- **Maastricht, residual and GFT:** `SameDay`, with both rules. City centre: "op de ophaaldag tussen 17.00 en 19.00 uur". Other neighbourhoods: "de avond vóór de ophaaldag vanaf 19.00 uur tot 06.00 uur op de ophaaldag". Rd4's answer doesn't say which part of the city an address is in (checked in the survey of the centre), so Kliko never says "tonight" for these: the owner's decision, 13 December 2026.
- **Maastricht, PMD, paper and textile:** the evening before from 19.00 to 06.00, everywhere. Paper in the Jekerdal: Friday evening from 17.00.
- **Meerssen and Valkenburg:** no times published; no rule.

## Known limits

- **No street or town.** Rd4's answer names no street, town or municipality, so Kliko's address for these collectors keeps them blank.
- **Letters and additions.** About 2 in 5 addresses with a letter or addition were "not found" (41 of 104 in the main run), against about 1 in 14 without (26 of 360). Many are garages, shops and other units Rd4 has no calendar for; Kliko never drops a letter or addition to find one.
- **Units can't be listed.** Rd4 has no address search, so a person who leaves out a letter or addition gets "not found", never a choice of units.
- **Detection limit.** With about 30 samples per municipality (about 40 in Beekdaelen's former municipalities with the earlier runs), a problem affecting fewer than about 1 in 10 addresses may go unseen. The nightly live check samples 4 more per municipality every night, and the three former Beekdaelen municipalities apart.

## Revalidation run, 23 December 2026

Random PDOK addresses drawn by the shared cell sampler (#355), seeded so that a rerun at the same seed draws the same homes. Full-stack live test (`live: every served municipality`), run from main at `e10301eb` with `KLIKO_LIVE_SAMPLES` as in Asked, about one request a second. Counts only. A failing run was rerun once at the same seed; a rerun with identical counts is listed once. Not found is plain addresses plus units.

| Municipality | CBS | Seed | Asked | Tried | Next year | This year only | No schedule | Not found | Elsewhere | Same days | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Maastricht | 0935 | 2312236 | 10 | 10 | 7 | 0 | 0 | 3 | 0 | 7 | Passed |
