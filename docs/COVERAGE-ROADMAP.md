# Road to 300

Where Kliko's next municipalities come from, ranked by how many each step unlocks, for how little new code and risk. The per-municipality facts, with sources, are in [INVENTORY.md](INVENTORY.md); this page is the plan on top of it. Written 17 December 2026 against main `45849e0`.

## Baseline

- **342 municipalities in 2026, 341 from 1 January 2027.** CBS's "Gebieden in Nederland 2027" (86438NED) drops Wijdemeren (1696): the Wet of 8 July 2026 ([Stb. 2026, 208](https://zoek.officielebekendmakingen.nl/stb-2026-208.html)) adds all of it to Hilversum. No code is new; eight names gain ISO province suffixes ("Bergen (LI)").
- **Kliko serves 253** (README count), which includes five dated starts that serve from a date in January 2027 (De Bilt, Houten, Gennep, Best, Oisterwijk). The inventory calls those `future-dated`, so its own counts are 246 admitted, 2 partial (Rotterdam and Terneuzen, whose calendars list some addresses only), 6 future-dated (the five and Leusden's announced move), 81 known to a platform Kliko reads but not admitted, 7 on a platform Kliko does not read, 0 unknown.
- **89 municipalities are not served today** (88 after Wijdemeren goes), home to about 4.3 million people. Every one of them now has a named collector and platform; the biggest are Utrecht, Groningen, Breda, Zoetermeer, Leiden, Leeuwarden, Ede and Emmen.

## Clusters, ranked

| # | Cluster | Municipalities | What unlocks it | Effort | Status |
| --- | --- | ---: | --- | --- | --- |
| 1 | Omrin | 21 | The Omrin live test admitting them (SDK built; the owner's decision of 16 December covers reuse) | Admission runs only | In progress (wave 6 streams 1 and 2); Nunspeet still has to be added to the registry |
| 2 | MijnAfvalwijzer | 20 | Each municipality publishing 2027 on MijnAfvalwijzer, then a `KLIKO_LIVE_CODES` survey and admission | Registry entries only | Waiting: 13 showed no 2027 in Kliko's survey of 14 December (2 to 4 homes each); Barneveld, Aa en Hunze and Leiderdorp are left out for gaps over 1 in 30; Lansingerland, Baarle-Nassau, Alphen-Chaam and Beesel not surveyed yet |
| 3 | BurgerPortaal | 11 | Admission runs: BAR (3), Breda with Moerdijk and Altena (3), Goirle with BAT (1); organisation ids for Leiden and Nijkerk from an official page; owner decisions for Groningen and Utrecht | Registry entries, two organisations to identify | BAR and Breda in progress (wave 6 stream 3) |
| 4 | ACV (Ximmio tenant) | 8 | A readable source: Ximmio answers ACV's company code with 164 to Kliko's requests; ACV's own page loads a Ximmio module script | ACV's cooperation, or an owner decision on the module endpoint | Blocked; 2027 is published at ACV |
| 5 | GAD (Opzet) | 7 (6 from 2027) | GAD publishing 2027 in its API | None: lift the exclusions after the live test | Waiting (wave 6 stream 5) |
| 6 | Area Reiniging (Ximmio tenant) | 5 | Area's written permission (its disclaimer forbids reuse without it) and a readable source (its code answers 164) | Permission first | Blocked: PERMISSION_REQUIRED |
| 7 | Dated starts | 5 | Nothing: served from their dates | None | Counted in 253 already |
| 8 | Static calendars | 3 | Haaksbergen: Twente Milieu publishing it in its API; Vlieland: one image per year for the island; Weert: a weekday table per neighbourhood | Manual or rules, owner's call | Low value per effort |
| 9 | Singles on platforms Kliko reads | 8 | Publication or a recheck: Maashorst (DeAfvalApp), Landsmeer (Afvalinfolijn), Edam-Volendam (iCalendar, 1 January), Nissewaard (Reinis), Veere (ZRD), Zundert (Saver), Capelle aan den IJssel (Irado: no pickups listed), Texel (HVC lists no calendar) | None to a question to the collector | Mostly waiting |
| 10 | Leusden | 1 | ROVA answering for it from 1 January | Registry entry | PR #84 waits |
| 11 | Kliko Groep Container Manager | 2 | Kliko Groep's permission (its terms prohibit reuse) | Permission | Blocked: PROHIBITED |
| 12 | afvalwijzer.net (Reinigingsdienst De Liemers) | 2 | An open source: Montferland's calendar is behind a login with an app token; Zevenaar is probably the same (hypothesis: its site answers 403) | Permission and access | Blocked |
| 13 | Straatbeeld | 1 | Permission for the app-only API, and 2027 | Permission | Blocked (draft PR #59) |

## The road to 300, in order

Each step names only what already exists in Kliko, so no new platform is needed to reach 300.

1. **Omrin, 21** → 274. Admissions in flight.
2. **BurgerPortaal BAR, Breda (with Moerdijk and Altena) and Goirle, 7** → 281. Admissions in flight or one entry away.
3. **Publication waits, 12**: GAD's six (Wijdemeren is Hilversum from 1 January), Maashorst, Landsmeer, Edam-Volendam, Nissewaard, Veere, Zundert → 293. The nightly check already fails with "due" for some of them; the rest need a recheck after publication.
4. **Leusden, 1** → 294, from 1 January.
5. **MijnAfvalwijzer, 6 of 20** → 300, as municipalities publish 2027. Twenty are waiting; Kliko needs six of them, each through the existing survey and admission.

**300 is a January figure.** Arnhem (about 171,000 people) is served through PreZero only until 2027-06-30; from 1 July ROVA collects there, and Arnhem counts again only once ROVA's calendar for it is admitted (its `upcoming` entry in `packages/rova/src/Registry.ts`, whose nightly watch fails with "due" from that day). Without that admission the count drops by one on 1 July.

The denominator falls to 341 on 1 January, so 300 is 88% of municipalities. Beyond 300 the remaining large gains need a collector's cooperation, not code: ACV (8, 364,000 people) and Area Reiniging (5, 253,000), both Ximmio tenants Kliko cannot read today; then BurgerPortaal's Groningen and Utrecht (625,000 together), which wait on the owner.

## Clusters asked about, checked

- **Area Reiniging: 5.** Coevorden, Emmen and Hoogeveen; De Wolden's calendar; Borger-Odoorn from 1 January 2027 ([CVDR763443](https://lokaleregelgeving.overheid.nl/CVDR763443/1), verified). Its web calendar reads Ximmio, whose answer to Area's code is 164; its [disclaimer](https://www.area-afval.nl/disclaimer) forbids reuse without written permission (verified).
- **ACV: 8.** Ede, Renkum, Scherpenzeel, Wageningen, Veenendaal, Renswoude, and from 1 January Utrechtse Heuvelrug and Wijk bij Duurstede ([ACV](https://www.acv-groep.nl/), [ACV 2027](https://www.acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op), verified). 2027 is published there.
- **Kliko Groep: 2.** Maassluis and Oude IJsselstreek (verified on both municipal pages); Ouder-Amstel's portal is also Kliko Groep's, behind a login, but Ouder-Amstel is served through Cyclus. Its terms prohibit reuse (wave 1).
- **Montferland: 1, perhaps 2.** Montferland's afvalwijzer.net login (verified); Zevenaar shares the collector, Reinigingsdienst De Liemers, and probably the system (hypothesis).
- **Other Scoop deployments: none found.** Scoop's own case list names only Reinis ([scoop.systems](https://scoop.systems/nl/cases)); Reinis already serves Voorne aan Zee, and Nissewaard waits on 2027.
- **More GSD installations: 1 confirmed, leads for more.** Zoetermeer's GSD portal (Afvalinzicht) is live while the municipality's page points to MijnAfvalwijzer; which one is current is to be asked. GSD's site certificate names 15 municipal subdomains. Each municipality's own page was read on 17 December 2026 (see the inventory data): only Bergen (L) (served on GSD), Landsmeer (on GSD, 2027 not yet published, watched) and Gennep (Remondis's 2026 calendar; Dar from 1 January) link a GSD portal as their calendar, and Cranendonck links one for requests only. The others link another calendar Kliko already reads; Texel links none yet (its own page from 21 December); for "blink", Helmond's and Deurne's pages link DeAfvalApp and Blink's Ximmio calendar; Kampen's site refused the read (403); "md" is not resolved (neither Midden-Drenthe nor Midden-Delfland links GSD). No GSD admission candidate came out of it.
- **Municipal iCalendar: 1 more.** Edam-Volendam, whose 2027 file appears on 1 January. No other municipality among the 89 publishes its own per-address file; Nijkerk publishes one PDF for the whole municipality.

## No new multi-municipality platform

Every platform under the 89 is either one Kliko reads or one already assessed in wave 1 (Kliko Groep, afvalwijzer.net, Straatbeeld). The one shared pattern worth naming is **Ximmio's signed module** behind ACV's and Area's own calendar pages: 13 municipalities whose data sits on a platform Kliko already reads, out of reach only because the tenant codes answer 164 to plain requests. Whether to use the module route is the owner's decision, and should be asked of ACV and Area first.

## Keeping this up to date

Edit `docs/inventory/municipalities.json` (research columns, with `checked` and `source`), then run `bun run inventory`. Kliko's own columns follow the registries by themselves; the test fails until the page is regenerated.
