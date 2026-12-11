# Kliko

Kliko is a remote [MCP](https://modelcontextprotocol.io) server that tells AI assistants when [Twente Milieu](https://www.twentemilieu.nl) collects your bins. Ask Claude, Grok, Dot or any other MCP client "which bin goes out tonight?" and it answers from the official collection calendar.

It runs on Cloudflare Workers and you can host your own copy in about ten minutes. [Alchemy](https://alchemy.run) does the deploying from GitHub Actions, and you keep the credentials in GitHub repository secrets.

## Key features

- **Six read-only tools**: upcoming pickups, pickups on a date, the next pickup of a type, a monthly calendar, address lookup, and "which bins go out tonight".
- **Works with any client**: every MCP protocol revision from 2025-03-26 to 2026-07-28, served statelessly. Requests can land on any Cloudflare location and keep working across deploys.
- **Polite to Twente Milieu**: answers come from an encrypted KV cache, so a repeated question doesn't reach the upstream API.
- **Private by design**: the cache stores no postcode or house number in plain text, and the server logs no addresses.
- **Ready for more collectors**: the tools ask a provider-neutral `Calendar`, so another collector is one more SDK, not a rewrite.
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
                                         │  routes the address to the collector that serves it
                                         ├─ KV cache (hashed keys, encrypted values)
                                         └─ collectors, on a cache miss
                                              └─ Twente Milieu (@kliko/twentemilieu)
```

A tool call carries an address (postcode and house number). The `Calendar` asks each registered collector in turn until one knows the address, fetches that collector's calendar, and the Worker returns plain JSON: dates in `Europe/Amsterdam`, the waste type, an English label plus the Dutch term to quote as is (`dutch_name`), the number of days from today, and which collector serves the address. Twente Milieu is the only collector today.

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

The waste types are `GREY` (residual), `GREEN` (garden and food), `PAPER`, `PACKAGES` (plastic, metal and cartons) and `TREE` (Christmas trees).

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
  }
}
```

Errors come back as a tool result with `isError: true` and a message the assistant can act on: an unknown address, an ambiguous one (with the candidates listed), a bad date, or "Twente Milieu's calendar service is not answering right now".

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

Twente Milieu's API is free and unauthenticated, so Kliko caches aggressively to keep its load low.

| What | Fresh for | Notes |
|---|---|---|
| Address lookups | 30 days | Not-found answers are kept for 1 hour |
| Calendars | 12 hours | One fetch covers a window of about 14 months; narrower questions are answered from it |
| Stale fallback | up to 7 days | Served only when Twente Milieu is down or times out, never for real errors |

The cache is Cloudflare KV, and entries expire on their own after 40 days. What is stored:

- **Keys** are `kliko:v2:` plus an HMAC-SHA256 of the collector and the query, so no postcode or house number is ever written in plain text.
- **Values** are encrypted with AES-256-GCM, with the key as associated data. An entry copied to another key doesn't decrypt.
- Both keys are derived from `KLIKO_CACHE_SECRET`. Without it, the KV contents are unreadable and unlinkable.

The cache lives in `@kliko/core` (`packages/core/src/ResponseCache.ts`, `SealedStore.ts`), so every collector gets it, and it works on any Effect `KeyValueStore`. The Worker plugs in KV through `apps/mcp/src/KvStore.ts`. `KLIKO_CACHE_SECRET` must be at least 32 characters; a shorter one stops the Worker at startup.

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
│   ├── src/Calendar.ts            #   The questions, routed across collectors
│   ├── src/Collector.ts           #   The WasteCollector contract a provider implements
│   ├── src/ResponseCache.ts       #   Sealed cache in front of every collector
│   ├── src/Testing.ts             #   An in-memory collector for tests
│   ├── test/                      #   Calendar, routing, cache and property tests
│   └── README.md                  #   The model, the cache, and how to add a provider
├── packages/twentemilieu/         # @kliko/twentemilieu: Effect SDK for the Twente Milieu API
│   ├── src/Client.ts              #   The raw API and its WasteCollector adapter
│   ├── test/                      #   Wire, fixture, adapter and live contract tests
│   └── README.md                  #   SDK docs, including how the live API behaves
├── patches/effect@4.2.1.patch     # Backport of Effect's stateless MCP mode (see below)
├── scripts/check-rules.ts         # Enforces the code rules in AGENTS.md
└── .github/workflows/             # CI, deploy, PR previews and cleanup
```

**Stack.** TypeScript on [Effect](https://effect.website) v4 (`effect@4.2.1`) for everything: schemas, typed errors, HTTP client, MCP server and configuration. Bun workspaces and Turborepo run the tasks; vitest with `@effect/vitest` runs the tests; Alchemy v2 deploys to Cloudflare Workers.

**Request flow.** `worker.ts` turns the Cloudflare request into an Effect HTTP request. The MCP middleware authenticates the caller and rate-limits guests. The tool handler then asks the `Calendar`, which answers from KV or asks the collector that serves the address, and the result is encoded against the tool's schema.

**Adding a collector.** Write an SDK package that exports a `WasteCollector` (see `packages/twentemilieu/src/Client.ts`), and pass it to `Calendar.layer` in `apps/mcp/src/worker.ts`. The tools, the cache, the error messages and the tests of everything above the collector stay as they are. `packages/core/README.md` has the details.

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

## Testing

```bash
bun run test                                   # everything
bunx vitest run --project mcp                  # just the server
bunx vitest run packages/core/test/cache.test.ts
```

- **Server tests** (`apps/mcp/test/server.test.ts`) drive the real MCP HTTP endpoint with Effect's MCP client, in every supported protocol revision. They cover the tools, error messages, owner/guest separation, `401`s, rate limiting, and statelessness (a call served by a fresh server instance).
- **Core tests** run the `Calendar` and the cache over an in-memory collector with Effect's `TestClock`: routing across collectors, outages, stale data, cache lifetimes, and that nothing readable reaches the store. Property tests (`effect/Arbitrary`) check postcode normalization and date arithmetic for every input, not just examples.
- **SDK tests** use recorded fixtures under `packages/twentemilieu/test/fixtures`: the wire format, retries and timeouts, and how each upstream failure reaches the `Calendar`.
- **The live contract test** calls the real Twente Milieu API. It is skipped unless you opt in:

  ```bash
  KLIKO_LIVE=1 KLIKO_LIVE_POSTCODE=<your postcode> KLIKO_LIVE_HOUSE_NUMBER=<n> \
    bunx vitest run packages/twentemilieu/test/live.test.ts
  ```

## Troubleshooting

**`Cannot prompt for approval in a non-interactive terminal`.** Add `--yes` to `alchemy deploy`/`destroy` when running with `--no-input`. The workflows already do this.

**`Cloudflare CI credentials not found`.** `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` is missing from the repository secrets.

**A Cloudflare `403` or "Authentication error" during deploy.** The token is missing a permission. Compare it with [step 2](#2-create-a-cloudflare-api-token). Secrets Store and, for a custom domain, Zone Read and DNS Edit are the usual culprits.

**`KLIKO_CACHE_SECRET` errors at startup.** It's missing or shorter than 32 characters. Generate one with `openssl rand -hex 32`.

**`This Worker requires compatibility date …` in `bun run dev`.** Your local `workerd` is older than the compatibility date in `apps/mcp/src/worker.ts`. Update Alchemy, or lower the date.

**A client says "unsupported protocol version".** Kliko supports 2025-03-26, 2025-06-18, 2025-11-25 and 2026-07-28. The 2024-11-05 revision isn't supported.

**A tool says the calendar service is not answering.** Twente Milieu is down or slow, and nothing usable is cached for that address. Try again later.

## Limitations

- **Twente Milieu only, for now.** The `Calendar` can ask several collectors, but Twente Milieu is the only one written. Other Ximmio-based collectors use the same API with a different company code, and they aren't wired up.
- **Unofficial.** Kliko uses the API behind Twente Milieu's own app. It isn't affiliated with Twente Milieu and can break if they change that API.
- **No push yet.** An ICS calendar feed and evening reminders are planned but not built.
- **Session-based MCP features** (log streaming, subscriptions, server-initiated questions) are unavailable, because the server is stateless.
- **Approximate rate limit.** It is counted per Cloudflare location.
- **The Effect patch.** Until Effect 4.3, upgrading `effect` means re-checking or dropping `patches/effect@4.2.1.patch`.

## License

[MIT](LICENSE)
