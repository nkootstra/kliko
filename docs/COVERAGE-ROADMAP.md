# Road to 300

## Baseline on 22 December 2026

The [coverage report](../README.md#coverage) counts **299 municipalities** after adding Maashorst. It counts 113 collectors on 16 active platforms. Kliko implements 18 provider SDKs.

The [coverage metrics](INVENTORY.md) use the October 2026 CBS snapshot of 342 municipalities and 18,202,147 residents.

| Status | Municipalities | Residents |
| --- | ---: | ---: |
| Full | 290 | 14,909,247 |
| Partial | 5 | 833,124 |
| Future registered | 4 | 134,410 |
| Announced without admission | 2 | 76,141 |
| Other unsupported | 41 | 2,249,225 |

Full coverage accounts for 81.91% of residents by municipality status. A household coverage estimate would require address-level data. Rotterdam counts as partial.

Best, Gennep and Houten start on 1 January. Oisterwijk starts on 4 January. These four starts already count toward 299. Middelburg changes calendars and counts once. De Bilt and Leusden still need admission. Wijdemeren joins Hilversum on 1 January ([Stb. 2026, 208](https://zoek.officielebekendmakingen.nl/stb-2026-208.html)). The Netherlands then has 341 municipalities.

## The road to 300, in order

These are checks to run. Only a passing admission changes coverage.

| When | Check | Evidence needed |
| --- | --- | --- |
| 21 December | Het Hogeland and eight MijnAfvalwijzer candidates | [Veendam and Lansingerland](../packages/mijnafvalwijzer/VERIFICATION.md) passed both checks. Six candidates still lack 2027 dates. [Het Hogeland](../packages/omrin/VERIFICATION.md) matched all 30 PDFs compared. |
| 22 December | Texel and Veere | GSD recognised none of four Texel homes. Two Veere calendars still stopped early. |
| 22 December | Maashorst and Oost Gelre | [Maashorst](../packages/deafvalapp/VERIFICATION.md) passed. GRIP rejected one Oost Gelre home. |
| When the nightly watch is due | Nissewaard | Two of four sampled homes still lacked regular pickups after January at 09.00 on 23 December, and 6 of 48 the night before. Run the full 30-home admission once the watch is due. |
| 27 December | Horst aan de Maas | Check 30 homes on a fresh seed. Exclude it if it still fails. This could reduce coverage by one. |
| 29 December | Roermond | Check the announced 2027 calendar on MijnAfvalwijzer. |
| 1 January | De Bilt and Leusden | Reprove both ROVA starts. For Leusden ([#84](https://github.com/nkootstra/kliko/pull/84)), check 30 homes and compare with MijnAfvalwijzer separately. |
| 1 January | Best, Gennep, Houten and Middelburg | Verify the three starts and the Middelburg calendar switch. |
| 1 January | Edam-Volendam, Harderwijk and Terschelling | Check the Edam-Volendam iCalendar publication and both Omrin calendars. |
| 1 January or later | Wijdemeren | Confirm that PDOK and GAD both use Hilversum code 0402 for former Wijdemeren homes. |
| 2 January | Texel and Sint-Michielsgestel | Repeat the Texel publication check if needed. For Sint-Michielsgestel, check Opzet's Afvalstoffendienst deployment first, then MijnAfvalwijzer. |
| 4 January | Oisterwijk | Verify the BAT start. |
| From 1 February | Montferland | Check that paper collections continue past February for all sampled homes. |

The nightly check has date reminders for Roermond and Sint-Michielsgestel ([#336](https://github.com/nkootstra/kliko/pull/336)). Retire each reminder after recording the survey evidence. Use the [live check guide](../.github/live-check.md) for admission after a publication watch.

Keep both Wijdemeren drafts on hold until PDOK and GAD pass the check. Deploy [#332](https://github.com/nkootstra/kliko/pull/332) first to reject fresh and stale postcode cache entries containing 1696. Verify production before deploying [#158](https://github.com/nkootstra/kliko/pull/158). Regenerate the inventory for #158 and verify that the total stays at 18,202,147 residents across 341 municipalities. Obtain a new review after changes.

## What it takes to reach 320

From the December baseline, both ROVA admissions and the Wijdemeren merger would give **300**. Reaching 320 would require 20 more admissions from 300, assuming no losses.

The following groups account for the 41 municipalities outside that scenario. The counts measure the size of each group. They do not predict admissions.

| Group | Count | What limits coverage |
| --- | ---: | --- |
| MijnAfvalwijzer | 9 | Six failed surveys, Roermond, Sint-Michielsgestel and Tynaarlo. Keep Tynaarlo out while pages without a town also lack a calendar. |
| Omrin | 3 | Harderwijk and Terschelling need complete calendars. Schiermonnikoog showed no kerbside collections. |
| Other publication checks | 7 | Veere, Nissewaard, Texel, Edam-Volendam, Landsmeer, Drimmelen and Montferland. |
| BurgerPortaal | 4 | Utrecht and Groningen have incomplete coverage. Leiden needs a verified organisation id. [Nijkerk](../packages/burgerportaal/VERIFICATION.md) failed on 21 December. Nine homes differed in week 35 and one lacked a schedule. HTTP 429 stopped the repeat check. |
| ROVA and Irado | 2 | ROVA's address service resumed in Oost Gelre, but GRIP rejected one home. Irado showed no pickups for sampled homes in Capelle aan den IJssel. |
| ACV and Area Reiniging | 13 | Ximmio returns code 164. Neither tenant has a working route for Kliko. |
| Static calendars | 3 | Vlieland, Weert and Haaksbergen lack a verified per-address source. |

Even if the first three groups all passed, they would add 19 and take the total to 319. At least one municipality from another group would still be needed. Each exclusion increases that requirement. Arnhem needs a separate ROVA admission by 1 July to retain coverage after PreZero leaves.

## Provider comparison

The 21 December check found no additional shared platform. The comparison used [xirixiz](https://github.com/xirixiz/homeassistant-afvalwijzer/tree/664b693), [mampfes](https://github.com/mampfes/hacs_waste_collection_schedule/tree/84a9b93) and [GarbageCalendar](https://github.com/jvanderzande/GarbageCalendar/tree/463fa9b). Only xirixiz changed since the 20 December survey. Its [changes](https://github.com/xirixiz/homeassistant-afvalwijzer/compare/7b5ddbc...664b693) affect CI and test dependencies. Use these integrations as references only.

## Clusters asked about, checked

- **Area Reiniging: 5.** Coevorden, Emmen and Hoogeveen; De Wolden's calendar; Borger-Odoorn from 1 January 2027 ([CVDR763443](https://lokaleregelgeving.overheid.nl/CVDR763443/1), verified). Its web calendar reads Ximmio, whose answer to Area's code is 164; the Home Assistant integrations' requests are refused too (`status: false`, by size the same answer as 164; 20 December); its [disclaimer](https://www.area-afval.nl/disclaimer) forbids reuse without written permission (re-read 20 December), and proceeding is the owner's decision of 20 December 2026 (PERMISSION_REQUIRED; the collector comes out if Area objects).
- **ACV: 8.** Ede, Renkum, Scherpenzeel, Wageningen, Veenendaal, Renswoude, and from 1 January Utrechtse Heuvelrug and Wijk bij Duurstede ([ACV](https://www.acv-groep.nl/), [ACV 2027](https://www.acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op), verified). 2027 is published there.
- **Kliko Groep: 2.** Maassluis and Oude IJsselstreek (verified on both municipal pages); Ouder-Amstel's portal is also Kliko Groep's, behind a login, but Ouder-Amstel is served through Cyclus. Its terms prohibit automated reuse; proceeding is the owner's decision of 20 December 2026, and both are served as `unlisted` since that day (`packages/klikogroep/VERIFICATION.md`).
- **Montferland: 1.** Montferland's afvalwijzer (`montferland.afvalwijzer.net`) is public, no login (verified 17 December 2026); Kliko reads it, but most homes' 2027 paper stops in February. Zevenaar shares the collector, Reinigingsdienst De Liemers, but its calendar is on MijnAfvalwijzer, where Kliko serves it since 18 December (admitted at 30 homes, twice).
- **Other Scoop deployments: none found.** Scoop's own case list names only Reinis ([scoop.systems](https://scoop.systems/nl/cases)); Reinis already serves Voorne aan Zee, and Nissewaard waits on 2027.
- **More GSD installations: 1 confirmed, leads for more.** Zoetermeer's GSD portal (Afvalinzicht) is live, but the municipality's page points to MijnAfvalwijzer, where Kliko now serves it (#151). GSD's site certificate names 15 municipal subdomains. Each municipality's own page was read on 17 December 2026 (see the inventory data): only Bergen (L) (served on GSD), Landsmeer (on GSD, 2027 not yet published, watched) and Gennep (Remondis's 2026 calendar; Dar from 1 January) link a GSD portal as their calendar, and Cranendonck links one for requests only. The others link another calendar Kliko already reads. Texel’s calendar still needs verification; for "blink", Helmond's and Deurne's pages link DeAfvalApp and Blink's Ximmio calendar; Kampen's site refused the read (403); "md" is not resolved (neither Midden-Drenthe nor Midden-Delfland links GSD). No GSD admission candidate came out of it.
- **Municipal iCalendar: 1 more.** Edam-Volendam, whose 2027 file appears on 1 January. No other municipality in the inventory publishes its own per-address file; Nijkerk publishes one PDF for the whole municipality.

## Keeping this up to date

Edit `docs/inventory/municipalities.json` (research columns, with `checked` and `source`), then run `bun run inventory`. Kliko's own columns follow the registries by themselves; the test fails until the page is regenerated.
