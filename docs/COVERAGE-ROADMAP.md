# Road to 300

Where Kliko's next municipalities come from, ranked by how many each step unlocks, for how little new code and risk. The per-municipality facts, with sources, are in [INVENTORY.md](INVENTORY.md); this page is the plan on top of it. Written 17 December 2026 against main `45849e0`; refreshed on 17 December against main `b4a7ae8`, at 270 served, and on 18 December against `234566ba` at 274 (after Zundert, #250, and Zevenaar, #259, joined and Oost Gelre, #223, was left out).

## Baseline

- **342 municipalities in 2026, 341 from 1 January 2027.** CBS's "Gebieden in Nederland 2027" (86438NED) drops Wijdemeren (1696): the Wet of 8 July 2026 ([Stb. 2026, 208](https://zoek.officielebekendmakingen.nl/stb-2026-208.html)) adds all of it to Hilversum. No code is new; eight names gain ISO province suffixes ("Bergen (LI)").
- **Kliko serves 274** (README count): 267 for every address, 3 partial (Rotterdam, Borsele and Terneuzen, whose calendars list some addresses only) and 4 dated starts that serve from a date in January 2027 (Houten, Gennep, Best, Oisterwijk). De Bilt and Leusden are announced moves to ROVA from 1 January, not yet routed.
- **68 municipalities are not served today**, about 3.1 million people: 19 Omrin municipalities in admission, De Bilt and Leusden from 1 January, and 47 classified in the per-municipality audit of 18 December (one ready for verification from 21 December, 22 waiting for publication (three of them, Utrecht, Groningen and Montferland, on an owner's decision first), 5 needing investigation, 19 not feasible now; none a small code change away). The biggest are Utrecht, Groningen, Leiden, Ede and Emmen.
- **Wijdemeren leaves the count after 1 January.** It joins Hilversum, which GAD also serves; draft #158 drops it from GAD's `served` once PDOK and GAD give its addresses Hilversum's code. Its homes stay answered, as Hilversum's.

## Clusters, ranked

| # | Cluster | Municipalities | What unlocks it | Effort | Status |
| --- | --- | ---: | --- | --- | --- |
| 1 | Omrin | 19 | The Omrin live test admitting them (SDK built; the owner's decision of 16 December covers reuse) | Admission runs only | In progress (G1): Harlingen and Leeuwarden served; Nunspeet still has to be added to the registry |
| 2 | MijnAfvalwijzer | 15 | Each municipality publishing 2027 on MijnAfvalwijzer, then a `KLIKO_LIVE_CODES` survey and admission | Registry entries only | Aa en Hunze, Stadskanaal, Zoetermeer, Midden-Groningen and Oss are served (#151, #174, #175). Bladel, Alphen-Chaam, Baarle-Nassau and Beesel are served since 20 December (30 homes, twice each). Roermond announced 2027 for 28 December at the latest (#166). Sint-Michielsgestel moves to Afvalstoffendienst (Opzet) on 1 January; on 17 December 0 of 28 homes had 2027 on MijnAfvalwijzer and Afvalstoffendienst knew none of 30 addresses. Out after admission runs: Tynaarlo (a page with a town-less heading and no day is unreadable, 1 in 30 on 21 December) and Doetinchem (5 of 26 homes without 2027). No 2027 yet: Lopik, Oegstgeest, Lansingerland, Veendam; no announcement: Barneveld, Leiderdorp, Boxtel |
| 3 | BurgerPortaal | 4 | Nijkerk: consistent 2027 data (recheck from 21 December); Utrecht and Groningen: the owner's decision; Leiden: its organisation id, not published on any official page | Rechecks; owner decisions | Breda, Altena, Moerdijk, Barendrecht, Albrandswaard, Ridderkerk and Goirle served |
| 4 | ACV (Ximmio tenant) | 8 | A readable source: Ximmio answers ACV's company code with 164 to unsigned requests; ACV's own page loads Ximmio's module, which signs every request with a built-in secret | ACV's or Ximmio's cooperation (a key for Kliko) | Blocked: technically inaccessible (signed module). The Home Assistant integrations' unsigned requests are refused too (`status: false`, by size the same answer as 164; 20 December). 2027 is published at ACV. No other route: every municipal page links only ACV's module and app (#168) |
| 5 | GAD (Opzet) | 7 (6 from 2027) | Done | None | Served since #159; Wijdemeren goes after 1 January (#158) |
| 6 | Area Reiniging (Ximmio tenant) | 5 | A readable source: its code answers 164 to Kliko's unsigned requests, and the Home Assistant integrations' are refused too (`status: false`, by size the same answer as 164; 20 December) | Registry entry and admission once the code answers | Blocked technically only. PERMISSION_REQUIRED (its disclaimer forbids reuse without written permission); proceeding is the owner's decision of 20 December 2026, and the collector comes out if Area objects. Rechecked by hand (one `0000ZZ` lookup per host). No other route: the municipal pages link only Area's form and app (#168) |
| 7 | Dated starts | 4 | Nothing: served from their dates | None | Counted in 274 already; De Bilt is an announced move again (18 December) |
| 8 | Static calendars | 3 | Haaksbergen: Twente Milieu publishing it in its API; Vlieland: one image per year for the island; Weert: a weekday table per neighbourhood | Manual or rules, owner's call | Low value per effort |
| 9 | Singles on platforms Kliko reads | 7 | Publication or a recheck: Maashorst (DeAfvalApp), Landsmeer (Afvalinfolijn), Edam-Volendam (iCalendar, 1 January), Nissewaard (Reinis), Veere (ZRD), Capelle aan den IJssel (Irado: no pickups listed), Texel (HVC lists no calendar) | None to a question to the collector | Mostly waiting |
| 10 | Leusden | 1 | ROVA answering for it from 1 January | Registry entry | PR #84 waits |
| 11 | Kliko Groep Container Manager | 2 | Done: the owner's decision of 20 December 2026 to proceed despite the portal's terms, and to serve both as `unlisted` (unknown addresses and units told so, an empty calendar "check with your collector") | None | Served as `unlisted` from 20 December, each admitted by a fresh 30-home run (`packages/klikogroep/VERIFICATION.md`); not in the 274 above |
| 12 | afvalwijzer.net (Reinigingsdienst De Liemers) | 1 | Montferland: 2027's paper published past February (its afvalwijzer is public, with written permission; `@kliko/montferland` is built and watches it nightly). Zevenaar, the same collector, is served through MijnAfvalwijzer since 18 December | Publication | Waiting |
| 13 | Straatbeeld | 1 | Drimmelen publishing 2027 in Straatbeeld (permission settled: the owner's decision of 14 December, confirmed on 20 December by the Home Assistant precedent; no terms published) | Publication | Waiting: `@kliko/straatbeeld` (#59) lists Drimmelen as left out and its nightly watch fails with "due" once a home lists 2027 (2026 only on 20 December) |

## The road to 300, in order

Ranked by what can be admitted soonest under rules that already exist: no new tolerance or exception, and no owner decision still to be taken. Each step names only what already exists in Kliko.

1. **Omrin, 19** → 293. Admissions in flight (Harlingen and Leeuwarden are served); reuse is the owner's decision of 16 December.
2. **Nijkerk, 1** → 294. The registry entry and its week-pattern oracle exist; BurgerPortaal's 2027 data disagreed between runs on 17 and 18 December, so it is rechecked from 21 December.
3. **1 January, net +1** → 295: De Bilt and Leusden join (ROVA; both `upcoming` today, Leusden through #84), Wijdemeren leaves (#158; its homes stay answered as Hilversum's).
4. **Dated publication, 3** → 298: Roermond (MijnAfvalwijzer, 2027 announced by 28 December), Edam-Volendam (iCalendar, 1 January), Sint-Michielsgestel (Afvalstoffendienst from 1 January).

That is two short. They come from whichever lands first: the waits the nightly check turns "due" (Nissewaard, Maashorst, Veere, Landsmeer, Drimmelen), a MijnAfvalwijzer survey, or Oost Gelre once ROVA answers for its addresses again (its watch fails when it does). Utrecht and Groningen wait on the owner's decision first; Montferland counts only from February, and after that decision: the owner's, on how to answer the about 1 in 6 real addresses its afvalwijzer refuses.

The MijnAfvalwijzer surveys, each a registry line once 2027 is out: Lansingerland, Barneveld, Doetinchem, Boxtel, Veendam, Leiderdorp, Oegstgeest and Lopik.

Owner decisions first: Utrecht (its 2026-only homes), Groningen (its share of tree- and chemical-only calendars) and Montferland (the real addresses its afvalwijzer refuses); together about 662,000 people.

Needs investigation first: Leiden (organisation id not published), Oost Gelre (ROVA's address API refuses its addresses since 18 December, while ROVA still lists it), Capelle aan den IJssel (Irado lists no pickups), Tynaarlo (pages with a town-less heading and no day), Texel (platform from 21 December).

Not on the road: ACV (8) and Area (5), whose Ximmio codes answer 164 to unsigned requests (#168; Area's terms are settled by the owner's decision of 20 December); Weert, Vlieland and Haaksbergen, which publish no per-address calendar Kliko can read.

**300 is a first-half figure.** Arnhem (about 171,000 people) is served through PreZero only until 2027-06-30; from 1 July ROVA collects there, and Arnhem counts again only once ROVA's calendar for it is admitted (its `upcoming` entry in `packages/rova/src/Registry.ts`, whose nightly watch fails with "due" from that day). Without that admission the count drops by one on 1 July.

The denominator falls to 341 on 1 January, so 300 is 88% of municipalities. Beyond 300 the remaining large gains need a collector's cooperation, not code: ACV (8, 364,000 people) and Area Reiniging (5, 253,000), both Ximmio tenants Kliko cannot read today; then BurgerPortaal's Groningen and Utrecht (625,000 together), which wait on the owner.

## Clusters asked about, checked

- **Area Reiniging: 5.** Coevorden, Emmen and Hoogeveen; De Wolden's calendar; Borger-Odoorn from 1 January 2027 ([CVDR763443](https://lokaleregelgeving.overheid.nl/CVDR763443/1), verified). Its web calendar reads Ximmio, whose answer to Area's code is 164; the Home Assistant integrations' requests are refused too (`status: false`, by size the same answer as 164; 20 December); its [disclaimer](https://www.area-afval.nl/disclaimer) forbids reuse without written permission (re-read 20 December), and proceeding is the owner's decision of 20 December 2026 (PERMISSION_REQUIRED; the collector comes out if Area objects).
- **ACV: 8.** Ede, Renkum, Scherpenzeel, Wageningen, Veenendaal, Renswoude, and from 1 January Utrechtse Heuvelrug and Wijk bij Duurstede ([ACV](https://www.acv-groep.nl/), [ACV 2027](https://www.acv-groep.nl/vanaf-2027-halen-wij-jouw-afval-op), verified). 2027 is published there.
- **Kliko Groep: 2.** Maassluis and Oude IJsselstreek (verified on both municipal pages); Ouder-Amstel's portal is also Kliko Groep's, behind a login, but Ouder-Amstel is served through Cyclus. Its terms prohibit automated reuse; proceeding is the owner's decision of 20 December 2026, and both are served as `unlisted` since that day (`packages/klikogroep/VERIFICATION.md`).
- **Montferland: 1.** Montferland's afvalwijzer (`montferland.afvalwijzer.net`) is public, no login (verified 17 December 2026); Kliko reads it, but most homes' 2027 paper stops in February. Zevenaar shares the collector, Reinigingsdienst De Liemers, but its calendar is on MijnAfvalwijzer, where Kliko serves it since 18 December (admitted at 30 homes, twice).
- **Other Scoop deployments: none found.** Scoop's own case list names only Reinis ([scoop.systems](https://scoop.systems/nl/cases)); Reinis already serves Voorne aan Zee, and Nissewaard waits on 2027.
- **More GSD installations: 1 confirmed, leads for more.** Zoetermeer's GSD portal (Afvalinzicht) is live, but the municipality's page points to MijnAfvalwijzer, where Kliko now serves it (#151). GSD's site certificate names 15 municipal subdomains. Each municipality's own page was read on 17 December 2026 (see the inventory data): only Bergen (L) (served on GSD), Landsmeer (on GSD, 2027 not yet published, watched) and Gennep (Remondis's 2026 calendar; Dar from 1 January) link a GSD portal as their calendar, and Cranendonck links one for requests only. The others link another calendar Kliko already reads; Texel links none yet (its own page from 21 December); for "blink", Helmond's and Deurne's pages link DeAfvalApp and Blink's Ximmio calendar; Kampen's site refused the read (403); "md" is not resolved (neither Midden-Drenthe nor Midden-Delfland links GSD). No GSD admission candidate came out of it.
- **Municipal iCalendar: 1 more.** Edam-Volendam, whose 2027 file appears on 1 January. No other municipality among the 68 publishes its own per-address file; Nijkerk publishes one PDF for the whole municipality.

## No new multi-municipality platform

Every platform under the 68 is either one Kliko reads or one already assessed in wave 1 (Kliko Groep, afvalwijzer.net, Straatbeeld). The one shared pattern worth naming is **Ximmio's 164 to unsigned requests** for ACV's and Area's codes: 13 municipalities whose data sits on a platform Kliko already reads. ACV's page uses Ximmio's signed module; Area's page still sends unsigned requests, and why Ximmio refuses Kliko's is not established. The Home Assistant integrations' requests are refused too (`status: false`, by size the same answer as 164; 20 December). Kliko does not reproduce a signature or key taken from a page; ACV needs its own or Ximmio's cooperation, and Area only a code that answers (its terms are settled by the owner's decision of 20 December).

## Keeping this up to date

Edit `docs/inventory/municipalities.json` (research columns, with `checked` and `source`), then run `bun run inventory`. Kliko's own columns follow the registries by themselves; the test fails until the page is regenerated.
