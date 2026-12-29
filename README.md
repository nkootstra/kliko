# Kliko

Kliko is a remote [MCP](https://modelcontextprotocol.io) server that tells AI assistants when your bins are collected, for <!-- count:municipalities -->309<!-- /count --> Dutch municipalities, from collectors such as HVC, Dar, Cyclus, ROVA, Circulus, Twente Milieu, Meerlanden and Avalex, and municipalities that run their own calendar, such as Den Haag, Amsterdam and Maastricht (see [Coverage](#coverage)). Ask Claude, Grok, Dot or any other MCP client "which bin goes out tonight?" and it answers from the collector's official calendar.

It runs on Cloudflare Workers and you can host your own copy in about ten minutes. [Alchemy](https://alchemy.run) does the deploying from GitHub Actions, and you keep the credentials in GitHub repository secrets.

## Key features

- **Six read-only tools**: upcoming pickups, pickups on a date, the next pickup of a type, a monthly calendar, address lookup, and "which bins go out tonight".
- **Works with any client**: every MCP protocol revision from 2025-03-26 to 2026-07-28, served statelessly. Requests can land on any Cloudflare location and keep working across deploys.
- **Only proven municipalities**: a municipality is listed only after random addresses there resolved and had next year's pickups. An address only ever goes to the collector that serves its municipality (on a dated switch, the one that serves it on the days asked about).
- **Polite upstream**: answers come from an encrypted KV cache, so a repeated question doesn't reach the collector's API.
- **Private by design**: the cache stores no postcode or house number in plain text, and the server logs no addresses.
- **<!-- count:platforms -->17<!-- /count --> platforms, one answer**: many collectors run their calendar on [Ximmio](https://www.ximmio.com) or on the Opzet calendar platform, many municipalities publish theirs on [MijnAfvalwijzer](https://www.mijnafvalwijzer.nl), [ROVA](https://www.rova.nl) runs its own for <!-- count:ROVA -->21<!-- /count --> municipalities, [Circulus](https://www.circulus.nl) its own for <!-- count:Circulus -->13<!-- /count -->, [Rd4](https://www.rd4.nl) runs one for South Limburg (its ten municipalities, and Maastricht, Meerssen and Valkenburg aan de Geul), [DeAfvalApp](https://www.deafvalapp.nl) carries <!-- count:DeAfvalApp -->4<!-- /count --> municipalities, GSD's Afvalinfolijn carries Bergen (L) and Oosterhout, [Irado](https://www.irado.nl) runs its own for Schiedam, Vlaardingen and Capelle aan den IJssel, [Reinis](https://reinis.nl) its own for Voorne aan Zee, [Omrin](https://www.omrin.nl) its own for <!-- count:Omrin -->18<!-- /count --> in Friesland, Groningen and Gelderland, Afvalhulp carries Terneuzen, 21south's [BurgerPortaal](https://21burgerportaal.mendixcloud.com) carries <!-- count:BurgerPortaal -->18<!-- /count -->, among them RMN's municipalities, Assen, Tilburg and Breda, [Kliko Groep](https://www.klikogroep.nl)'s Container Manager residents' portals carry Maassluis and Oude IJsselstreek, Amsterdam publishes its collection rules as [open data](https://api.data.amsterdam.nl/v1/docs/datasets/afvalwijzer.html), and Borsele and Goes publish their own calendar file per address. Kliko has an SDK for each, picks the right one from the address, and the tools answer the same way whichever it was. Another collector on any of them is one registry entry; another platform is one more SDK.
- **Open or personal**: an open server by default. An optional owner token gives you a default address and no rate limit.

## Quick start

A public Kliko runs at `https://kliko.kootstra.io/mcp`. It is free, read-only, needs no account and allows 30 tool calls a minute per IP. Paste this into your coding agent (Claude Code, Codex, Gemini CLI, opencode, Cursor and others):

```text
Read https://raw.githubusercontent.com/nkootstra/kliko/main/INSTALL.md and follow it to connect the Kliko MCP server.
```

[`INSTALL.md`](INSTALL.md) tells the agent which command its client needs and how to check the connection. To add it yourself, see [Connecting a client](#connecting-a-client). In Claude or ChatGPT, add a custom connector with that URL.

## Contents

- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Coverage](#coverage)
  - [Find your municipality](#find-your-municipality)
- [Tools](#tools)
- [Connecting a client](#connecting-a-client)
- [Self-hosting](#self-hosting)
  - [1. Fork and clone](#1-fork-and-clone)
  - [2. Create a Cloudflare API token](#2-create-a-cloudflare-api-token)
  - [3. Add GitHub secrets](#3-add-github-secrets)
  - [4. Deploy](#4-deploy)
  - [Pull request previews](#pull-request-previews)
  - [Deploying from your laptop](#deploying-from-your-laptop)
- [Configuration reference](#configuration-reference)
- [Local development](#local-development)
- [Auth model](#auth-model)
- [Caching and privacy](#caching-and-privacy)
- [Rate limiting](#rate-limiting)
- [Architecture](#architecture)
- [Scripts](#scripts)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)
- [License](#license)

## How it works

```
MCP client ──HTTPS──▶ Cloudflare Worker (/mcp)
                         │  bearer check, guest rate limit
                         ▼
                      Tool handler ──▶ Calendar (@kliko/core)
                                         ├─ KV cache (hashed keys, encrypted values)
                                         ├─ PDOK (@kliko/pdok): postcode → municipality
                                         └─ the one collector serving that municipality
                                              ├─ Ximmio tenants (@kliko/ximmio)
                                              ├─ Opzet deployments (@kliko/opzet)
                                              ├─ MijnAfvalwijzer pages (@kliko/mijnafvalwijzer)
                                              ├─ ROVA's calendar API (@kliko/rova)
                                              ├─ Circulus's calendar site (@kliko/circulus)
                                              ├─ Amsterdam's open data (@kliko/amsterdam)
                                              ├─ Rd4's calendar API (@kliko/rd4)
                                              ├─ DeAfvalApp's data service (@kliko/deafvalapp)
                                              ├─ GSD's Afvalinfolijn API (@kliko/afvalinfolijn)
                                              ├─ Irado's calendar endpoint (@kliko/irado)
                                              ├─ Reinis's calendar site (@kliko/reinis)
                                              ├─ 21south's BurgerPortaal API (@kliko/burgerportaal)
                                              ├─ Omrin's calendar form (@kliko/omrin)
                                              ├─ Afvalhulp's calendar site (@kliko/mijnafvalhulp)
                                              ├─ municipal calendar files (@kliko/icalendar)
                                              ├─ Kliko Groep's residents' portals (@kliko/klikogroep)
                                              ├─ Montferland's afvalwijzer site (@kliko/montferland)
                                              └─ Straatbeeld's calendar API (@kliko/straatbeeld)
```

A tool call carries an address (postcode and house number). The `Calendar` asks [PDOK](https://www.pdok.nl), the government's address register, which municipality the postcode is in, and sends the address only to the collector that serves that municipality, on whichever platform it runs. The tools never take a provider parameter. A municipality no collector serves, or one Kliko leaves out, gets a clear "not covered" answer with the reason. If PDOK is down, no collector is asked. The Worker returns plain JSON: dates in `Europe/Amsterdam`, the waste type, an English label plus the Dutch term to quote as is (`dutch_name`), the number of days from today, which collector serves the address, and the last day its calendar is published for (`calendar_known_until`).

## Coverage

<!-- coverage:start (generated from the provider registries; run `bun run coverage`) -->

Kliko answers for 309 municipalities through 118 collectors on 17 platforms (Ximmio: 14, Opzet: 30, MijnAfvalwijzer: 45, ROVA: 1, Circulus: 1, Amsterdam open data: 1, Rd4: 3, DeAfvalApp: 4, Afvalinfolijn: 2, Irado: 3, Reinis: 1, BurgerPortaal: 6, Omrin: 1, Afvalhulp: 1, iCalendar: 2, Straatbeeld: 1, Kliko Groep: 2), last verified on 2026-12-11, 2026-12-12, 2026-12-13, 2026-12-14, 2026-12-15, 2026-12-16, 2026-12-17, 2026-12-18, 2026-12-20, 2026-12-21, 2026-12-22, 2026-12-23, 2026-12-24, 2026-12-25, 2026-12-27.

### Find your municipality

Each province lists all its municipalities, including the ones Kliko does not cover.

| Province | Covered | Municipalities |
| --- | ---: | ---: |
| [Drenthe](#drenthe) | 12 | 12 |
| [Flevoland](#flevoland) | 6 | 6 |
| [Fryslân](#fryslân) | 15 | 18 |
| [Gelderland](#gelderland) | 42 | 51 |
| [Groningen](#groningen) | 9 | 10 |
| [Limburg](#limburg) | 28 | 31 |
| [Noord-Brabant](#noord-brabant) | 54 | 56 |
| [Noord-Holland](#noord-holland) | 41 | 44 |
| [Overijssel](#overijssel) | 24 | 25 |
| [Utrecht](#utrecht) | 19 | 26 |
| [Zeeland](#zeeland) | 12 | 13 |
| [Zuid-Holland](#zuid-holland) | 47 | 50 |

### Drenthe

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Aa en Hunze | Yes | [Gemeente Aa en Hunze](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Assen | Yes | [Gemeente Assen](https://21burgerportaal.mendixcloud.com/p/assen/landing/) | BurgerPortaal |
| Borger-Odoorn | From 2027-01-01 | [Area Reiniging](https://www.area-afval.nl/afvalkalender) (from 2027-01-01) | Ximmio |
| Coevorden | Yes | [Area Reiniging](https://www.area-afval.nl/afvalkalender) | Ximmio |
| De Wolden | Yes | [Area Reiniging](https://www.area-afval.nl/afvalkalender) | Ximmio |
| Emmen | Yes | [Area Reiniging](https://www.area-afval.nl/afvalkalender) | Ximmio |
| Hoogeveen | Yes | [Area Reiniging](https://www.area-afval.nl/afvalkalender) | Ximmio |
| Meppel | Yes | [Gemeente Meppel](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Midden-Drenthe | Yes | [Gemeente Midden-Drenthe](https://www.middendrenthe.nl/afval/ophaaldagen-afval) | MijnAfvalwijzer |
| Noordenveld | Yes | [Gemeente Noordenveld](https://www.noordenveld.nl/ophaaldagen-afval) | MijnAfvalwijzer |
| Tynaarlo | Yes | [Gemeente Tynaarlo](https://www.tynaarlo.nl/afval/afvalinzameling) | MijnAfvalwijzer |
| Westerveld | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |

### Flevoland

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Almere | Yes | [Gemeente Almere](https://www.almere.nl/afval/afvalkalender) | Ximmio |
| Dronten | Yes | [Gemeente Dronten](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Lelystad | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Noordoostpolder | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Urk | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Zeewolde | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |

### Fryslân

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Achtkarspelen | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Ameland | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Dantumadiel | Yes | [Ôffalkalinder](https://offalkalinder.nl) | Opzet |
| De Fryske Marren | Yes | [Gemeente De Fryske Marren](https://afvalkalender.defryskemarren.nl) | Opzet |
| Harlingen | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Heerenveen | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Leeuwarden | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Noardeast-Fryslân | Yes | [Ôffalkalinder](https://offalkalinder.nl) | Opzet |
| Ooststellingwerf | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Opsterland | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Schiermonnikoog | No ([why](#left-out-and-why)) | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Smallingerland | Yes | [Gemeente Smallingerland](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Súdwest-Fryslân | Yes | [Gemeente Súdwest-Fryslân](https://afvalkalender.sudwestfryslan.nl) | Opzet |
| Terschelling | No ([why](#left-out-and-why)) | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Tytsjerksteradiel | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Vlieland | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.vlieland.nl/afvalkalender) | |
| Waadhoeke | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Weststellingwerf | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |

### Gelderland

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Aalten | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Apeldoorn | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Arnhem | Yes | [PreZero](https://inzamelwijzer.prezero.nl) (until 2027-06-30, then ROVA) | Opzet |
| Barneveld | No ([why](#left-out-and-why)) | [Gemeente Barneveld](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Berg en Dal | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Berkelland | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Beuningen | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Bronckhorst | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Brummen | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Buren | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Culemborg | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Doesburg | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Doetinchem | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.doetinchem.nl/afval-en-milieu) | |
| Druten | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Duiven | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Ede | No ([why](#left-out-and-why)) | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| Elburg | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Epe | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Ermelo | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Harderwijk | No ([why](#left-out-and-why)) | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Hattem | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Heerde | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Heumen | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Lingewaard | Yes | [Gemeente Lingewaard](https://afvalwijzer.lingewaard.nl) | Opzet |
| Lochem | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Maasdriel | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Montferland | No ([why](#left-out-and-why)) | [Gemeente Montferland](https://montferland.afvalwijzer.net) | Montferland afvalwijzer |
| Neder-Betuwe | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Nijkerk | No ([why](#left-out-and-why)) | [Gemeente Nijkerk](https://www.nijkerk.eu/afvalkalender) | BurgerPortaal |
| Nijmegen | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Nunspeet | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Oldebroek | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Oost Gelre | No ([why](#left-out-and-why)) | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Oude IJsselstreek | Some addresses | [Gemeente Oude IJsselstreek](https://www.oude-ijsselstreek.nl/afvalportaal) (addresses in Kliko Groep's own address list) | Kliko Groep |
| Overbetuwe | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Putten | Yes | [Gemeente Putten](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Renkum | Yes | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| Rheden | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Rozendaal | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Scherpenzeel | No ([why](#left-out-and-why)) | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| Tiel | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Voorst | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Wageningen | No ([why](#left-out-and-why)) | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| West Betuwe | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| West Maas en Waal | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Westervoort | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Wijchen | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Winterswijk | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Zaltbommel | Yes | [Avri](https://www.avri.nl/nl/inwoners/afval/afvalkalender) | Ximmio |
| Zevenaar | Yes | [Reinigingsdienst De Liemers](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Zutphen | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |

### Groningen

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Eemsdelta | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Groningen | No ([why](#left-out-and-why)) | [Gemeente Groningen](https://21burgerportaal.mendixcloud.com/p/groningen/landing/) | BurgerPortaal |
| Het Hogeland | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Midden-Groningen | Yes | [Gemeente Midden-Groningen](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Oldambt | Yes | [Gemeente Oldambt](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Pekela | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |
| Stadskanaal | Yes | [Gemeente Stadskanaal](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Veendam | Yes | [Gemeente Veendam](https://www.veendam.nl/Onderwerpen/Afval/Afvalinzameling) | MijnAfvalwijzer |
| Westerkwartier | Yes | [Gemeente Westerkwartier](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Westerwolde | Yes | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin |

### Limburg

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Beek | Yes | [RWM](https://rwm.nl) | Opzet |
| Beekdaelen | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Beesel | Yes | [Gemeente Beesel](https://www.beesel.nl/inwoners/afval-en-milieu/afvalkalender) | MijnAfvalwijzer |
| Bergen (L) | Yes | [Gemeente Bergen (L)](https://bergen.afvalinfolijn.nl) | Afvalinfolijn |
| Brunssum | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Echt-Susteren | Yes | [RWM](https://rwm.nl) | Opzet |
| Eijsden-Margraten | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Gennep | From 2027-01-01 | [Dar](https://afvalkalender.dar.nl) (from 2027-01-01; Remondis until then) | Opzet |
| Gulpen-Wittem | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Heerlen | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Horst aan de Maas | No ([why](#left-out-and-why)) | [Gemeente Horst aan de Maas](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Kerkrade | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Landgraaf | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Leudal | Yes | [Gemeente Leudal](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Maasgouw | Yes | [Gemeente Maasgouw](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Maastricht | Yes | [Gemeente Maastricht](https://mijnafval.maastricht.nl/kalender) | Rd4 |
| Meerssen | Yes | [Geul en Maas](https://app.geulenmaas.nl/kalender) | Rd4 |
| Mook en Middelaar | Yes | [Dar](https://afvalkalender.dar.nl) | Opzet |
| Nederweert | Yes | [Gemeente Nederweert](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Peel en Maas | Yes | [Gemeente Peel en Maas](https://afvalkalender.peelenmaas.nl) | Opzet |
| Roerdalen | Yes | [Gemeente Roerdalen](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Roermond | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.roermond.nl/afval-inzameling) | |
| Simpelveld | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Sittard-Geleen | Yes | [RWM](https://rwm.nl) | Opzet |
| Stein | Yes | [RWM](https://rwm.nl) | Opzet |
| Vaals | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Valkenburg aan de Geul | Yes | [Geul en Maas](https://app.geulenmaas.nl/kalender) | Rd4 |
| Venlo | Yes | [Gemeente Venlo](https://www.venlo.nl/afvalkalender) | Ximmio |
| Venray | Yes | [Gemeente Venray](https://afvalkalender.venray.nl) | Opzet |
| Voerendaal | Yes | [Rd4](https://www.rd4.nl/afvalkalender) | Rd4 |
| Weert | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.weert.nl/huisvuil-duobak-en-ophaaldagen) | |

### Noord-Brabant

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| 's-Hertogenbosch | Yes | [Afvalstoffendienst](https://afvalstoffendienst.nl) | Opzet |
| Alphen-Chaam | Yes | [Gemeente Alphen-Chaam](https://www.alphen-chaam.nl/ophaaldagenafval) | MijnAfvalwijzer |
| Altena | Yes | [Gemeente Breda](https://21burgerportaal.mendixcloud.com/p/breda/landing/) | BurgerPortaal |
| Asten | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Baarle-Nassau | Yes | [Gemeente Baarle-Nassau](https://www.baarle-nassau.nl/ophaaldagenafval) | MijnAfvalwijzer |
| Bergeijk | Yes | [Gemeente Bergeijk](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Bergen op Zoom | Yes | [Saver](https://saver.nl) | Opzet |
| Bernheze | Yes | [Afvalstoffendienst](https://afvalstoffendienst.nl) | Opzet |
| Best | From 2027-01-01 | [Gemeente Best](https://afvalkalender.gemeentebest.nl) (from 2027-01-01; Best's 2026 calendar on MijnAfvalwijzer until then) | Opzet |
| Bladel | Yes | [Gemeente Bladel](https://www.bladel.nl/afvalwijzer) | MijnAfvalwijzer |
| Boekel | Yes | [Gemeente Boekel](https://www.boekel.nl/inwoners-en-ondernemers/afval-en-milieu/afvalkalender/) | DeAfvalApp |
| Boxtel | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.boxtel.nl/afval/afvalwijzer) | |
| Breda | Yes | [Gemeente Breda](https://21burgerportaal.mendixcloud.com/p/breda/landing/) | BurgerPortaal |
| Cranendonck | Yes | [Gemeente Cranendonck](https://afvalkalender.cranendonck.nl) | Opzet |
| Deurne | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Dongen | Yes | [Gemeente Dongen](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Drimmelen | Yes | [Gemeente Drimmelen](https://drimmelen.afvalkalender.straatbeeld.online) | Straatbeeld |
| Eersel | Yes | [Gemeente Eersel](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Eindhoven | Yes | [Cure](https://www.cure-afvalbeheer.nl) | MijnAfvalwijzer |
| Etten-Leur | Yes | [Afval3xBeter](https://afval3xbeter.nl) | Opzet |
| Geertruidenberg | Yes | [Gemeente Geertruidenberg](https://afval.geertruidenberg.nl) | Opzet |
| Geldrop-Mierlo | Yes | [Cure](https://www.cure-afvalbeheer.nl) | MijnAfvalwijzer |
| Gemert-Bakel | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Gilze en Rijen | Yes | [Gemeente Gilze en Rijen](https://www.gilzerijen.nl/ophaaldagenafval) | MijnAfvalwijzer |
| Goirle | Yes | [BAT (Brabants Afval Team)](https://21burgerportaal.mendixcloud.com/p/tilburg/landing/) | BurgerPortaal |
| Halderberge | Yes | [Saver](https://saver.nl) | Opzet |
| Heeze-Leende | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Helmond | Yes | [Blink](https://www.deafvalapp.nl/calendar/kalender_start.jsp) | DeAfvalApp |
| Heusden | Yes | [Afvalstoffendienst](https://afvalstoffendienst.nl) | Opzet |
| Hilvarenbeek | Yes | [Gemeente Hilvarenbeek](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Laarbeek | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Land van Cuijk | Yes | [Gemeente Land van Cuijk](https://www.gemeentelandvancuijk.nl/deafvalapp) | DeAfvalApp |
| Loon op Zand | Yes | [Gemeente Loon op Zand](https://www.loonopzand.nl/afval/afvalwijzer) | MijnAfvalwijzer |
| Maashorst | Yes | [Gemeente Maashorst](https://www.gemeentemaashorst.nl/inwoners/afval/afvalkalender/) | DeAfvalApp |
| Meierijstad | Yes | [Gemeente Meierijstad](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Moerdijk | Yes | [Gemeente Breda](https://21burgerportaal.mendixcloud.com/p/breda/landing/) | BurgerPortaal |
| Nuenen, Gerwen en Nederwetten | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Oirschot | Yes | [Gemeente Oirschot](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Oisterwijk | From 2027-01-04 | [BAT (Brabants Afval Team)](https://21burgerportaal.mendixcloud.com/p/tilburg/landing/) (from 2027-01-04; Afvalstoffendienst until then) | BurgerPortaal |
| Oosterhout | Yes | [Gemeente Oosterhout](https://afvalinzicht.nl) | Afvalinfolijn |
| Oss | Yes | [Gemeente Oss](https://www.oss.nl/inwoners/afval-1/afvalinzameling_oss.htm) | MijnAfvalwijzer |
| Reusel-De Mierden | Yes | [Gemeente Reusel-De Mierden](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Roosendaal | Yes | [Saver](https://saver.nl) | Opzet |
| Rucphen | Yes | [Saver](https://saver.nl) | Opzet |
| Sint-Michielsgestel | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.sint-michielsgestel.nl/afval/afvalwijzer) | |
| Someren | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Son en Breugel | Yes | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Ximmio |
| Steenbergen | Yes | [Saver](https://saver.nl) | Opzet |
| Tilburg | Yes | [BAT (Brabants Afval Team)](https://21burgerportaal.mendixcloud.com/p/tilburg/landing/) | BurgerPortaal |
| Valkenswaard | Yes | [Cure](https://www.cure-afvalbeheer.nl) | MijnAfvalwijzer |
| Veldhoven | Yes | [Gemeente Veldhoven](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Vught | Yes | [Afvalstoffendienst](https://afvalstoffendienst.nl) | Opzet |
| Waalre | Yes | [Gemeente Waalre](https://afvalkalender.waalre.nl) | Opzet |
| Waalwijk | Yes | [Gemeente Waalwijk](https://www.waalwijk.nl/afvalwijzer) | MijnAfvalwijzer |
| Woensdrecht | Yes | [Saver](https://saver.nl) | Opzet |
| Zundert | Yes | [Saver](https://saver.nl) | Opzet |

### Noord-Holland

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Aalsmeer | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Alkmaar | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Amstelveen | Yes | [Gemeente Amstelveen](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Amsterdam | Yes | [Gemeente Amsterdam](https://www.amsterdam.nl/afval/afvalwijzer/) | Amsterdam open data |
| Bergen (NH) | Yes | [Mijn Afval Zaken (BUCH)](https://www.mijnafvalzaken.nl) | Opzet |
| Beverwijk | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Blaricum | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Bloemendaal | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Castricum | Yes | [Mijn Afval Zaken (BUCH)](https://www.mijnafvalzaken.nl) | Opzet |
| Den Helder | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Diemen | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Dijk en Waard | Yes | [Gemeente Dijk en Waard](https://www.dijkenwaard.nl/afval/afvalwijzer) | MijnAfvalwijzer |
| Drechterland | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Edam-Volendam | No ([why](#left-out-and-why)) | [Gemeente Edam-Volendam](https://www.edam-volendam.nl/afvalkalender) | iCalendar |
| Enkhuizen | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Gooise Meren | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Haarlem | Yes | [Spaarnelanden](https://afvalwijzer.spaarnelanden.nl) | Opzet |
| Haarlemmermeer | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Heemskerk | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Heemstede | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Heiloo | Yes | [Mijn Afval Zaken (BUCH)](https://www.mijnafvalzaken.nl) | Opzet |
| Hilversum | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Hollands Kroon | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Hoorn | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Huizen | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Koggenland | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Landsmeer | No ([why](#left-out-and-why)) | [Gemeente Landsmeer](https://landsmeer.afvalinfolijn.nl) | Afvalinfolijn |
| Laren | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Medemblik | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Oostzaan | Yes | [Gemeente Oostzaan](https://www.oostzaan.nl/afvalkalender) | Ximmio |
| Opmeer | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Ouder-Amstel | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Purmerend | Yes | [Gemeente Purmerend](https://afvalkalender.purmerend.nl) | Opzet |
| Schagen | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Stede Broec | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Texel | No ([why](#left-out-and-why)) | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Uitgeest | Yes | [Mijn Afval Zaken (BUCH)](https://www.mijnafvalzaken.nl) | Opzet |
| Uithoorn | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Velsen | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Waterland | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Wijdemeren | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Wormerland | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Zaanstad | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Zandvoort | Yes | [Spaarnelanden](https://afvalwijzer.spaarnelanden.nl) | Opzet |

### Overijssel

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Almelo | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Borne | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Dalfsen | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Deventer | Yes | [Circulus](https://www.circulus.nl/afvalkalender/) | Circulus |
| Dinkelland | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Enschede | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Haaksbergen | No ([why](#left-out-and-why)) | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Hardenberg | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Hellendoorn | Yes | [Gemeente Hellendoorn](https://www.hellendoorn.nl/afvalkalender) | Ximmio |
| Hengelo | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Hof van Twente | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Kampen | Yes | [Gemeente Kampen](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Losser | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Oldenzaal | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Olst-Wijhe | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Ommen | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Raalte | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Rijssen-Holten | Yes | [Gemeente Rijssen-Holten](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Staphorst | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Steenwijkerland | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Tubbergen | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Twenterand | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Wierden | Yes | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Ximmio |
| Zwartewaterland | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Zwolle | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |

### Utrecht

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Amersfoort | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Baarn | Yes | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) | BurgerPortaal |
| Bunnik | Yes | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) | BurgerPortaal |
| Bunschoten | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| De Bilt | Not yet ([planned](#announced-moves)) | [ROVA](https://www.rova.nl/inzamelkalender) (from 2027-01-01, not verified yet) | ROVA |
| De Ronde Venen | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Eemnes | Yes | [GAD](https://inzamelkalender.gad.nl) | Opzet |
| Houten | From 2027-01-01 | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) (from 2027-01-01; PreZero until then) | BurgerPortaal |
| IJsselstein | Yes | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) | BurgerPortaal |
| Leusden | Not yet ([planned](#announced-moves)) | [ROVA](https://www.rova.nl/inzamelkalender) (from 2027-01-01, not verified yet) | ROVA |
| Lopik | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.lopik.nl/data-afvalinzameling) | |
| Montfoort | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Nieuwegein | Yes | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) | BurgerPortaal |
| Oudewater | Yes | [Gemeente Woerden en Oudewater](https://www.woerden.nl/afvalkalender) | Ximmio |
| Renswoude | No ([why](#left-out-and-why)) | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| Rhenen | Yes | [Gemeente Rhenen](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Soest | Yes | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) | BurgerPortaal |
| Stichtse Vecht | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Utrecht | No ([why](#left-out-and-why)) | [Gemeente Utrecht](https://21burgerportaal.mendixcloud.com/p/utrecht/landing/) | BurgerPortaal |
| Utrechtse Heuvelrug | No ([why](#left-out-and-why)) | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| Veenendaal | No ([why](#left-out-and-why)) | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | Ximmio |
| Vijfheerenlanden | Yes | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) | Ximmio |
| Wijk bij Duurstede | From 2027-01-01 | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) (from 2027-01-01; PreZero until then) | Ximmio |
| Woerden | Yes | [Gemeente Woerden en Oudewater](https://www.woerden.nl/afvalkalender) | Ximmio |
| Woudenberg | Yes | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA |
| Zeist | Yes | [RMN (Reinigingsbedrijf Midden Nederland)](https://21burgerportaal.mendixcloud.com/p/rmn/landing/) | BurgerPortaal |

### Zeeland

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| Borsele | Some addresses | [Gemeente Borsele](https://afvalkalender.borsele.nl) (addresses on Borsele's own calendar site) | iCalendar |
| Goes | Yes | [Gemeente Goes](https://afvalkalender.goes.nl) | iCalendar |
| Hulst | Yes | [ZRD](https://zrd.nl) | Opzet |
| Kapelle | Yes | [ZRD](https://zrd.nl) | Opzet |
| Middelburg | Yes | [Gemeenten Middelburg en Vlissingen](https://afvalwijzer.middelburgvlissingen.nl) (until 2026-12-31; only the calendar moves, to Gemeente Middelburg's own) | Opzet |
| Middelburg | Yes | [Gemeente Middelburg](https://afvalwijzer.middelburg.nl) (from 2027-01-01) | Opzet |
| Noord-Beveland | Yes | [ZRD](https://zrd.nl) | Opzet |
| Reimerswaal | Yes | [ZRD](https://zrd.nl) | Opzet |
| Schouwen-Duiveland | Yes | [Gemeente Schouwen-Duiveland](https://afvalkalender.schouwen-duiveland.nl) | Opzet |
| Sluis | Yes | [ZRD](https://zrd.nl) | Opzet |
| Terneuzen | Some addresses | [Gemeente Terneuzen](https://www.terneuzen.nl/direct-regelen/de-afvalapp-afvalhulp/) (addresses in Afvalhulp's own address list) | Afvalhulp |
| Tholen | Yes | [ZRD](https://zrd.nl) | Opzet |
| Veere | No ([why](#left-out-and-why)) | [ZRD](https://zrd.nl) | Opzet |
| Vlissingen | Yes | [Gemeenten Middelburg en Vlissingen](https://afvalwijzer.middelburgvlissingen.nl) | Opzet |

### Zuid-Holland

| Municipality | Covered | Collector | Platform |
| --- | --- | --- | --- |
| 's-Gravenhage | Yes | [Gemeente Den Haag](https://huisvuilkalender.denhaag.nl) | Opzet |
| Alblasserdam | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Albrandswaard | Yes | [BAR-Afvalbeheer](https://21burgerportaal.mendixcloud.com/p/afvalbeheer/landing/) | BurgerPortaal |
| Alphen aan den Rijn | Yes | [Gemeente Alphen aan den Rijn](https://afvalkalender.alphenaandenrijn.nl) | Opzet |
| Barendrecht | Yes | [BAR-Afvalbeheer](https://21burgerportaal.mendixcloud.com/p/afvalbeheer/landing/) | BurgerPortaal |
| Bodegraven-Reeuwijk | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Capelle aan den IJssel | Yes | [Irado](https://www.irado.nl/capelle/afvalkalender) | Irado |
| Delft | Yes | [Avalex](https://www.avalex.nl/kalender/) | Ximmio |
| Dordrecht | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Goeree-Overflakkee | Yes | [RAD Hoeksche Waard](https://www.radhw.nl/afvalkalender) | Ximmio |
| Gorinchem | Yes | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) | Ximmio |
| Gouda | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Hardinxveld-Giessendam | Yes | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) | Ximmio |
| Hendrik-Ido-Ambacht | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Hillegom | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Hoeksche Waard | Yes | [RAD Hoeksche Waard](https://www.radhw.nl/afvalkalender) | Ximmio |
| Kaag en Braassem | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Katwijk | Yes | [Gemeente Katwijk](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Krimpen aan den IJssel | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Krimpenerwaard | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Lansingerland | Yes | [REMONDIS](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Leiden | Yes | [Gemeente Leiden](https://21burgerportaal.mendixcloud.com/p/leiden/landing/) | BurgerPortaal |
| Leiderdorp | No ([why](#left-out-and-why)) | [Gemeente Leiderdorp](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Leidschendam-Voorburg | Yes | [Avalex](https://www.avalex.nl/kalender/) | Ximmio |
| Lisse | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Maassluis | Some addresses | [Gemeente Maassluis](https://www.maassluis.nl/afval-app) (the minicontainers of homes at street level) | Kliko Groep |
| Midden-Delfland | Yes | [Avalex](https://www.avalex.nl/kalender/) | Ximmio |
| Molenlanden | Yes | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) | Ximmio |
| Nieuwkoop | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Nissewaard | No ([why](#left-out-and-why)) | [Reinis](https://reinis.nl/kalender) | Reinis |
| Noordwijk | Yes | [Meerlanden](https://meerlanden.nl/afvalkalender) | Ximmio |
| Oegstgeest | No ([details](docs/INVENTORY.md)) | [official calendar page](https://www.oegstgeest.nl/inwoners/alles-over-afval/afvalkalender) | |
| Papendrecht | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Pijnacker-Nootdorp | Yes | [Avalex](https://www.avalex.nl/kalender/) | Ximmio |
| Ridderkerk | Yes | [BAR-Afvalbeheer](https://21burgerportaal.mendixcloud.com/p/afvalbeheer/landing/) | BurgerPortaal |
| Rijswijk | Yes | [Avalex](https://www.avalex.nl/kalender/) | Ximmio |
| Rotterdam | Some addresses | [Gemeente Rotterdam](https://www.rotterdam.nl/ophaaldagen-afval) (homes with their own bins (kliko's) only) | MijnAfvalwijzer |
| Schiedam | Yes | [Irado](https://www.irado.nl/afvalkalender) | Irado |
| Sliedrecht | Yes | [Gemeente Sliedrecht](https://afvalkalender.sliedrecht.nl) | Opzet |
| Teylingen | Yes | [PreZero](https://inzamelwijzer.prezero.nl) | Opzet |
| Vlaardingen | Yes | [Irado](https://www.irado.nl/afvalkalender) | Irado |
| Voorne aan Zee | Yes | [Reinis](https://reinis.nl/kalender) | Reinis |
| Voorschoten | Yes | [Gemeente Voorschoten](https://afvalkalender.voorschoten.nl) | Opzet |
| Waddinxveen | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Wassenaar | Yes | [Avalex](https://www.avalex.nl/kalender/) | Ximmio |
| Westland | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |
| Zoetermeer | Yes | [Gemeente Zoetermeer](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Zoeterwoude | Yes | [Gemeente Zoeterwoude](https://www.mijnafvalwijzer.nl) | MijnAfvalwijzer |
| Zuidplas | Yes | [Cyclus](https://cyclusnv.nl/afvalkalender) | Opzet |
| Zwijndrecht | Yes | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | Opzet |

### In numbers

| What Kliko does | Municipalities |
| --- | ---: |
| Answers today, for every address | 298 |
| Answers today, for the addresses its calendar lists (others: not listed, with the reason) | 5 |
| Answers from a recorded first day, when a new collector starts (before it: no data) | 6 |
| Announced move to a collector Kliko serves: not covered until verified | 2 |
| Paused: proven, but answered as not covered for now | 0 |
| Left out, with the reason | 23 |

Only municipalities a registry names are counted here. The inventory's "sdk-not-admitted" also counts those its research places on a platform Kliko reads that no registry lists yet, so it is larger than "left out" (see docs/INVENTORY.md).

### Left out, and why

Left out, though the collector uses the same system:

| Municipality | Collector | Why |
| --- | --- | --- |
| Barneveld | [Gemeente Barneveld](https://www.mijnafvalwijzer.nl) | Barneveld has not published next year's calendar on MijnAfvalwijzer for every address yet (checked 2026-12-21). See https://www.mijnafvalwijzer.nl. |
| Edam-Volendam | [Gemeente Edam-Volendam](https://www.edam-volendam.nl/afvalkalender) | Edam-Volendam's calendar file shows the current year whatever year is asked for, and its 2027 calendar appears online only on 1 January (checked 2026-12-14). See https://www.edam-volendam.nl/afvalkalender. |
| Ede | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender. |
| Groningen | [Gemeente Groningen](https://21burgerportaal.mendixcloud.com/p/groningen/landing/) | 6 of 60 sampled homes list days in 2026 and none in 2027, and 20 of 60 have only chemical-waste or Christmas-tree days |
| Haaksbergen | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Twente Milieu's API has no dates for Haaksbergen: addresses there have an empty calendar or are not found (checked 2026-12-15). Twente Milieu publishes Haaksbergen's 2027 calendar as one PDF per waste stream, with drawn zones and no street list, so an address cannot be placed in them; the calendar per address is in Mijn Twente Milieu, after registering or logging in. See https://www.twentemilieu.nl/haaksbergen/afval. |
| Harderwijk | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin collects here, but Kliko's live check has not proven its calendar yet |
| Horst aan de Maas | [Gemeente Horst aan de Maas](https://www.mijnafvalwijzer.nl) | Horst aan de Maas has not published next year's calendar on MijnAfvalwijzer for every address yet (checked 2026-12-27). See https://www.mijnafvalwijzer.nl. |
| Landsmeer | [Gemeente Landsmeer](https://landsmeer.afvalinfolijn.nl) | 2027 not yet published (checked 14 Dec 2026). See https://publieksbalie.landsmeer.nl/producten/afvalkalender. |
| Leiderdorp | [Gemeente Leiderdorp](https://www.mijnafvalwijzer.nl) | Leiderdorp has not published next year's calendar on MijnAfvalwijzer for every address yet (checked 2026-12-21). See https://www.mijnafvalwijzer.nl. |
| Montferland | [Gemeente Montferland](https://montferland.afvalwijzer.net) | Montferland's afvalwijzer lists paper (oud papier) in 2027 only through February for most homes, while 2026 has paper every month (checked 2026-12-17). The municipality says the year's paper overview is not complete for every address yet and expects it complete in the last week of January 2027. Kliko serves a municipality once next year is published in full, and checks again from 1 February 2027. Before it is served, the owner also decides how the real addresses the afvalwijzer refuses (about 1 in 6 sampled homes) are answered: as not listed, confirmed through PDOK, or as not found. See https://montferland.afvalwijzer.net. |
| Nijkerk | [Gemeente Nijkerk](https://www.nijkerk.eu/afvalkalender) | BurgerPortaal's Nijkerk 2027 data disagreed between runs on 17 and 18 December 2026 (GFT in week 35; 3 of 30 random homes with no days in one run, none in two others); not admitted until it is consistent; rechecked from 21 December 2026 |
| Nissewaard | [Reinis](https://reinis.nl/kalender) | Reinis has not published 2027 for every Nissewaard address: 7 of 36 sampled homes had only the Christmas-tree round, published through January 2027 (checked 15 Dec 2026), so Kliko cannot answer for all of them. See https://reinis.nl/kalender. |
| Oost Gelre | [ROVA](https://www.rova.nl/inzamelkalender) | ROVA refused Oost Gelre addresses on 18 December 2026 (adres_niet_in_werkgebied). The address service has worked again since 22 December, but one sampled home's calendar was refused that day, and one address lookup failed on 24 December. Kliko leaves Oost Gelre out until ROVA answers for it again without these errors. Check https://www.rova.nl/inzamelkalender. |
| Renswoude | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender. |
| Scherpenzeel | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender. |
| Schiermonnikoog | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | On Schiermonnikoog, household waste goes into underground containers that open with a tag, and volunteers collect paper once a month. Omrin's calendar listed no collection days for any of 30 sampled homes on 19 December 2026, and Omrin's printable calendar agrees, so Kliko has no calendar to read there. See https://www.schiermonnikoog.nl/afval-huishoudelijk-afval, or ask the Gemeente Schiermonnikoog. |
| Terschelling | [Omrin](https://www.omrin.nl/zelf-regelen/afvalkalender) | Omrin has not dated 2027 for every Terschelling home yet (7 of 30 sampled homes on 19 December 2026); Kliko leaves it out until it has, and rechecks in January 2027. See https://www.omrin.nl/zelf-regelen/afvalkalender. |
| Texel | [HVC](https://www.hvcgroep.nl/afval/afvalkalender) | HVC's API knows these addresses but has no pickup calendar for them. Ask the municipality of Texel. |
| Utrecht | [Gemeente Utrecht](https://21burgerportaal.mendixcloud.com/p/utrecht/landing/) | 3 of 56 sampled homes list days this year only, above the 1 in 30 allowed, and empty calendars would be answered "unavailable"; the owner's decision is pending |
| Utrechtse Heuvelrug | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender. |
| Veenendaal | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender. |
| Veere | [ZRD](https://zrd.nl) | ZRD has published the 2027 Veere calendar for only some addresses in its API (checked 2026-12-22). See https://zrd.nl. |
| Wageningen | [ACV](https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender) | ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender. |

### Announced moves

Coming: announced moves to a collector Kliko serves, added once the new collector's calendar is verified:

| Municipality | From | Collector | Until then |
| --- | --- | --- | --- |
| De Bilt | 2027-01-01 | [ROVA](https://www.rova.nl/inzamelkalender) | PreZero |
| Leusden | 2027-01-01 | [ROVA](https://www.rova.nl/inzamelkalender) | Remondis |
| Arnhem | 2027-07-01 | [ROVA](https://www.rova.nl/inzamelkalender) | PreZero (served by Kliko through Opzet until then) |

<!-- coverage:end -->

How a municipality gets on this list: for each one, random addresses picked from PDOK at run time (never stored) must resolve at its collector, no address may be answered by another collector, and the collector must have pickups for the next calendar year. Addresses without kerbside pickups (flats with shared containers) are normal and return an empty calendar. [`packages/ximmio/VERIFICATION.md`](packages/ximmio/VERIFICATION.md) and [`packages/opzet/VERIFICATION.md`](packages/opzet/VERIFICATION.md) have the results; the opt-in live tests (see [Testing](#testing)) repeat the check.

## Tools

Every tool takes an address: `postcode` (`0000ZZ` or `0000 zz`), `house_number`, and an optional `house_letter` and `addition`. Only an owner with a default address can leave it out (see [Auth model](#auth-model)).

| Tool | What it answers | Extra parameters |
|---|---|---|
| `lookup_address` | Which collector serves this address, and how does it know it? | none |
| `get_upcoming_pickups` | Collections from today through the next N days | `days` (0–366, default 14), `types` |
| `get_pickups_on_date` | What is collected on one day | `date` (`YYYY-MM-DD`) |
| `get_next_pickup` | The next collection of one type, or of any type | `type` |
| `get_pickup_calendar` | The full calendar for the coming months, grouped by month | `months` (1–12, default 3) |
| `get_bins_to_put_out` | What goes to the curb tonight, what goes out tomorrow on the day itself (`put_out_tomorrow`, Amsterdam's bags), and what is collected today. Drop-off trucks and types Kliko can't classify are listed apart (`mobile_drop_off`, `check_with_collector`), never as bins. Where the collector states an earliest time (Helmond's PMD from 22:00), a pickup carries `put_out_from`, and `not_before_now` while it is earlier than that; a pickup whose collector states no rule says so. Like the other calendar tools it gives `calendar_known_until`: when that is before tomorrow, no collection is listed for tomorrow and the next calendar may not be published yet | none |

A tool takes only the parameters listed for it. Any other key is refused as invalid input, with the key and the parameters the tool takes, so a model that sends `types` to `get_next_pickup` (whose filter is `type`) can correct the call instead of getting another bin's date. From protocol revision 2025-11-25 the refusal is a tool error (`isError`); on 2025-06-18 and 2025-03-26 it is a JSON-RPC invalid params error (`-32602`), as a wrong value already was.

The waste types are `GREY` (residual), `GREEN` (garden and food), `PAPER`, `PACKAGES` (plastic, metal and cartons), `TREE` (Christmas trees), `GREY_PACKAGES` (residual waste and packaging in one bin, as in Almere), `BRANCHES`, `TEXTILE` and `MOBILE_DROP_OFF` (a truck parked nearby where you bring waste yourself; nothing is picked up at the door). A type Kliko doesn't know comes back under the collector's own code, with `dutch_name: null`.

There is also a prompt, `bins_tonight`, and a resource, `kliko://address/default`, which shows the owner's default address, or why it cannot be resolved in the words a tool would use. Guests get no address from it.

Example result of `get_next_pickup` with `{ "postcode": "0000ZZ", "house_number": 1, "type": "GREY" }`:

```json
{
  "address": "Teststraat 1, 0000ZZ Testdorp",
  "today": "2026-12-10",
  "next": {
    "date": "2027-01-02",
    "weekday": "Saturday",
    "type": "GREY",
    "label": "residual waste (grey bin)",
    "dutch_name": "restafval",
    "days_from_today": 23
  },
  "calendar_known_until": "2027-06-30"
}
```

Errors come back as a tool result with `isError: true` and a message the assistant can act on: an unknown address, an ambiguous one (with the candidates listed), a malformed `postcode`, `house_number`, `house_letter` or `addition` (named by its parameter), a bad date, a municipality Kliko doesn't cover (with the reason and where to look instead), a collector or PDOK that is not answering right now, or a problem in Kliko itself. When Kliko cannot answer for a home for a reason other than a short outage (an address the collector does not know or does not list, a municipality it does not cover, a calendar it cannot read for that home), the message also points to [the issues page](https://github.com/nkootstra/kliko/issues) to report it or ask for coverage, naming the municipality, never the postcode or house number.

An error is `{ "error", "hint" }`. When a collector or PDOK could not answer, or a guest went over the [rate limit](#rate-limiting), it also carries `reason`, what kind of failure it was, for programs that read the output (the assistant should say what `error` says). The same `reason` is on each entry of `unavailable`, the days of a range answer whose collector could not answer. The values: `timeout`, `network`, `rateLimited` (HTTP 429, or Kliko's own guest limit), `upstreamError` (5xx), `refused` (any other refusal), `unreadable` (an answer Kliko cannot read), `noDays` (a known address with no day, which Kliko cannot tell from "no pickups"), `notPublished`, `tooManyAddresses` (Kliko's postcode limit), `switchedOff`, `outOfArea` (the collector places the address in a municipality it does not serve), `addressGone` (the collector no longer knows an address it found before), `unitUnclear` (the collector gives a unit other days than its house number, and Kliko cannot tell which apply) and `waitedTooLong`. `reason` may gain values over time; clients should treat an unknown value as a general failure. An error built from several days the collectors could not answer for carries `reason` only when they all failed the same way.

```json
{ "error": "Twente Milieu's calendar service is not answering right now.", "hint": "Try again in a few minutes.", "reason": "upstreamError" }
```

## Connecting a client

The public server is `https://kliko.kootstra.io/mcp`. A self-hosted copy is at `https://<your-host>/mcp`, or the `*.workers.dev` URL that the deploy prints. The examples below use the public server.

**Claude Code**

```bash
claude mcp add --transport http kliko https://kliko.kootstra.io/mcp
# A self-hosted copy with an owner token:
claude mcp add --transport http kliko https://kliko.example.com/mcp \
  --header "Authorization: Bearer $KLIKO_AUTH_TOKEN"
```

**Claude (web and desktop)**: Settings → Connectors → Add custom connector, and paste the URL.

**Other assistants** (ChatGPT, Grok, Dot and others): add a remote MCP server or custom connector, using the "Streamable HTTP" transport if asked, with the same URL. If the client lets you set headers, add `Authorization: Bearer <token>` to be the owner.

**MCP Inspector**, for testing:

```bash
npx @modelcontextprotocol/inspector --cli https://kliko.kootstra.io/mcp \
  --transport http --method tools/list
```

Then just ask: *"Which bins do I put out tonight? I live at 0000ZZ 1."*

## Self-hosting

You need:

- A [Cloudflare](https://dash.cloudflare.com/sign-up) account. Kliko uses Workers, KV, Secrets Store and a rate limiting binding, which all have free allowances; personal use should fit in them, but that hasn't been measured, so check Cloudflare's current limits.
- A GitHub account.
- Optionally, a domain on Cloudflare for a custom URL.

GitHub Actions does the deploying, so you don't have to install anything locally.

### 1. Fork and clone

Fork this repository on GitHub. Your fork deploys to your own Cloudflare account.

### 2. Create a Cloudflare API token

1. Open [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) and click **Create Token**.
2. Next to **Edit Cloudflare Workers**, click **Use template**. It covers Workers Scripts, Workers KV Storage, Workers Routes and Account Settings.
3. Click **+ Add more** and add:
   - **Account → Secrets Store → Edit**. Alchemy keeps its state-store key there, and CI reads it on every run.
   - For a custom domain only: **Zone → Zone → Read** and **Zone → DNS → Edit**.
4. Under **Account Resources**, pick your account. Under **Zone Resources**, pick your domain's zone, or *All zones* if you have no custom domain.
5. Click **Continue to summary**, then **Create Token**, and copy the token. Cloudflare shows it only once.

The template also grants R2, Pages and a few more. Kliko doesn't use them, so you can remove them.

> Alchemy has its own `bunx alchemy provider cloudflare token`, but it asks you to pick from an unsorted list of more than 400 permission groups. The dashboard template is easier.

Your **account ID** is on the right side of the *Workers & Pages* overview page in the dashboard.

### 3. Add GitHub secrets

In your fork, go to **Settings → Secrets and variables → Actions → New repository secret**, or use the [GitHub CLI](https://cli.github.com):

```bash
gh secret set CLOUDFLARE_API_TOKEN                                  # paste the token
gh secret set CLOUDFLARE_ACCOUNT_ID                                 # paste the account ID
gh secret set KLIKO_CACHE_SECRET --body "$(openssl rand -hex 32)"   # random; you never need to see it

# Optional
gh secret set KLIKO_DOMAIN --body "kliko.example.com"
gh secret set KLIKO_AUTH_TOKEN --body "$(openssl rand -hex 32)"     # keep a copy: your clients need it
gh secret set KLIKO_DEFAULT_POSTCODE --body "0000ZZ"
gh secret set KLIKO_DEFAULT_HOUSE_NUMBER --body "1"
gh secret set AMSTERDAM_API_KEY                                     # Amsterdam's data API key, if you have one
gh secret set BURGERPORTAAL_API_KEY                                 # the key 21south's BurgerPortaal apps sign in with (see below)
gh secret set MONTFERLAND_API_KEY                                   # the Montferland app's token, for the nightly check's second oracle only (see below)
```

[Configuration reference](#configuration-reference) explains what each one does. Your address goes only into secrets, never into the repository.

### 4. Deploy

Push to `main`, or re-run the latest workflow on the **Actions** tab. The `CI` workflow:

1. runs the checks in three parallel jobs, each of which installs dependencies with Bun and builds: typecheck, lint and bundle size (`static`), the tests (`test`) and the workerd check (`workerd`). The required `check` job passes only when all three pass;
2. runs `bun run deploy --stage prod`, which uses Alchemy to create or update the Worker, the KV namespace, the rate limiter and (if `KLIKO_DOMAIN` is set) the custom domain (`deploy` job).

The run's summary shows the URL. Check it:

```bash
curl https://kliko.example.com/healthz   # → ok
```

Alchemy keeps its state (what it has deployed) in a small *state store* Worker on your Cloudflare account. The first deploy creates it. CI and your laptop share it, so nothing is stored in the repo or between runs.

### Pull request previews

Each pull request from a branch in your repository gets its own stage, `pr-<number>`, with its own Worker and KV namespace on a `*.workers.dev` URL. The URL is in the job summary. The `Preview cleanup` workflow destroys the stage when the PR is closed or merged. Pull requests from forks get no secrets, so they are checked but not previewed.

### Deploying from your laptop

Alchemy runs fine locally, which is useful for a first try or for debugging CI:

```bash
cp .env.example .env              # fill in KLIKO_CACHE_SECRET at least
bun install
bun run deploy --stage prod       # first run asks you to connect Cloudflare
bun run destroy --stage prod      # removes everything that stage created
```

Locally, Alchemy logs in to Cloudflare through a browser and stores the credentials in a profile. Use `bunx alchemy profile show` to see which account is connected. In CI it uses `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` instead.

## Configuration reference

All settings are environment variables: GitHub secrets in CI, `.env` locally. The Worker reads them through Effect's `Config`. Alchemy binds every value the Worker reads as an encrypted Worker secret. A blank value counts as unset, because GitHub passes a missing secret as an empty string.

| Name | Required | Used by | What it does |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | yes, in CI | Alchemy | Cloudflare API token from [step 2](#2-create-a-cloudflare-api-token). |
| `CLOUDFLARE_ACCOUNT_ID` | yes, in CI | Alchemy | The account to deploy to. |
| `KLIKO_CACHE_SECRET` | yes | Worker | At least 32 characters. Derives the keys that hash cache keys and encrypt cache values. Changing it simply empties the cache. |
| `KLIKO_AUTH_TOKEN` | no | Worker | Owner token. Requests with `Authorization: Bearer <token>` are the owner. Unset: the server is open and everyone is a guest. |
| `KLIKO_DEFAULT_POSTCODE` | no | Worker | Owner's default address. Needs `KLIKO_DEFAULT_HOUSE_NUMBER` and only applies to owner requests. Checked whenever the stack is built: a malformed or half-set address fails `deploy`, and can also fail the `Preview cleanup` workflow's `destroy`, which is passed the same secrets. Fix or clear it there, then re-run the failed `Preview cleanup` job (a re-run reads the current secrets) or run `bun run destroy --stage pr-<number>` by hand. |
| `KLIKO_DEFAULT_HOUSE_NUMBER` | no | Worker | See above. |
| `KLIKO_DEFAULT_HOUSE_LETTER` | no | Worker | Only if the address has a house letter. |
| `KLIKO_DOMAIN` | no | Alchemy | Custom domain, e.g. `kliko.example.com`. Attached on the `prod` stage only; the zone must be on the same Cloudflare account. |
| `KLIKO_DISABLED_PROVIDERS` | no | Worker | A repository **variable**, not a secret (`gh variable set KLIKO_DISABLED_PROVIDERS --body deafvalapp`). Comma-separated platforms to switch off: `ximmio`, `opzet`, `mijnafvalwijzer`, `rova`, `circulus`, `amsterdam`, `rd4`, `deafvalapp`, `afvalinfolijn`, `irado`, `reinis`, `burgerportaal`, `omrin`, `mijnafvalhulp`, `icalendar`, `montferland`, `straatbeeld`, `klikogroep`. Their municipalities are answered as not covered ("paused for now", with the collector's name), nothing is sent to them and no cached answer is served. Unset: every platform is on. An unknown name fails the deploy. Takes effect on the next deploy. |
| `KLIKO_COALESCE_LOADS` | no | Worker | A repository **variable**, not a secret (`gh variable set KLIKO_COALESCE_LOADS --body off`). Concurrent misses for the same address share one in-flight upstream fetch in each isolate (hits are not shared) (see "Concurrency" in `docs/ARCHITECTURE.md`). `off` (or `false`, `no`, `0`) switches that off, so each request asks on its own. Unset or blank: on. Any other value fails the deploy. Takes effect on the next deploy. |
| `KLIKO_PRECACHE` | no | Worker | A repository **variable**, not a secret. `on` (or `true`, `yes`, `1`): a calendar answered from the cache while more than 6 hours old is read again after the answer, so the next question about that home does not wait for the collector. Calendars stay fresh for 12 hours either way. Each refresh is one more calendar read at the collector and one KV write: at most about four a day for a home asked about all day, against two without it. These counts are per isolate: Cloudflare runs several, and each refreshes on its own. One read is one attempt, which can be up to 4 HTTP requests with retries. An empty answer never replaces a stored calendar that still lists a pickup ahead, and after a refresh that failed or was not stored the isolate waits an hour before it tries that home again. No list or count of the addresses asked about is stored. Unset, blank, `off` or any other value: off, exactly as without it; it never fails the deploy. CI passes it to PR previews only, not to its production deploy. A manual `alchemy deploy --stage prod` (or `bun run deploy --stage prod`) reads it from the shell or `.env` like any other setting, so leave it out there unless you mean to switch it on (see "Pre-caching" in `docs/ARCHITECTURE.md`). Takes effect on the next deploy. |
| `AMSTERDAM_API_KEY` | no | Worker, nightly check | Key for Amsterdam's data API ([register](https://keys.api.data.amsterdam.nl/clients/v1/register/)), sent as `X-Api-Key`. Amsterdam's waste table is open without one; Amsterdam will require keys from a date it has not set. Unset: no key is sent. The nightly check fails with "due" 30 days before it expires. |
| `BURGERPORTAAL_API_KEY` | no | Worker | The Firebase Web API key 21south's own BurgerPortaal apps use to sign in anonymously; Kliko uses it with the owner's permission, under conditions (see [`packages/burgerportaal/VERIFICATION.md`](packages/burgerportaal/VERIFICATION.md)). Sent only to Google's sign-in hosts, as `X-Goog-Api-Key`; never committed or logged. Unset: BurgerPortaal's municipalities are answered as not covered ("paused for now") and nothing is asked of it. |
| `MONTFERLAND_API_KEY` | no | nightly check | The token the Gemeente Montferland app sends, used with written permission from Montferland/De Liemers (see [`packages/montferland/VERIFICATION.md`](packages/montferland/VERIFICATION.md)) by Montferland's live test only, to compare Kliko's days with the app's next few collections. The Worker never reads it: the collector reads the public afvalwijzer. Sent only to the app's API host, as the `authToken` header, never in a URL or a log. Unset: that live test fails. |

## Local development

Prerequisites: [Bun](https://bun.sh) 1.4.4 or later (the version is pinned in `package.json`) and a Cloudflare account. Cloudflare is needed even locally, because Alchemy keeps its state there.

```bash
git clone https://github.com/<you>/kliko.git
cd kliko
bun install                       # also applies patches/effect@4.2.2.patch
cp .env.example .env              # set KLIKO_CACHE_SECRET
bun run dev
```

`bun run dev` builds the packages and starts `alchemy dev`, which runs the Worker locally under `workerd` (the Cloudflare Workers runtime) with a local KV namespace, and reloads when you save. It prints the URL, normally `http://localhost:1337`:

```bash
curl http://localhost:1337/healthz
npx @modelcontextprotocol/inspector --cli http://localhost:1337/mcp --transport http \
  --method tools/call --tool-name get_next_pickup \
  --tool-arg postcode=0000ZZ --tool-arg house_number=1
```

`0000ZZ` isn't a real postcode, so that call returns "address not found". Use your own address locally, but never commit it. Tests and docs use `0000ZZ` and "Teststraat, Testdorp".

## Auth model

There is one optional secret, `KLIKO_AUTH_TOKEN`, and two kinds of caller:

| Caller | How | Gets |
|---|---|---|
| **Guest** | No `Authorization` header | All tools, but must pass an address. Rate limited per IP. Never sees the owner's default address, and that includes the `kliko://address/default` resource. |
| **Owner** | `Authorization: Bearer <KLIKO_AUTH_TOKEN>` | Same tools, may omit the address to use the default, and no rate limit. |

A wrong token, or any token when no `KLIKO_AUTH_TOKEN` is configured, gets `401` with a `WWW-Authenticate` header rather than quietly falling back to guest. Tokens are compared in constant time. Requests with a browser `Origin` header that isn't allowed are refused with `403`, as the MCP spec requires against DNS rebinding.

`apps/mcp/src/Caller.ts` is the place to add OAuth later. Everything else only sees an `Owner` or `Guest` caller.

## Caching and privacy

The collectors' APIs (Ximmio and the Opzet hosts) and PDOK are free and unauthenticated, so Kliko caches aggressively to keep their load low.

| What | Fresh for | Notes |
|---|---|---|
| Postcode → municipality | 30 days | From PDOK; unknown postcodes are kept for 1 hour |
| Address lookups | 30 days | Not-found answers are kept for 1 hour |
| Calendars | 12 hours | One fetch covers a window of about 14 months; narrower questions are answered from it. With `KLIKO_PRECACHE` on (off by default), one answered from the cache while more than 6 hours old is read again after the answer |
| Stale fallback | up to 7 days | Served only when a collector or PDOK is down or times out, never for real errors |

The cache is Cloudflare KV, and entries expire on their own after 40 days. What is stored:

- **Keys** are `kliko:v3:` plus an HMAC-SHA256 of the collector and the query, so no postcode or house number is ever written in plain text.
- **Values** are encrypted with AES-256-GCM, with the key as associated data. An entry copied to another key doesn't decrypt.
- Both keys are derived from `KLIKO_CACHE_SECRET`. Without it, the KV contents are unreadable and unlinkable.

The cache lives in `@kliko/core` (`packages/core/src/ResponseCache.ts`, `SealedStore.ts`), so every collector gets it, and it works on any Effect `KeyValueStore`. The Worker plugs in KV through `apps/mcp/src/KvStore.ts`. `KLIKO_CACHE_SECRET` must be at least 32 characters; a shorter one stops the Worker at startup.

**Who sees what.** PDOK receives the postcode only, never the house number; the postcode is sent as a redacted parameter, so it doesn't appear in traces or logs. The collector that serves the municipality receives the postcode and house number, as its own app would: on Ximmio, at Ximmio's API; on Opzet, at that collector's own calendar host, from a fixed list (redirects are never followed); on Rd4's platform, at `data.rd4.nl`; on DeAfvalApp, at `dataservice.deafvalapp.nl`; on Afvalinfolijn, at `api.afvalinfolijn.nl`. No other collector hears of the address. DeAfvalApp can't tell a real address from a made-up one, so for its municipalities Kliko first asks PDOK for every address under the postcode (again the postcode only) and matches the house number, letter and addition itself.

The Worker never logs addresses. Errors that might contain upstream payloads are mapped to generic messages before they reach a client or a log.

## Rate limiting

Guests get **30 tool calls per minute per IP**, enforced by a Cloudflare [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). The limit is counted per Cloudflare location, so it's approximate. Listing tools and other protocol traffic isn't counted; the owner isn't limited. A limited call gets a tool error like any other, with `reason` `rateLimited` and the hint to try again in a minute. To change the limit, edit `GUEST_CALLS_PER_MINUTE` in `apps/mcp/src/worker.ts`.

## Architecture

The design, with diagrams and the reasons behind it (layers, who learns what, caching, errors, upstream safeguards, scheduled maintenance), is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The layout:

```
.
├── alchemy.run.ts                 # The Alchemy stack: Worker, KV, rate limit, domain
├── apps/mcp/                      # @kliko/mcp: the Worker
│   ├── src/worker.ts              #   Worker entry: bindings, settings, layers
│   ├── src/Collectors.ts          #   Every collector of every platform, and their SDKs
│   ├── src/Server.ts              #   MCP server: middleware, resource, prompt, /healthz
│   ├── src/Tools.ts               #   Tool definitions (schemas, descriptions, annotations)
│   ├── src/Handlers.ts            #   Tool handlers and error messages
│   ├── src/Caller.ts              #   Owner/guest authentication
│   ├── src/Settings.ts            #   Configuration
│   ├── src/KvStore.ts             #   Cloudflare KV as an Effect KeyValueStore
│   └── test/                      #   Protocol-level tests over real MCP HTTP
├── packages/core/                 # @kliko/core: provider-neutral model, Calendar and cache
│   ├── src/Calendar.ts            #   The questions, routed by municipality
│   ├── src/Locator.ts             #   The postcode → municipality contract (PDOK implements it)
│   ├── src/Collector.ts           #   The WasteCollector contract a provider implements
│   ├── src/ResponseCache.ts       #   Sealed cache in front of every collector
│   ├── src/CoverageReport.ts      #   The README coverage list, from every registry
│   ├── src/Testing.ts             #   An in-memory collector for tests
│   ├── test/                      #   Calendar, routing, cache and property tests
│   └── README.md                  #   The model, the cache, and how to add a provider
├── packages/pdok/                 # @kliko/pdok: postcode → municipality, and the addresses under a postcode, from PDOK's Locatieserver
├── packages/ximmio/               # @kliko/ximmio: Effect SDK for the Ximmio API, shared by many collectors
│   ├── src/Tenant.ts              #   The tenant registry: codes, hosts, served and left-out municipalities
│   ├── src/Client.ts              #   The raw API and one WasteCollector per tenant
│   ├── test/                      #   Wire, fixture, registry, adapter and live contract tests
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, including how the live API behaves
├── packages/opzet/                # @kliko/opzet: Effect SDK for the Opzet calendar API, run on many hosts
│   ├── src/Deployment.ts          #   The deployment registry: hosts, served and left-out municipalities, icons
│   ├── src/Client.ts              #   The raw API and one WasteCollector per deployment
│   ├── src/schemas/PickupType.ts  #   Stream icons → waste types
│   ├── test/                      #   Wire, adapter, property, registry and live contract tests
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, including how the live API behaves
├── packages/mijnafvalwijzer/      # @kliko/mijnafvalwijzer: Effect SDK for the public MijnAfvalwijzer calendar pages
│   ├── src/Registry.ts            #   Who publishes each proven municipality, and waste-type rules
│   ├── src/schemas/Page.ts        #   The page Schema: HTML in, calendar out, failing closed
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, the transport decision, how the live site behaves
├── packages/rova/                 # @kliko/rova: Effect SDK for ROVA's public calendar API
│   ├── src/Registry.ts            #   Served, left-out and upcoming municipalities, with ROVA's own numbers
│   ├── src/schemas/PickupType.ts  #   ROVA streams → waste types (the GRIP-wagen is a drop-off, never a bin)
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, including how the live API behaves
├── packages/circulus/             # @kliko/circulus: Effect SDK for Circulus's public calendar site
│   ├── src/Registry.ts            #   Served municipalities, with Circulus's own numbers
│   ├── src/operations/session.ts  #   One session (its own cookie jar) per lookup, on one host
│   ├── src/schemas/PickupType.ts  #   Circulus codes → waste types (collections on request: check with Circulus)
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, the transport decision, how the live site behaves
├── packages/amsterdam/            # @kliko/amsterdam: Effect SDK for Amsterdam's open waste data (rules, not dates)
│   ├── src/Registry.ts            #   Amsterdam, attribution, and how even/odd weeks continue after week 53
│   ├── src/schemas/Rule.ts        #   Rows → days: weekly, even/odd, nth weekday, every 4 weeks, date lists
│   ├── VERIFICATION.md            #   How it was proven, against a separate reading of the rules
│   └── README.md                  #   SDK docs, the rules, what Kliko does not date
├── packages/rd4/                  # @kliko/rd4: Effect SDK for Rd4's public calendar API (South Limburg)
│   ├── src/Registry.ts            #   Rd4, Gemeente Maastricht and Geul en Maas, with their put-out rules
│   ├── src/schemas/PickupType.ts  #   Rd4 codes → waste types (BEST-tas kerbside; pruning rounds by appointment, left out)
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, the transport decision, terms, how the live API behaves
├── packages/deafvalapp/           # @kliko/deafvalapp: Effect SDK for DeAfvalApp's data service (Helmond, Land van Cuijk, Boekel, Maashorst)
│   ├── src/Registry.ts            #   one entry per app deployment, code tables and put-out rules
│   ├── src/schemas/Wire.ts        #   The data service's text format, read strictly
│   ├── VERIFICATION.md            #   The disclaimer, the owner's decision, how each municipality was proven
│   └── README.md                  #   SDK docs, why addresses are checked against the BAG, how the live service behaves
├── packages/icalendar/            # @kliko/icalendar: Effect SDK for municipal calendar files (Borsele, Goes), and its iCalendar reader
├── packages/afvalinfolijn/        # @kliko/afvalinfolijn: Effect SDK for GSD's Afvalinfolijn API (Bergen (L), Oosterhout)
│   ├── src/Registry.ts            #   Bergen (L) and Oosterhout: GSD's municipality ids, stream names and put-out rules
│   ├── src/schemas/Wire.ts        #   The API's JSON commands and answers
│   ├── VERIFICATION.md            #   The terms, the owner's decision, how each municipality was proven
│   └── README.md                  #   SDK docs, terms, how the live API behaves
├── packages/irado/                # @kliko/irado: Effect SDK for Irado's calendar endpoint (Schiedam, Vlaardingen)
│   ├── src/Registry.ts            #   One entry per municipality, with Irado's own put-out rules
│   ├── src/schemas/Wire.ts        #   The endpoint's JSON, read strictly (dates checked against where they are filed)
│   ├── VERIFICATION.md            #   How each municipality was proven, and the owner's decision on reuse
│   └── README.md                  #   SDK docs, terms, how the live endpoint behaves
├── packages/reinis/               # @kliko/reinis: Effect SDK for Reinis's calendar site (Voorne aan Zee)
│   ├── src/operations/session.ts  #   One session per lookup: the address form's server action, then the calendar route
│   ├── src/schemas/Wire.ts        #   The form's flight rows, the chosen address, the JSON calendar, read strictly
│   ├── VERIFICATION.md            #   How each municipality was proven, and the owner's decision on robots.txt
│   └── README.md                  #   SDK docs, terms, how the live site behaves
├── packages/burgerportaal/        # @kliko/burgerportaal: Effect SDK for 21south's BurgerPortaal data API
│   ├── src/Registry.ts            #   One entry per organisation: its id, stream codes and what an empty calendar means
│   ├── src/operations/token.ts    #   One anonymous sign-in per isolate, renewed with its refresh token
│   ├── src/schemas/Wire.ts        #   The API's JSON, read strictly (each day checked against itself)
│   ├── VERIFICATION.md            #   The owner's decision and its conditions, how the ids were checked
│   └── README.md                  #   SDK docs, how the live API behaves
├── packages/omrin/                # @kliko/omrin: Effect SDK for Omrin's calendar form
│   ├── src/Registry.ts            #   One collector: served and left-out municipalities
│   ├── src/operations/session.ts  #   One session per lookup: the address lookup, the form and its tokens, the result page
│   ├── src/schemas/Page.ts        #   The form's tokens and the result page, read strictly
│   ├── VERIFICATION.md            #   Permission, terms and how each municipality was proven or left out
│   └── README.md                  #   SDK docs, how the live site behaves
├── packages/mijnafvalhulp/        # @kliko/mijnafvalhulp: Effect SDK for Afvalhulp's calendar site (Terneuzen)
│   ├── src/operations/session.ts  #   One session per lookup: the address form, its token and redirect, the calendar page
│   ├── src/schemas/Wire.ts        #   The calendar page's Livewire snapshot, read strictly
│   ├── VERIFICATION.md            #   How Terneuzen was proven, and the owner's decisions (terms, NotListed, the 1 in 30)
│   └── README.md                  #   SDK docs, how the live site behaves
├── packages/montferland/          # @kliko/montferland: Effect SDK for Montferland's afvalwijzer site (Montferland left out: 2027's paper is listed only through February)
│   ├── src/schemas/Pdf.ts         #   The printable calendar's PDF, read strictly
│   ├── VERIFICATION.md            #   The municipality's permission, how Montferland was checked
│   └── README.md                  #   SDK docs, how the live API behaves
├── packages/straatbeeld/          # @kliko/straatbeeld: Effect SDK for Straatbeeld Online's calendar API (Drimmelen)
│   ├── src/Registry.ts            #   One entry per deployment: its host, streams and put-out rules
│   ├── src/schemas/Wire.ts        #   The API's JSON calendar, read strictly
│   ├── VERIFICATION.md            #   The owner's decision, how Drimmelen was checked, and how units are answered
│   └── README.md                  #   SDK docs, transport, terms and permission
├── packages/klikogroep/           # @kliko/klikogroep: Effect SDK for Kliko Groep's Container Manager residents' portals (Maassluis, Oude IJsselstreek)
│   ├── src/Registry.ts            #   One entry per portal: its host, stream codes, put-out rules and the homes it leaves out
│   ├── src/schemas/Wire.ts        #   The portal's JSON calendar (days by stream code), read strictly
│   ├── VERIFICATION.md            #   The owner's decisions (access, unlisted homes), how each municipality was admitted
│   └── README.md                  #   SDK docs, transport, terms and permission
├── patches/effect@4.2.2.patch     # Backport of Effect's stateless MCP mode (see below)
├── scripts/oxlint/               # Enforces the code rules in AGENTS.md (an oxlint plugin), and its corpus
├── scripts/coverage.ts            # Rewrites the README coverage list from the registries
└── .github/workflows/             # CI, deploy, PR previews and cleanup
```

**Stack.** TypeScript on [Effect](https://effect.website) v4 (`effect@4.2.2`) for everything: schemas, typed errors, HTTP client, MCP server and configuration. Bun workspaces and Turborepo run the tasks; vitest with `@effect/vitest` runs the tests; Alchemy v2 deploys to Cloudflare Workers.

**Request flow.** `worker.ts` turns the Cloudflare request into an Effect HTTP request. The MCP middleware authenticates the caller and rate-limits guests. The tool handler then asks the `Calendar`, which looks up the municipality (cached), and answers from KV or asks the collector that serves the municipality. The result is encoded against the tool's schema.

**Adding a collector.** On Ximmio: add a tenant to `packages/ximmio/src/Tenant.ts`. On Opzet: add a deployment (its host) to `packages/opzet/src/Deployment.ts`. Either way, list only the municipalities the live test proved (see that package's `VERIFICATION.md`), and run `bun run coverage`. On another platform: write an SDK package that exports `WasteCollector`s with their coverage and its registry as coverage entries, and add them to `apps/mcp/src/Collectors.ts` and `scripts/registries.ts`. The `Calendar` refuses to start if two collectors claim one municipality, unless one hands it over the day before the other starts (a dated switch). `packages/core/README.md` has the details.

**Stateless MCP.** The server uses `McpServer.layerHttpRequestScoped`: each request runs its own short-lived MCP server, and no session id is issued, so it doesn't matter which Worker instance handles a request. For the older protocol revisions (2025-03-26 to 2025-11-25) this needs Effect's stateless mode, which is merged upstream ([Effect-TS/effect#11748](https://github.com/Effect-TS/effect/pull/11748)) but not yet released. `patches/effect@4.2.2.patch` backports it, and Bun applies it on install. Delete the patch, and the `patchedDependencies` entry in `package.json`, once Effect 4.3 ships. The trade-off is that server-to-client features which need a session (log streaming, list-change notifications, subscriptions, the server asking the client questions) are unavailable. Kliko uses none of them.

**Code rules.** `AGENTS.md` lists them: no `async`/`await`, `try`/`catch`, `throw`, `any`, casts or `new Date()` in application code, and Effect everywhere. `bun run lint` enforces them.

## Scripts

Run these from the repository root.

| Command | What it does |
|---|---|
| `bun run dev` | Build, then run the stack locally under `workerd` (`alchemy dev`) |
| `bun run deploy --stage <name>` | Build and deploy a stage (`prod`, `pr-42`, …) |
| `bun run destroy --stage <name>` | Remove everything a stage created |
| `bun run build` | Build the packages (`dist/`) |
| `bun run typecheck` | `tsc` for every package and for `alchemy.run.ts` |
| `bun run lint` | Check the code rules |
| `bun run test` | All tests, through Turborepo |
| `bun run test:changed` | Only the tests affected since the last run |
| `bun run coverage` | Rewrite the README coverage list from the provider registries |

## Testing

```bash
bun run test                                   # everything
bunx vitest run --project mcp                  # just the server
bunx vitest run packages/core/test/cache.test.ts
```

- **Server tests** (`apps/mcp/test/server.test.ts`) drive the real MCP HTTP endpoint with Effect's MCP client, in every supported protocol revision. They cover the tools, error messages, owner/guest separation, `401`s, rate limiting, and statelessness (a call served by a fresh server instance).
- **Core tests** run the `Calendar` and the cache over an in-memory collector and register with Effect's `TestClock`: routing by municipality (an address never reaches a collector that doesn't serve it, and none is asked when the register is down), outages, stale data, cache lifetimes, and that nothing readable reaches the store. Property tests (`effect/Arbitrary`) check postcode normalization and date arithmetic for every input, not just examples.
- **SDK tests** check each platform's wire format, retries and timeouts, how each upstream failure reaches the `Calendar` (an outage is never "not found" or "no pickups"), and that each collector is asked on its own host. Ximmio's use recorded fixtures under `packages/ximmio/test/fixtures`; Opzet's run the real SDK over an in-memory Opzet and also cover address matching, merging calendar years into a date range, and stream names. `packages/pdok/test` checks that only the postcode is sent and that it is redacted.
- **Coverage tests** (`apps/mcp/test/coverage.test.ts`) check that the README coverage list matches the registries, that counts cannot be inflated, and that the production calendar refuses a municipality claimed twice.
- **The live contract tests** ask the real PDOK, Ximmio, Opzet, MijnAfvalwijzer, ROVA, Circulus, Amsterdam, Rd4, DeAfvalApp, Afvalinfolijn, Irado, Reinis, BurgerPortaal, Omrin, Afvalhulp, Kliko Groep and Straatbeeld services and Borsele's and Goes's calendar sites and Montferland's afvalwijzer about random addresses in every covered and left-out municipality, picked at run time and never stored. They are skipped unless you opt in, and take a few minutes each:

  ```bash
  KLIKO_LIVE=1 bunx vitest run packages/ximmio/test/live.test.ts
  KLIKO_LIVE=1 bunx vitest run packages/opzet/test/live.test.ts
  KLIKO_LIVE=1 bunx vitest run packages/mijnafvalwijzer/test/live.test.ts
  KLIKO_LIVE=1 bunx vitest run packages/rova/test/live.test.ts
  KLIKO_LIVE=1 bunx vitest run packages/circulus/test/live.test.ts
  KLIKO_LIVE=1 bunx vitest run packages/amsterdam/test/live.test.ts   # AMSTERDAM_API_KEY optional
  KLIKO_LIVE=1 bunx vitest run packages/rd4/test/live.test.ts         # paced under Rd4's 60 requests a minute
  KLIKO_LIVE=1 bunx vitest run packages/deafvalapp/test/live.test.ts  # compares with DeAfvalApp's own calendar file
  KLIKO_LIVE=1 bunx vitest run packages/afvalinfolijn/test/live.test.ts  # compares with the municipality's own month view
  KLIKO_LIVE=1 bunx vitest run packages/irado/test/live.test.ts       # compares with Irado's own calendar page
  KLIKO_LIVE=1 bunx vitest run packages/reinis/test/live.test.ts      # compares with Reinis's own calendar page and route
  KLIKO_LIVE=1 bunx vitest run packages/icalendar/test/live.test.ts   # compares with each site's printable calendar (PDF)
  KLIKO_LIVE=1 bunx vitest run packages/montferland/test/live.test.ts # compares with the afvalwijzer's month views and, with MONTFERLAND_API_KEY, the app
  KLIKO_LIVE=1 bunx vitest run packages/burgerportaal/test/live.test.ts # needs BURGERPORTAAL_API_KEY; compares with 21south's own portal
  KLIKO_LIVE=1 bunx vitest run packages/omrin/test/live.test.ts       # compares with Omrin's calendar PDF
  KLIKO_LIVE=1 bunx vitest run packages/mijnafvalhulp/test/live.test.ts # compares with the calendar file Afvalhulp's page links
  KLIKO_LIVE=1 bunx vitest run packages/klikogroep/test/live.test.ts  # compares with Kliko Groep's own answer, read by its own oracle
  KLIKO_LIVE=1 bunx vitest run packages/straatbeeld/test/live.test.ts # compares with Straatbeeld's own answer, read by its own oracle
  # Also check one address of your own in a Ximmio municipality (kept in your environment):
  KLIKO_LIVE=1 KLIKO_LIVE_POSTCODE=<postcode> KLIKO_LIVE_HOUSE_NUMBER=<n> \
    bunx vitest run packages/ximmio/test/live.test.ts
  ```

- **The nightly live check** (`.github/workflows/live.yml`) runs those tests every night at 03:17 UTC, and on demand from the Actions tab. The repository's logs are public, so the job throws away all test output: a failure message could quote an address. Only pass or fail per municipality and the counts (`scripts/live-summary.ts`) reach the log and the job summary. Its secrets are `AMSTERDAM_API_KEY`, sent only to Amsterdam's API, `BURGERPORTAAL_API_KEY`, sent only to Google's sign-in hosts for one anonymous BurgerPortaal account per run, and `MONTFERLAND_API_KEY`, sent only to the Montferland app's API; it never uses your own address. A failing run opens one issue labelled `live-check` (updated while it keeps failing, closed when it passes); [`.github/live-check.md`](.github/live-check.md) is the brief for the person or bot that fixes it. Scheduled runs start once the workflow is on `main`.

## Troubleshooting

**`Cannot prompt for approval in a non-interactive terminal`.** Add `--yes` to `alchemy deploy`/`destroy` when running with `--no-input`. The workflows already do this.

**`Cloudflare CI credentials not found`.** `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` is missing from the repository secrets.

**A Cloudflare `403` or "Authentication error" during deploy.** The token is missing a permission. Compare it with [step 2](#2-create-a-cloudflare-api-token). Secrets Store and, for a custom domain, Zone Read and DNS Edit are the usual culprits.

**`KLIKO_CACHE_SECRET` errors at startup.** It's missing or shorter than 32 characters. Generate one with `openssl rand -hex 32`.

**`This Worker requires compatibility date …` in `bun run dev`.** Your local `workerd` is older than the compatibility date in `apps/mcp/src/worker.ts`. Update Alchemy, or lower the date.

**A client says "unsupported protocol version".** Kliko supports 2025-03-26, 2025-06-18, 2025-11-25 and 2026-07-28. The 2024-11-05 revision isn't supported.

**A tool says the calendar service is not answering.** The collector (or PDOK) is down or slow, and nothing usable is cached for that address. Try again later.

**A tool says Kliko cannot read a collector's calendar for an address.** This is not an outage, and trying again will not help: the collector's answer for that home is one Kliko cannot read, or one it cannot tell from "no pickups". Use the collector's own calendar, and [open an issue](https://github.com/nkootstra/kliko/issues) naming the municipality (never the postcode or house number).

**A tool says Kliko does not cover a municipality.** It isn't in [Coverage](#coverage). If the collector uses Ximmio or Opzet and you can prove the municipality works, add it to that registry.

## Limitations

- **<!-- count:platforms -->17<!-- /count --> platforms, for now.** Only collectors on Ximmio, Opzet, MijnAfvalwijzer, ROVA, Circulus, Amsterdam's open data, Rd4, DeAfvalApp, Afvalinfolijn, Irado, Reinis, Omrin, Afvalhulp, BurgerPortaal, Kliko Groep's portals and Straatbeeld, and Borsele's and Goes's own calendar files, are wired up (Montferland's afvalwijzer has an SDK too, but serves no municipality yet), and only municipalities that passed the check. Some are left out, most of them until their collector's 2027 calendar is complete; [Coverage](#coverage) gives the reason for each.
- **One collector per municipality.** Routing is by municipality, so a municipality split between two collectors can't be served until the split can be told apart; such municipalities are left out.
- **Some calendars run only a few months ahead.** Dar and Saver publish a quarter at a time (through March 2027 as of December 2026). Answers say how far the calendar is known (`calendar_known_until`).
- **Empty calendars are real.** Addresses without kerbside collection (flats with shared containers, offices, holiday homes) return no pickups. In a few municipalities that is close to half of all addresses. In January, at MijnAfvalwijzer, DeAfvalApp, Irado and Afvalinfolijn, which keep no history across New Year, an empty calendar is answered "check with your collector" instead, since the new year may not be published yet.
- **Unofficial.** Kliko uses the APIs behind the collectors' own calendars and apps. It isn't affiliated with Ximmio, Opzet, MijnAfvalwijzer, ROVA, Circulus, the Gemeente Amsterdam, the Gemeente Borsele, the Gemeente Goes, Rd4, DeAfvalApp or Certus.biz, GSD ICT-Services, Irado, Reinis, 21south, Omrin, Afvalhulp, Kliko Groep, Straatbeeld or Solid Digital, the Gemeente Montferland, any collector or PDOK, and can break if they change their APIs.
- **MijnAfvalwijzer is read from its web page.** Its JSON API needs a key Kliko doesn't have, so Kliko reads the public calendar page. If the page's markup changes, those municipalities answer "can't be read right now" (never wrong dates) until the parser is updated; cached calendars keep answering meanwhile.
- **House letters and additions on MijnAfvalwijzer.** The site doesn't know most units by their letter or addition (about half of those sampled were unknown), and Kliko never drops one to find a calendar, so such addresses are often "not found" there.
- **Moves between collectors.** Leusden and De Bilt move to ROVA on 1 January 2027 and Arnhem on 1 July 2027 (listed under "Coming" in [Coverage](#coverage)). They are added once ROVA's calendar for them is verified (De Bilt was served ahead of its move until 18 December 2026, when ROVA was found to know homes there with no 2027 day; it waits for a 30-home recheck, as Leusden does); the nightly live check fails with "due" from each date on, so that isn't forgotten. Until then Arnhem is answered from PreZero's calendar, and only up to 30 June 2027: PreZero lists later days too, but they are not the ones ROVA will collect on, so Kliko never shows them (`calendar_known_until` ends there).
- **Types Kliko can't classify.** A collection a collector lists under a name no rule maps is never called a bin to put out: `get_bins_to_put_out` lists it under `check_with_collector`, and elsewhere its label says Kliko doesn't know whether to put it out or bring it in. The live checks fail on any new one, so each is decided from the collector's own description.
- **How far a calendar is known.** Every calendar answer gives `calendar_known_until`, the last pickup date Kliko knows. Kliko knows no pickup after it, and the collector may not have published further yet, so a later day without pickups is not the same as no pickup.
- **Collections without days.** When a collector lists a collection whose days Kliko cannot work out (Weesp's 4-weekly residual waste: Amsterdam names no start week), answers list it under `unresolved_schedules` with a reason and a note to check the collector's calendar. Kliko never guesses a day for it.
- **ROVA's GRIP-wagen.** Kliko lists the days ROVA's drop-off truck stops near an address (only the few weeks ROVA lists) as a mobile drop-off, never as a bin to put out. Where it stops is not shown yet.
- **Amsterdam's days are worked out, not published.** Amsterdam publishes rules ("odd weeks", "2nd Monday of the month"), and Kliko turns them into dates (source: Gemeente Amsterdam, Afval en Grondstoffen, open data, CC BY 4.0). Kliko reads the rules the way Amsterdam's own app does (its code is open), including week numbering after week 53 of 2026. One kind of schedule is not dated rather than guessed: residual waste every 4 weeks in Weesp, where the data does not say which weeks; those homes see their other bins only. Amsterdam's app shows six weeks ahead and holds holiday changes its staff enter by hand, which are not public; Kliko's longer calendar does not know them. Bags and some paper routes go out on the day itself, not the evening before: `get_bins_to_put_out` lists them under `put_out_tomorrow`, with Amsterdam's own instruction (`put_out`).
- **Rd4 names no street or town.** Its API confirms the exact address (letter and addition as typed) but returns no street, town or municipality, so Rd4, Maastricht, Meerssen and Valkenburg addresses read `12A, 0000ZZ`. Rd4 can't list a building's units either: leave out a letter and you get "not found", not a list to choose from, and about 2 in 5 addresses with a letter or addition (garages and shops among them) are not known to Rd4 as typed. Pruning-waste rounds are by appointment only and never shown as a collection. Maastricht's city centre puts residual waste and GFT out on the day itself, the rest of the city the evening before, and the calendar doesn't say which an address is: both rules are quoted, under `put_out_tomorrow`, never "tonight".
- **Irado's own address list.** Irado's calendar does not know many flats with an addition (in the live check, 12 of 16 sampled units with an addition in Schiedam and Vlaardingen), and its own website doesn't either: such a unit is "not found", never answered with the bare number. Irado lists days only from today, so a question about a past day has none.
- **DeAfvalApp without permission.** DeAfvalApp's disclaimer forbids reusing its information without written permission, which Kliko does not have. Kliko answers for Helmond, Land van Cuijk and Boekel anyway, one address at a time and with credit, as the owner's decision; if Certus objects, they come out. Only addresses the national register lists are answered, and DeAfvalApp has no calendar for about 1 in 4 units with a letter or addition (its own website shows nothing for them either): such a unit is "not found", so ask for the bare house number. Days are shown through the end of the last year published to December, so the first days of the next January appear only once that year is out.
- **Afvalinfolijn without written terms.** GSD's API publishes no terms of use; Kliko reads it for Bergen (L) and Oosterhout one address at a time, with credit to GSD and the municipality, as the owner's decision (see `packages/afvalinfolijn/VERIFICATION.md`). GSD's window runs about a year ahead; Kliko shows days through 31 December of the last year with December days. From 1 January 2027 Bergen (L) no longer collects paper at the door (residents take it to collection containers), so its calendar lists no paper from then.
- **Borsele and Goes under their proclaimers.** Each municipality's proclaimer allows taking over its information for personal, non-commercial use, unchanged and with the source named; commercial use needs its permission. Kliko is non-commercial, credits the municipality on every answer and shows its days and names as published, as the owner's decision (14 December 2026). At Borsele an address with an addition is "not found": its calendar knows numbers and letters only. Goes knows units with an addition.
- **No push yet.** An ICS calendar feed and evening reminders are planned but not built.
- **Session-based MCP features** (log streaming, subscriptions, server-initiated questions) are unavailable, because the server is stateless.
- **Approximate rate limit.** It is counted per Cloudflare location.
- **The Effect patch.** Until Effect 4.3, upgrading `effect` means re-checking or dropping `patches/effect@4.2.2.patch`.

## License

[MIT](LICENSE)
