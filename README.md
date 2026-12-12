# Kliko

Kliko is a remote [MCP](https://modelcontextprotocol.io) server that tells AI assistants when your bins are collected, for 43 Dutch municipalities served by 11 waste collectors (Twente Milieu, Meerlanden, Blink, Avalex, Waardlanden and others; see [Coverage](#coverage)). Ask Claude, Grok, Dot or any other MCP client "which bin goes out tonight?" and it answers from the collector's official calendar.

It runs on Cloudflare Workers and you can host your own copy in about ten minutes. [Alchemy](https://alchemy.run) does the deploying from GitHub Actions, and you keep the credentials in GitHub repository secrets.

## Key features

- **Six read-only tools**: upcoming pickups, pickups on a date, the next pickup of a type, a monthly calendar, address lookup, and "which bins go out tonight".
- **Works with any client**: every MCP protocol revision from 2025-03-26 to 2026-07-28, served statelessly. Requests can land on any Cloudflare location and keep working across deploys.
- **Only proven municipalities**: a municipality is listed only after random addresses there resolved and had next year's pickups. An address only ever goes to the one collector that serves its municipality.
- **Polite upstream**: answers come from an encrypted KV cache, so a repeated question doesn't reach the collector's API.
- **Private by design**: the cache stores no postcode or house number in plain text, and the server logs no addresses.
- **Ready for more collectors**: the tools ask a provider-neutral `Calendar`. Another collector on the same Ximmio platform is one registry entry; another platform is one more SDK.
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
                                              └─ 11 Ximmio tenants (@kliko/ximmio)
```

A tool call carries an address (postcode and house number). The `Calendar` asks [PDOK](https://www.pdok.nl), the government's address register, which municipality the postcode is in, and sends the address only to the collector that serves that municipality. A municipality no collector serves, or one Kliko leaves out, gets a clear "not covered" answer with the reason. If PDOK is down, no collector is asked. The Worker returns plain JSON: dates in `Europe/Amsterdam`, the waste type, an English label plus the Dutch term to quote as is (`dutch_name`), the number of days from today, which collector serves the address, and the last day its calendar is published for (`calendar_known_until`).

## Coverage

<!-- coverage:start (generated from packages/ximmio/src/Tenant.ts; run `bun run coverage`) -->

Kliko answers for 43 municipalities through 11 collectors, last verified on 2026-12-11.

| Municipality | Collector |
| --- | --- |
| Aalsmeer | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Almelo | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Almere | [Gemeente Almere](https://www.almere.nl/afval/afvalkalender) |
| Asten | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Berkelland | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Bloemendaal | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Borne | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Delft | [Avalex](https://www.avalex.nl/kalender/) |
| Deurne | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Diemen | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Enschede | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Gemert-Bakel | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Goeree-Overflakkee | [RAD Hoeksche Waard](https://www.radhw.nl/afvalkalender) |
| Gorinchem | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) |
| Haarlemmermeer | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Hardinxveld-Giessendam | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) |
| Heemstede | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Heeze-Leende | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Hellendoorn | [Gemeente Hellendoorn](https://www.hellendoorn.nl/afvalkalender) |
| Hengelo | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Hillegom | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Hoeksche Waard | [RAD Hoeksche Waard](https://www.radhw.nl/afvalkalender) |
| Hof van Twente | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Laarbeek | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Leidschendam-Voorburg | [Avalex](https://www.avalex.nl/kalender/) |
| Lisse | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Losser | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Midden-Delfland | [Avalex](https://www.avalex.nl/kalender/) |
| Molenlanden | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) |
| Noordwijk | [Meerlanden](https://meerlanden.nl/afvalkalender) |
| Nuenen, Gerwen en Nederwetten | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Oldenzaal | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Oostzaan | [Gemeente Oostzaan](https://www.oostzaan.nl/afvalkalender) |
| Oudewater | [Gemeente Woerden en Oudewater](https://www.woerden.nl/afvalkalender) |
| Pijnacker-Nootdorp | [Avalex](https://www.avalex.nl/kalender/) |
| Rijswijk | [Avalex](https://www.avalex.nl/kalender/) |
| Someren | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Son en Breugel | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) |
| Venlo | [Gemeente Venlo](https://www.venlo.nl/afvalkalender) |
| Vijfheerenlanden | [Waardlanden](https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender) |
| Wassenaar | [Avalex](https://www.avalex.nl/kalender/) |
| Wierden | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) |
| Woerden | [Gemeente Woerden en Oudewater](https://www.woerden.nl/afvalkalender) |

Left out, though the collector uses the same system:

| Municipality | Collector | Why |
| --- | --- | --- |
| Haaksbergen | [Twente Milieu](https://www.twentemilieu.nl/afvalkalender) | Twente Milieu publishes the Haaksbergen calendar only as PDFs per waste type, at https://www.twentemilieu.nl/haaksbergen; its API has no dates for Haaksbergen. |
| Helmond | [Blink](https://www.mijnblink.nl/inwoners/afvalkalender) | Blink's API returns every waste type on every day for Helmond, so it cannot be trusted. Helmond has its own calendar at https://www.helmond.nl. |
| Kaag en Braassem | [Meerlanden](https://meerlanden.nl/afvalkalender) | Cyclus, not Meerlanden, collects in most of Kaag en Braassem. See https://www.cyclusnv.nl. |
| Voorschoten | [Avalex](https://www.avalex.nl/kalender/) | The municipality of Voorschoten collects its own waste and has its own app. See https://www.voorschoten.nl. |
| Zandvoort | [Meerlanden](https://meerlanden.nl/afvalkalender) | Meerlanden's API has no calendar for Zandvoort. Ask the municipality of Zandvoort. |

<!-- coverage:end -->

How a municipality gets on this list: for each one, random addresses picked from PDOK at run time (never stored) must resolve at its collector, no address may be answered by another collector, and the collector must have pickups for the next calendar year. Addresses without kerbside pickups (flats with shared containers) are normal and return an empty calendar. [`packages/ximmio/VERIFICATION.md`](packages/ximmio/VERIFICATION.md) has the results; the opt-in live test (see [Testing](#testing)) repeats the check.

## Tools

Every tool takes an address: `postcode` (`0000ZZ` or `0000 zz`), `house_number`, and an optional `house_letter` and `addition`. Only an owner with a default address can leave it out (see [Auth model](#auth-model)).

| Tool | What it answers | Extra parameters |
|---|---|---|
| `lookup_address` | Which collector serves this address, and how does it know it? | none |
| `get_upcoming_pickups` | Collections from today through the next N days | `days` (0–366, default 14), `types` |
| `get_pickups_on_date` | What is collected on one day | `date` (`YYYY-MM-DD`) |
| `get_next_pickup` | The next collection of one type, or of any type | `type` |
| `get_pickup_calendar` | The full calendar for the coming months, grouped by month | `months` (1–12, default 3) |
| `get_bins_to_put_out` | What goes to the curb tonight, and what is collected today | none |

The waste types are `GREY` (residual), `GREEN` (garden and food), `PAPER`, `PACKAGES` (plastic, metal and cartons), `TREE` (Christmas trees), `GREY_PACKAGES` (residual waste and packaging in one bin, as in Almere), `BRANCHES`, `TEXTILE` and `MOBILE_DROP_OFF` (a truck parked nearby where you bring waste yourself; nothing is picked up at the door). A type Kliko doesn't know comes back under the collector's own code, with `dutch_name: null`.

There is also a prompt, `bins_tonight`, and a resource, `kliko://address/default`, which shows the owner's default address. Guests get no address from it.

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

Errors come back as a tool result with `isError: true` and a message the assistant can act on: an unknown address, an ambiguous one (with the candidates listed), a bad date, a municipality Kliko doesn't cover (with the reason and where to look instead), or a collector or PDOK that is not answering right now.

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
```

[Configuration reference](#configuration-reference) explains what each one does. Your address goes only into secrets, never into the repository.

### 4. Deploy

Push to `main`, or re-run the latest workflow on the **Actions** tab. The `CI` workflow:

1. installs dependencies with Bun, then builds, typechecks, lints and tests (`check` job);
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
| `KLIKO_DEFAULT_POSTCODE` | no | Worker | Owner's default address. Needs `KLIKO_DEFAULT_HOUSE_NUMBER` and only applies to owner requests. |
| `KLIKO_DEFAULT_HOUSE_NUMBER` | no | Worker | See above. |
| `KLIKO_DEFAULT_HOUSE_LETTER` | no | Worker | Only if the address has a house letter. |
| `KLIKO_DOMAIN` | no | Alchemy | Custom domain, e.g. `kliko.example.com`. Attached on the `prod` stage only; the zone must be on the same Cloudflare account. |

## Local development

Prerequisites: [Bun](https://bun.sh) 1.4.4 or later (the version is pinned in `package.json`) and a Cloudflare account. Cloudflare is needed even locally, because Alchemy keeps its state there.

```bash
git clone https://github.com/<you>/kliko.git
cd kliko
bun install                       # also applies patches/effect@4.2.1.patch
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

The collectors' API and PDOK are free and unauthenticated, so Kliko caches aggressively to keep their load low.

| What | Fresh for | Notes |
|---|---|---|
| Postcode → municipality | 30 days | From PDOK; unknown postcodes are kept for 1 hour |
| Address lookups | 30 days | Not-found answers are kept for 1 hour |
| Calendars | 12 hours | One fetch covers a window of about 14 months; narrower questions are answered from it |
| Stale fallback | up to 7 days | Served only when a collector or PDOK is down or times out, never for real errors |

The cache is Cloudflare KV, and entries expire on their own after 40 days. What is stored:

- **Keys** are `kliko:v2:` plus an HMAC-SHA256 of the collector and the query, so no postcode or house number is ever written in plain text.
- **Values** are encrypted with AES-256-GCM, with the key as associated data. An entry copied to another key doesn't decrypt.
- Both keys are derived from `KLIKO_CACHE_SECRET`. Without it, the KV contents are unreadable and unlinkable.

The cache lives in `@kliko/core` (`packages/core/src/ResponseCache.ts`, `SealedStore.ts`), so every collector gets it, and it works on any Effect `KeyValueStore`. The Worker plugs in KV through `apps/mcp/src/KvStore.ts`. `KLIKO_CACHE_SECRET` must be at least 32 characters; a shorter one stops the Worker at startup.

**Who sees what.** PDOK receives the postcode only, never the house number; the postcode is sent as a redacted parameter, so it doesn't appear in traces or logs. The collector that serves the municipality receives the postcode and house number, as its own app would. No other collector hears of the address.

The Worker never logs addresses. Errors that might contain upstream payloads are mapped to generic messages before they reach a client or a log.

## Rate limiting

Guests get **30 tool calls per minute per IP**, enforced by a Cloudflare [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). The limit is counted per Cloudflare location, so it's approximate. Listing tools and other protocol traffic isn't counted; the owner isn't limited. A limited call gets JSON-RPC error `-32002`. To change the limit, edit `GUEST_CALLS_PER_MINUTE` in `apps/mcp/src/worker.ts`.

## Architecture

```
.
├── alchemy.run.ts                 # The Alchemy stack: Worker, KV, rate limit, domain
├── apps/mcp/                      # @kliko/mcp: the Worker
│   ├── src/worker.ts              #   Worker entry: bindings, settings, layers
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
│   ├── src/Testing.ts             #   An in-memory collector for tests
│   ├── test/                      #   Calendar, routing, cache and property tests
│   └── README.md                  #   The model, the cache, and how to add a provider
├── packages/pdok/                 # @kliko/pdok: postcode → municipality from PDOK's Locatieserver
├── packages/ximmio/               # @kliko/ximmio: Effect SDK for the Ximmio API, shared by many collectors
│   ├── src/Tenant.ts              #   The tenant registry: codes, hosts, served and left-out municipalities
│   ├── src/Client.ts              #   The raw API and one WasteCollector per tenant
│   ├── test/                      #   Wire, fixture, registry, adapter and live contract tests
│   ├── VERIFICATION.md            #   How each municipality was proven
│   └── README.md                  #   SDK docs, including how the live API behaves
├── patches/effect@4.2.1.patch     # Backport of Effect's stateless MCP mode (see below)
├── scripts/check-rules.ts         # Enforces the code rules in AGENTS.md
├── scripts/coverage.ts            # Rewrites the README coverage list from the registry
└── .github/workflows/             # CI, deploy, PR previews and cleanup
```

**Stack.** TypeScript on [Effect](https://effect.website) v4 (`effect@4.2.1`) for everything: schemas, typed errors, HTTP client, MCP server and configuration. Bun workspaces and Turborepo run the tasks; vitest with `@effect/vitest` runs the tests; Alchemy v2 deploys to Cloudflare Workers.

**Request flow.** `worker.ts` turns the Cloudflare request into an Effect HTTP request. The MCP middleware authenticates the caller and rate-limits guests. The tool handler then asks the `Calendar`, which looks up the municipality (cached), and answers from KV or asks the collector that serves the municipality. The result is encoded against the tool's schema.

**Adding a collector.** On Ximmio: add a tenant to `packages/ximmio/src/Tenant.ts` with the municipalities you proved (see `VERIFICATION.md`), and run `bun run coverage`. On another platform: write an SDK package that exports `WasteCollector`s with their coverage, and add them to the list in `apps/mcp/src/worker.ts`. The `Calendar` refuses to start if two collectors claim one municipality. `packages/core/README.md` has the details.

**Stateless MCP.** The server uses `McpServer.layerHttpRequestScoped`: each request runs its own short-lived MCP server, and no session id is issued, so it doesn't matter which Worker instance handles a request. For the older protocol revisions (2025-03-26 to 2025-11-25) this needs Effect's stateless mode, which is merged upstream ([Effect-TS/effect#11748](https://github.com/Effect-TS/effect/pull/11748)) but not yet released. `patches/effect@4.2.1.patch` backports it, and Bun applies it on install. Delete the patch, and the `patchedDependencies` entry in `package.json`, once Effect 4.3 ships. The trade-off is that server-to-client features which need a session (log streaming, list-change notifications, subscriptions, the server asking the client questions) are unavailable. Kliko uses none of them.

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
| `bun run coverage` | Rewrite the README coverage list from the tenant registry |

## Testing

```bash
bun run test                                   # everything
bunx vitest run --project mcp                  # just the server
bunx vitest run packages/core/test/cache.test.ts
```

- **Server tests** (`apps/mcp/test/server.test.ts`) drive the real MCP HTTP endpoint with Effect's MCP client, in every supported protocol revision. They cover the tools, error messages, owner/guest separation, `401`s, rate limiting, and statelessness (a call served by a fresh server instance).
- **Core tests** run the `Calendar` and the cache over an in-memory collector and register with Effect's `TestClock`: routing by municipality (an address never reaches a collector that doesn't serve it, and none is asked when the register is down), outages, stale data, cache lifetimes, and that nothing readable reaches the store. Property tests (`effect/Arbitrary`) check postcode normalization and date arithmetic for every input, not just examples.
- **SDK tests** use recorded fixtures under `packages/ximmio/test/fixtures`: the wire format, retries and timeouts, how each upstream failure reaches the `Calendar`, that each tenant is asked on its own host, and that the README coverage list matches the registry. `packages/pdok/test` checks that only the postcode is sent and that it is redacted.
- **The live contract test** asks the real PDOK and Ximmio APIs about random addresses in every covered and left-out municipality, picked at run time and never stored. It is skipped unless you opt in, and takes a few minutes:

  ```bash
  KLIKO_LIVE=1 bunx vitest run packages/ximmio/test/live.test.ts
  # Also check one address of your own (kept in your environment):
  KLIKO_LIVE=1 KLIKO_LIVE_POSTCODE=<postcode> KLIKO_LIVE_HOUSE_NUMBER=<n> \
    bunx vitest run packages/ximmio/test/live.test.ts
  ```

## Troubleshooting

**`Cannot prompt for approval in a non-interactive terminal`.** Add `--yes` to `alchemy deploy`/`destroy` when running with `--no-input`. The workflows already do this.

**`Cloudflare CI credentials not found`.** `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` is missing from the repository secrets.

**A Cloudflare `403` or "Authentication error" during deploy.** The token is missing a permission. Compare it with [step 2](#2-create-a-cloudflare-api-token). Secrets Store and, for a custom domain, Zone Read and DNS Edit are the usual culprits.

**`KLIKO_CACHE_SECRET` errors at startup.** It's missing or shorter than 32 characters. Generate one with `openssl rand -hex 32`.

**`This Worker requires compatibility date …` in `bun run dev`.** Your local `workerd` is older than the compatibility date in `apps/mcp/src/worker.ts`. Update Alchemy, or lower the date.

**A client says "unsupported protocol version".** Kliko supports 2025-03-26, 2025-06-18, 2025-11-25 and 2026-07-28. The 2024-11-05 revision isn't supported.

**A tool says the calendar service is not answering.** The collector (or PDOK) is down or slow, and nothing usable is cached for that address. Try again later.

**A tool says Kliko does not cover a municipality.** It isn't in [Coverage](#coverage). If the collector uses Ximmio and you can prove the municipality works, add it to the registry.

## Limitations

- **43 municipalities, for now.** Only collectors on Ximmio are wired up, and only municipalities that passed the check. Avri's region is left out until it publishes its 2027 calendar.
- **Unofficial.** Kliko uses the API behind the collectors' own apps. It isn't affiliated with Ximmio, any collector or PDOK, and can break if they change their APIs.
- **No push yet.** An ICS calendar feed and evening reminders are planned but not built.
- **Session-based MCP features** (log streaming, subscriptions, server-initiated questions) are unavailable, because the server is stateless.
- **Approximate rate limit.** It is counted per Cloudflare location.
- **The Effect patch.** Until Effect 4.3, upgrading `effect` means re-checking or dropping `patches/effect@4.2.1.patch`.

## License

[MIT](LICENSE)
