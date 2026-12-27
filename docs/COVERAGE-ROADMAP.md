# Coverage roadmap

## Baseline on 27 December 2026

The [coverage report](../README.md#coverage) counts **308 municipalities** after adding Area Reiniging, two of ACV's, Capelle aan den IJssel, Drimmelen and Tynaarlo, and leaving Horst aan de Maas out on 27 December. It counts 117 collectors on 17 active platforms. Kliko implements 18 provider SDKs.

The [coverage metrics](INVENTORY.md) use the October 2026 CBS snapshot of 342 municipalities and 18,202,147 residents.

| Status | Municipalities | Residents |
| --- | ---: | ---: |
| Full | 297 | 15,256,271 |
| Partial | 5 | 833,124 |
| Future registered | 6 | 184,317 |
| Announced without admission | 2 | 76,141 |
| Other unsupported | 32 | 1,852,294 |

Full coverage accounts for 83.82% of residents by municipality status. A household coverage estimate would require address-level data. Rotterdam counts as partial.

Best, Gennep, Houten, Borger-Odoorn and Wijk bij Duurstede start on 1 January. Oisterwijk starts on 4 January. These six starts already count toward 308. Middelburg changes calendars and counts once. De Bilt and Leusden still need admission.

The owner decided on 24 December 2026 to keep two served municipalities and leave one out:

- **Oudewater** stays served. About a third of sampled homes have no 2027 GFT, residual or PMD day in Ximmio's calendar yet, and those homes are told that Kliko does not know whether the collection goes on ([#389](https://github.com/nkootstra/kliko/pull/389)). Recheck 30 homes after 4 January.
- **Diemen** stays served for one home without 2027 days, as Leidschendam-Voorburg did on 23 December. This is not a tolerance. The January rechecks of both are a recommendation, not part of the decision.
- **Oost Gelre** stays out until a new attempt in January. Each recheck on 22 and 24 December had one failed lookup.

Capelle aan den IJssel is served through Irado on the evidence of 24 December: 5 of 90 random homes had 2027 days, and all 79 random homes Irado knew matched Irado's own Capelle page ([Irado](../packages/irado/VERIFICATION.md)). The owner decided on 24 December that an empty Irado calendar there may be told as "no kerbside pickups", as in Schiedam and Vlaardingen.

Drimmelen is served through Straatbeeld after two passing runs on 24 December. Tynaarlo is served through MijnAfvalwijzer after two passing runs on 25 December (seeds 2512251 and 2512252, 60 homes each). Its pages that name no town and have no day answer "cannot read" under the owner's decisions of 24 December (3 and 5 of 60), and every answer says its paper is collected by local clubs, whose days MijnAfvalwijzer does not carry ([MijnAfvalwijzer](../packages/mijnafvalwijzer/VERIFICATION.md)).

Wijdemeren joins Hilversum on 1 January ([Stb. 2026, 208](https://zoek.officielebekendmakingen.nl/stb-2026-208.html)). The Netherlands then has 341 municipalities.

## The road to 300, in order

These are checks to run. Only a passing admission changes coverage.

| When | Check | Evidence needed |
| --- | --- | --- |
| 21 December | Het Hogeland and eight MijnAfvalwijzer candidates | [Veendam and Lansingerland](../packages/mijnafvalwijzer/VERIFICATION.md) passed both checks. Six candidates still lack 2027 dates. [Het Hogeland](../packages/omrin/VERIFICATION.md) matched all 30 PDFs compared. |
| 22 December | Texel and Veere | GSD recognised none of four Texel homes. Two Veere calendars still stopped early. |
| 22 and 24 December | Maashorst and Oost Gelre | [Maashorst](../packages/deafvalapp/VERIFICATION.md) passed. [Oost Gelre](../packages/rova/VERIFICATION.md) had one failed lookup each time: GRIP, then ROVA's address service. |
| When the nightly watch is due | Nissewaard | The 30-home admission run of 23 December failed on publication alone: 5 of 30 homes and 2 of 30 units published only through 9 January 2027, every home the same as Reinis's page. Run it again once the watch is due, or on 11 January 2027. |
| 27 December | Horst aan de Maas | Checked: 2 of 28 homes with a calendar had 2026 days only, so it is left out until MijnAfvalwijzer publishes 2027 for every home, then readmitted with a new run. Coverage is one lower. |
| From 27 December | Leiden | The first pairing survey on 27 December compared no home, because the test's portal reader did not know Leiden's name for its calendar. The survey is repeated from 27 December. The admission run (30 random homes and 3 x 10 against 21south's portal, stopping at the first 429) follows only if every waste code pairs with a portal name. The owner accepted the organisation id from a GitHub source on 24 December. Leiden is served only once a passing run is recorded in [its VERIFICATION.md](../packages/burgerportaal/VERIFICATION.md). |
| 29 December | Roermond | Check the announced 2027 calendar on MijnAfvalwijzer. A search result says the municipality announced it for 28 December at the latest. If it is not there, try once more on 31 December. |
| 29 or 30 December | Barneveld, Doetinchem and Leiderdorp | Repeat the survey. These are the last days MijnAfvalwijzer still shows 2026, so a home with 2026 days and none in 2027 can still be seen. On 21 December 4 of 23, 2 of 19 and 1 of 22 sampled calendars stopped in 2026. Use the local GFT+E rule for Doetinchem. |
| 28 to 31 December | Leusden cross-check | Repeat the comparison with MijnAfvalwijzer while it still shows 2026. On 24 December 2 of 30 compared homes had no 2027 day at ROVA, so [#84](https://github.com/nkootstra/kliko/pull/84) stays a draft. |
| 1 January | De Bilt and Leusden | Reprove both ROVA starts. For Leusden, check 30 homes as well. |
| 1 January | Best, Gennep, Houten, Borger-Odoorn, Wijk bij Duurstede and Middelburg | Verify the five starts and the Middelburg calendar switch. |
| 1 January | Edam-Volendam, Harderwijk and Terschelling | Check the Edam-Volendam iCalendar publication and both Omrin calendars. |
| 1 January or later | Wijdemeren | Confirm with the switch check ([#390](https://github.com/nkootstra/kliko/pull/390)) that PDOK and GAD both use Hilversum code 0402 for former Wijdemeren homes. |
| 2 January | Texel, Landsmeer and Sint-Michielsgestel | Repeat the Texel publication check if needed. Read Landsmeer's and Remondis's own pages by hand for a change of collector or platform: xirixiz PR #804 says the pickups stop on 30 December 2026, and the nightly check cannot see a move away from GSD. For Sint-Michielsgestel, check Opzet's Afvalstoffendienst deployment first, then MijnAfvalwijzer. |
| 4 January | Oisterwijk | Verify the BAT start. |
| 5 January | Lopik, Oegstgeest and Boxtel | Repeat the survey. On 21 December none of 22, 22 and 28 sampled calendars reached 2027. From January a home without 2027 days shows no schedule rather than 2026 only. For Boxtel, confirm that the plastic label is the PMD round. |
| 5 January | Haaksbergen | Survey the waste types at Ximmio. The API had no dates on 15 December. If it still has none, look again after 1 June. |
| After 4 January | ACV's six, Oudewater, Oost Gelre and the January rechecks | Survey ACV's six against 2026 before any admission run. Recheck Oudewater, Leidschendam-Voorburg (same seed), Diemen, and paper in Schagen and Overbetuwe. Run a new Oost Gelre attempt. |
| From 1 February | Montferland | Check that paper collections continue past February for all sampled homes. On 17 and 18 December, 28 of 49 known homes (60 sampled) had 2027 paper only through February. |

The nightly check has date reminders for Roermond and Sint-Michielsgestel ([#336](https://github.com/nkootstra/kliko/pull/336)), for ACV's six ([#369](https://github.com/nkootstra/kliko/pull/369)) and for Oudewater ([#389](https://github.com/nkootstra/kliko/pull/389)). Retire each reminder after recording the survey evidence. Use the [live check guide](../.github/live-check.md) for admission after a publication watch.

Keep both Wijdemeren drafts on hold until PDOK and GAD pass the check. Deploy [#332](https://github.com/nkootstra/kliko/pull/332) first to reject fresh and stale postcode cache entries containing 1696. Verify production before deploying [#158](https://github.com/nkootstra/kliko/pull/158). Regenerate the inventory for #158 and verify that the total stays at 18,202,147 residents across 341 municipalities. Obtain a new review after changes.

## What it takes to reach 320

From the December baseline, both ROVA admissions and the Wijdemeren merger would give **309**. Reaching 320 would require 11 more admissions from 309, assuming no losses.

The following groups account for the 32 municipalities outside that scenario. The counts measure the size of each group. They do not predict admissions.

| Group | Count | What limits coverage |
| --- | ---: | --- |
| MijnAfvalwijzer | 9 | Six failed surveys, Roermond, Sint-Michielsgestel, and Horst aan de Maas, which failed its recheck on 27 December. |
| Omrin | 3 | Harderwijk and Terschelling need complete calendars. Schiermonnikoog showed no kerbside collections. |
| Other publication checks | 6 | Veere, Nissewaard, Texel, Edam-Volendam, Landsmeer and Montferland. |
| BurgerPortaal | 4 | Utrecht and Groningen have incomplete coverage. Leiden's organisation id comes from a GitHub source, which the owner accepted on 24 December. Its pairing survey is repeated from 27 December, and Leiden is served only once a passing admission run is recorded. [Nijkerk](../packages/burgerportaal/VERIFICATION.md) failed on 21 December. Nine homes differed in week 35 and one lacked a schedule. HTTP 429 stopped the repeat check. |
| ROVA | 1 | Oost Gelre had one failed lookup in each recheck, on 22 and 24 December, and stays out until January. |
| ACV | 6 | Some homes with bins have no 2027 pickups in [ACV's calendar](../packages/ximmio/VERIFICATION.md) yet. |
| Static calendars | 3 | Vlieland, Weert and Haaksbergen lack a verified per-address source. Weert's neighbourhood table conflicts with its paper routes. Haaksbergen's 2027 PDFs show drawn zones without a street list. |

Even if the first three groups all passed, they would add 18 and take the total to 327. Each exclusion lowers that. Arnhem needs a separate ROVA admission by 1 July to retain coverage after PreZero leaves.

## Provider comparison

[HOME-ASSISTANT.md](HOME-ASSISTANT.md) compares Kliko with six Home Assistant and Domoticz integrations at pinned commits, for every municipality Kliko does not fully serve. `bun run inventory` regenerates it too. None of the integrations gets past a blocker Kliko has. Use them as references only.

## Clusters asked about, checked

- **Area Reiniging: 5, served since 23 December.** Coevorden, Emmen, Hoogeveen and De Wolden, and Borger-Odoorn from 1 January 2027 ([CVDR763443](https://lokaleregelgeving.overheid.nl/CVDR763443/1)). Its [disclaimer](https://www.area-afval.nl/disclaimer) forbids reuse without written permission; proceeding is the owner's decision of 20 December 2026, and it comes out if Area objects (`packages/ximmio/VERIFICATION.md`).
- **ACV: 8, two served since 23 December.** Renkum, and Wijk bij Duurstede from 1 January 2027. Ede, Renswoude, Scherpenzeel, Veenendaal, Wageningen and (from 1 January) Utrechtse Heuvelrug wait until ACV's 2027 calendar is complete. Repeat the admission in January, and count homes with bins in 2026 and none in 2027: the live test alone does not see them (`packages/ximmio/VERIFICATION.md`).
- **Kliko Groep: 2.** Maassluis and Oude IJsselstreek (verified on both municipal pages); Ouder-Amstel's portal is also Kliko Groep's, behind a login, but Ouder-Amstel is served through Cyclus. Its terms prohibit automated reuse; proceeding is the owner's decision of 20 December 2026, and both are served as `unlisted` since that day (`packages/klikogroep/VERIFICATION.md`).
- **Montferland: 1.** Montferland's afvalwijzer (`montferland.afvalwijzer.net`) is public, no login (verified 17 December 2026); Kliko reads it, but most homes' 2027 paper stops in February. Zevenaar shares the collector, Reinigingsdienst De Liemers, but its calendar is on MijnAfvalwijzer, where Kliko serves it since 18 December (admitted at 30 homes, twice).
- **Other Scoop deployments: none found.** Scoop's own case list names only Reinis ([scoop.systems](https://scoop.systems/nl/cases)); Reinis already serves Voorne aan Zee, and Nissewaard waits on 2027.
- **More GSD installations: 1 confirmed, leads for more.** Zoetermeer's GSD portal (Afvalinzicht) is live, but the municipality's page points to MijnAfvalwijzer, where Kliko now serves it (#151). GSD's site certificate names 15 municipal subdomains. Each municipality's own page was read on 17 December 2026 (see the inventory data): only Bergen (L) (served on GSD), Landsmeer (on GSD, 2027 not yet published, watched, with a manual recheck on 2 January because the watch cannot see a move away from GSD) and Gennep (Remondis's 2026 calendar; Dar from 1 January) link a GSD portal as their calendar, and Cranendonck links one for requests only. The others link another calendar Kliko already reads. Texel’s calendar still needs verification; for "blink", Helmond's and Deurne's pages link DeAfvalApp and Blink's Ximmio calendar; Kampen's site refused the read (403); "md" is not resolved (neither Midden-Drenthe nor Midden-Delfland links GSD). No GSD admission candidate came out of it.
- **Municipal iCalendar: 1 more.** Edam-Volendam, whose 2027 file appears on 1 January. No other municipality in the inventory publishes its own per-address file; Nijkerk publishes one PDF for the whole municipality.

## Keeping this up to date

Edit `docs/inventory/municipalities.json` (research columns, with `checked` and `source`), then run `bun run inventory`. Kliko's own columns follow the registries by themselves; the test fails until the page is regenerated.
