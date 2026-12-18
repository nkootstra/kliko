# Road to 300

Where Kliko's next municipalities come from, ranked by how many each step unlocks, for how little new code and risk. The per-municipality facts, with sources, are in [INVENTORY.md](INVENTORY.md); this page is the plan on top of it. Written 17 December 2026 against main `45849e0`; refreshed on 17 December against main `b4a7ae8`, and again at 270 served; Zundert (Opzet, Saver) admitted on 18 December (#250) makes it 271 on this road.

## Baseline

- **342 municipalities in 2026, 341 from 1 January 2027.** CBS's "Gebieden in Nederland 2027" (86438NED) drops Wijdemeren (1696): the Wet of 8 July 2026 ([Stb. 2026, 208](https://zoek.officielebekendmakingen.nl/stb-2026-208.html)) adds all of it to Hilversum. No code is new; eight names gain ISO province suffixes ("Bergen (LI)").
- **Kliko serves 274** (README count, 18 December 2026, after De Bilt went back to an announced move and Oost Gelre was left out at ROVA), which includes four dated starts that serve from a date in January 2027 (Houten, Gennep, Best, Oisterwijk). The inventory calls those `future-dated`, so its own counts are 267 admitted, 3 partial (Rotterdam, Terneuzen and Borsele, whose calendars list some addresses only), 6 future-dated (the four, and the announced moves of Leusden and De Bilt), 61 known to a platform Kliko reads but not admitted, 5 on a platform Kliko does not read, 0 unknown.
- **68 municipalities are not served today**, about 3.1 million people. Every one of them has a named collector and platform; the biggest are Utrecht, Groningen, Leiden, Leeuwarden, Ede and Emmen.
- **Wijdemeren leaves the count after 1 January.** It joins Hilversum, which GAD also serves; draft #158 drops it from GAD's `served` once PDOK and GAD give its addresses Hilversum's code. Its homes stay answered, as Hilversum's.

## Clusters, ranked

| # | Cluster | Municipalities | What unlocks it | Effort | Status |
| --- | --- | ---: | --- | --- | --- |
| 1 | Omrin | 21 | The Omrin live test admitting them (SDK built; the owner's decision of 16 December covers reuse) | Admission runs only | In progress: Harlingen passed its admission run, the others are running; Nunspeet still has to be added to the registry |
| 2 | MijnAfvalwijzer | 15 | Each municipality publishing 2027 on MijnAfvalwijzer, then a `KLIKO_LIVE_CODES` survey and admission | Registry entries only | Aa en Hunze, Stadskanaal, Zoetermeer, Midden-Groningen and Oss are served (#151, #174, #175). Roermond announced 2027 for 28 December at the latest (#166). Sint-Michielsgestel moves to Afvalstoffendienst (Opzet) on 1 January; on 17 December 0 of 28 homes had 2027 on MijnAfvalwijzer and Afvalstoffendienst knew none of 30 addresses. Out after admission runs: Tynaarlo (5 addresses not found, next year over 1 in 30) and Doetinchem (5 of 26 homes without 2027). No 2027 yet: Lopik, Oegstgeest, Lansingerland, Veendam; no announcement: Barneveld, Leiderdorp, Boxtel, Bladel, Beesel, Alphen-Chaam, Baarle-Nassau |
| 3 | BurgerPortaal | 6 | Albrandswaard (BAR, #182) and Goirle (BAT, #186) in review, both waiting on the owner's decision on their share of empty calendars; Leiden and Nijkerk: organisation id not published on any official page; Groningen and Utrecht: the owner's decision | Owner decisions | Breda, Altena, Moerdijk, Barendrecht and Ridderkerk served; Leiden and Nijkerk off the road |
| 4 | ACV (Ximmio tenant) | 8 | A readable source: Ximmio answers ACV's company code with 164 to Kliko's requests; ACV's own page loads a Ximmio module script | ACV's cooperation, or an owner decision on the module endpoint | Blocked; 2027 is published at ACV. No other route: every municipal page links only ACV's module and app (#168) |
| 5 | GAD (Opzet) | 7 (6 from 2027) | Done | None | Served since #159; Wijdemeren goes after 1 January (#158) |
| 6 | Area Reiniging (Ximmio tenant) | 5 | Area's written permission (its disclaimer forbids reuse without it) and a readable source (its code answers 164) | Permission first | Blocked: PERMISSION_REQUIRED. No other route: the municipal pages link only Area's form and app (#168) |
| 7 | Dated starts | 5 | Nothing: served from their dates | None | Counted in 270 already |
| 8 | Static calendars | 3 | Haaksbergen: Twente Milieu publishing it in its API; Vlieland: one image per year for the island; Weert: a weekday table per neighbourhood | Manual or rules, owner's call | Low value per effort |
| 9 | Singles on platforms Kliko reads | 7 | Publication or a recheck: Maashorst (DeAfvalApp), Landsmeer (Afvalinfolijn), Edam-Volendam (iCalendar, 1 January), Nissewaard (Reinis), Veere (ZRD), Capelle aan den IJssel (Irado: no pickups listed), Texel (HVC lists no calendar) | None to a question to the collector | Mostly waiting |
| 10 | Leusden | 1 | ROVA answering for it from 1 January | Registry entry | PR #84 waits |
| 11 | Kliko Groep Container Manager | 2 | Kliko Groep's permission (its terms prohibit reuse) | Permission | Blocked: PROHIBITED |
| 12 | afvalwijzer.net (Reinigingsdienst De Liemers) | 1 | Montferland: 2027's paper published past February (its afvalwijzer is public, with written permission; `@kliko/montferland` is built and watches it nightly). Zevenaar, the same collector, is served through MijnAfvalwijzer since 18 December | Publication | Waiting |
| 13 | Straatbeeld | 1 | Permission for the app-only API, and 2027 | Permission | Blocked (draft PR #59) |

## The road to 300, in order

Ranked by what can be admitted soonest under rules that already exist: no new tolerance or exception, and no owner decision still to be taken. Each step names only what already exists in Kliko.

1. **1 January, net 0** → 271: Leusden joins (ROVA, #84, from its first day), Wijdemeren leaves (#158; its homes stay answered as Hilversum's).
2. **Omrin, 21** → 292. Harlingen passed its admission run; the others are running. Reuse is the owner's decision of 16 December.
3. **Announced 2027 on platforms Kliko reads, 2** → 294: Roermond (MijnAfvalwijzer; recheck on 28 December) and Sint-Michielsgestel (recheck on 1 January at Afvalstoffendienst's Opzet host, then a dated start there; at MijnAfvalwijzer if the calendar stays there).
4. **Publication waits, 5** → 299: Edam-Volendam (iCalendar, 1 January), Maashorst (DeAfvalApp), Landsmeer (Afvalinfolijn), Nissewaard (Reinis) and Veere (Opzet). The nightly check fails with "due" for most of them.

That is one short, and Zevenaar closes it: admitted through MijnAfvalwijzer on 18 December, outside the steps above (its calendar was found there after this road was written). Beyond that, whichever lands first:

- **Albrandswaard and Goirle, 2**, in review (#182, #186), once the owner decides on their share of empty calendars.
- **The eleven other MijnAfvalwijzer municipalities**, each as it publishes 2027 and passes the existing survey and admission.
- **Texel**, once its platform is known (personal calendar from 21 December).

Not on the road: ACV (8) and Area (5), which have no route Kliko can read (#168); Leiden and Nijkerk, whose BurgerPortaal organisation id is not published on any official page; Tynaarlo and Doetinchem until a fresh run passes.

**300 is a January figure.** Arnhem (about 171,000 people) is served through PreZero only until 2027-06-30; from 1 July ROVA collects there, and Arnhem counts again only once ROVA's calendar for it is admitted (its `upcoming` entry in `packages/rova/src/Registry.ts`, whose nightly watch fails with "due" from that day). Without that admission the count drops by one on 1 July.

The denominator falls to 341 on 1 January, so 300 is 88% of municipalities. Beyond 300 the remaining large gains need a collector's cooperation, not code: ACV (8, 364,000 people) and Area Reiniging (5, 253,000), both Ximmio tenants Kliko cannot read today; then BurgerPortaal's Groningen and Utrecht (625,000 together), which wait on the owner.

## Clusters asked about, checked

- **Area Reiniging: 5.** Coevorden, Emmen and Hoogeveen; De Wolden's calendar; Borger-Odoorn from 1 January 2027 ([CVDR763443](https://lokaleregelgeving.overheid.nl/CVDR763443/1), verified). Its web calendar reads Ximmio, whose answer to Area's code is 164; its [disclaimer](https://www.area-afval.nl/disclaimer) forbids reuse without written permission (verified).
- **ACV: 8.** Ede, Renkum, Scherpenzeel, Wageningen, Veenendaal, Renswoude, and from 1 January Utrechtse Heuvelrug and Wijk bij Duurstede ([ACV](https://www.acv-groep.nl/), [ACV 2027](https://www.acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op), verified). 2027 is published there.
- **Kliko Groep: 2.** Maassluis and Oude IJsselstreek (verified on both municipal pages); Ouder-Amstel's portal is also Kliko Groep's, behind a login, but Ouder-Amstel is served through Cyclus. Its terms prohibit reuse (wave 1).
- **Montferland: 1.** Montferland's afvalwijzer (`montferland.afvalwijzer.net`) is public, no login (verified 17 December 2026); Kliko reads it, but most homes' 2027 paper stops in February. Zevenaar shares the collector, Reinigingsdienst De Liemers, but its calendar is on MijnAfvalwijzer, where Kliko serves it since 18 December (admitted at 30 homes, twice).
- **Other Scoop deployments: none found.** Scoop's own case list names only Reinis ([scoop.systems](https://scoop.systems/nl/cases)); Reinis already serves Voorne aan Zee, and Nissewaard waits on 2027.
- **More GSD installations: 1 confirmed, leads for more.** Zoetermeer's GSD portal (Afvalinzicht) is live, but the municipality's page points to MijnAfvalwijzer, where Kliko now serves it (#151). GSD's site certificate names 15 municipal subdomains. Each municipality's own page was read on 17 December 2026 (see the inventory data): only Bergen (L) (served on GSD), Landsmeer (on GSD, 2027 not yet published, watched) and Gennep (Remondis's 2026 calendar; Dar from 1 January) link a GSD portal as their calendar, and Cranendonck links one for requests only. The others link another calendar Kliko already reads; Texel links none yet (its own page from 21 December); for "blink", Helmond's and Deurne's pages link DeAfvalApp and Blink's Ximmio calendar; Kampen's site refused the read (403); "md" is not resolved (neither Midden-Drenthe nor Midden-Delfland links GSD). No GSD admission candidate came out of it.
- **Municipal iCalendar: 1 more.** Edam-Volendam, whose 2027 file appears on 1 January. No other municipality among the 72 publishes its own per-address file; Nijkerk publishes one PDF for the whole municipality.

## No new multi-municipality platform

Every platform under the 72 is either one Kliko reads or one already assessed in wave 1 (Kliko Groep, afvalwijzer.net, Straatbeeld). The one shared pattern worth naming is **Ximmio's signed module** behind ACV's and Area's own calendar pages: 13 municipalities whose data sits on a platform Kliko already reads, out of reach only because the tenant codes answer 164 to plain requests. Whether to use the module route is the owner's decision, and should be asked of ACV and Area first.

## Keeping this up to date

Edit `docs/inventory/municipalities.json` (research columns, with `checked` and `source`), then run `bun run inventory`. Kliko's own columns follow the registries by themselves; the test fails until the page is regenerated.
