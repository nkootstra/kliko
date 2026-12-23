# Kliko

Kliko is a remote MCP server for Dutch waste collection on Cloudflare Workers.
The Worker queries the provider-neutral `Calendar`. Each provider platform has its own Effect SDK.
[Architecture](docs/ARCHITECTURE.md) records the design. [Adding a provider](packages/core/README.md#adding-a-provider) covers the SDK contract.

## Privacy

- Real addresses, including live samples, stay in memory during verification. Record counts only. Use `0000ZZ`, Teststraat, Testdorp in examples and fixtures.
- Never record address IDs, raw upstream responses, session cookies, tokens, secrets or URLs that identify an address or grant access to a calendar. This includes logs, traces, test failures and verification notes.
- PDOK receives only the postcode. The address register matches the number, letter and addition locally. A different unit or the bare number cannot substitute for the requested unit.
- Guests never receive the default address.

## Coverage decisions

- Provider registries determine coverage. Each package's README describes upstream behaviour. Its `VERIFICATION.md` records access decisions, restrictions, admission evidence and approved exceptions.
- One collector serves a municipality on any given day. A dated switch requires a handover the day before the next collector starts. Missing publication and outages are gaps. Neither means “no pickups”.
- For partial calendars, `NotListed` requires an exact register match in the municipality and an approved `unlisted` rule.
- Add a municipality to a registry only after the live test proves it. Random homes must resolve at the intended collector and none elsewhere. The sample must show next year's pickups. No home with pickups this year may lack them next year unless a documented exception applies.
- Compare each home's dates with an independent reading of the collector's publication. Map every dated type or explicitly leave it as “check with your collector”. A publication watch alone cannot admit a municipality.
- Failed candidates stay under `excluded` with a reason. Record counts in the package's `VERIFICATION.md`. [Live checks](.github/live-check.md) cover reruns and publication checks.
- Registry changes require `bun run coverage` and `bun run inventory`. If the number of municipalities or platforms changes, run `bun run coverage:github` on `main` after the merge. CI's `description` job fails until then. Research in `docs/inventory/municipalities.json` has no runtime effect.

## Code rules

- Application code uses native Effect v4. The installed Effect, Schema and Alchemy sources are authoritative. The Worker entrypoint is the only boundary where Alchemy can require an exception.
- Use `Effect.gen` for workflows, named `Effect.fn` for public and non-trivial functions, and `Layer` for dependencies. Decode external data with `Schema`. Model each operation's exact failures with `Schema.TaggedError`. Use `Config` and `Redacted` for secrets.
- Use `Clock` or `DateTime` for time. Pickup days are `PlainDate` values in `Europe/Amsterdam`.
- SDKs use Effect `HttpClient` and the shared `Upstream` safeguards. Pin the host, refuse redirects, disable address-bearing client spans, time out each attempt and cap streamed bodies.
- Cache keys include the registry entry and SDK `cacheRevision`. Bump the revision if identical upstream data can produce a different address or schedule. Record SDK source changes in `apps/mcp/test/cacheRevisions.json`. Stale answers are allowed only during outages.
- `packages/*/src` and `apps/*/src` are runtime-independent. No Bun or Node APIs, raw fetch, Promises, async/await, try/catch, throw, any, casts or native date construction. [Oxlint rules](scripts/oxlint/kliko.ts) enforce the code restrictions. A suppression must name one rule and give a reason.

## Verification

- Test public behaviour through real layers. Mock only at system boundaries. Use `TestClock` for time and the MCP client over HTTP for server tests. Verify that a regression test fails when the rule is broken.
- Required checks are affected tests, typecheck, lint and the full Vitest suite. SDK or `Upstream` HTTP changes also require `bun run test:workerd`. Live tests are opt-in with `KLIKO_LIVE=1`.
- Commits follow Conventional Commits.
