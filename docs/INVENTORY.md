# Coverage inventory

Every Dutch municipality, once: whether Kliko answers for it, and if not, who collects there, on which calendar platform, what blocks it and what comes next. The ranked plan is in [COVERAGE-ROADMAP.md](COVERAGE-ROADMAP.md).

The section below is generated (`bun run inventory`). Kliko's columns come from the provider registries, so they change only with a registry; the research columns come from [`inventory/municipalities.json`](inventory/municipalities.json), which nothing at runtime reads. Edit that file, not this page. `apps/mcp/test/inventory.test.ts` fails when the page and its sources differ.

Research rules: official pages only (municipalities, collectors, municipal regulations, CBS), never an address sent anywhere, no calendar API called for this page. "verified" means read on the official page given as the source; "hypothesis" means inferred and still to confirm. Counts in "Next year's calendar" come from Kliko's own live surveys (counts only).

<!-- inventory:start (generated from the provider registries and docs/inventory/municipalities.json; run `bun run inventory`) -->

342 municipalities (CBS, Gebieden in Nederland 2026 (table 86247NED); on 1 January 2027 there are 341 (86438NED): Wijdemeren (1696) joins Hilversum (Stb. 2026, 208)), 18,202,147 inhabitants (CBS StatLine 37230ned, end of October 2026).

| Kliko status | Municipalities | Inhabitants |
| --- | ---: | ---: |
| admitted | 286 | 14,706,028 |
| partial | 3 | 755,964 |
| future-dated | 6 | 210,551 |
| sdk-not-admitted | 45 | 2,476,938 |
| unsupported-platform | 2 | 52,666 |
| unknown | 0 | 0 |

### Not served, by cluster

| Cluster | Municipalities | Inhabitants | Which |
| --- | ---: | ---: | --- |
| MijnAfvalwijzer | 11 | 450,663 | Veendam (sdk-not-admitted), Barneveld (sdk-not-admitted), Doetinchem (sdk-not-admitted), Lopik (sdk-not-admitted), Leiderdorp (sdk-not-admitted), Oegstgeest (sdk-not-admitted), Boxtel (sdk-not-admitted), Sint-Michielsgestel (sdk-not-admitted), Roermond (sdk-not-admitted), Lansingerland (sdk-not-admitted), Tynaarlo (sdk-not-admitted) |
| ACV (Ximmio tenant, answers 164) | 8 | 363,965 | Ede (sdk-not-admitted), Renkum (sdk-not-admitted), Scherpenzeel (sdk-not-admitted), Wageningen (sdk-not-admitted), Renswoude (sdk-not-admitted), Veenendaal (sdk-not-admitted), Wijk bij Duurstede (sdk-not-admitted), Utrechtse Heuvelrug (sdk-not-admitted) |
| Area Reiniging (Ximmio tenant, answers 164) | 5 | 253,112 | Coevorden (sdk-not-admitted), Emmen (sdk-not-admitted), Hoogeveen (sdk-not-admitted), Borger-Odoorn (sdk-not-admitted), De Wolden (sdk-not-admitted) |
| dated start in a registry | 5 | 178,191 | De Bilt (future-dated), Houten (future-dated), Best (future-dated), Oisterwijk (future-dated), Gennep (future-dated) |
| BurgerPortaal | 4 | 802,765 | Groningen (gemeente) (sdk-not-admitted), Nijkerk (sdk-not-admitted), Utrecht (gemeente) (sdk-not-admitted), Leiden (sdk-not-admitted) |
| Omrin | 4 | 104,970 | Schiermonnikoog (sdk-not-admitted), Terschelling (sdk-not-admitted), Harderwijk (sdk-not-admitted), Het Hogeland (sdk-not-admitted) |
| Static calendar (PDF, image, table) | 3 | 76,987 | Vlieland (unsupported-platform), Haaksbergen (sdk-not-admitted), Weert (unsupported-platform) |
| Kliko Groep Container Manager | 2 | 77,160 | Maassluis (sdk-not-admitted), Oude IJsselstreek (sdk-not-admitted) |
| Reinis | 1 | 89,187 | Nissewaard (sdk-not-admitted) |
| Irado | 1 | 69,873 | Capelle aan den IJssel (sdk-not-admitted) |
| DeAfvalApp | 1 | 60,227 | Maashorst (sdk-not-admitted) |
| iCalendar | 1 | 37,179 | Edam-Volendam (sdk-not-admitted) |
| afvalwijzer.net (Reinigingsdienst De Liemers) | 1 | 37,095 | Montferland (sdk-not-admitted) |
| ROVA (announced move) | 1 | 32,360 | Leusden (future-dated) |
| ROVA (left out: its address API refuses the addresses) | 1 | 29,925 | Oost Gelre (sdk-not-admitted) |
| Straatbeeld | 1 | 28,646 | Drimmelen (sdk-not-admitted) |
| Opzet, next year partly published | 1 | 22,129 | Veere (sdk-not-admitted) |
| Texel (own collection, platform unknown) | 1 | 14,033 | Texel (sdk-not-admitted) |
| Afvalinfolijn | 1 | 11,688 | Landsmeer (sdk-not-admitted) |

### Every municipality

Kliko status and Kliko collectors come from the registries; the other columns from the data file.

| CBS | Municipality | Inhabitants | Kliko status | Kliko collectors | Registry note | Collector | Platform | Calendar | Next transition | Next year's calendar | Blocker | Next action | Checked | Source |
| --- | --- | ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0014 | Groningen (gemeente) | 244,418 | sdk-not-admitted | Gemeente Groningen (BurgerPortaal), left out | 6 of 60 sampled homes list days in 2026 and none in 2027, and 20 of 60 have only chemical-waste or Christmas-tree days | Gemeente Groningen | BurgerPortaal | https://gemeente.groningen.nl/ |  | partly (left out) | next year missing for 6 of 60 homes | recheck | 2026-12-14 (verified) | https://gemeente.groningen.nl/ |
| 0034 | Almere | 234,369 | admitted | Gemeente Almere (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0037 | Stadskanaal | 32,165 | admitted | Gemeente Stadskanaal (MijnAfvalwijzer) |  | unknown | MijnAfvalwijzer | https://www.stadskanaal.nl/inwoners/afval/kalender |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.stadskanaal.nl/inwoners/afval/kalender |
| 0047 | Veendam | 27,893 | sdk-not-admitted |  |  | unknown | MijnAfvalwijzer | https://www.veendam.nl/Onderwerpen/Afval |  | not yet (0 of 3 homes on 14 Dec) | not in the MijnAfvalwijzer registry; next year not seen yet | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-17 (verified) | https://www.veendam.nl/Onderwerpen/Afval |
| 0050 | Zeewolde | 24,757 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0059 | Achtkarspelen | 28,324 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0060 | Ameland | 3,836 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0072 | Harlingen | 16,273 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | packages/omrin/src/Registry.ts |
| 0074 | Heerenveen | 51,944 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0080 | Leeuwarden | 130,934 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | packages/omrin/src/Registry.ts |
| 0085 | Ooststellingwerf | 25,888 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0086 | Opsterland | 30,057 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0088 | Schiermonnikoog | 990 | sdk-not-admitted | Omrin (Omrin), left out | Omrin's calendar lists no kerbside collection for sampled homes on Schiermonnikoog (30 of 30 on 19 December 2026, and Omrin's printable calendar agrees), so Kliko cannot answer for it. See https://www.omrin.nl/zelf-regelen/afvalkalender. | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | no kerbside collection listed for 30 of 30 sampled homes (checked 19 Dec) | Omrin's calendar lists no kerbside collection for sampled homes (30 of 30, PDF agrees) | find where Schiermonnikoog's kerbside collection is published, if anywhere | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0090 | Smallingerland | 57,241 | admitted | Gemeente Smallingerland (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0093 | Terschelling | 4,888 | sdk-not-admitted | Omrin (Omrin), left out | Omrin has not dated 2027 for every Terschelling home yet (7 of 30 sampled homes on 19 December 2026); Kliko leaves it out until it has, and rechecks in January 2027. See https://www.omrin.nl/zelf-regelen/afvalkalender. | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 not dated for 7 of 30 sampled homes (checked 19 Dec) | 2027 not dated for 7 of 30 homes; recheck in January | a fresh Omrin admission run in January 2027 | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0096 | Vlieland | 1,207 | unsupported-platform |  |  | Gemeente Vlieland | Image calendar (one for the island) | https://www.vlieland.nl/afvalkalender |  | published (2027 image) | image only, not machine-readable | transcribe by hand with the owner, or ask for a file | 2026-12-17 (verified) | https://www.vlieland.nl/afvalkalender |
| 0098 | Weststellingwerf | 26,639 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0106 | Assen | 70,815 | admitted | Gemeente Assen (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0109 | Coevorden | 35,829 | sdk-not-admitted |  |  | Area Reiniging | Ximmio (Area tenant) | https://www.area-afval.nl/afvalkalender |  | not visible | Ximmio answers Area's code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164) (20 Dec); terms PERMISSION_REQUIRED, proceeding is the owner's decision of 20 Dec 2026 (out if Area objects) | add to the Ximmio registry and admit once Area's code answers (recheck by hand, one 0000ZZ lookup per host); no other route seen (17 Dec): coevorden.nl answered 403 (not read); Area's own site offers only its calendar form and app | 2026-12-17 (verified) | https://lokaleregelgeving.overheid.nl/CVDR716961/3 |
| 0114 | Emmen | 109,787 | sdk-not-admitted |  |  | Area Reiniging | Ximmio (Area tenant) | https://www.area-afval.nl/afvalkalender |  | not visible | Ximmio answers Area's code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164) (20 Dec); terms PERMISSION_REQUIRED, proceeding is the owner's decision of 20 Dec 2026 (out if Area objects) | add to the Ximmio registry and admit once Area's code answers (recheck by hand, one 0000ZZ lookup per host); no other route seen (17 Dec): gemeente.emmen.nl answered 403 (not read); Area's own site offers only its calendar form and app | 2026-12-17 (verified) | https://www.area-afval.nl/disclaimer |
| 0118 | Hoogeveen | 56,562 | sdk-not-admitted |  |  | Area Reiniging | Ximmio (Area tenant) | https://www.area-afval.nl/afvalkalender |  | not visible | Ximmio answers Area's code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164) (20 Dec); terms PERMISSION_REQUIRED, proceeding is the owner's decision of 20 Dec 2026 (out if Area objects) | add to the Ximmio registry and admit once Area's code answers (recheck by hand, one 0000ZZ lookup per host); no other route (17 Dec): hoogeveen.nl links only Area's calendar form (area-afval.nl) and the Area Afval app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://www.hoogeveen.nl/afval/afvalkalender-bekijken/ |
| 0119 | Meppel | 36,896 | admitted | Gemeente Meppel (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0141 | Almelo | 75,521 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0147 | Borne | 25,273 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0148 | Dalfsen | 30,356 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0150 | Deventer | 105,896 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0153 | Enschede | 163,006 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0158 | Haaksbergen | 24,321 | sdk-not-admitted | Twente Milieu (Ximmio), left out | Twente Milieu's API has no dates for Haaksbergen: addresses there have an empty calendar or are not found (checked 2026-12-15). Twente Milieu shows the Haaksbergen calendar only in Mijn Twente Milieu, after registering or logging in. See https://www.twentemilieu.nl/haaksbergen/afval. | Twente Milieu | PDF per waste type (colour zones); personal calendar behind a login | https://www.twentemilieu.nl/haaksbergen/afval |  | not yet (PDFs say 2026) | no per-address data in public; the Ximmio API has no dates | ask Twente Milieu to publish Haaksbergen in its API | 2026-12-14 (verified) | https://www.twentemilieu.nl/haaksbergen/afval |
| 0160 | Hardenberg | 64,056 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0163 | Hellendoorn | 36,319 | admitted | Gemeente Hellendoorn (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0164 | Hengelo (O.) | 84,286 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0166 | Kampen | 57,178 | admitted | Gemeente Kampen (MijnAfvalwijzer); ROVA (ROVA), left out |  |  | not read: kampen.nl answered 403; Kliko serves it through MijnAfvalwijzer |  |  |  |  |  | 2026-12-17 (hypothesis) |  |
| 0168 | Losser | 23,496 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0171 | Noordoostpolder | 52,728 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0173 | Oldenzaal | 31,917 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0175 | Ommen | 19,625 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0177 | Raalte | 39,351 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0180 | Staphorst | 18,410 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0183 | Tubbergen | 21,634 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0184 | Urk | 22,610 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0189 | Wierden | 25,686 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0193 | Zwolle | 134,894 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0197 | Aalten | 27,693 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0200 | Apeldoorn | 170,058 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0202 | Arnhem | 171,245 | admitted | PreZero (Opzet), until 2027-06-30, then ROVA; ROVA (ROVA), announced from 2027-07-01 |  |  |  |  |  |  |  |  |  |  |
| 0203 | Barneveld | 64,431 | sdk-not-admitted | Gemeente Barneveld (MijnAfvalwijzer), left out | Barneveld has not published next year's calendar on MijnAfvalwijzer for every address yet (checked 2026-12-12). See https://www.mijnafvalwijzer.nl. | unknown | MijnAfvalwijzer | https://www.mijnafvalwijzer.nl |  | partly (left out: too many homes without next year); 2027 not announced on the municipality's pages (17 Dec) | next year missing for more than 1 in 30 homes | resurvey after the next publication (wave 6 stream 5) | 2026-12-17 (verified) | https://www.mijnafvalwijzer.nl |
| 0209 | Beuningen | 26,815 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0213 | Brummen | 21,433 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0214 | Buren | 28,149 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0216 | Culemborg | 30,635 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0221 | Doesburg | 11,245 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0222 | Doetinchem | 60,708 | sdk-not-admitted |  |  | Buha BV (H, regulation of 2025) | MijnAfvalwijzer | https://www.doetinchem.nl/afval-en-milieu |  | not yet (0 of 4 homes on 14 Dec) | not in the MijnAfvalwijzer registry; next year not seen yet | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-17 (verified) | https://www.doetinchem.nl/afval-en-milieu |
| 0225 | Druten | 20,110 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0226 | Duiven | 24,832 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0228 | Ede | 126,409 | sdk-not-admitted |  |  | ACV | Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender |  | published (ACV: 2027 in the app and on the site) | Ximmio answers ACV's company code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164); ACV's page uses Ximmio's signed module (20 Dec; packages/ximmio/VERIFICATION.md) | ask ACV or Ximmio for a key (Kliko does not reproduce the module's signature); no other route (17 Dec): ede.nl links only ACV's calendar (acv-afvalkalender.nl and acv-groep.nl, both Ximmio's calendar module) and the ACV app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://www.acv-groep.nl/ https://www.ede.nl/aanvragen-en-regelen/afval |
| 0230 | Elburg | 24,118 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0232 | Epe | 33,914 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0233 | Ermelo | 28,412 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0243 | Harderwijk | 51,059 | sdk-not-admitted | Omrin (Omrin), left out | Omrin collects here, but Kliko's live check has not proven its calendar yet | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 not dated for 3 of 30 sampled homes (18 Dec) | 2027 not published for every home | recheck with the Omrin live test in January 2027 | 2026-12-18 (verified) | packages/omrin/src/Registry.ts |
| 0244 | Hattem | 12,808 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0246 | Heerde | 19,452 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0252 | Heumen | 16,975 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0262 | Lochem | 34,284 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0263 | Maasdriel | 26,161 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0267 | Nijkerk | 46,789 | sdk-not-admitted | Gemeente Nijkerk (BurgerPortaal), left out | BurgerPortaal's Nijkerk 2027 data disagreed between runs on 17 and 18 December 2026 (GFT in week 35; 3 of 30 random homes with no days in one run, none in two others); not admitted until it is consistent; rechecked from 21 December 2026 | Remondis (Afvalstoffenbesluit 2014, art. 2.1) | BurgerPortaal: the app "Afval in Nijkerk" that Nijkerk's page links is 21south's BurgerPortaal app (Android package nl.qubz21.burgerportaal.nijkerk.prod); the page links no web portal; organisation id from two public Home Assistant integrations (the owner's approval, 17 Dec) | https://www.nijkerk.eu/afvalkalender |  | 2027 published (checked 17 Dec): one printed calendar for the whole municipality; the data API lists 2027 days for 48 of the 51 sampled homes it answered | BurgerPortaal's Nijkerk 2027 data disagreed between runs on 17 and 18 Dec (GFT in week 35; 3 of 30 random homes with no days in one run, none in two others); not admitted until it is consistent | recheck 30 random homes on 21 Dec 2026 (quiet hour, 5-second pace, fixed and recorded seed), counts per weekday; then the full admission run | 2026-12-18 (verified) | https://www.nijkerk.eu/afvalkalender https://lokaleregelgeving.overheid.nl/CVDR336045 |
| 0268 | Nijmegen | 190,609 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0269 | Oldebroek | 24,698 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0273 | Putten | 25,257 | admitted | Gemeente Putten (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0274 | Renkum | 31,431 | sdk-not-admitted |  |  | ACV | Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender |  | published (ACV: 2027 in the app and on the site) | Ximmio answers ACV's company code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164); ACV's page uses Ximmio's signed module (20 Dec; packages/ximmio/VERIFICATION.md) | ask ACV or Ximmio for a key (Kliko does not reproduce the module's signature); no other route (17 Dec): renkum.nl links only ACV's calendar (acv-afvalkalender.nl and acv-groep.nl, both Ximmio's calendar module) and the ACV app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://www.acv-groep.nl/ https://www.renkum.nl/Inwoners/Afval/Afvalkalender |
| 0275 | Rheden | 43,955 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0277 | Rozendaal | 1,825 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0279 | Scherpenzeel | 10,765 | sdk-not-admitted |  |  | ACV | Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender |  | published (ACV: 2027 in the app and on the site) | Ximmio answers ACV's company code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164); ACV's page uses Ximmio's signed module (20 Dec; packages/ximmio/VERIFICATION.md) | ask ACV or Ximmio for a key (Kliko does not reproduce the module's signature); no other route (17 Dec): scherpenzeel.nl links only ACV's calendar (acv-afvalkalender.nl and acv-groep.nl, both Ximmio's calendar module) and the ACV app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://www.acv-groep.nl/ https://www.scherpenzeel.nl/nieuwe-afvalkalender-beschikbaar |
| 0281 | Tiel | 42,458 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0285 | Voorst | 25,549 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0289 | Wageningen | 43,141 | sdk-not-admitted |  |  | ACV | Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender |  | published (ACV: 2027 in the app and on the site) | Ximmio answers ACV's company code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164); ACV's page uses Ximmio's signed module (20 Dec; packages/ximmio/VERIFICATION.md) | ask ACV or Ximmio for a key (Kliko does not reproduce the module's signature); no other route (17 Dec): wageningen.nl links only ACV's calendar (acv-afvalkalender.nl and acv-groep.nl, both Ximmio's calendar module) and the ACV app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://www.acv-groep.nl/ https://www.wageningen.nl/direct-regelen/bouwen-wonen-groen/wonen/afval/ |
| 0293 | Westervoort | 15,269 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0294 | Winterswijk | 29,343 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0296 | Wijchen | 42,340 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0297 | Zaltbommel | 30,934 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0299 | Zevenaar | 46,029 | admitted | Reinigingsdienst De Liemers (MijnAfvalwijzer) |  | Reinigingsdienst De Liemers (Uitvoeringsbesluit 2021, article 2) | MijnAfvalwijzer (the site answers Zevenaar's addresses; montferland.afvalwijzer.net knows them with no day; zevenaar.nl answers 403) | https://www.mijnafvalwijzer.nl |  | 2027 published for every sampled home (checked 18 Dec) | none | none: served (nightly live check) | 2026-12-18 (verified) | https://lokaleregelgeving.overheid.nl/CVDR661814 |
| 0301 | Zutphen | 49,377 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 0302 | Nunspeet | 29,819 | admitted | Omrin (Omrin) |  | Omrin (calendar V; collector H) | Omrin | https://www.nunspeet.nl/id/afvalkalender-bekijken |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0303 | Dronten | 46,072 | admitted | Gemeente Dronten (MijnAfvalwijzer) |  |  | MijnAfvalwijzer; no GSD portal linked | https://www.dronten.nl/direct-regelen/afval/afval-inzamelen/ophaaldagen-afval/ |  |  |  |  | 2026-12-17 (verified) | https://www.dronten.nl/direct-regelen/afval/afval-inzamelen/ophaaldagen-afval/ |
| 0307 | Amersfoort | 164,064 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0308 | Baarn | 25,524 | admitted | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0310 | De Bilt | 43,781 | future-dated | ROVA (ROVA), announced from 2027-01-01 | until then PreZero; not routed until verified |  |  |  |  |  |  |  |  |  |
| 0312 | Bunnik | 16,355 | admitted | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0313 | Bunschoten | 23,048 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0317 | Eemnes | 10,133 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ |  | 2027 published (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gad.nl/ |
| 0321 | Houten | 51,084 | future-dated | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal), from 2027-01-01 |  |  |  |  |  |  |  |  |  |  |
| 0327 | Leusden | 32,360 | future-dated | ROVA (ROVA), announced from 2027-01-01 | until then Remondis; not routed until verified | Remondis -> ROVA | MijnAfvalwijzer -> ROVA | https://www.leusden.nl/rova | 2027-01-01: ROVA collects | ROVA's 2027 calendar is out | ROVA answers for Leusden only from 1 January (PR #84) | recheck on or after 1 January (PR #84) | 2026-12-14 (verified) | https://www.leusden.nl/rova |
| 0331 | Lopik | 14,700 | sdk-not-admitted |  |  | own service (H) | MijnAfvalwijzer | https://www.lopik.nl/mijn-afvalwijzer/ |  | not yet (0 of 4 homes on 14 Dec) | not in the MijnAfvalwijzer registry; next year not seen yet | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-14 (verified) | https://www.lopik.nl/mijn-afvalwijzer/ |
| 0335 | Montfoort | 13,813 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0339 | Renswoude | 5,970 | sdk-not-admitted |  |  | ACV | Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender |  | published (ACV: 2027 in the app and on the site) | Ximmio answers ACV's company code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164); ACV's page uses Ximmio's signed module (20 Dec; packages/ximmio/VERIFICATION.md) | ask ACV or Ximmio for a key (Kliko does not reproduce the module's signature); no other route (17 Dec): renswoude.nl links only ACV's calendar (acv-afvalkalender.nl and acv-groep.nl, both Ximmio's calendar module) and the ACV app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://www.acv-groep.nl/ https://www.renswoude.nl/afvalinzameling |
| 0340 | Rhenen | 20,459 | admitted | Gemeente Rhenen (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0342 | Soest | 48,102 | admitted | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0344 | Utrecht (gemeente) | 380,449 | sdk-not-admitted | Gemeente Utrecht (BurgerPortaal), left out | 3 of 56 sampled homes list days this year only, above the 1 in 30 allowed, and empty calendars would be answered "unavailable"; the owner's decision is pending | Gemeente Utrecht | BurgerPortaal | https://www.utrecht.nl/wonen-en-leven/afval/ophaaldag |  | partly (left out) | 3 of 56 homes this year only; the owner's decision pending | owner decision | 2026-12-14 (verified) | https://www.utrecht.nl/wonen-en-leven/afval/ophaaldag |
| 0345 | Veenendaal | 71,306 | sdk-not-admitted |  |  | ACV | Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender |  | published (ACV: 2027 in the app and on the site) | Ximmio answers ACV's company code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164); ACV's page uses Ximmio's signed module (20 Dec; packages/ximmio/VERIFICATION.md) | ask ACV or Ximmio for a key (Kliko does not reproduce the module's signature); no other route seen (17 Dec): veenendaal.nl's waste page points to ACV; ACV's own site offers only its Ximmio calendar module and app | 2026-12-17 (verified) | https://www.acv-groep.nl/ https://www.veenendaal.nl/wonen-en-leefomgeving/afval-milieu-en-riool |
| 0351 | Woudenberg | 15,155 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 0352 | Wijk bij Duurstede | 23,697 | sdk-not-admitted | PreZero (Opzet), left out | PreZero collects in Wijk bij Duurstede until 31 December 2026 and has no 2027 calendar. From 1 January 2027 ACV collects; its calendar is in the ACV app and on https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender, but Kliko can't read it (checked 2026-12-15). | PreZero -> ACV | Opzet (PreZero) -> Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender | 2027-01-01: ACV collects | published from 15 Dec 2026 | PreZero has no 2027; Ximmio answers ACV's code with 164 | as ACV; no other route (17 Dec): wijkbijduurstede.nl still links MijnAfvalwijzer (2026, PreZero); ACV's page for Wijk bij Duurstede offers only its Ximmio calendar module and app | 2026-12-17 (verified) | https://www.acv-groep.nl/vanaf-1-januari-2027-halen-wij-jouw-afval-op https://www.wijkbijduurstede.nl/afval https://acv-groep.nl/vanaf-1-januari-2027-halen-wij-jouw-afval-op |
| 0353 | IJsselstein | 33,220 | admitted | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0355 | Zeist | 66,842 | admitted | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0356 | Nieuwegein | 69,445 | admitted | RMN (Reinigingsbedrijf Midden Nederland) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0358 | Aalsmeer | 33,735 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0361 | Alkmaar | 113,184 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0362 | Amstelveen | 96,054 | admitted | Gemeente Amstelveen (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0363 | Amsterdam | 951,810 | admitted | Gemeente Amsterdam (Amsterdam open data) |  |  |  |  |  |  |  |  |  |  |
| 0373 | Bergen (NH.) | 29,691 | admitted | Mijn Afval Zaken (BUCH) (Opzet) |  |  | Opzet (Mijn Afvalzaken app); no GSD portal linked | https://www.bergen-nh.nl/aanvragen-en-regelen/afval/afvalkalender-rolcontainers |  |  |  |  | 2026-12-17 (verified) | https://www.bergen-nh.nl/aanvragen-en-regelen/afval/afvalkalender-rolcontainers |
| 0375 | Beverwijk | 42,992 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0376 | Blaricum | 12,956 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ |  | 2027 published (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gad.nl/ |
| 0377 | Bloemendaal | 23,698 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0383 | Castricum | 37,236 | admitted | Mijn Afval Zaken (BUCH) (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0384 | Diemen | 33,440 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0385 | Edam-Volendam | 37,179 | sdk-not-admitted | Gemeente Edam-Volendam (iCalendar), left out | Edam-Volendam's calendar file shows the current year whatever year is asked for, and its 2027 calendar appears online only on 1 January (checked 2026-12-14). See https://www.edam-volendam.nl/afvalkalender. | Gemeente Edam-Volendam | iCalendar (own site) | https://www.edam-volendam.nl/afvalkalender |  | 2027 online on 1 January | the file shows the current year whatever year is asked for | recheck on 1 January | 2026-12-14 (verified) | https://www.edam-volendam.nl/afvalkalender |
| 0388 | Enkhuizen | 18,723 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0392 | Haarlem | 169,060 | admitted | Spaarnelanden (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0394 | Haarlemmermeer | 168,005 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0396 | Heemskerk | 39,573 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0397 | Heemstede | 27,628 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0399 | Heiloo | 24,633 | admitted | Mijn Afval Zaken (BUCH) (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0400 | Den Helder | 56,699 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0402 | Hilversum | 94,420 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ |  | 2027 published (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gad.nl/ |
| 0405 | Hoorn | 76,543 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0406 | Huizen | 41,573 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ |  | 2027 published (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gad.nl/ |
| 0415 | Landsmeer | 11,688 | sdk-not-admitted | Gemeente Landsmeer (Afvalinfolijn), left out | 2027 not yet published (checked 14 Dec 2026). See https://publieksbalie.landsmeer.nl/producten/afvalkalender. | Remondis | Afvalinfolijn (landsmeer.afvalinfolijn.nl, GSD), the current calendar | https://publieksbalie.landsmeer.nl/producten/afvalkalender |  | not yet (14 Dec) | 2027 not published | the nightly check fails with "due" once it appears | 2026-12-17 (verified) | https://publieksbalie.landsmeer.nl/producten/afvalkalender |
| 0417 | Laren (NH.) | 11,571 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ |  | 2027 published (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gad.nl/ |
| 0420 | Medemblik | 46,392 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0431 | Oostzaan | 9,752 | admitted | Gemeente Oostzaan (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0432 | Opmeer | 12,618 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0437 | Ouder-Amstel | 15,104 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0439 | Purmerend | 96,556 | admitted | Gemeente Purmerend (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0441 | Schagen | 48,868 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0448 | Texel | 14,033 | sdk-not-admitted | HVC (Opzet), left out | HVC's API knows these addresses but has no pickup calendar for them. Ask the municipality of Texel. | Gemeente Texel | unknown: from 21 December the personal calendar is on texel.nl's own calendar page; texel.nl links no GSD portal (texel.afvalinfolijn.nl is a lead only); GSD's API (api.afvalinfolijn.nl) knew 0 of 2 Texel homes drawn from PDOK on 20 December 2026 (ResponseCode 00, no address rows) | https://www.texel.nl/afvalkalender-en-ophaalroute/ | 2026-12-21: personal calendar online; 2027-01-01: new collection and a new waste app | 2027 calendar published per zone as PDF (texel.nl); personal calendar from 21 December | platform of the personal calendar unknown until 21 December | after 21 December, find the platform behind the personal calendar; the afvalinfolijn live test's watch "Texel on GSD's platform" turns due if it is GSD's | 2026-12-20 (hypothesis) | https://www.texel.nl/actueel/nieuwe-afvalinzameling-bekijk-de-afvalkalender-2027/ https://www.texel.nl/afvalkalender-en-ophaalroute/ |
| 0450 | Uitgeest | 13,471 | admitted | Mijn Afval Zaken (BUCH) (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0451 | Uithoorn | 32,494 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0453 | Velsen | 70,466 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0473 | Zandvoort | 17,248 | admitted | Spaarnelanden (Opzet); Meerlanden (Ximmio), left out |  |  |  |  |  |  |  |  |  |  |
| 0479 | Zaanstad | 166,204 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0482 | Alblasserdam | 20,239 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0484 | Alphen aan den Rijn | 117,884 | admitted | Gemeente Alphen aan den Rijn (Opzet) |  |  | Opzet (afvalkalender.alphenaandenrijn.nl); no GSD portal linked | https://www.alphenaandenrijn.nl/Afval/Afvalkalender |  |  |  |  | 2026-12-17 (verified) | https://www.alphenaandenrijn.nl/Afval/Afvalkalender |
| 0489 | Barendrecht | 48,999 | admitted | BAR-Afvalbeheer (BurgerPortaal) |  | BAR Afvalbeheer | BurgerPortaal | https://www.bar-afvalbeheer.nl/afvalkalender |  | 2027 published (checked 17 Dec); 0 of 30 sampled homes empty on both sides | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.bar-afvalbeheer.nl/afvalkalender |
| 0498 | Drechterland | 20,519 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0502 | Capelle aan den IJssel | 69,873 | sdk-not-admitted | Irado (Irado), left out | Irado's calendar lists no pickups for any of 32 sampled Capelle addresses (checked 14 Dec 2026), so Kliko cannot verify a single day. See https://www.irado.nl/afvalkalender. | Irado | Irado | https://www.irado.nl/afvalkalender |  | unknown | no pickups for any sampled address | ask Irado why Capelle has no calendar | 2026-12-14 (verified) | https://www.irado.nl/afvalkalender |
| 0503 | Delft | 109,939 | admitted | Avalex (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0505 | Dordrecht | 123,484 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0512 | Gorinchem | 39,066 | admitted | Waardlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0513 | Gouda | 78,429 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0518 | 's-Gravenhage (gemeente) | 569,932 | admitted | Gemeente Den Haag (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0523 | Hardinxveld-Giessendam | 19,462 | admitted | Waardlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0531 | Hendrik-Ido-Ambacht | 33,296 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0532 | Stede Broec | 22,501 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0534 | Hillegom | 23,613 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0537 | Katwijk | 67,062 | admitted | Gemeente Katwijk (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0542 | Krimpen aan den IJssel | 29,945 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0546 | Leiden | 131,109 | sdk-not-admitted |  |  | Gemeente Leiden ("wanneer wij uw afval ophalen" on its page) | BurgerPortaal: Leiden's page links 21south's portal at slug "leiden" (21burgerportaal.mendixcloud.com/p/leiden/landing/) and the iOS app "Afval Leiden" | https://gemeente.leiden.nl/inwoners-en-ondernemers/afval/huisafval/ophaalschema-afval/ |  | not visible on the municipality's pages (17 Dec) | organisation id not published | none: stays out until the organisation id is published (inferring it from the portal is ruled out) | 2026-12-17 (verified) | https://gemeente.leiden.nl/inwoners-en-ondernemers/afval/huisafval/ophaalschema-afval/ |
| 0547 | Leiderdorp | 28,046 | sdk-not-admitted | Gemeente Leiderdorp (MijnAfvalwijzer), left out | Leiderdorp has not published next year's calendar on MijnAfvalwijzer for every address yet (checked 2026-12-12). See https://www.mijnafvalwijzer.nl. | unknown | MijnAfvalwijzer | https://www.leiderdorp.nl/afval |  | partly (left out: too many homes without next year); 2027 not announced on the municipality's pages (17 Dec) | next year missing for more than 1 in 30 homes | resurvey after the next publication (wave 6 stream 5) | 2026-12-17 (verified) | https://www.leiderdorp.nl/afval |
| 0553 | Lisse | 23,891 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0556 | Maassluis | 37,528 | sdk-not-admitted | Gemeente Maassluis (Kliko Groep), left out | The Gemeente Maassluis's calendar in Kliko Groep's residents' portal dates the minicontainers of homes at street level only (27 of 90 sampled homes had no day in it, checked 2026-12-20), and not residual waste, which goes to underground containers. See https://www.maassluis.nl/afval-app. | Gemeente Maassluis (Stadsbedrijf empties the minicontainers) | Kliko Groep Container Manager | https://www.maassluis.nl/afval-app |  | 2026 and 2027 for homes at street level (56 of 90 sampled homes dated; 20 December) | Kliko Groep's residents' portal terms forbid automated retrieval ("geautomatiseerd gegevens uit het Bewonersportaal op te halen"; bundle.564c255d92cd.js, read 20 December 2026); proceeding is the owner's decision of 20 December 2026 (packages/klikogroep/VERIFICATION.md). The calendar dates the minicontainers of homes at street level only: 27 of 90 sampled homes known with no day, 7 of 90 unknown over three runs; residual waste goes to underground containers. Not on Irado either (2 of 2 homes {"valid":false}) | the owner's decision on unlisted, then a 30-home admission run | 2026-12-20 (verified) | https://www.maassluis.nl/afval-app https://www.maassluis.nl/aanbiedplaatsen https://cp-maassluis.klikocontainermanager.com/ |
| 0569 | Nieuwkoop | 29,906 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0575 | Noordwijk | 46,807 | admitted | Meerlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0579 | Oegstgeest | 26,095 | sdk-not-admitted |  |  | unknown | MijnAfvalwijzer | https://www.oegstgeest.nl/inwoners/alles-over-afval/afvalkalender |  | not yet (0 of 4 homes on 14 Dec) | not in the MijnAfvalwijzer registry; next year not seen yet | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-14 (verified) | https://www.oegstgeest.nl/inwoners/alles-over-afval/afvalkalender |
| 0589 | Oudewater | 10,534 | admitted | Gemeente Woerden en Oudewater (Ximmio); Cyclus (Opzet), left out |  |  |  |  |  |  |  |  |  |  |
| 0590 | Papendrecht | 32,383 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0597 | Ridderkerk | 48,175 | admitted | BAR-Afvalbeheer (BurgerPortaal); HVC (Opzet), left out |  | BAR Afvalbeheer | BurgerPortaal | https://www.bar-afvalbeheer.nl/afvalkalender |  | 2027 published (checked 17 Dec); 5 of 30 sampled homes empty on both sides, accepted by the owner | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.bar-afvalbeheer.nl/afvalkalender |
| 0599 | Rotterdam | 676,562 | partial | Gemeente Rotterdam (MijnAfvalwijzer), homes with their own bins (kliko's) only |  |  |  |  |  |  |  |  |  |  |
| 0603 | Rijswijk (ZH.) | 63,011 | admitted | Avalex (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0606 | Schiedam | 82,040 | admitted | Irado (Irado) |  |  |  |  |  |  |  |  |  |  |
| 0610 | Sliedrecht | 26,559 | admitted | Gemeente Sliedrecht (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0613 | Albrandswaard | 26,603 | admitted | BAR-Afvalbeheer (BurgerPortaal) |  | BAR Afvalbeheer | BurgerPortaal | https://www.bar-afvalbeheer.nl/afvalkalender |  | 2027 published (checked 17 Dec); 35 of 60 sampled homes and units empty on both sides, accepted by the owner (17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.bar-afvalbeheer.nl/afvalkalender |
| 0622 | Vlaardingen | 77,536 | admitted | Irado (Irado) |  |  |  |  |  |  |  |  |  |  |
| 0626 | Voorschoten | 26,001 | admitted | Gemeente Voorschoten (Opzet); Avalex (Ximmio), left out |  |  |  |  |  |  |  |  |  |  |
| 0627 | Waddinxveen | 36,192 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0629 | Wassenaar | 28,306 | admitted | Avalex (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0632 | Woerden | 54,420 | admitted | Gemeente Woerden en Oudewater (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0637 | Zoetermeer | 131,520 | admitted | Gemeente Zoetermeer (MijnAfvalwijzer) |  | Gemeente Zoetermeer | MijnAfvalwijzer (zoetermeer.nl/afvalkalender redirects there; the GSD tenant is not linked and resolves no address) | https://www.zoetermeer.nl/afvalkalender |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.zoetermeer.nl/afvalkalender |
| 0638 | Zoeterwoude | 10,325 | admitted | Gemeente Zoeterwoude (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0642 | Zwijndrecht | 44,873 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0654 | Borsele | 23,342 | partial | Gemeente Borsele (iCalendar), addresses on Borsele's own calendar site |  |  |  |  |  |  |  |  |  |  |
| 0664 | Goes | 40,700 | admitted | Gemeente Goes (iCalendar) |  |  |  |  |  |  |  |  |  |  |
| 0668 | West Maas en Waal | 21,159 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0677 | Hulst | 27,334 | admitted | ZRD (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0678 | Kapelle | 13,336 | admitted | ZRD (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0687 | Middelburg (Z.) | 50,726 | admitted | Gemeenten Middelburg en Vlissingen (Opzet), until 2026-12-31, then Gemeente Middelburg; Gemeente Middelburg (Opzet), from 2027-01-01; ZRD (Opzet), left out |  |  |  |  |  |  |  |  |  |  |
| 0703 | Reimerswaal | 23,419 | admitted | ZRD (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0715 | Terneuzen | 56,060 | partial | Gemeente Terneuzen (Afvalhulp), addresses in Afvalhulp's own address list |  |  |  |  |  |  |  |  |  |  |
| 0716 | Tholen | 27,117 | admitted | ZRD (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0717 | Veere | 22,129 | sdk-not-admitted | ZRD (Opzet), left out | ZRD has published the 2027 Veere calendar for only some addresses in its API (checked 2026-12-12). See https://zrd.nl. | ZRD | Opzet (zrd.nl) | https://www.veere.nl/afvalkalender |  | partly (12 Dec) | 2027 for some addresses only | recheck (wave 6 stream 5) | 2026-12-14 (verified) | https://www.veere.nl/afvalkalender |
| 0718 | Vlissingen | 45,984 | admitted | Gemeenten Middelburg en Vlissingen (Opzet); ZRD (Opzet), left out |  |  |  |  |  |  |  |  |  |  |
| 0736 | De Ronde Venen | 45,460 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0737 | Tytsjerksteradiel | 32,891 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 20 Dec) | none | none: served (nightly live check) | 2026-12-20 (verified) | packages/omrin/src/Registry.ts |
| 0743 | Asten | 17,618 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0744 | Baarle-Nassau | 7,356 | admitted | Gemeente Baarle-Nassau (MijnAfvalwijzer) |  | unknown | MijnAfvalwijzer | https://www.baarle-nassau.nl/ophaaldagenafval |  | 2027 published for every sampled home (checked 20 Dec) | none | none: served (nightly live check) | 2026-12-20 (verified) | https://www.baarle-nassau.nl/ophaaldagenafval |
| 0748 | Bergen op Zoom | 71,055 | admitted | Saver (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0753 | Best | 31,850 | future-dated | Gemeente Best (Opzet), from 2027-01-01 |  |  |  |  |  |  |  |  |  |  |
| 0755 | Boekel | 11,893 | admitted | Gemeente Boekel (DeAfvalApp) |  |  |  |  |  |  |  |  |  |  |
| 0757 | Boxtel | 34,431 | sdk-not-admitted |  |  | Van Kaathoven | MijnAfvalwijzer | https://www.boxtel.nl/afval/afvalwijzer |  | not announced on the municipality's pages (17 Dec) | not in the MijnAfvalwijzer registry; next year not seen yet | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-17 (verified) | https://www.boxtel.nl/afval/afvalwijzer |
| 0758 | Breda | 191,094 | admitted | Gemeente Breda (BurgerPortaal) |  | Gemeente Breda (Afvalservice Breda) | BurgerPortaal | https://www.breda.nl/mijn-afvalkalender |  | 2027 published (checked 17 Dec); 15 of 30 sampled homes empty on both sides, accepted by the owner | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.breda.nl/mijn-afvalkalender |
| 0762 | Deurne | 33,633 | admitted | Blink (Ximmio) |  |  | Ximmio (Blink's calendar module); no GSD portal linked | https://www.deurne.nl/afvalkalender |  |  |  |  | 2026-12-17 (verified) | https://www.deurne.nl/afvalkalender |
| 0765 | Pekela | 12,561 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 0766 | Dongen | 27,614 | admitted | Gemeente Dongen (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0770 | Eersel | 20,654 | admitted | Gemeente Eersel (MijnAfvalwijzer) |  |  | MijnAfvalwijzer; no GSD portal linked | https://www.eersel.nl/afvalwijzer-afval-plastic-metaal-blik-en-drinkkartons-samen-pmd |  |  |  |  | 2026-12-17 (verified) | https://www.eersel.nl/afvalwijzer-afval-plastic-metaal-blik-en-drinkkartons-samen-pmd |
| 0772 | Eindhoven | 250,827 | admitted | Cure (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0777 | Etten-Leur | 46,316 | admitted | Afval3xBeter (Opzet) |  |  | Opzet (Afval3xBeter app and site); no GSD portal linked | https://www.etten-leur.nl/product/afval/ |  |  |  |  | 2026-12-17 (verified) | https://www.etten-leur.nl/product/afval/ |
| 0779 | Geertruidenberg | 21,959 | admitted | Gemeente Geertruidenberg (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0784 | Gilze en Rijen | 28,158 | admitted | Gemeente Gilze en Rijen (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0785 | Goirle | 25,118 | admitted | BAT (Brabants Afval Team) (BurgerPortaal) |  | BAT (Brabants Afval Team) | BurgerPortaal: Goirle links AfvalThuis (afvalthuis.nl), which redirects to 21south's portal at slug "tilburg", BAT's portal already in the registry | https://www.goirle.nl/afval-ophalen |  | 2027 published (checked 17 Dec): 25 of 30 sampled homes have 2027 days, 5 Christmas trees only; 2 of 60 sampled homes and units empty on both sides, accepted by the owner (17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.goirle.nl/afval-ophalen https://lokaleregelgeving.overheid.nl/CVDR737615 |
| 0794 | Helmond | 96,964 | admitted | Blink (DeAfvalApp); Blink (Ximmio), left out |  |  | DeAfvalApp (Blink); no GSD portal linked | https://www.helmond.nl/afval |  |  |  |  | 2026-12-17 (verified) | https://www.helmond.nl/afval |
| 0796 | 's-Hertogenbosch | 163,002 | admitted | Afvalstoffendienst (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0797 | Heusden | 46,734 | admitted | Afvalstoffendienst (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0798 | Hilvarenbeek | 16,326 | admitted | Gemeente Hilvarenbeek (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0809 | Loon op Zand | 24,047 | admitted | Gemeente Loon op Zand (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0820 | Nuenen, Gerwen en Nederwetten | 24,743 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0823 | Oirschot | 19,939 | admitted | Gemeente Oirschot (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0824 | Oisterwijk | 33,466 | future-dated | BAT (Brabants Afval Team) (BurgerPortaal), from 2027-01-04; Afvalstoffendienst (Opzet), left out | Afvalstoffendienst collects in Oisterwijk until 3 January 2027. From 4 January 2027 BAT (Brabants Afval Team) collects there, and Kliko serves it through BurgerPortaal from that day (checked 2026-12-14). See https://www.oisterwijk.nl/afval/afvalkalender. |  |  |  |  |  |  |  |  |  |
| 0826 | Oosterhout | 59,178 | admitted | Gemeente Oosterhout (Afvalinfolijn) |  |  |  |  |  |  |  |  |  |  |
| 0828 | Oss | 95,655 | admitted | Gemeente Oss (MijnAfvalwijzer) |  | Gemeente Oss | MijnAfvalwijzer | https://loket.oss.nl/afvalkalender-bekijken |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.oss.nl/inwoners/afval/Effe-wennen.htm https://loket.oss.nl/afvalkalender-bekijken |
| 0840 | Rucphen | 24,141 | admitted | Saver (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0845 | Sint-Michielsgestel | 30,221 | sdk-not-admitted |  |  | Van Kaathoven -> Afvalstoffendienst 's-Hertogenbosch (2027-01-01) | MijnAfvalwijzer | https://www.sint-michielsgestel.nl/afval/afvalwijzer | 2027-01-01: Afvalstoffendienst 's-Hertogenbosch collects (press release); its calendar page still links MijnAfvalwijzer | not yet (17 Dec): 0 of 28 homes with a calendar have 2027 on MijnAfvalwijzer; Afvalstoffendienst knows none of 30 addresses | not in the MijnAfvalwijzer registry; next year not seen yet | recheck after 1 January at Opzet's afvalstoffendienst deployment (KLIKO_LIVE_CANDIDATES=afvalstoffendienst:0845), then MijnAfvalwijzer; if it passes there, a dated start like Best's | 2026-12-17 (verified) | https://www.sint-michielsgestel.nl/persberichten/afvalstoffendienst-s-hertogenbosch-gaat-containers-in-sint-michielsgestel-legen https://www.sint-michielsgestel.nl/afval/afvalwijzer |
| 0847 | Someren | 20,439 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0848 | Son en Breugel | 18,159 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0851 | Steenbergen | 24,689 | admitted | Saver (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0852 | Waterland | 17,693 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0855 | Tilburg | 230,876 | admitted | BAT (Brabants Afval Team) (BurgerPortaal) |  |  |  |  |  |  |  |  |  |  |
| 0858 | Valkenswaard | 32,056 | admitted | Cure (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0861 | Veldhoven | 48,402 | admitted | Gemeente Veldhoven (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0865 | Vught | 33,375 | admitted | Afvalstoffendienst (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0866 | Waalre | 18,028 | admitted | Gemeente Waalre (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0867 | Waalwijk | 51,946 | admitted | Gemeente Waalwijk (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0873 | Woensdrecht | 22,208 | admitted | Saver (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0879 | Zundert | 23,447 | admitted | Saver (Opzet) |  | Saver | Opzet (saver.nl) | https://www.zundert.nl/afval-en-milieustraat |  | 2027 for every sampled home (18 Dec) |  |  | 2026-12-18 (verified) | https://www.zundert.nl/afval-en-milieustraat |
| 0880 | Wormerland | 16,343 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0882 | Landgraaf | 36,628 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0888 | Beek (L.) | 16,089 | admitted | RWM (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0889 | Beesel | 13,540 | admitted | Gemeente Beesel (MijnAfvalwijzer) |  | RD Maasland | MijnAfvalwijzer | https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender |  | 2027 published for every sampled home (checked 20 Dec) | none | none: served (nightly live check) | 2026-12-20 (verified) | https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender |
| 0893 | Bergen (L.) | 13,047 | admitted | Gemeente Bergen (L) (Afvalinfolijn) |  |  | Afvalinfolijn (bergen.afvalinfolijn.nl, GSD), the current calendar | https://www.bergen.nl/afvalkalender |  |  |  |  | 2026-12-17 (verified) | https://www.bergen.nl/afvalkalender |
| 0899 | Brunssum | 27,546 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0907 | Gennep | 18,010 | future-dated | Dar (Opzet), from 2027-01-01 |  | Remondis -> Dar (2027-01-01) | Afvalinfolijn (gennep.afvalinfolijn.nl, GSD) for Remondis's 2026 calendar; Dar's Opzet calendar from 2027 | https://www.gennep.nl/afvalkalender | 2027-01-01: Dar collects every stream (gennep.nl, dar.nl) |  |  |  | 2026-12-17 (verified) | https://www.gennep.nl/afvalkalender https://www.gennep.nl/dar-regelt-vanaf-2027-uw-afvalinzameling https://www.dar.nl/nieuws/hi-gennep-wij-zijn-dar/ |
| 0917 | Heerlen | 87,706 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0928 | Kerkrade | 45,521 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0935 | Maastricht | 126,675 | admitted | Gemeente Maastricht (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0938 | Meerssen | 18,490 | admitted | Geul en Maas (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0944 | Mook en Middelaar | 8,286 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0946 | Nederweert | 17,552 | admitted | Gemeente Nederweert (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 0957 | Roermond | 61,930 | sdk-not-admitted |  |  | Van Kaathoven | MijnAfvalwijzer | https://www.roermond.nl/afval-inzameling |  | announced for 28 December 2026 at the latest (roermond.nl news "Afvalwijzer 2027 binnenkort beschikbaar"; the page refused Kliko's reader with 403, so read from a search result only) | not in the MijnAfvalwijzer registry; next year not seen yet | survey after 28 December | 2026-12-17 (hypothesis) | https://www.roermond.nl/actueel/afvalwijzer-2027-binnenkort-beschikbaar |
| 0965 | Simpelveld | 10,439 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0971 | Stein (L.) | 24,606 | admitted | RWM (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0981 | Vaals | 10,155 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0983 | Venlo | 104,196 | admitted | Gemeente Venlo (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 0984 | Venray | 45,460 | admitted | Gemeente Venray (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 0986 | Voerendaal | 12,402 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0988 | Weert | 51,459 | unsupported-platform |  |  | Van Kaathoven | HTML table (weekday per neighbourhood) | https://www.weert.nl/huisvuil-duobak-en-ophaaldagen |  | holiday changes to 29 Mar 2027 | no address calendar: needs address-to-neighbourhood mapping | read as rules, as Amsterdam, if a neighbourhood source exists | 2026-12-14 (verified) | https://www.weert.nl/huisvuil-duobak-en-ophaaldagen |
| 0994 | Valkenburg aan de Geul | 16,605 | admitted | Geul en Maas (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 0995 | Lelystad | 86,565 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1507 | Horst aan de Maas | 44,970 | admitted | Gemeente Horst aan de Maas (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1509 | Oude IJsselstreek | 39,632 | sdk-not-admitted | Gemeente Oude IJsselstreek (Kliko Groep), left out | The Gemeente Oude IJsselstreek's calendar in Kliko Groep's residents' portal does not know some real addresses (11 of 90 sampled homes, checked 2026-12-20; flats have no containers of their own), and Kliko would answer them as not found. See https://www.oude-ijsselstreek.nl/afvalportaal. | Remondis, for the Gemeente Oude IJsselstreek | Kliko Groep Container Manager | https://www.oude-ijsselstreek.nl/afvalportaal |  | 2026 and 2027 (76 of 90 sampled homes; 20 December) | Kliko Groep's residents' portal terms forbid automated retrieval ("geautomatiseerd gegevens uit het Bewonersportaal op te halen"; bundle.564c255d92cd.js, read 20 December 2026); proceeding is the owner's decision of 20 December 2026 (packages/klikogroep/VERIFICATION.md). The calendar does not know some real addresses: 11 of 90 sampled plain homes unknown over three runs (still unknown 30 seconds later), 3 of 90 known with no day (flats have no containers of their own) | the owner's decision on unlisted, then a 30-home admission run | 2026-12-20 (verified) | https://www.oude-ijsselstreek.nl/afvalportaal https://www.oude-ijsselstreek.nl/huishoudelijke-afvalinzameling https://cp-oudeijsselstreek.klikocontainermanager.com/ |
| 1525 | Teylingen | 38,644 | admitted | PreZero (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1581 | Utrechtse Heuvelrug | 51,246 | sdk-not-admitted |  |  | Remondis -> ACV | MijnAfvalwijzer -> Ximmio (ACV tenant) | https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender | 2027-01-01: ACV collects | published from 15 Dec 2026 | Ximmio answers ACV's code with 164 | as ACV; no other route (17 Dec): heuvelrug.nl links MijnAfvalwijzer and 2026 PDFs per village (not per address); ACV's page offers only its Ximmio calendar module and app | 2026-12-17 (verified) | https://www.acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op https://www.heuvelrug.nl/afvalapp-en-afvalkalender https://acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op |
| 1586 | Oost Gelre | 29,925 | sdk-not-admitted | ROVA (ROVA), left out | ROVA's address API has refused Oost Gelre's addresses since 18 December 2026 ("adres_niet_in_werkgebied", not in its service area: 6 of 6 sampled homes that morning, 3 of 3 and 2 of 2 later that day), while ROVA still lists the municipality. Kliko leaves it out until ROVA answers for it again: check ROVA's calendar at https://www.rova.nl/inzamelkalender or ask the municipality. | ROVA | ROVA | https://www.rova.nl/inzamelkalender |  |  | since 18 December 2026 ROVA's /api/address answers adres_niet_in_werkgebied for its addresses, while /api/municipalities still lists Oost-Gelre | the ROVA live watch fails with due once a sampled home resolves again; then verify at 30 and serve it | 2026-12-18 (verified) |  |
| 1598 | Koggenland | 24,579 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1621 | Lansingerland | 67,066 | sdk-not-admitted |  |  | Remondis | MijnAfvalwijzer | https://www.lansingerland.nl/direct-regelen/afval/afval-ophalen-aan-huis/ophaaldagen-afval/ |  | not checked | not in the MijnAfvalwijzer registry | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-14 (verified) | https://www.lansingerland.nl/direct-regelen/afval/afval-ophalen-aan-huis/ophaaldagen-afval/ |
| 1640 | Leudal | 36,123 | admitted | Gemeente Leudal (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1641 | Maasgouw | 24,404 | admitted | Gemeente Maasgouw (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1652 | Gemert-Bakel | 31,899 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1655 | Halderberge | 31,769 | admitted | Saver (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1658 | Heeze-Leende | 17,383 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1659 | Laarbeek | 23,449 | admitted | Blink (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1667 | Reusel-De Mierden | 13,712 | admitted | Gemeente Reusel-De Mierden (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1669 | Roerdalen | 21,098 | admitted | Gemeente Roerdalen (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1674 | Roosendaal | 78,408 | admitted | Saver (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1676 | Schouwen-Duiveland | 34,920 | admitted | Gemeente Schouwen-Duiveland (Opzet); ZRD (Opzet), left out |  |  |  |  |  |  |  |  |  |  |
| 1680 | Aa en Hunze | 26,173 | admitted | Gemeente Aa en Hunze (MijnAfvalwijzer) |  | Remondis | MijnAfvalwijzer | https://www.aaenhunze.nl/Alle_onderwerpen/Afval/Alle_onderwerpen/Ophaaldagen_Afvalwijzer |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.aaenhunze.nl/Alle_onderwerpen/Afval/Alle_onderwerpen/Ophaaldagen_Afvalwijzer |
| 1681 | Borger-Odoorn | 26,210 | sdk-not-admitted |  |  | -> Area Reiniging | MijnAfvalwijzer (no calendar, 3 of 4 homes on 14 Dec) -> Ximmio (Area tenant) | https://www.area-afval.nl/afvalkalender | 2027-01-01: Area Reiniging designated | not visible | as Area | as Area; no other route seen (17 Dec): borger-odoorn.nl answered 403 (not read); Area's own site offers only its calendar form and app | 2026-12-17 (verified) | https://lokaleregelgeving.overheid.nl/CVDR763443/1 |
| 1690 | De Wolden | 24,724 | sdk-not-admitted |  |  | Area Reiniging (collector H) | Ximmio (Area tenant) | https://www.area-afval.nl/afvalkalender |  | not visible | Ximmio answers Area's code with 164 to unsigned requests; the Home Assistant integrations' are refused too (status false, by size the same answer as 164) (20 Dec); terms PERMISSION_REQUIRED, proceeding is the owner's decision of 20 Dec 2026 (out if Area objects) | add to the Ximmio registry and admit once Area's code answers (recheck by hand, one 0000ZZ lookup per host); no other route (17 Dec): dewolden.nl links only Area's calendar form (area-afval.nl) and the Area Afval app; no calendar file, per-address page or platform Kliko reads | 2026-12-17 (verified) | https://dewolden.nl/afval/afvalkalender-bekijken/ https://www.dewolden.nl/afval/afvalkalender-bekijken/ |
| 1695 | Noord-Beveland | 8,126 | admitted | ZRD (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1696 | Wijdemeren | 24,621 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ | 2027-01-01: joins Hilversum (0402) | 2027 published (checked 17 Dec) | none | drop from GAD's served once PDOK and GAD both give its addresses Hilversum (0402), after 1 January | 2026-12-17 (verified) | https://zoek.officielebekendmakingen.nl/stb-2026-208.html |
| 1699 | Noordenveld | 31,923 | admitted | Gemeente Noordenveld (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1700 | Twenterand | 34,241 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 1701 | Westerveld | 20,144 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 1705 | Lingewaard | 48,131 | admitted | Gemeente Lingewaard (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1706 | Cranendonck | 21,475 | admitted | Gemeente Cranendonck (Opzet) |  |  | Opzet (afvalkalender.cranendonck.nl) for the calendar; Afvalinfolijn (cranendonck.afvalinfolijn.nl, GSD) only for requests and reports to Remondis | https://www.cranendonck.nl/afval |  |  |  |  | 2026-12-17 (verified) | https://www.cranendonck.nl/afval |
| 1708 | Steenwijkerland | 46,050 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 1709 | Moerdijk | 38,672 | admitted | Gemeente Breda (BurgerPortaal) |  | Gemeente Breda (Afvalservice Breda) | BurgerPortaal | https://www.moerdijk.nl/direct-regelen/afval/afvalkalender/ |  | 2027 published (checked 17 Dec); no sampled home empty, 3 of 30 with Christmas-tree days only | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.moerdijk.nl/direct-regelen/afval/afvalkalender/ |
| 1711 | Echt-Susteren | 32,506 | admitted | RWM (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1714 | Sluis | 23,357 | admitted | ZRD (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1719 | Drimmelen | 28,646 | sdk-not-admitted | Gemeente Drimmelen (Straatbeeld), left out | Drimmelen has not published its 2027 calendar in Straatbeeld yet (checked 2026-12-20). See https://drimmelen.afvalkalender.straatbeeld.online. | unknown | Straatbeeld | https://drimmelen.nl/afval/afvalkalender |  | not yet: 1 of 1 home drawn from PDOK lists 2026 days only (20 December 2026) | 2027 not published in Straatbeeld; permission settled (the owner's decision of 14 December 2026, confirmed by the owner's decision of 20 December 2026 on providers an established Home Assistant integration reads; no terms published) | wait for 2027; @kliko/straatbeeld's nightly watch fails with "due" once a sampled home lists it, then admit at 30 homes (#59) | 2026-12-20 (verified) | https://drimmelen.nl/afval/afvalkalender https://drimmelen.afvalkalender.straatbeeld.online |
| 1721 | Bernheze | 33,375 | admitted | Afvalstoffendienst (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1723 | Alphen-Chaam | 10,547 | admitted | Gemeente Alphen-Chaam (MijnAfvalwijzer) |  | unknown | MijnAfvalwijzer | https://www.alphen-chaam.nl/ophaaldagenafval |  | 2027 published for every sampled home (checked 20 Dec) | none | none: served (nightly live check) | 2026-12-20 (verified) | https://www.alphen-chaam.nl/ophaaldagenafval |
| 1724 | Bergeijk | 19,614 | admitted | Gemeente Bergeijk (MijnAfvalwijzer) |  |  | MijnAfvalwijzer; no GSD portal linked | https://www.bergeijk.nl/afvalkalender |  |  |  |  | 2026-12-17 (verified) | https://www.bergeijk.nl/afvalkalender |
| 1728 | Bladel | 21,184 | admitted | Gemeente Bladel (MijnAfvalwijzer) |  | unknown | MijnAfvalwijzer | https://www.bladel.nl/afvalwijzer |  | 2027 published for every sampled home (checked 20 Dec) | none | none: served (nightly live check) | 2026-12-20 (verified) | https://www.bladel.nl/afvalwijzer |
| 1729 | Gulpen-Wittem | 13,880 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 1730 | Tynaarlo | 35,142 | sdk-not-admitted |  |  | Remondis | MijnAfvalwijzer | https://www.tynaarlo.nl/afval/afvalinzameling |  | not yet (0 of 4 homes on 14 Dec) | not in the MijnAfvalwijzer registry; next year not seen yet | survey with KLIKO_LIVE_CODES; admit once next year is out | 2026-12-17 (verified) | https://www.tynaarlo.nl/afval/afvalinzameling |
| 1731 | Midden-Drenthe | 34,581 | admitted | Gemeente Midden-Drenthe (MijnAfvalwijzer) |  |  | MijnAfvalwijzer; no GSD portal linked | https://www.middendrenthe.nl/afval/ophaaldagen-afval |  |  |  |  | 2026-12-17 (verified) | https://www.middendrenthe.nl/afval/ophaaldagen-afval |
| 1734 | Overbetuwe | 49,268 | admitted | Dar (Opzet); PreZero (Opzet), left out |  |  |  |  |  |  |  |  |  |  |
| 1735 | Hof van Twente | 35,772 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1740 | Neder-Betuwe | 25,913 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1742 | Rijssen-Holten | 39,568 | admitted | Gemeente Rijssen-Holten (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1771 | Geldrop-Mierlo | 40,658 | admitted | Cure (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1773 | Olst-Wijhe | 19,087 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 1774 | Dinkelland | 26,999 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 1783 | Westland | 120,906 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1842 | Midden-Delfland | 19,745 | admitted | Avalex (Ximmio) |  |  | Avalex's calendar (Ximmio); no GSD portal linked | https://www.middendelfland.nl/afvalkalender |  |  |  |  | 2026-12-17 (verified) | https://www.middendelfland.nl/afvalkalender |
| 1859 | Berkelland | 44,023 | admitted | Twente Milieu (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1876 | Bronckhorst | 36,052 | admitted | Circulus (Circulus) |  |  |  |  |  |  |  |  |  |  |
| 1883 | Sittard-Geleen | 92,111 | admitted | RWM (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1884 | Kaag en Braassem | 29,555 | admitted | Cyclus (Opzet); Meerlanden (Ximmio), left out |  |  |  |  |  |  |  |  |  |  |
| 1891 | Dantumadiel | 19,252 | admitted | Ôffalkalinder (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1892 | Zuidplas | 49,931 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1894 | Peel en Maas | 45,719 | admitted | Gemeente Peel en Maas (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1895 | Oldambt | 39,730 | admitted | Gemeente Oldambt (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1896 | Zwartewaterland | 23,908 | admitted | ROVA (ROVA) |  |  |  |  |  |  |  |  |  |  |
| 1900 | Súdwest-Fryslân | 90,034 | admitted | Gemeente Súdwest-Fryslân (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1901 | Bodegraven-Reeuwijk | 37,358 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1903 | Eijsden-Margraten | 26,373 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 1904 | Stichtse Vecht | 66,118 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1911 | Hollands Kroon | 51,089 | admitted | HVC (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1916 | Leidschendam-Voorburg | 79,786 | admitted | Avalex (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1924 | Goeree-Overflakkee | 53,025 | admitted | RAD Hoeksche Waard (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1926 | Pijnacker-Nootdorp | 59,019 | admitted | Avalex (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1930 | Nissewaard | 89,187 | sdk-not-admitted | Reinis (Reinis), left out | Reinis has not published 2027 for every Nissewaard address: 7 of 36 sampled homes had only the Christmas-tree round, published through January 2027 (checked 15 Dec 2026), so Kliko cannot answer for all of them. See https://reinis.nl/kalender. | Reinis | Reinis | https://reinis.nl/kalender |  | partly (15 Dec) | 2027 not published for every home | recheck | 2026-12-14 (verified) | https://reinis.nl/kalender |
| 1931 | Krimpenerwaard | 57,954 | admitted | Cyclus (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1940 | De Fryske Marren | 52,431 | admitted | Gemeente De Fryske Marren (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1942 | Gooise Meren | 61,567 | admitted | GAD (Opzet) |  | GAD | Opzet (inzamelkalender.gad.nl) | https://www.gad.nl/praktische-informatie/inzamelkalender/ |  | 2027 published (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gad.nl/ |
| 1945 | Berg en Dal | 35,819 | admitted | Dar (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1948 | Meierijstad | 86,033 | admitted | Gemeente Meierijstad (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1949 | Waadhoeke | 47,075 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 1950 | Westerwolde | 24,978 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 1952 | Midden-Groningen | 61,370 | admitted | Gemeente Midden-Groningen (MijnAfvalwijzer) |  | Gemeente Midden-Groningen | MijnAfvalwijzer | https://www.midden-groningen.nl/ophaaldagen-afval-de-afvalwijzer |  | 2027 published for every sampled home (checked 17 Dec) | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.midden-groningen.nl/ophaaldagen-afval-de-afvalwijzer |
| 1954 | Beekdaelen | 35,628 | admitted | Rd4 (Rd4) |  |  |  |  |  |  |  |  |  |  |
| 1955 | Montferland | 37,095 | sdk-not-admitted | Gemeente Montferland (Montferland afvalwijzer), left out | Montferland's afvalwijzer lists paper (oud papier) in 2027 only through February for most homes, while 2026 has paper every month (checked 2026-12-17). The municipality says the year's paper overview is not complete for every address yet and expects it complete in the last week of January 2027. Kliko serves a municipality once next year is published in full, and checks again from 1 February 2027. Before it is served, the owner also decides how the real addresses the afvalwijzer refuses (about 1 in 6 sampled homes) are answered: as not listed, confirmed through PDOK, or as not found. See https://montferland.afvalwijzer.net. | Reinigingsdienst De Liemers | montferland.afvalwijzer.net (GSD ICT-Services, public, no login; Kliko's @kliko/montferland, left out) | https://montferland.afvalwijzer.net |  | partly: 2027 on montferland.afvalwijzer.net, but most homes' paper only through February | paper overview incomplete until late January 2027 (the municipality's notice): 2027 paper only through February for 28 of 49 sampled homes | recheck from 1 February 2027; serve once the nightly check says 2027 paper is published past February | 2026-12-17 (verified) | https://www.montferland.info/afval |
| 1959 | Altena | 59,180 | admitted | Gemeente Breda (BurgerPortaal) |  | Gemeente Breda (Afvalservice Breda) | BurgerPortaal | https://www.gemeentealtena.nl/afval/afvalkalender |  | 2027 published (checked 17 Dec); 1 of 30 sampled homes empty on both sides, accepted by the owner | none | none: served (nightly live check) | 2026-12-17 (verified) | https://www.gemeentealtena.nl/afval/afvalkalender |
| 1960 | West Betuwe | 53,563 | admitted | Avri (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1961 | Vijfheerenlanden | 64,011 | admitted | Waardlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1963 | Hoeksche Waard | 91,790 | admitted | RAD Hoeksche Waard (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1966 | Het Hogeland | 48,033 | sdk-not-admitted | Omrin (Omrin), left out | Omrin collects here, but Kliko's live check has not proven its calendar yet | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | 1 of 4 drawn units had no PDF in its admission run (the rule allows 1 in 5) | a fresh 30-home Omrin admission run | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 1969 | Westerkwartier | 65,306 | admitted | Gemeente Westerkwartier (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1970 | Noardeast-Fryslân | 45,836 | admitted | Ôffalkalinder (Opzet) |  |  |  |  |  |  |  |  |  |  |
| 1978 | Molenlanden | 45,781 | admitted | Waardlanden (Ximmio) |  |  |  |  |  |  |  |  |  |  |
| 1979 | Eemsdelta | 44,722 | admitted | Omrin (Omrin) |  | Omrin | Omrin | https://www.omrin.nl/zelf-regelen/afvalkalender |  | 2027 published for every sampled home (checked 19 Dec) | none | none: served (nightly live check) | 2026-12-19 (verified) | packages/omrin/src/Registry.ts |
| 1980 | Dijk en Waard | 92,504 | admitted | Gemeente Dijk en Waard (MijnAfvalwijzer) |  |  |  |  |  |  |  |  |  |  |
| 1982 | Land van Cuijk | 94,130 | admitted | Gemeente Land van Cuijk (DeAfvalApp) |  |  |  |  |  |  |  |  |  |  |
| 1991 | Maashorst | 60,227 | sdk-not-admitted | Gemeente Maashorst (DeAfvalApp), left out | Maashorst has not published its 2027 calendar in DeAfvalApp yet (checked 2026-12-13). See https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/. | Van Kaathoven | DeAfvalApp | https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/ |  | not yet (13 Dec) | 2027 not published | the nightly check fails with "due" once it appears | 2026-12-14 (verified) | https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/ |
| 1992 | Voorne aan Zee | 75,251 | admitted | Reinis (Reinis) |  |  |  |  |  |  |  |  |  |  |

<!-- inventory:end -->
