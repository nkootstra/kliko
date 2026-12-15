# Verification

How each municipality in `src/Registry.ts` was proven or left out, as counts only. Nothing here records an address, an address id (`postcode:number:letter`), a result page, calendar file or PDF URL, a PDF title or a response, and neither does anything else in the repository. Every number below comes from the live test's own reports (`KLIKO_LIVE_REPORT`) or from feasibility probes that printed counts only. All of it is from 14 December 2026, when Borsele's 2027 calendar was already published.

## Permission and terms: PERMITTED_WITH_CONDITIONS (the owner's decision)

| Question | Finding |
| --- | --- |
| Is the calendar public? | Yes. `afvalkalender.borsele.nl` shows it for a postcode and house number, with no login. The municipality's own page (`borsele.nl/afvalkalender`) sends residents there. |
| Does the calendar need a key, login, cookie or CAPTCHA? | No. The result page and the calendar files answer plain GETs. |
| Terms of use? | The proclaimer (`www.borsele.nl/cookies-en-proclaimer`), verbatim: "Alle informatie inclusief beeldmateriaal behoort auteursrechtelijk toe aan de gemeente Borsele. U kunt de informatie voor persoonlijk (niet commercieel) gebruik overnemen. Wij vragen u het materiaal niet te veranderen en bij verspreiding de bron te vermelden. Voor commercieel gebruik van materiaal van deze website vragen wij u contact met ons op te nemen." |
| `robots.txt`? | `afvalkalender.borsele.nl/robots.txt` holds only `Sitemap: /sitemap.xml`. Nothing is disallowed. |
| Rate limit? | None published or observed. The live test keeps to about one request a second. |
| Classification | **PERMITTED_WITH_CONDITIONS**, the owner's decision (14 December 2026). The proclaimer allows taking over the information for personal, non-commercial use. A public server passing it on may not count as "persoonlijk", so the classification was put to the owner rather than assumed. |
| Conditions | Kliko is non-commercial. Every answer credits the Gemeente Borsele: the collector's `attribution`, shown with every answer. Days and names are shown as Borsele publishes them, never extended or renamed (a name Kliko does not map is shown as it is written). |

Kliko asks only about the address a person asked about, behind its encrypted cache, with its own user agent. It never crawls, lists or republishes calendars in bulk.

## Who the municipalities belong to

- **Borsele (0654): the Gemeente Borsele**, which publishes its own calendar.
  - Before this package, Kliko listed Borsele as excluded under ZRD in Opzet: ZRD's API knows the addresses but has no calendar for them. That exclusion is removed here.
  - No other collector in Kliko serves Borsele. The production calendar build (`apps/mcp/test/coverage.test.ts`) proves no municipality is claimed twice.
- **Goes (0664)**: left out.
  - Its site (`afvalkalender.goes.nl`) runs the same software and offered 2026 files (one sampled home: 65 events, including "Kerstboom").
  - In the morning, the 2027 file URL answered 302 to the home page, and the result page linked 2026 only. By the afternoon, Goes had published 2027: 3 of 3 random plain homes linked 2026 and 2027, and each 2027 file held 65 events, all in 2027. Goes stays left out until its site is proven like Borsele's (a follow-up). The "due" check below fails from that day on purpose.
  - Its Opzet/ZRD exclusion stays, so Goes appears in both left-out lists, and people asking about Goes are told ZRD's reason (the first collector that excludes a municipality answers for it).
  - The nightly live check fails with "due" once Goes's result pages link 2027 files (`GOES_MISSING_YEAR` in `test/live.test.ts`).
- **Edam-Volendam (0385)**: left out.
  - Its download (`/trash-calendar/download/{postcode}/{number}/{letter}?year=`) ignores `year`: asked for 2027, it returned the same bytes as for 2026, only the rest of December 2026 (one home: 10 events).
  - Its own page says: "LET OP! De kalender voor 2027 wordt op 1 januari weergegeven."
  - No reuse terms were found: `/proclaimer` and `/disclaimer` answer 404, and `/over-deze-website` and `/privacy` say nothing about reuse. Its terms are therefore UNCLEAR.
  - An unknown address got 200 with an empty calendar.

The CBS codes were checked against PDOK's municipality records: 0654 Borsele, 0664 Goes, 0385 Edam-Volendam.

## Feasibility probes (Borsele, before any code)

| Asked | Result |
| --- | --- |
| Random plain addresses: form, then result page | 10 of 10: redirect to the result page, 200, files linked for 2026 and 2027 |
| The same: the 2027 file | 10 of 10: 200, 63 to 65 events, the names "Groene container", "Grijze container" and "Papierinzameling" only |
| Random addresses with a house letter | 4 of 4 resolve under two spellings each (`12A`, `12 A`), each with its own files; a fifth, among the 10 above, too |
| Homes linking next year only | 1 of 15 probed (a lettered one): 2027 only |
| Random addresses with an addition (PDOK lists 14 in Borsele) | 4 of 4 refused by the form under all three spellings tried (addition joined, after a hyphen, after a space) |
| The fake postcode `0000ZZ`, a made-up letter on a real number, the unpublished year 2028 | Each: a 200 calendar file holding an empty `VCALENDAR` (106 bytes). The result page answered the first two with a 302 (`command=Default`) |
| The 2025 file for a real home | 200, a full year (65 events): the site keeps past years |

So the calendar file never says "no". The result page decides whether an address is known, and which years are published.

## The rule

A Borsele address is answered only if:

- PDOK's register lists exactly that unit, with the same number and letter;
- it has no addition (the owner's decision, from the probes above);
- Borsele's result page answers 200 and links at least one calendar file for it.

Days come only from files for years the page links. Every event in a file must fall in that year, or the answer is an error. See the README.

## How it was checked

`test/live.test.ts` samples random Borsele addresses from PDOK and asks the full stack about each: the PDOK locator, PDOK's address register, the collectors. It compares every sampled home's days, from today to 400 days ahead, with Borsele's **printable calendar**, the PDF the result page offers per year.

The oracle shares no code with the SDK and never reads the calendar files:

- It finds the day numbers and the icons drawn in the PDF's page, and gives each icon the day of the cell it sits in.
- It names each icon's picture after the stream on the result page whose next days that picture covers, in any of the address's PDFs. The pictures are the same bytes in an address's 2026 and 2027 PDFs (3 of 3 homes checked), so a next year's PDF is read with the names learned from this year's.
- It names streams with its own table.

Kliko must show exactly the days and streams the PDFs show.

The oracle was checked twice against a deliberately broken SDK, one that dropped every day ending in 1. In the first run, 4 of 4 homes differed. In the second, with the final oracle, 3 of 4 differed (8 to 10 days missing each). The fourth home had no day ending in 1 in its range, so it was the same either way.

## Served municipality: the main run

One run of `test/live.test.ts` on 14 December 2026, with `KLIKO_LIVE_SAMPLES=30`, paced at one address every 6 seconds (no more than one request a second to either host). It asked for days from that day to 400 days ahead.

| Count | Borsele (0654) |
| --- | --- |
| Tried (random register addresses, additions included) | 29 |
| With a letter or addition | 2 |
| Next year's calendar (`nextYear`) | 29 |
| Pickups this year but none next year (`thisYearOnly`) | 0 |
| No schedule | 0 |
| Answered by another collector (`elsewhere`) | 0 |
| A plain address not found (`missedPlain`) | 0 |
| Failed or flaky | 0 |
| Names not mapped (`unknownTypes`) | none |
| **Same days and streams as the PDFs** | **29 of 29** |
| Different days | 0 |

An earlier run that day, before the oracle's last change (naming icons by picture, see "How it was checked"), gave 28 of 28 with the same days.

**One home without next year.** During the mutation check (4 homes), one home came back `thisYearOnly`: it had December 2026 days, and both Kliko and its PDFs showed nothing for 2027. The cause is likely that its result page links no 2027 file, but that was not checked. Kliko answered correctly: it shows the days Borsele publishes and says how far they reach. It never reports "no pickups" for 2027. A survey of 80 more random addresses (plain and lettered, page links only, counts only) found none linked to 2026 alone (78 linked to 2026 and 2027, 2 linked to 2027 only). So about 1 in 150 homes is in this case.

**The owner's decision (14 December 2026): at most 1 in 30 sampled homes may lack next year's calendar**, as for MijnAfvalwijzer and DeAfvalApp. The live test checks it with the shared rule (`LiveSample.nextYearVerdict`): a nightly sample that breaks it is rechecked at 30 fresh homes and judged on those alone. The test's own first version of this check was broken once: with an SDK that read only the current year, 3 of 3 homes lacked next year, and it failed ("expected 90 to be at most 3"). It has since been replaced by the shared rule, which `packages/pdok` tests.

## Neighbours and made-up addresses

- **Neighbours:** 4 random addresses each in Goes (0664) and Kapelle (0678) were asked of Borsele's collector directly. None was found.
- **Made-up addresses:** a number no address has (99999), a letter the address does not have, and an addition are each "not found".

## Waste types

| Name in the file | Type | Borsele's own description (result page) |
| --- | --- | --- |
| Groene container | GREEN | "Groene Container", "GFT-afval" |
| Grijze container | GREY | "Grijze container", "Restafval" |
| Papierinzameling | PAPER | "Papierinzameling", collected in a grey container with a blue lid, or a blue one (`borsele.nl/huisvuilcontainers-algemeen`) |

No other name was seen in the sampled 2026 and 2027 files.

## Put-out rules

Borsele (`borsele.nl/huisvuilcontainers-algemeen`, 14 December 2026): "Zet uw container altijd uiterlijk om 07.30 uur buiten!" The page also says the containers must be off the street by the end of the collection day.

Kliko records this as `SameDay` for all three containers, with no earliest time, because the text states none.

## Known limits

- **A home linked to next year only** (1 of 15 probed, probably a new address) shows next year's days and nothing before them.
- **Additions are never answered.** Borsele's calendar knows numbers and letters only.
- **A home without next year's file** (about 1 in 150; see the main run) shows this year's days only. The live test allows at most 1 in 30, the owner's decision.
- **Two lists for Goes.** Goes appears as left out under both ZRD (Opzet) and here, each with its own reason.
