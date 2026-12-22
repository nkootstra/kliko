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

**Requests per lookup, part of the owner's decision (14 December 2026):** a cold lookup makes 3 POSTs to api.afvalinfolijn.nl (find address, stream names, days); repeats are served from the encrypted cache. No fan-out and no enumeration: nothing beyond what one resident's question needs. `apps/mcp/test/afvalinfolijn.test.ts` counts the requests, cold and warm.

Nothing private is ever asked for: no account, waste pass, container request, report or payment.

## Who the municipalities belong to

- **Bergen (L) (0893): Gemeente Bergen (L)**, GSD id 42. bergen.nl's calendar page sends residents to the Afvalinfolijn (`bergen.afvalinfolijn.nl`) and its app.
- **Oosterhout (0826): Gemeente Oosterhout**, GSD id 57. oosterhout.nl's "Ophaaldagen afval" sends residents to Afvalinzicht (`afvalinzicht.nl`) and its app.
- **No overlap.** Neither is served or excluded by another collector in Kliko. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves that no municipality is claimed twice.

The CBS codes were checked against PDOK.

### On GSD's platform, not claimed

- **Gennep (0907), GSD id 43: Dar's from 1 January 2027 (Kliko serves it through Opzet from then); Remondis collects until then, outside Kliko.** Gennep's own page (`https://www.gennep.nl/dar-regelt-vanaf-2027-uw-afvalinzameling`) says Dar collects from 1 January 2027. Yet in December 2026 GSD's API still listed 2027 and 2028 days for Gennep (3 of 3 addresses surveyed): **GSD's window can hold days nobody will collect.** That is why days are shown only through 31 December of the last year with December days, why each collector answers only for its own GSD id, and why Gennep is not registered here.
  - **What guards Bergen (L) and Oosterhout against the same thing: nothing in the oracle.** The portal's month view is GSD's own data through a different transport, so it shows the same days the API does; it proves that Kliko reads, matches, maps and cuts GSD's calendar faithfully, not that every listed day is collected. It would not catch days GSD lists after a change of collector, holiday shifts GSD has not entered, or a change the municipality announced but GSD has not applied. What Kliko relies on instead: both municipalities send residents to these portals as their calendar (above), so GSD's calendar is the one residents get from the municipality itself; and a change of collector is a registry decision (a handover, as for Gennep), made from the municipality's own announcement, not from GSD's data.
- **Texel (0448): stays excluded under HVC (Opzet).** 0 of 4 sampled Texel addresses resolve on GSD's API. Texel announces a personal calendar on texel.nl from 21 December and a new app from 1 January 2027. The live test fails with "due" once Texel addresses resolve on GSD's platform; HVC's exclusion is left as it is.
  - **Rechecked 14 December 2026.** `texel.afvalinfolijn.nl` now exists with GSD's branding ("Welkom bij de afvalinfolijn Texel … de afvalkalender inzien"), yet 0 of 4 sampled Texel addresses resolve on GSD's API. Texel's own source today is `https://www.texel.nl/afvalkalender-en-ophaalroute/`: the 2026 schedule, and a corrected 2027 calendar in four zones (`https://www.texel.nl/afvalkalender2027`; the printed Spinbaankalender has errors). The municipality collects itself ("haalt de gemeente … op"). From 21 December texel.nl shows a personal calendar by postcode and house number, and from 1 January 2027 there is a new Texel waste app; nothing public yet says either runs on GSD's platform. The due check stays the trigger.
- **Venray (0984): served under Opzet (venray), not claimed.** Venray's portal on `afvalinfolijn.nl` exists, but 0 of 2 sampled Venray addresses resolve on GSD's API, and `venray.nl` answers 403 to Kliko's user agent. Recorded only. Rechecked 14 December 2026: 0 of 4.
- **Landsmeer (0415), GSD id 38: left out, 2027 not yet published (checked 14 Dec 2026).** Landsmeer's own pages send residents to Afvalinfolijn ("Vul uw postcode en huisnummer in op Afvalinfolijn en bekijk direct uw ophaalschema", `https://publieksbalie.landsmeer.nl/producten/afvalkalender`; landsmeer.nl's afval page links `landsmeer.afvalinfolijn.nl`). The collector is Remondis: the same page sends questions about collection to it ("Heeft u vragen over afvalinzameling? Neem dan contact op met Remondis").
  - Survey of 6 random addresses, counts only: 6 of 6 resolve exactly on GSD (adm_id 38, ResponseCode `00`). All 27 days GSD lists fall in December 2026; 0 fall in 2027.
  - Streams listed: GFT afval, Rest afval, OPK afval, Grofvuil.
  - **Rechecked 14 December 2026:** the due check passes (4 of 4 without December 2027 days), and a survey of 6 random addresses found 6 of 6 resolving exactly at GSD id 38, every one with its last day in December 2026 and 0 days in 2027. The window stops dead at 31 December, where GSD's runs about a year ahead elsewhere, so this may be a change of collector or contract rather than a late calendar (as with Gennep); check Landsmeer's and Remondis's own announcements before any admission. The due check cannot catch a move away from GSD: it only fails once GSD lists December 2027 days, and a Landsmeer that leaves GSD never will. So Landsmeer needs a manual recheck of its own pages, not just the nightly check. Command 3 now lists 29 stream names (among them Groenafval, Hout A/B, Hout C, Puin, Asbest, Textiel and Onbekend), not the four above: an admission must map or knowingly leave each one.
  - The registry lists it as the `landsmeer` entry, which serves nothing and excludes Landsmeer with that reason. The portal oracle was not tried, since the 2027 gate already fails.
  - The live test's "Landsmeer: not due until GSD lists its next calendar" fails with "due" once GSD lists December 2027 days for Landsmeer. Checked with 2027: not due. With the year set to 2026 as a test of the check itself, it failed with "due", as it should.
- **Zoetermeer (0637): checked, not claimed.** GSD's API certificate names a `zoetermeer` tenant, but `https://www.zoetermeer.nl/afvalkalender` redirects to mijnafvalwijzer.nl. Zoetermeer sends residents to MijnAfvalwijzer, so it is a MijnAfvalwijzer candidate, not this platform's. Rechecked 14 December 2026: the redirect stands, and 0 of 5 sampled Zoetermeer addresses resolve on GSD's API. Served through MijnAfvalwijzer from 17 December 2026 (packages/mijnafvalwijzer/VERIFICATION.md).
- **Maashorst (1991): checked, not claimed.** `maashorst.afvalinfolijn.nl` exists, but 0 of 6 sampled Maashorst addresses resolve on GSD's API (14 December 2026). Maashorst stays excluded under DeAfvalApp.
- **Montferland (1955): not on this platform.** Its calendar link goes to `montferland.afvalwijzer.net`, GSD's older "digitale afvalwijzer" (afvaloverzicht.info), a different site and transport. There is no Montferland Afvalinfolijn portal, and 0 of 4 sampled addresses resolve on GSD's API (14 December 2026).

### GSD's other portals (14 December 2026)

The hosts on GSD's certificate (which also names `afvalinzicht.nl`, Oosterhout's portal) and in certificate-transparency logs for `*.afvalinfolijn.nl`; no municipality id was guessed. Each was checked against Kliko's registries:

| Portal | Status in Kliko |
| --- | --- |
| alphen-aan-de-rijn, etten-leur, cranendonck | served through Opzet |
| bergeijk, dronten, eersel, kampen, md (Midden-Drenthe) | served through MijnAfvalwijzer |
| blink (Helmond) | served through DeAfvalApp |
| bergen, oosterhout, afvalinzicht.nl | served here |
| landsmeer, gennep, texel, venray (afvalinfolijn.nl), zoetermeer, maashorst | above |
| demo | GSD's demo portal |

No portal left a municipality this platform can serve today.

## Addresses: exact units only

Survey counts, December 2026:

| Asked | Result |
| --- | --- |
| A made-up letter or addition on a real number | 5 of 5: no rows |
| A unit (letter or addition) | that unit's row or nothing, never the bare number's row |
| The bare number | only the bare row, never a unit's |
| A postcode alone | no rows |

The SDK still checks every row itself: it accepts only a row whose postcode, number, letter and addition all equal the request (spaces, dashes and case aside), and never the first or only row when it differs. Two different exact rows are an unreadable answer. `test/http.test.ts` covers each way a row can differ, and `test/client.test.ts` the case where the bare number exists and the unit does not.

**Misses.** Some units PDOK lists are unknown to GSD (see the counts below). For every such miss the live test asks the municipality's portal too. In the main run the portal refused all 17 ("onbekend"), so "not found" is the truthful answer, and the person can ask for the bare number.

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

The main run asked about 30 random addresses per municipality (about 18 minutes, 7 of 7 tests passed). A few draws per municipality had no usable PDOK record and were not tried.

## Served municipalities (2): the main run

`KLIKO_LIVE_SAMPLES=30`, 14 December 2026.

| | Bergen (L) | Oosterhout |
| --- | --- | --- |
| Addresses tried | 28 | 29 |
| With a house letter or addition | 8 | 8 |
| Regular pickups in 2027 | 21 | 19 |
| Pickups in 2026 but none in 2027 | **0** | **0** |
| No pickups at the door | 0 | 0 |
| Not found, no letter or addition | 2 | 2 |
| Not found, with a letter or addition | 5 | 8 |
| Of those not found, also refused by the portal ("onbekend") | 7 of 7 | 10 of 10 |
| Not found by Kliko but known to the portal | **0** | **0** |
| Resolved at another GSD municipality | 0 | 0 |
| Lookups failed | 0 | 0 |
| Stream names without a mapping | 0 | 0 |
| **Same days and streams as the portal's month view** | **21 of 21** | **19 of 19** |

The days compared run from today through 31 December 2027, the last year with December days: the oracle reads every month view from December 2026 through December 2027.

**Suffix spelling survey** (after the main run, counts only), so that a unit Kliko misses is not a spelling Kliko sends wrong. Each sampled unit was asked in four spellings: `12 A 2` (the SDK's), `12A2`, `12-A2` and `12 A2`.

- Oosterhout, 8 units with a letter: 5 resolved, each to exactly that unit, both spaced and joined; the dash never.
- Oosterhout, 6 units with an addition: 1 resolved, both spaced and joined.
- Bergen (L), 4 units with an addition: none in any spelling.

No spelling found a unit that the SDK's spelling misses. GSD does not know many units with an addition, and the portal refuses the same units.

## Neighbours and left out (every run)

| Check | Result |
| --- | --- |
| Gennep (0907), Venray (0984), Breda (0758), Dongen (0766), 4 addresses each: resolve at GSD's Bergen (L) or Oosterhout | 0 of 16 |
| Texel (0448), 4 addresses: resolve on GSD's platform | None: not due |

## Waste types

Every stream name in the sampled answers is mapped (README, "Waste types"), from the names GSD's command 3 lists and the municipalities' own descriptions (`bergen.nl/afvalsoorten`, `oosterhout.nl/afval/ophaaldagen-afval`). Bergen (L)'s KCA (chemical waste) is collected once a year at stops where residents bring it ("op standplaatsen in de gemeente"), so it is `MOBILE_DROP_OFF`, never a bin to put out.

## Put-out rules

Bergen (L)'s rule for its grey and green containers is quoted from `bergen.nl/afvalsoorten` (14 December 2026): "Plaats uw container aan de weg met gesloten deksel en de handvatten naar de straatzijde, zodat de medewerkers de container gemakkelijk kunnen aanpakken. In de maanden juli en augustus start de inzameling om 6.30 uur. In de overige maanden om 7.30 uur." The time is when the collection starts. **The owner's decision (14 December 2026): `EveningBefore`, not `SameDay`.** No Bergen (L) text says to put the container out on the day itself, and 7.30 (6.30 in July and August) is early, so residents are told the evening before, with the text quoted. There is no `earliest`: Bergen (L) states no time from which it may go out. Oosterhout publishes no time for its four regular streams.

**22 December 2026.** The Oosterhout [holiday notice](https://www.oosterhout.nl/nieuws/nieuwsberichten/nieuwsbericht/aangepaste-openingstijden-en-afvalinzameling-rond-de-feestdagen) confirms kerbside Christmas tree collection. Residents must put trees out on the collection day before 07.30. This deadline applies only to `Kerstbomen`. It gives no earliest time.

## The nightly of 18 December 2026: Sampling limitation

The nightly of 18 December 2026 (run 50216081100, seed 926732292, `KLIKO_LIVE_SAMPLES=6`) failed Bergen (L) on "no address has pickups this year but none next year" (6 tried, 5 with 2027, 1 with 2026 pickups only; 6 of 6 the same as the portal). One local rerun of the whole package file at the same seed and samples reproduced it exactly, with a counts-only diagnostic (never committed) that read each home through GSD's API, the portal and Kliko:

| | Count |
| --- | --- |
| Homes with residual waste, GFT+E and PMD through December 2027 (7 December 2027 days each) | 5 |
| The failing home: days GSD lists (command 4) | 1, an "Oud papier" day in December 2026 |
| The failing home: days in 2027 (API, portal, Kliko) | 0, 0, 0 |
| The failing home: exact rows, at Bergen (L)'s own GSD id | 1 |

So that home's only collection at the door is paper, which Bergen (L) ends on 1 January 2027. Its "this year only" is GSD's real calendar for it, not a defect: the December cut removed nothing (the API has no 2027 day for it), the address matched exactly, the oracle agreed, and the other homes' 2027 is complete. **Classification: Sampling limitation.** It clears on 1 January 2027: the December paper day leaves GSD's window, and the home is then "no pickups at the door", which the rule accepts. Until 31 December a night that draws such a home fails Bergen (L) on this check (1 of 6 here; 0 of 6 on 15, 16 and 17 December and in run 50268129770). **No tolerance was added (the owner's decision, 18 December 2026):** such a failure is recognised by this cause, not hidden.

On the same run Oosterhout had 6 of 6 with 2027 and 6 of 6 the same as the portal, and the Texel and Landsmeer watches were "not yet" on 4 of 4 homes each.

**Secondary finding, an incomplete upstream publication.** bergen.nl says the monthly days at the paper collection containers are in the 2027 calendar ("De dagen waarop u op deze locaties terechtkunt, vindt u in de afvalkalender van 2027", `https://www.bergen.nl/afvalsoorten`). On 18 December 2026 GSD listed 0 paper days in 2027 for 7 of 7 Bergen (L) homes read (the 6 above and one probe for the stream list), and none of its 12 streams for Bergen (L) holds them. They would be drop-off days, never a bin at the door, so no kerbside answer is affected today. **A risk to watch:** if GSD lists them under "Oud papier", which the registry maps to `PAPER` (a collection at the door), Kliko would show drop-off days as paper at the door, and the portal oracle would agree. When 2027 paper days appear for Bergen (L), the mapping must be reconsidered first.

## Known limits

- **No written terms** (above): the collectors come out if GSD or a municipality objects.
- **Units GSD doesn't know** are "not found"; the portal refuses them too. Ask for the bare number.
- **Bergen (L)'s paper** goes to collection containers from 1 January 2027 ("Vanaf 1 januari 2027 wordt oud papier niet meer huis-aan-huis opgehaald", bergen.nl); the calendar lists no paper collection at the door from then, which is right. GSD does not list the containers' 2027 drop-off days yet, though bergen.nl says the 2027 calendar has them (see "The nightly of 18 December 2026").
- **The next January** appears only once GSD's window reaches December of that year.

## Texel recheck on 22 December 2026

Texel stays excluded. The GSD publication watch (seed `22122602`) judged all four homes after its Oosterhout control succeeded. GSD recognised none of them. The [municipality](https://www.texel.nl/afvalkalender-en-ophaalroute/) lists zones and says the personal calendar is coming. Recheck on 2 January 2027.
