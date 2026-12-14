# AGENTS.md

Kliko is a remote MCP server on Cloudflare Workers that answers questions about Dutch waste collection, for the municipalities served by the Ximmio tenants in `packages/ximmio/src/Tenant.ts`, the Opzet deployments in `packages/opzet/src/Deployment.ts`, the MijnAfvalwijzer entries in `packages/mijnafvalwijzer/src/Registry.ts`, ROVA's registry in `packages/rova/src/Registry.ts`, Circulus's in `packages/circulus/src/Registry.ts`, Amsterdam's in `packages/amsterdam/src/Registry.ts`, the Rd4 platform's in `packages/rd4/src/Registry.ts` and DeAfvalApp's in `packages/deafvalapp/src/Registry.ts`. It is built so more collectors can be added: a provider-neutral core, one Effect SDK per provider platform, a postcode-to-municipality locator, and the Worker on top.

## Layout

- `packages/core`: `@kliko/core`, the provider-neutral model (addresses, municipalities, `PlainDate`, `PickupType`), the `WasteCollector`, `Locator` and `AddressRegister` contracts (the register lists the addresses under a postcode, for a collector that cannot check an address itself) (a collector's coverage can name `handovers`: a municipality's last day with that collector, after which its pickups are never shown and the address is answered as covered by the next one), the `Calendar` that routes each address to the collector serving its municipality, the sealed `ResponseCache`, and `Upstream`, the safeguards every SDK shares (upstream failures and when to retry them, the retry policy, `guard`: one fixed host, no redirects followed, no client spans; `readText`/`readJson`: a body size cap that stops the download). Its only dependency is `effect`.
- `packages/pdok`: `@kliko/pdok`, the `Locator` and the `AddressRegister` over PDOK's Locatieserver. Both send only the postcode, redacted; the register reads every address under it (at most 1,000) and matches the number, letter and addition locally.
- `packages/ximmio`: `@kliko/ximmio`, the Effect-native SDK for the Ximmio API, the tenant registry (`Tenant.ts`, an allowlist of proven municipalities) and one collector per tenant. `VERIFICATION.md` records how each municipality was proven. It depends on `effect` and `@kliko/core`.
- `packages/opzet`: `@kliko/opzet`, the same for Opzet, which each collector runs on its own host: the SDK, the deployment registry (`Deployment.ts`: host, served and left-out municipalities, stream icon overrides) and one collector per deployment. Its own `VERIFICATION.md`.
- `packages/mijnafvalwijzer`: `@kliko/mijnafvalwijzer`, the same for MijnAfvalwijzer, one public website for many municipalities. It reads the public HTML calendar page (the JSON API needs a key Kliko was not given; see the transport decision in its README): the SDK, the page Schema (`schemas/Page.ts`), the registry (`Registry.ts`: who publishes each proven municipality, and waste-type rules by code and label) and one collector per entry. Its own `VERIFICATION.md`.
- `packages/rova`: `@kliko/rova`, the same for ROVA, which runs its own public calendar API (no key) for its municipalities: the SDK, the registry (`Registry.ts`: served municipalities with ROVA's own municipality numbers, exclusions, and `upcoming` moves to ROVA with their date) and one collector. A municipality in `upcoming` is not routed; the nightly live check fails with "due" once its date passes. Its own `VERIFICATION.md`.
- `packages/circulus`: `@kliko/circulus`, the same for Circulus, whose public calendar site (`mijn.circulus.nl`, no key) keeps the chosen address in a session cookie: the SDK (one session with its own cookie jar per lookup, never shared, stored or logged; the page heading must name exactly the address asked for), the registry (`Registry.ts`: served municipalities with Circulus's own numbers) and one collector. Its live test compares every home with Circulus's calendar file (`/afvalkalender.ics`). Its own `VERIFICATION.md`.
- `packages/amsterdam`: `@kliko/amsterdam`, the same for the Gemeente Amsterdam's open Afvalwijzer table (`api.data.amsterdam.nl`, an optional key in `AMSTERDAM_API_KEY`, sent as `X-Api-Key` only when set and never logged). Amsterdam publishes rules, not dates: `src/schemas/Rule.ts` reads each row as no pickup, dated (weekly, even/odd ISO weeks, nth weekday, every 4 weeks from the route name's start date, a day-month list) or unresolved with a fixed reason, the way Amsterdam's own open-source app reads them (days from `afvalwijzerOphaaldagen2`), and the calendar runs only as far as every rule is known. Even/odd weeks need a `parity.turns` entry in the registry for each ISO year after a 53-week year (2027 is recorded; next 2033); the nightly check fails with "due" five days before the last known one ends, and 30 days before the key expires. On Mondays it also surveys every rule value in the table and watches the Amsterdam App backend's reading code for changes (`KLIKO_LIVE_WEEKLY=1`). A schedule carries Amsterdam's put-out instruction (`putOut`, evening before or same day). Its own `VERIFICATION.md`.
- `packages/rd4`: `@kliko/rd4`, the same for Rd4's public calendar API (`data.rd4.nl/api/v1/waste-calendar`, no key), which carries three collectors: Rd4 (ten South Limburg municipalities), Gemeente Maastricht, and Geul en Maas (Meerssen, Valkenburg aan de Geul). One endpoint, one year per request: a 200 calendar, or a 422 whose message alone says "no such address" or "year not published" (anything else is an upstream error). There is no address lookup: the current year's calendar is the check, and the answer names no street, town or municipality, so the address keeps them blank (never invented). `src/schemas/PickupType.ts` maps codes (`best_bag` is a kerbside BEST-tas, never textiles; `pruning_waste` is by appointment only and skipped); each registry entry holds the collector's own put-out rules per code (Maastricht's residual waste and GFT are `SameDay`: the city centre puts them out on the day). `data.rd4.nl/robots.txt` disallows all agents; using the API as Rd4's own site does is the owner's decision (see its README). Its own `VERIFICATION.md`.
- `packages/deafvalapp`: `@kliko/deafvalapp`, the same for DeAfvalApp (Certus.biz), whose data service (`dataservice.deafvalapp.nl`, no key) answers `service=OPHAALSCHEMA` for a postcode and number with plain text, `CODE;dd-mm-yyyy;…;` per line, read strictly (`src/schemas/Wire.ts`). Three collectors: Blink (Helmond), Gemeente Land van Cuijk, Gemeente Boekel; Maashorst is listed only as excluded until its 2027 calendar appears (the nightly check fails with "due" once it lists December 2027). DeAfvalApp answers an unknown address with an empty body, so `findAddresses` checks the exact unit against the `AddressRegister` (PDOK, postcode only); a plain address is never checked with DeAfvalApp, but a unit with a letter or addition that has no days while its bare number has days is "not found" (never "no pickups" or the bare number's days, the owner's decision); empty for any other listed address is no kerbside pickups. Days are shown only through 31 December of the last year with December days. Each registry entry has its own code table (`codes`) and put-out rules. Its disclaimer forbids reuse without written permission: proceeding is the owner's decision (`PERMISSION_REQUIRED`, see its `VERIFICATION.md`), and the collectors come out if Certus objects. Its own `VERIFICATION.md`.
- `apps/mcp`: the Worker, which serves the MCP server. It talks only to `Calendar`; `Collectors.ts` lists every platform's collectors and SDK layers.
- `alchemy.run.ts`: the Alchemy v2 stack, with the Worker, KV, rate limit, secrets and domain.
- `patches/effect@4.2.1.patch`: backports Effect's stateless MCP mode (#11748). Delete it when upgrading to Effect 4.3.
- `.github/workflows/`: CI, the prod deploy from `main`, PR previews and their cleanup, and the nightly live check (`live.yml`), whose public log shows only pass/fail per municipality and counts (`scripts/live-summary.ts`). A failing run opens a `live-check` issue; `.github/live-check.md` is the brief for fixing it.
- `scripts/check-rules.ts`: enforces the code rules below. Run it with `bun run lint`.
- `scripts/workerd-check.ts`: runs every SDK, PDOK, the shared upstream safeguards and the sealed cache inside workerd against local fixtures (`apps/mcp/test/workerd/`), with no network (`bun run test:workerd`, also in CI).
- `scripts/smoke.ts`: asks a deployed Worker (a PR preview or production) about one random address per platform over MCP, counts only (`bun scripts/smoke.ts <mcp url>`). Live traffic: run it by hand.
- `scripts/coverage.ts`: rewrites the README coverage list from every provider registry (`bun run coverage`); `apps/mcp/test/coverage.test.ts` fails when they differ.
- `docs/ARCHITECTURE.md`: the design and why (layers, data flows, caching, errors, upstream safeguards, scheduled maintenance). Keep it in step with the code.
- `INSTALL.md`: instructions an agent follows to connect a client to the public server. Keep its commands in step with "Connecting a client" in the README.

## Testing

- After a change, run `vitest run --since-last-run` to test only what the change affects.
- Test what a person sees, over the real layers: `@kliko/core`'s `Testing.makeFake()` for the calendar and the cache, `Testing.makeLocator()` for the municipality register, `Testing.makeRegister()` for the address register, the SDKs' in-memory Ximmio, Opzet, MijnAfvalwijzer, ROVA, Circulus, Amsterdam, Rd4 and DeAfvalApp (`Ximmio.layerTest`, `Opzet.layerTest`, `MijnAfvalwijzer.layerTest`, `Rova.layerTest`, `Circulus.layerTest`, `Amsterdam.layerTest`, `Rd4.layerTest`, `DeAfvalApp.layerTest`) for the adapters, and the MCP client over HTTP for the server.
- Use `TestClock` for "now", `it.effect.prop` with `effect/Arbitrary` for laws that must hold for every input, and add a provider's adapter tests next to its SDK.
- A test that guards a rule (privacy, guests never get the default address, stale data only during outages) should fail when that rule is broken. Check it by breaking the rule once.
- After a change to how an SDK or `Upstream` talks HTTP, also run `bun run test:workerd`.
- Before you finish, run `vitest run` once for the whole suite.

Shortcuts from the repo root: `bun run test:changed` runs only the affected tests; `bun run test` runs the full suite through Turborepo. `bun run typecheck` and `bun run lint` must pass too.

## Code rules (application code: `packages/*/src`, `apps/*/src`)

- Use Effect v4 only (pinned at `effect@4.2.1`). The modules live at `effect/ai`, `effect/http` and `effect/http-api`; there is no `effect/unstable/*` any more.
- Never write an Effect, Schema or Alchemy API from memory. Read the pinned source first (see Sources).
- Don't use `async`/`await`, `try`/`catch`, raw `fetch`, Promises, `throw`, `any`, `as` casts, `process.env`, `new Date()` or `Date.now()`.
  - The only exception is the Worker entrypoint boundary, and only if Alchemy requires it.
  - `bun run lint` checks these rules. An exception needs a trailing `// rules-allow: <rule> (reason)`.
- Use `Match` instead of `switch`, and the `.match` of a `Schema.TaggedUnion` for unions.
- Use `Effect.catchTag`/`catchTags` or `Match.valueTags` for errors and unions, never a hand-written `._tag ===` comparison.
- Typed errors are `Schema.TaggedError`, never `Data.TaggedError` or `Data.Error`.
- No loops (`for`, `while`) and no `let`: use `effect/Array` (`Arr.map`, `Arr.reduce`, `Arr.groupBy`) and `effect/Record`.
- No mutable `Map`, `Set` or `WeakMap`; state lives in a `Ref` or in a service.
- Sort with `Arr.sort` and an `Order` (`Order.combine`, `Order.mapInput`), never `.sort()` or `.localeCompare()`.
- `Effect.die` takes a typed error, never a string.
- Use `Effect.gen` for workflows, and `Effect.fn("Domain.op")` for public and non-trivial functions.
- Use `Schema` for every external shape: upstream payloads, tool parameters, config and stored state. Decode unknown input; never cast it.
- Typed errors use `Schema.TaggedError`. Each operation's type lists exactly the errors it can fail with.
- Read configuration through `Config`, and wrap secrets in `Redacted`.
- Wire everything with `Layer`.
- Take time from `Clock`/`DateTime`, and pickup days as `PlainDate`s in `Europe/Amsterdam`.
- Use `HttpClient` from `effect/http`, narrowed with `Upstream.guard` (or, where it cannot apply, the same refusal of redirects and no client spans while a URL holds an address), every attempt under a timeout, and bodies read with `Upstream.readText`/`readJson` (or a streamed read with its own cap).
- Keep code runtime-agnostic: no `Bun.*`, `node:` or platform packages in `src`. Bun-only code belongs in `scripts/`.
- TypeScript runs with `strict`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`. `tsc --noEmit` must report zero errors.

## Privacy

- Never commit a real address. That covers tests, fixtures, docs and examples.
- Use the postcode `0000ZZ` (real Dutch postcodes start at 1000) and "Teststraat, Testdorp".
- The live contract tests (`packages/ximmio/test/live.test.ts`, `packages/opzet/test/live.test.ts`, `packages/mijnafvalwijzer/test/live.test.ts`, `packages/rova/test/live.test.ts`, `packages/circulus/test/live.test.ts`, `packages/amsterdam/test/live.test.ts`, `packages/rd4/test/live.test.ts`, `packages/deafvalapp/test/live.test.ts`) run only when `KLIKO_LIVE=1`. They pick random addresses per municipality from PDOK at run time and log only counts (`KLIKO_LIVE_SAMPLES` per municipality; `KLIKO_LIVE_REPORT` appends one JSON line of counts per municipality). An extra address of your own comes from `KLIKO_LIVE_POSTCODE`/`KLIKO_LIVE_HOUSE_NUMBER` (Ximmio only). `KLIKO_LIVE_CODES` adds candidate CBS codes to the MijnAfvalwijzer survey, and `KLIKO_LIVE_CANDIDATES=deployment:code,code` surveys candidates at an Opzet deployment.
- Never record an upstream address id (Opzet's `bagid`, Ximmio's address id, ROVA's `koad`) or a raw response either. A ROVA address id is `postcode:number:addition`, and a Circulus one `postcode:number:suffix`: never log either. Never record Circulus's `arisId`, `objectCode`, a unit link or a session cookie. An Amsterdam address id is `postcode:number:letter:addition`: never log it, nor a BAG id from its table, a row's `Waar` text (it can name streets and numbers), or the API key. An Rd4 address id is `postcode:number:extension`: never log it. A DeAfvalApp address id is `postcode:number:letter:addition`: never log it, nor the website's session cookies, its redirect URL or a calendar file's `LOCATION` lines (the live test's oracle; all hold the address). A MijnAfvalwijzer address id is its page path, which holds the postcode and number: never log it, and keep the HTTP client's tracing off for any request whose URL holds an address (`HttpClient.TracerDisabledWhen`).
- Never write a sampled or personal address into a file, a log, a fixture or a commit, including verification notes: record counts only.
- Add a municipality to a registry only after the live test proves it: random addresses resolve at that tenant or deployment, none at another, there are pickups next calendar year, no address has pickups this year but none next year, every sampled home shows exactly the days the collector publishes (the live tests compare each with the collector's own answer, read without the SDK), and every dated type is mapped or knowingly left as "check with your collector". Amsterdam publishes rules, not dates, so its live test compares every sampled home with a separate reading of the raw rules (the oracle in its live test, sharing no code with `Rule.ts`), the owner's decision (see its `VERIFICATION.md`). DeAfvalApp's live test compares every sampled home with the calendar file DeAfvalApp's own website offers (a session per address, its own parser and label table). MijnAfvalwijzer and DeAfvalApp allow at most 1 in 30 sampled homes without next year's calendar, the owner's decision in each case (see their `VERIFICATION.md`). Otherwise list it under `excluded` with the reason, and record the counts in that package's `VERIFICATION.md`.
- One municipality, one collector: the `Calendar` refuses to start if two collectors serve the same one, across platforms too.

## Sources

Clone these to a scratch directory; don't vendor them.

- Effect: `github.com/Effect-TS/effect`. The package ships its own guides (`MCP.md`, `HTTPAPI.md`, `SCHEMA.md`) and `ai-docs/`.
  - The installed source is at `node_modules/.bun/effect@4.2.1/node_modules/effect/src`.
- distilled (the SDK shape): `github.com/alchemy-run/distilled`, in `packages/core` and any small provider.
- Alchemy v2 (pinned `2.0.0-beta.88`): `github.com/alchemy-run/alchemy` and `https://alchemy.run/llms.txt`.
  - The installed source is the authority: `node_modules/.bun/alchemy@2.0.0-beta.88*/node_modules/alchemy/src` and `node_modules/.bun/@alchemy.run+cloudflare@2.0.0-beta.88*/node_modules/@alchemy.run/cloudflare/src`. The repository's `main` is ahead of beta.88 and differs.
  - `examples/` and `website/src/content/docs/cloudflare/` are the most useful.
  - `packages/integration-tests/test/Pi/fixtures/McpWorker.ts` serves MCP from a Worker.
- Upstream behaviour: see `packages/ximmio/README.md`, `packages/opzet/README.md`, `packages/mijnafvalwijzer/README.md`, `packages/rova/README.md`, `packages/circulus/README.md`, `packages/amsterdam/README.md`, `packages/rd4/README.md` and `packages/deafvalapp/README.md`, under "What the live API does" ("What the live site does").
- Adding a provider: see `packages/core/README.md`, under "Adding a provider".

## Commits

Use Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
