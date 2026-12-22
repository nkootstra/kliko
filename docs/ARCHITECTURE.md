# Kliko's architecture

This document explains how Kliko is put together and why. Use it to change the design or add a provider. The coverage list, the tools and self-hosting live in the [README](../README.md). The code rules live in [AGENTS.md](../AGENTS.md). Each provider's upstream behaviour lives in its package README under "What the live API does".

## Packages

```mermaid
graph TD
  core["@kliko/core<br/>model, Calendar, ResponseCache, Upstream"]
  pdok["@kliko/pdok<br/>Locator + AddressRegister"]
  sdks["provider SDKs<br/>ximmio · opzet · mijnafvalwijzer · rova<br/>circulus · amsterdam · rd4 · deafvalapp<br/>afvalinfolijn · irado · reinis · mijnafvalhulp<br/>burgerportaal · omrin · icalendar<br/>montferland · straatbeeld · klikogroep"]
  mcp["apps/mcp<br/>Cloudflare Worker, MCP server"]
  effect["effect 4.2.1 (patched)"]
  core --> effect
  pdok --> core
  sdks --> core
  mcp --> core
  mcp --> pdok
  mcp --> sdks
```

- **Core** knows no provider. Its only dependency is `effect`.
- **SDKs** never depend on each other. DeAfvalApp, MijnAfvalwijzer (for Rotterdam), Afvalhulp, iCalendar, Straatbeeld and Kliko Groep need an `AddressRegister`, which the Worker provides from PDOK. iCalendar owns `Ics`, the iCalendar reader, and exports it for any provider that reads `.ics` files.
- **The Worker** is the only place that names every provider (`apps/mcp/src/Collectors.ts`).

## Layers

```mermaid
graph BT
  fetch["FetchHttpClient.layer"]
  kv["KeyValueStore<br/>(Cloudflare KV)"]
  cache["ResponseCache.layer<br/>(AES-GCM sealed, HMAC-named keys)"]
  pdokL["Pdok.layer() → Locator"]
  reg["Pdok.layerRegister() → AddressRegister"]
  sdkL["one layer per SDK<br/>(HttpClient, Config, Retry)"]
  cal["Calendar.layer(Collectors.all)"]
  http["makeHttpEffect<br/>McpServer + CallerMiddleware"]
  fetch --> pdokL
  fetch --> reg
  fetch --> sdkL
  reg --> sdkL
  kv --> cache
  pdokL --> cal
  sdkL --> cal
  cache --> cal
  cal --> http
```

Everything above is built once per isolate, the first time the Worker's `fetch` runs. No layer holds request state:

- **Caller.** The caller (owner or guest) is resolved per MCP request by `CallerMiddleware`.
- **Address.** The address travels as a function argument.
- **Circulus session.** Circulus's cookie jar is made inside each lookup and dropped after it.
- **Runtime context.** Alchemy's `RuntimeContext` is captured from the first request (`apps/mcp/src/worker.ts`). It is one object per isolate: it reads bindings from the running fiber and holds no request data.

A cold isolate pays for loading the bundle and for building these layers before it answers. Module load does no work that a request may not need: the `Europe/Amsterdam` zone (an `Intl` formatter, about 10 ms to make) is made the first time a date is read (`PlainDate.amsterdam()`), so `initialize` and `tools/list` never make it. `PlainDate.today()` and `nowLocalTime()` resolve that zone when their Effect runs, not when it is built, so a layer may hold one of them without making the zone; `apps/mcp/test/coldstart.test.ts` guards this over the Worker's own wiring (`apps/mcp/src/Answers.ts`). The provider SDK layers are built with the rest, though those two requests never use them. Building all eight takes about 5 ms. Deferring them is not worth it: the collectors take their SDK service when the `Calendar` is built, so even Effect's on-demand `LayerMap` would need a wrapper per SDK, and a malformed setting such as `XIMMIO_REQUEST_TIMEOUT` would then fail only tool calls instead of every request.

## A question, end to end

```mermaid
sequenceDiagram
  participant C as MCP client
  participant W as Worker (Handlers)
  participant Cal as Calendar
  participant P as PDOK
  participant K as ResponseCache (KV)
  participant S as one collector's SDK
  C->>W: tools/call get_bins_to_put_out {postcode, house_number}
  W->>W: authenticate, rate-limit guests, choose address
  W->>Cal: resolve(query)
  Cal->>K: locator entry for the postcode
  K-->>Cal: miss
  Cal->>P: postcode only (Redacted)
  P-->>Cal: municipality
  Cal->>K: candidates for (collector, full query)
  Cal->>S: findAddresses(query) — only the collector serving that municipality
  S-->>Cal: candidates
  Cal->>Cal: selectAddress (exact letter and addition, never another household)
  W->>Cal: upcoming(located, 1 day)
  Cal->>K: schedule window (read once per tool call)
  Cal->>S: schedules(addressId, window) on miss
  Cal-->>W: pickups (clamped to the collector's window: its first and last day there)
  W->>Cal: unresolved(located)
  Cal->>K: the same window, from this call's memory
  W-->>C: put_out_tonight / put_out_tomorrow / ...
  K->>K: writes after the answer (waitUntil)
```

The handlers decode the input, call the `Calendar`, and translate the result. The rules they apply are presentational: which bucket a pickup goes in, and the put-out note.

### A dated switch between collectors

A collector's coverage can date its municipalities: `starts` gives its first day in one, `handovers` its last. Together they give a window. Resolving picks the collector whose window holds today in Amsterdam, and each date is answered by the collector whose window holds that date:

```mermaid
graph LR
  q["resolve(address), today"] --> r{"served, and today<br/>within the window?"}
  r -->|"A: through lastDay"| a["resolves at A; handover Switches/Ends;<br/>days ≤ lastDay from A, later days from B<br/>(or a gap: AfterLastDay, NotFoundAtNext,<br/>NotListedAtNext, Unavailable)"]
  r -->|"B: from firstDay = lastDay + 1"| b["B answers; pickups from firstDay"]
  r -->|"none: A past lastDay, no B"| g["NotCovered: who collects now"]
  r -->|"B before firstDay, no A"| s["resolves at B with start {firstDay};<br/>days before: a gap (BeforeStart)"]
```

- **Stitched by date.** Every date is answered by the collector whose window holds it: A's days through its last day, B's from its first, never A's later days nor B's earlier ones, even for a past range. A range across the switch shows both halves, so the evening before the first day `put_out_tonight` shows B's first collection. B is asked only when a question reaches its days (the next pickup reaches them only when A has none before the switch); a question inside A's window, `calendar_known_until` and `unresolved_schedules` included, never asks B, so an outage at B does not touch it. B is looked up at most once per question. An outage at B degrades: A's days are answered and B's come back as an `Unavailable` gap; an address B does not know leaves those days as a `NotFoundAtNext` gap, naming B, and a real address B's partial calendar does not list (`unlisted`) as a `NotListedAtNext` gap with B's reason and note, never "B did not find this address". `calendar_known_until` is B's last published day when the question reached B's days, else A's last day.
- **Days Kliko has no data for.** `Calendar.answer(at, range)` (and `answerNext` for the next pickup) gives one question's pickups, gaps, `knownUntil` and unresolved schedules from one lookup at B. Its gaps are `BeforeStart` (B starts and no collector in Kliko serves the address before then; days in the past before a start too), `AfterLastDay` (A ends and B is not in Kliko), `NotFoundAtNext` (B is in Kliko but does not know the address), `NotListedAtNext` (B lists some addresses only there, and not this real one) and `Unavailable` (B, or a collector that starts later, could not answer; the gap keeps its `CollectorUnavailable`). The range tools return the first four as `not_covered` (ask elsewhere) and the last as `unavailable`, each with a message that forbids reading them as "no pickups". Each `unavailable` entry also carries its error's `reason` (after `from`, `to` and `message`), for programs that read the output, such as `scripts/smoke.ts`; the model is told to say what `message` says. An `Unavailable` gap says to ask again in a few minutes only when its error is `transient`; a lasting one (`transient: false`, such as BurgerPortaal's empty calendar: shared containers or a calendar not published yet, Kliko cannot tell which) says Kliko cannot read that collector's calendar for this address, that trying again will not help, and points to the collector's own calendar and to Kliko's issues page. `NotFoundAtNext` and `NotListedAtNext` point to the issues page too. A question all of whose days are gaps fails with those messages and each gap's hint (ask again shortly for a transient `Unavailable`), and so does `get_next_pickup` when today is a gap (before a start it points to `get_upcoming_pickups`). `get_next_pickup` with no pickup found while a collector holding later days was down fails as an outage, never `next: null`. The strict `pickups`, `upcoming`, `on` and `next` still fail on an outage, so a caller that reads only pickups never sees a missing day as an empty one.
- **A collector that starts later is down.** Before its first day, if it cannot be reached when the address is looked up, the address is `NotCovered` with its `starts` (the day, and the previous collector) and the error's `transient`: the answer points to the calendar residents use until then and, for a short outage (`true`), says to ask again in a few minutes for the days from the first day; for a lasting one (`false`, an answer Kliko cannot read) it says Kliko cannot read that calendar for this address, that trying again will not help, and points to the issues page. If it goes down after the lookup, its days are an `Unavailable` gap and `calendar_known_until` is the day before its first day (never `null`, which means nothing is published). Kliko still asks it to confirm the address before its first day (see "Who learns what").
- **Who collects today.** Before a start, `lookup_address` gives the previous collector as `collector` (`null` when the registry names none), never the collector that has not started yet; `collector_change` names that one and its first day.
- **Before the switch.** Every tool answer from A carries `collector_change`: "A collects at this address through <lastDay>; from <firstDay> B does, and Kliko shows B's days from then." When B is not in Kliko (Arnhem's handover to ROVA today), it says Kliko does not answer for B there yet. Before a start with no collector before it, `collector_change` says Kliko knows no collection before the first day.
- **Same collector, new calendar.** A municipality can move its calendar to a new host while the same collector goes on collecting (Middelburg, Best on 1 January 2027). A handover with `sameCollector: true` makes `collector_change` say "The collector does not change on <firstDay>, only its calendar", never that another collector takes over; after the switch, a past day before the first is a `BeforeStart` gap whose `handedOverBy` names the old calendar (and `sameCollector`), so it reads "<collector> moves its calendar on <firstDay>" and points to the old calendar, never to a "current collector". A start whose `previous` names a `calendar` (e.g. "Best's 2026 calendar on MijnAfvalwijzer") does the same when the old calendar is outside Kliko: "moves its calendar", and "until then the days are in <calendar>". The README coverage list says the same ("only the calendar moves").
- **Listed but not dated yet.** An Opzet deployment can list stream icons under `undated`: collections it lists for an address but has not dated (Best's paper in its first 2027 calendar). While no year fetched has a day for any stream of that type, the collector returns it as unresolved with the reason `not_published`, so `unresolved_schedules` tells the resident its days are not published yet and to check with the municipality, never that it is not collected. The live test fails with "due" once the host dates it, and the icon is dropped.
- **Routing a shared postcode.** A postcode can span two municipalities of one collector; resolving uses the one whose window holds today. Kliko does not know which of the two the address is in, so on a shared postcode with different windows the address may get the other municipality's window (a known risk, small: windows differ only around a switch).
- **Startup.** The `Calendar` refuses two collectors on one municipality unless one hands it over the day before the other starts; see "Registries and coverage".
- **Cache.** Windows are applied after the cache, like handovers, so a switch takes effect at midnight whatever is cached.

## Who learns what

| Service | Receives |
|---|---|
| PDOK | The postcode only, as a `Redacted` URL parameter. The house number, letter and addition are matched locally. |
| The one collector that serves the municipality | The full address, in that provider's own form. No other collector hears of it, except on a dated switch: the next collector hears of it when a question reaches its first day or later. A collector that starts later with no collector before it in Kliko hears of addresses there before its first day. |
| DeAfvalApp's collectors | The full address, and PDOK (postcode only) to check that a unit exists. |
| iCalendar's collectors (Borsele, Goes) | The number and letter with the postcode (Goes: and the addition), in the URL of the municipality's own result page and calendar file; PDOK (postcode only) first. Borsele never gets an addition. |
| Montferland's afvalwijzer collector (none served yet) | The postcode, number, letter and addition in the address form, in a session of its own; the site then holds the address in that session. |
| Kliko Groep's collectors | PDOK (postcode only) first; then Kliko Groep's client id, the postcode and the house number, in the URL path (the client's tracing off, no URL in a span, log or error), only for a plain address PDOK lists exactly. A unit with a letter or addition is never sent. |
| Straatbeeld's collector (none served yet) | PDOK (postcode only) first; then the postcode and house number, in a POST body (never a URL), only for an address PDOK lists exactly. A unit's letter and addition are never sent (Straatbeeld ignores them). |
| Cloudflare KV | Only sealed entries: AES-256-GCM values under HMAC-SHA256 key names. No postcode or address is stored in clear. |
| Logs and spans | Operation names, error tags and counts. One info line per tool call (`apps/mcp/src/CallLog.ts`): the tool's name (a call to a tool the server lacks never reaches the middleware, so it gets no line; `toolName` still logs any name it does not know as "unknown"), owner or guest, how it ended (answered, a tool error, failed with its JSON-RPC code, interrupted), its milliseconds, its failed lookups (`fail`) counted by reason (`failures`, e.g. `{"timeout":1}`: `FailureReason` values only, those that occurred; a stale stand-in is not counted, its lookup still says `stale`), each cache lookup as collector, kind and outcome (`CallEvents`), with the milliseconds it waited on upstream for every outcome but a store hit (`hvc schedule miss 812ms`: per platform and step, the evidence for its deadlines; `bun scripts/step-latency.ts` turns tail output or a Workers Logs export into p50, p99 and max per collector and step), and its requests to upstream (`upstream`), counted by how each ended: `ok`, `timeout`, `network`, `http3xx`, `http4xx`, `http5xx`, `unreadable` or `interrupted` (cut off before it ended: a sibling request failed first, or a deadline above it passed), retries included, a shared fetch counted in the call that made it. Never the arguments, the guest's IP, a cache key, an error's message, detail or issue. The HTTP client's own spans are off wherever the URL holds an address (`Upstream.guard`). Ximmio keeps them, because it posts the address in the body and its URLs hold none. PDOK turns them off too, and sends no `traceparent`, though its postcode is a `Redacted` URL parameter. |
| Afvalinfolijn's collectors | The postcode and house number (with letter and addition) at `api.afvalinfolijn.nl`, in a JSON body; then only GSD's own ids. |
| Provider session state | Circulus and Afvalhulp: one cookie jar per lookup, never shared, stored or logged. Afvalhulp's form token lives only in that session; the calendar file URL its page links opens without a session, so the SDK never reads it (only the live test's oracle does, in memory). BurgerPortaal: one anonymous account per isolate, its tokens held in memory (`Redacted`), never stored, shared beyond the isolate or logged. |
| Credentials | `AMSTERDAM_API_KEY` goes only to Amsterdam's API, as `X-Api-Key`, and only when set. `BURGERPORTAAL_API_KEY` goes only to Google's sign-in hosts, as `X-Goog-Api-Key`; the anonymous account's ID token goes only to BurgerPortaal's API, and neither token nor the account's uid is logged. The owner token and cache secret never leave the Worker. |

## Addresses

The terms below are kept apart on purpose:

- **Valid address.** The address is in BAG/PDOK. That proves nothing about a collector.
- **Covered municipality.** A registry lists the municipality, after the live test proved it.
- **Recognised address.** The collector's `findAddresses` returns the address.
- **No kerbside pickups.** The collector knows the address and lists no days.

Each collector checks addresses its own way:

| Collector | How it checks an address |
|---|---|
| Ximmio, Opzet, ROVA, Circulus, MijnAfvalwijzer, Amsterdam | The upstream itself says whether it knows the address. The SDK keeps only the units that match. |
| Afvalhulp | Its form refuses an unknown address in its own words. Its address list is not BAG: it can accept a letter or addition and name the bare number, so the calendar page's heading must name exactly the unit asked for, or it is "not found". A real address it refuses is `NotListed` (`unlisted`, below): the SDK asks the `AddressRegister` (PDOK, postcode only) only then. Afvalhulp once refused every address for an evening in its ordinary words; `NotListed` is never cached, and the nightly check fails when more than half of the sampled plain addresses are refused. |
| Rd4 | The current year's calendar is the check. A 422 "no such address" means not found. Rd4 gives no street or town, so those stay blank. |
| Afvalinfolijn | Upstream returns only rows that match the unit asked for. The SDK still keeps only a row whose postcode, number, letter and addition all equal the request, and one in the collector's own GSD municipality; anything else is "not found" or an upstream error. |
| Irado | The calendar answer is the check: `{"valid":false}` means not found. Irado's register is its own, and lacks many units with an addition; those are "not found", as on Irado's own site. The answer's address is one line of text, not split: street and town stay blank. |
| Reinis | The address form's server action is the check, in a session of its own: Reinis's "not found" and "out of region" codes mean not found. Reinis sometimes answers a bare number with one of its units, so the address it chose (its `scoop_address` cookie) must match the postcode, number and addition asked for; otherwise not found. Street and town are Reinis's. |
| Omrin | The address lookup the calendar form's script calls, then the form's result page in the same session: `204` at the lookup, or Omrin's exact unknown-address page (an empty tab list, no text) for an address the lookup knows, shown again in a second session of its own, means not found. A unit matches only Omrin's own spelling of its letter and addition; a unit never answers for its bare number. A calendar runs the form in a session of its own, and the result page's PDF links must echo the address sent. |
| DeAfvalApp | Upstream answers an unknown address with an empty body. The SDK checks the exact unit against the `AddressRegister` (PDOK, postcode only). A unit with no days while its bare number has days is "not found". |
| iCalendar (Borsele, Goes) | Borsele's calendar file answers an unknown address, letter or year with an empty calendar, so it proves nothing. The SDK checks the exact unit against the `AddressRegister`, then asks the municipality's result page: a 200 with a file link per published year, or a redirect for an unknown address. At Borsele an addition is "not found" without asking; Goes knows units as `12A-3`. A file is read only for a year the page links, every event must fall in that year (at Goes, one listed in its own year's file too is dropped as a duplicate), and an empty file for such a year is an error, never "no pickups" (at Goes, except where the page lists no next collections either). |
| Kliko Groep | Upstream keys its calendar by postcode and house number and reads a letter or addition written into the number in an undocumented way. The SDK checks the exact unit against the `AddressRegister` (PDOK, postcode only); anything it does not list exactly is "not found"; a unit with a letter or addition is never asked for, and in both (`unlisted`) municipalities a real one is `NotListed` with its `unitReason`; a plain address Kliko Groep answers with its exact 412 is `NotListed` there. A known address with no day is `no_days_published` ("check with your collector"), never "no pickups". |
| Straatbeeld | Upstream keeps one calendar per postcode: any number under a known postcode, and any letter, gets that postcode's days. The SDK checks the exact unit against the `AddressRegister` (PDOK, postcode only); anything it does not list exactly is "not found", a unit with a letter or addition it lists gets its postcode's calendar under its own id (the owner's decision), and a listed address is "not found" only on Straatbeeld's exact 422 "no data" message. |

`Collector.selectAddress` is the last guard, shared by every collector:

- It picks the candidate whose letter and addition match exactly.
- A named letter or addition is never dropped: `1C` is never answered with `1`.
- A bare number may be answered with its only unit, and the answer names that unit (the owner's decision).

A national register lookup is not required for every provider. It costs a request and proves only that the address is valid. DeAfvalApp and iCalendar need it for every address, because their upstreams cannot tell "unknown address" from "no pickups" (iCalendar also asks the result page, which can, but names no street or town), and so does Straatbeeld, which answers any number under a postcode it knows, and Kliko Groep, whose reading of a letter or addition is undocumented; a collector with `unlisted` (MijnAfvalwijzer in Rotterdam, Afvalhulp in Terneuzen; Kliko Groep for a plain address) asks it only for an address the collector does not list (iCalendar in Borsele asks it a second time then). MijnAfvalwijzer (before asking a unit as `A2`) and Ximmio (before taking a unit it writes in other fields, a letter as addition or an addition split into letter and digits) ask it only to rule out another unit at the number that reads the same joined.

### Measuring step latency

`bun scripts/step-latency.ts --by-outcome < export.json` reports p50, p95, p99 and max in milliseconds for each source, step and outcome. Add `--json` for machine-readable rows. Without `--by-outcome`, the report keeps the original pooled p50, p99 and max.

For deadline analysis, inspect `miss` and `uncached` separately. A `shared` time measures a wait for another request. A `fail` or `stale` time includes a failed load. Store hits carry no time. Check each sample count. With fewer than 100 observations, nearest-rank p99 equals the maximum. These measurements alone do not set a deadline.

## Upstream calls

Every SDK keeps its own request lifecycle, because what an answer means differs per upstream:

- statuses that are answers;
- what an unknown address looks like;
- pagination;
- sessions.

What every SDK shares lives in `@kliko/core`'s `Upstream`:

- `guard(client, { host, headers })` fixes the host and refuses to follow redirects. A 307/308 would re-send the address elsewhere. It also turns off client spans. Opzet guards once per call, with the deployment's host. Ximmio (a host per tenant, address in the body) and PDOK (redacted parameter) keep their own redirect refusal instead; PDOK also turns off its client spans itself.
- `keepAnswers(lookup, { capacity, ttl })` keeps an SDK's answers for a moment (30 s by default, `ANSWER_TTL`), in the isolate's memory, never in a store, keyed by a `Data.Class` of the SDK's own address fields (never logged). Only answers are kept, never a failure, at most `capacity` at once. It is for an upstream with no address endpoint, where the lookup and the calendar that follows ask for the same URL: the lookup `keep`s its answer and the calendar `get`s it. Only finished answers are shared: a request still in flight is never joined, so callers asking for one key at once each ask upstream. On Workers a caller woken by another request's I/O hangs on its own next fetch, and a request cancelled with its Worker request would fail everyone waiting on it; `bun run test:workerd` checks both across requests. MijnAfvalwijzer's page cache is a `keepAnswers` too, and so is iCalendar's result page, which the lookup and the calendar both read.
- `readText` and `readJson` read a body up to a cap (2 MiB by default) and stop the download past it. MijnAfvalwijzer streams its large HTML page with its own cap and stops at the end of the calendar.
- `readJsonAs(operation, response, schema)` reads a body that says it is JSON (`isJson`: `application/json`, any parameters) with `readJson`'s cap and decodes it with `decodeWith`, which names where it broke (`issueOf`) and never quotes a value or a key no schema declares (a record's keys are the response's own: a year, a postcode, a street; even a bare word reads `[key]`); any other body is `notJson`. `failHttp` fails with `httpError`, and `isTransientStatus` (5xx, 408, 429) is the one status rule behind `isTransient` and PDOK's own failures. Amsterdam keeps its own JSON test, since its table also answers `application/hal+json`.
- The failures `UpstreamHttpError`, `UpstreamDecodeError` and `TransportError` never carry a body, URL or address.
- `httpError(operation, response)` builds every SDK's `UpstreamHttpError`, an Effect that reads "now" from `Clock` (so `TestClock` governs it). Its `Retry-After` comes from the pure `retryAfterSecondsAt(header, now)`, which reads the header with Effect's `Headers.parseRetryAfter` (both RFC 9110 forms: delay-seconds, or an HTTP-date in the IMF-fixdate, RFC 850 or asctime form) and gives the seconds until it, rounded up, and 0 once past. Effect reads an RFC 850 two-digit year with a fixed pivot (00–69 as 20xx, 70–99 as 19xx) rather than RFC 9110's "at most 50 years ahead", so `-71` is long past (retried on the backoff) rather than 2071 (not retried). It also reads day and month names in any case and a leap second (`:60`); those headers counted as no `Retry-After` before, and now their wait counts. Anything malformed (a sign, a fraction, a bad date) counts as no `Retry-After`. A huge delay is saturated, never dropped, so it is never retried early.
- `isTransient` covers network errors, timeouts, 5xx, 408 and 429. `isRetryable` adds that `Retry-After` must be at most 3 s. A longer one is not waited for: the call fails at once with its transient error.
- `defaultPolicy` retries at most three times, with jittered exponential backoff from 250 ms, never shorter than `Retry-After` (the header's delay is a floor under the backoff). `makePolicy(waitOf)` builds the same policy over an SDK's own failures (Amsterdam's adds `ApiKeyRefused`). Ximmio's adds `UpstreamRejected` the same way, and retries only what its `isRetryable` accepts.
- `budgeted(policy, timeout)` stops the retries once a retry would start one attempt's timeout or more after the first failure, counting the wait before it: a backoff or `Retry-After` is never slept for past the budget (a `Retry-After` of 3 s under a 2 s timeout fails at once, rather than sleeping 3 s and asking again). `send` applies it to every SDK's policy, and PDOK's locator and register, which retry on their own, apply it too. Fast failures (a reset connection, a 503) are retried as before, but an attempt that hung to its timeout is retried at most once. A host that never answers is asked twice, not four times: with the cache cold, a tool call hears "unavailable" after about 20 s, not 42 s (Irado, 15 s per attempt: about 30 s, not 62 s). The failure is still a transient `CollectorUnavailable`, so a stale entry is served exactly as before, only sooner. The budget is the configured timeout (`<PREFIX>_REQUEST_TIMEOUT` accepts 1 to 60 seconds): the defaults (10 s, Irado 15 s) leave room for three `Retry-After` waits of 3 s only when each 429 or 503 answers in under about 0.5 s (with 10 s, the third wait must start by 7 s after the first failure, and the two attempts before it share the 1 s left after two waits; a slower upstream gets two retries), but a shorter timeout (below about 9 s, with fast failures) also cuts the `Retry-After` and backoff retries short. The budget counts time, not attempts: a slow failure that takes most of a timeout (a 5xx after 9 s) uses most of it, so the retries after it stop early, as after a timeout.
- `send(request, read, options)` is the request pipeline: a transport failure becomes a `network` `TransportError`, `read` turns the response into an answer or a failure, each attempt runs under the SDK's timeout (past it, a `timeout` `TransportError`), each failed attempt is logged at debug level (operation and error tag only), and what `retryable` accepts is retried by the SDK's policy, inside an optional span. Every SDK sends through it except PDOK. Ximmio sends through it without `guard` (each tenant has its own host, so its client refuses redirects itself) and with its own `isRetryable`, which never retries a `status: false` reply except code 164, which for a registered tenant is Ximmio's outage (the owner's decision, 19 December 2026; transient, so the cache may serve stale).
- `clientConfig(prefix, defaults)` reads `<PREFIX>_USER_AGENT` and `<PREFIX>_REQUEST_TIMEOUT` (`RequestTimeout`: 1 to 60 seconds, both included. Shorter would time every attempt out at once, and longer, up to `Infinity`, would leave attempts and `budgeted` without a useful limit. Anything outside fails when the config is read, like any malformed setting. A test that needs a short wait moves the `TestClock`. Every SDK default, and PDOK's, which reads no setting, is checked against the same bounds in `apps/mcp/test/requestTimeouts.test.ts`); `makeRetry(key, policy)` makes an SDK's `Retry` reference (under the SDK's own key) and the layer that replaces it; `toUnavailable(collector, error)` maps the shared failures onto `CollectorUnavailable`, with `reason` from `reasonOf(error)` (`timeout` or `network`; HTTP 429 `rateLimited`; 5xx or 408 `upstreamError`; any other 3xx or 4xx `refused`; an unreadable answer `unreadable`, unless the SDK knows what it means: `UpstreamDecodeError.reason` says `addressGone`, an address the upstream found before and no longer knows, or `outOfArea`, one it places in another municipality; either is counted and retried as any decode failure, and `detail` stays "<operation>: unreadable response").

Each SDK wraps every attempt in a timeout (`Config.requestTimeout`) and has its own `Retry` reference, so tests can turn retries off per SDK. The `WasteCollector` adapter maps these failures onto `CollectorUnavailable { transient, reason }` (with `Upstream.toUnavailable`, plus the SDK's own failures). `reason` (`FailureReason` in `@kliko/core`, also on `LocatorUnavailable`) is the one closed set of failure kinds: anything that tells failures apart reads it, never the `detail` text, and the `collector unavailable` and `locator unavailable` log lines carry it as a field. `transient` stays the only switch for stale data and for "ask again"; every reason but `noDays` (whose SDK says) is always or never transient. For an answer an SDK could not read, `toUnavailable` keeps the `UpstreamDecodeError`'s `issue` on the `CollectorUnavailable`, apart from `detail`: only the live check prints it (`LiveOutcome` in `@kliko/pdok/testing`), to tell such failures apart in its public summary. It is in no tool answer, log line or cache entry (`apps/mcp/test/issue.test.ts`), and `apps/mcp/test/issueGuard.test.ts` runs every SDK's readers over broken answers to hold that no issue quotes an address. The MCP tool then says "try again in a few minutes" only when `transient` is true; otherwise it says Kliko cannot read the collector's calendar for this address and points to the collector's own calendar and to Kliko's issues page (see Errors).

When a client disconnects, Cloudflare cancels the invocation and its outstanding subrequests; Kliko adds nothing of its own for this.

PDOK's address register (DeAfvalApp's unit check) reads only the pages PDOK's count needs, in one stable order (`sort=id asc`), three at a time (Cloudflare allows six open connections per invocation; the rest are left for the collector's own requests): one request for most postcodes, at most 50 for the largest it reads (5,000 addresses). One listing shares six retries across its pages, so it costs at most 56 requests, and it has 20 seconds in all. Waiting counts against the deadlines. A request that Cloudflare holds for one of its six connections has already started, so its 5-second attempt timeout counts the wait (other requests of the same invocation can hold those connections). A page waiting in Kliko's own queue of three has not started, but the listing's 20 seconds count its wait. A page whose count differs from the first page's, or a total that comes up short, means the register changed mid-read: a transient failure, never a short or shifted list. A postcode past 5,000 is refused for good with `Pdok.TOO_MANY` (reason `tooManyAddresses`, which the MCP tools read, never the wording), which the MCP tools say as Kliko's limit ("Trying again will not help"), never "not found" and never the collector's fault. Every one of these is a Workers subrequest, and Cloudflare caps subrequests per invocation by plan: 50 on Workers Free, 10,000 on Workers Paid. The 5,000 bound assumes the Paid plan. Nothing in the repository names the plan (`alchemy.run.ts` sets none, and the README's setup says Kliko's services have free allowances that personal use should fit): on Workers Free, the largest listing (up to 56 requests) passes 50 on its own, so a self-hosted Kliko on Free should lower `MAX_ADDRESSES` to about 4,000 (40 pages, 6 retries, and the locator and collector requests of one lookup).

## Errors

```mermaid
graph LR
  up["SDK: UpstreamHttpError / UpstreamDecodeError / TransportError<br/>(+ provider-specific, internal)"]
  cu["core: CollectorUnavailable {transient, reason}"]
  nf["core: AddressNotFound / AmbiguousAddress"]
  nl["core: NotListed {reason}"]
  nc["core: NotCovered {reason}"]
  lu["core: LocatorUnavailable {transient, reason}"]
  ip["core: InvalidParameters"]
  tool["MCP: isError result with error + hint (+ reason)"]
  up --> cu --> tool
  nf --> tool
  nl --> tool
  nc --> tool
  lu --> tool
  ip --> tool
```

- **Typed failures.** A failure is never turned into an empty success. An outage or an unreadable answer is `CollectorUnavailable`, never "no pickups". Its `reason` (`FailureReason`) is the kind of failure, and the one thing that tells kinds apart: the MCP wording (Kliko's postcode limit), the logs and the smoke test read it, never `detail`. A tool error from a `CollectorUnavailable` or `LocatorUnavailable` carries it as `reason`, after `error` and `hint`, which are unchanged by it; one built from `Unavailable` gaps carries it when they all share one. Other errors have none.
- **Defects.** A defect, such as a registry mistake or a cache key that cannot be derived at startup, stays a defect. A crypto failure while reading or writing one cache entry is a typed failure, which the cache treats like a store that is down: it never fails a request.
- **Lasting failures.** A lasting failure (`transient: false`) tells the model that Kliko cannot read the collector's calendar for this address, that trying again will not help, and to point the person to the collector's own calendar. It never says "try again in a few minutes": some are not outages at all (BurgerPortaal answers a home with no listed day as unavailable, `emptyCalendar: Unproven`, because it cannot tell shared containers from a calendar not published yet).
- **Pointing to the repository.** Where Kliko cannot answer for a home for a reason that is not a short outage, the answer also tells the model the user can report it, or ask for coverage, at the repository's issues page (`ISSUES_URL` in `apps/mcp/src/Handlers.ts`, one constant): a lasting `CollectorUnavailable` or `LocatorUnavailable` (Kliko's postcode limit included), `AddressNotFound` (after checking the postcode and number), `NotListed`, `NotCovered` (beside the coverage list), and the lasting `Unavailable`, `AfterLastDay`, `NotFoundAtNext` and `NotListedAtNext` gaps. The issues are public, so the message says to name the municipality, never the postcode or house number. A short outage (`transient: true`, and a collector that starts later and is down for now) only says to ask again, with no link; a collector that starts later and fails for good when the address is looked up is `NotCovered` with `transient: false` and says Kliko cannot read its calendar for this address, with the link.
- **Calendars that list some addresses only.** Where the owner admitted a municipality whose calendar lists some addresses only (`Coverage.unlisted`; Rotterdam on MijnAfvalwijzer lists homes with their own bins; Afvalhulp's own address list in Terneuzen is not the national one; Borsele's calendar site lacks some real addresses and every addition), a real address the calendar does not list is `NotListed`: the national register (PDOK, postcode only) has the exact unit, and the collector's own reasons are shown. It is never "not found" (there is no typo to fix) and never "no pickups" (Kliko does not know how its waste is collected, or whether it is a home). An address the register lacks, or places in another municipality (a postcode can cross a border, and PDOK gives each address its own `gemeentecode`), stays `AddressNotFound`, and a register outage is `CollectorUnavailable`. `NotListed` is never cached: the `ResponseCache` stores a found address (30 days) and `AddressNotFound` (1 hour) only, so a home added to the calendar gets its days on the next question, and each `NotListed` asks the collector and the register again. A listed address is cached like any other, and its note comes from the registry each time, so a cached answer still carries it. At the next collector of a switch, an address it does not list leaves its days as a `NotListedAtNext` gap, and when B lists the address, answers that reach its days carry B's note for them. Every answer for a listed address there carries `partial_calendar`, the collector's note on what the calendar leaves out (streams that go to neighbourhood containers), so a type it does not list is never read as "not collected". The README's coverage list names who the calendar lists beside the collector.

## The calendar's limits

- **`calendar_known_until`.** This is the last pickup date from 62 days ago (`Calendar.LOOKBACK_DAYS`) through the next 366 days, over the types that have dates. It can be before today: a calendar that has run out (its year's last days passed, next year not published) is known until its last day, never read as an address without kerbside pickups. The look-back reaches the previous year only where the upstream still lists it: MijnAfvalwijzer's page and DeAfvalApp's data service hold the current calendar year (and the next), so from 1 January a home there whose new year is not published reads as `null` again. It says nothing about a type listed under `unresolved_schedules`. A handover's last day cuts it: when the collector publishes past its last day, it is that last day. DeAfvalApp and Afvalinfolijn also cut at 31 December of the last year with December days. It is the last *published* pickup, not a publication date, which no upstream provides. `null` means no kerbside pickups listed at the address in that time.
- **Unpublished periods.** Kliko never says "no collection" for a period it cannot see, and every tool returns `calendar_known_until`.
- **Undatable streams.** A collector can return a `PickupSchedule` with `unresolved` set (`start_date_unknown`, `rule_not_understood` or `not_published`) and no dates: the collection exists, its days are unknown. With `no_days_published` the collector's own calendar knows the address but publishes no day for it, and Kliko does not know whether it is collected at all: the resident is told to check with the collector, never that nothing is collected (Goes's units with a letter and an addition, the owner's decision of 20 December 2026). Opzet uses `not_published` for a stream its registry lists as not dated yet (`undated`), while no year fetched dates it.
  - `flatten` drops its dates whatever they are, so it never becomes a pickup, a next pickup, a day's collection or a bin to put out, and never moves `calendar_known_until`.
  - The cache keeps it (an undated schedule survives the window slice), and old cache entries without the key still decode.
  - `Calendar.unresolved(at)` lists them, one per type and reason, over the same window as `knownUntil`. Every calendar tool adds `unresolved_schedules: [{type, label, dutch_name, reason, message}]`, only when there is one, so other answers keep their shape.
  - Today only Amsterdam uses it: Weesp's 4-weekly residual waste, about 1,334 table rows, publishes no start week. It is named rather than guessed or hidden, until Amsterdam's planned-runs table or the city itself gives a start week.

## Putting bins out

`PutOut { from: EveningBefore | SameDay, instruction, earliest? }` comes only from what a collector publishes:

- **Amsterdam** gives a rule per row.
- **Rd4, DeAfvalApp, Afvalinfolijn, Irado, iCalendar, Straatbeeld and Kliko Groep** have rules recorded by hand in their registries (Irado per municipality: one registry entry each; BurgerPortaal per municipality within an organisation, by CBS code, with an organisation-wide rule only where a source says it holds in every member, so one member's rule is never shown in another; Borsele: `SameDay`, "uiterlijk om 07.30 uur", no earliest time; Goes: `EveningBefore`, "vanaf 22.00 uur", earliest 22:00).
- **`earliest`** (`HH:MM`, Amsterdam time) is recorded only where the collector's text states one time for everyone. A registry test pins each `earliest` to that text.
- **Without a rule,** a collection still counts as "out the evening before", as residents expect. `get_bins_to_put_out` says that the collector states no time (the owner's decision).
- **`put_out_from` and `not_before_now`.** When an earliest time is known, the pickup carries `put_out_from`. Before that hour it also carries `not_before_now: true`, so the model says "from 22:00", not "now".

## Caching

`ResponseCache` sits in front of the locator and every collector:

| Entry | Key | Fresh for | Stale |
|---|---|---|---|
| Postcode → municipality | postcode | 30 days | up to 7 days, only on a transient outage |
| Candidates | collector id and cache version + postcode + number + letter + addition | 30 days (not found: 1 hour) | same |
| Schedule window (from the 1st of the month 62 days ago through 430 days after the 1st of this month, cut back to 31 December of next year in November and December; on 31 December through a year and a day ahead) | collector id and cache version + address id | 12 hours (an empty window from a collector with `emptyScheduleFresh`, Ximmio: 5 minutes) | same (never an empty window from such a collector) |

- **Keys.** Each key is named with HMAC and each value sealed with AES-GCM, with the key name as AAD.
- **Selection.** The cache stores the candidates. The selection runs on every request, so a fix in `selectAddress` applies at once.
- **Look-back.** The schedule window starts two months back so `calendar_known_until` can find the last day of a calendar that has run out. Collectors asked one calendar year per request (Opzet, ROVA, Rd4) therefore also fetch the previous year on a cold window from 1 January to early March: one more upstream request per cold window then, none the rest of the year. Rd4 may not know a home built since in that previous year: its "no such address" for a year before the current one is no days, for the look-back only (for the current year it stays an error). Opzet's `undated` streams are judged on this year's days only, so a stream dated last year but not yet this year stays "not published".
- **Never the year after next.** No question reaches further than a year and a day ahead (`Calendar.MAX_RANGE_DAYS`), so in November and December the window ends on 31 December of next year instead of in January or February of the year after: a collector asked one calendar year per request (Opzet, ROVA, Rd4; Circulus's later-year file check) is asked for two years on a cold window then, not three, and never for a year no collector has published. On 31 December a year and a day ahead is the first of the year after next, so the window reaches it that day. From January to early March the window still spans three years: last year for the look-back, this year, and next year for a year-ahead question.
- **Stale windows may fall short.** The window is never widened to the year after next, so from 31 December the far end of a question (`knownUntil` asks up to a year and a day ahead) can lie a day or more past a window fetched in late December. During an outage a stored window is still served if it falls short of the far end by up to 8 days (`ceil((12 hours + 7 days) / 1 day)`), for what it covers; with a working collector only a window that covers the whole question counts as fresh.
- **Empty answers that can be outages.** Ximmio answers "no kerbside collection" (flats on shared containers) and, during an outage, homes that do have bins with the same success-shaped empty list. On 18 December 2026, for about four minutes (11:51 to 11:55), every Meerlanden home sampled came back empty, Heemstede included, where about nine in ten homes have bins. The nightly counts of 12 to 18 December show no other such window, but they cover only about 1% of that time. A collector may therefore name `emptyScheduleFresh`. A window from it that lists no pickup at all (no dated and no unresolved schedule) is fresh only that long, and it is never served stale: in an outage the answer is "unavailable", never "no pickups". Ximmio sets five minutes (`EMPTY_SCHEDULE_FRESH`), the owner's decision of 18 December 2026. That is of the order of the window seen, so a wrong "no pickups" outlives an outage by at most five minutes, while a flat's real empty answer costs one upstream request per address per five minutes asked. A window with any date keeps 12 hours. During the outage itself a wrong empty answer is still shown: nothing tells it apart from a real one. A wrong empty answer is also stored, overwriting the last good window, so a later outage within the stale period gives `CollectorUnavailable` for that address instead of its last known days, until a good answer is stored again.
- **Format changes.** Bump `keyPrefix` when what an entry means changes for every collector (a change in `@kliko/core`'s stored shapes).
- **A collector's rules.** Every key of a collector holds its `cacheVersion` (`Collector.cacheVersion`): its SDK's `cacheRevision` and its registry entry, encoded with the entry's schema, keys sorted, without the fields the `Calendar` reads above the cache or only errors and notes name (`Collector.NOT_IN_ANSWERS`: `served`, `excluded`, `handovers`, `starts`, `upcoming`, `sources`, `verifiedAt`, `website`, `name`, `attribution`; any other field, a new one too, counts). One is bounded rather than absent: Opzet, ROVA, Circulus and BurgerPortaal refuse an address outside `served` (BurgerPortaal's `starts` included), and that "not found" is stored, but fresh for an hour only and never served stale, so a newly served municipality waits at most an hour. A deploy that changes a code table, a put-out rule, an icon or an address id format therefore makes that collector's stored answers unreachable: neither the fresh nor the stale path can find them, so a wrong mapping is never served for up to 30 days (an address) or during an outage (stale), and the other collectors keep their entries. The price is one cold call per address of the changed collector (two upstream lookups and two KV writes; KV reads unchanged, `apps/mcp/test/kvreads.test.ts`), and no stale fallback for that collector until its entries are written again. Old entries are never deleted; KV expires them after 40 days. A change to an SDK's own reading (its `src` outside the registry, config, retry, errors, index, coverage and testing files; the `cacheRevision` line itself is not hashed, so a bump changes only the recorded revision) fails `apps/mcp/test/cacheRevision.test.ts` until it is recorded in `cacheRevisions.json`: with a bumped `cacheRevision` when the same upstream answer can now give another address or schedule, or with the new hash alone when it cannot. That second choice is a reviewed decision, not a check: recording a hash without the bump after a mapping change goes unnoticed. Code outside the SDK that shapes its answers (`@kliko/core`'s mapping helpers, PDOK's register) is not covered: bump `keyPrefix` for that.
- **Handovers and starts.** These are applied after the cache, so a switch takes effect on its date whatever is cached.
- **One read per tool call.** A tool asks the calendar up to three questions about one address (its pickups, `knownUntil`, `unresolved`), all answered from the same schedule window. The MCP middleware runs each call in `ResponseCache.perRequest`, which holds each window it read, or fetched, for that call only. A cached call is three KV reads: the postcode, the candidates and the window. Across a dated switch it is five, since the next collector's candidates and window are read too, each once (`apps/mcp/test/kvreads.test.ts` keeps both budgets per tool). A window that failed (an outage with nothing stale to serve) is held as a failure for the rest of the call: later questions get the same error, and neither the store nor the collector is asked again until the next call. Nothing is held past the call: an isolate-wide memory would answer from a window older than 12 hours, or keep serving one after an outage ends.
- **What a call asked (`CallEvents`).** The cache records, per lookup it makes for the current call, the collector id (or locator name), the kind (address, schedule, municipality) and how it was answered: `hit` (store), `miss` (upstream answered, "not found" included), `shared` (another request's in-flight fetch answered, see Concurrency), `stale` (upstream down, an old entry served), `fail` (the collector or locator unavailable, transient or not, with nothing stale to serve) or `uncached` (a range outside the window, sent to the collector), and for each but `hit` how long it waited on upstream (`ms`: its own fetch, retries included, or the shared fetch it waited on; its cache write is not in it, since the Worker defers writes to `waitUntil`, unless `waitUntil` is unavailable and it writes inline). A window reused within the call is not recorded again. Each attempt `Upstream.send` (and PDOK's own pipeline) makes is counted for the call too (`CallEvents.attempt`), by how it ended, never with its URL, status text or detail; an answer the SDK reads as "not found" is `ok`, and an attempt cut off before it ended is `interrupted`, so no request goes uncounted. One known gap: a shared fetch counts in its leader's call only, so when the leader's request is aborted while the fetch runs on under `waitUntil`, its later requests are in no log line (the leader's was written when it ended, and its waiters count none). Adopting them in a waiter's line could count a request twice, so it is left as a gap. Events never hold a key, postcode, address or error detail. Outside `CallEvents.collect` nothing is recorded, and recording changes no read, write or answer.
- **Writes after the answer.** Writes go through the cache's `defer` option. The Worker hands them to `Cloudflare.waitUntil`, so a first lookup answers without waiting for its three writes; the event stays alive until they land. If a write cannot be handed off (outside an event), it runs inline. A write that has not landed yet only makes the next request a miss, as a failed write would.
- **One key per address, considered and not done.** Caching the resolved address under one key would save the postcode read (2 reads instead of 3). It would need routing in `Calendar.resolve` to trust a cached verdict, or to re-check one against the registry, handovers and switched-off platforms; keep two freshness clocks (30 days, 1 hour for "not found") in one entry; and add a KV write per new address, where writes are the scarce quota. Not worth one read.
- **Concurrency.** Concurrent misses for one thing across requests in one isolate share one in-flight fetch (`InFlight.ts`): the postcode, the address query or the schedule window is fetched from upstream, and written, once, however many requests miss it at the same moment. Only the miss path is shared: each request reads KV itself, so a hit costs exactly what it did and concurrent warm calls are as fast as with sharing off (`apps/mcp/test/stampede.test.ts`). A model's parallel tool calls about one cold address (say `lookup_address`, `get_next_pickup` and `get_bins_to_put_out`) cost one register lookup, one address lookup, one window and three writes, where each call used to pay its own (3, 3, 2 and 8); the KV reads stay 8. Nothing is kept once a fetch settles, success or failure, so freshness and the "not found" rules are unchanged, and a failure is never remembered. Keys are the cache keys, so two addresses or units never share. Two workerd rules shape it, each with a case in `bun run test:workerd` that fails when the rule is broken: a request cannot do I/O in another's context, so a waiter never awaits the leader's fetch (with `Deferred.await` it resumes inside the leader's request and its later fetches hang: 0 of 2 waiters answered, under `waitUntil` too) but looks on its own 10 ms timer; and the shared fetch runs under the leader's `waitUntil` (`detach`), so an aborted leader still settles it (with a plain fork the waiter times out). A waiter gives up after 30 seconds as a transient outage, never fetching again: like any outage, its own stale entry answers if it has one, else the call fails as unavailable. Entries cannot pile up: each is dated when its fetch starts, and every request drops those older than the 30 seconds before it looks, so a fetch whose request context died, under a key nobody asks again, is not held for the isolate's life. The request that fetched logs the lookup as `miss`, each waiter as `shared`. `KLIKO_COALESCE_LOADS=off` switches it off.

## Rate limits

Guests get 30 tool calls a minute per client, through Cloudflare's rate-limit binding. Each call in a JSON-RPC batch counts, and a test pins that.

Upstream limits are not enforced globally. Rd4 advertises 60 requests a minute. A lookup there asks for this year's calendar, and the calendar that follows reads that answer instead of asking again (`packages/rd4/src/operations/years.ts`, 30 seconds in memory). Kliko's guest limit, the cache and one-collector routing keep it far below that in practice. Enforcing it across isolates would need a Durable Object, which Kliko's traffic does not justify.

## Registries and coverage

- **Allowlists.** Each provider has its own registry, an allowlist of municipalities proven by its live test, because the providers differ: tenants, deployments, codes, put-out rules and upcoming moves.
- **Startup checks.** The `Calendar` refuses to start if two collectors claim one id, or one municipality other than in a dated switch: exactly two collectors, one handing it over (`lastDay`) the day before the other starts (`firstDay`). A gap, an overlap, a start or handover with no partner, a third collector, a start or handover of a municipality the collector does not serve (or twice), and a first day after the same collector's last day all refuse to start.
- **Switching a platform off.** `KLIKO_DISABLED_PROVIDERS` (read through `Config` when the Worker is built; unset means all on, an unknown name fails the deploy) names platforms to pause, e.g. while a permission question is open.
  - `Collectors.enabled` passes each of their collectors through `Collector.withdraw`: every served municipality becomes an exclusion with the reason "paused", and handovers and starts go. Either side of a switch can be withdrawn and the `Calendar` still starts: the other keeps its window alone. Withdrawn collectors come first, so their reason wins over another platform's old exclusion of the same municipality.
  - Routing then answers `NotCovered` naming the collector, before the cache or the SDK is reached, so no request goes out and no cached answer from before is served. The withdrawn collector itself refuses any call, in case of a bug.
  - Coverage stays truthful: the server's instructions name only collectors that serve somewhere, and the "Kliko covers N municipalities" count drops. The README coverage list is written from the registries and still lists them; it describes what Kliko can serve, not the live switch.
- **Coverage drift.** `scripts/coverage.ts` writes the README's coverage list from the registries, and `apps/mcp/test/coverage.test.ts` fails when the list drifts. Under its count the list has a breakdown (`CoverageReport.breakdown`): each municipality the registries name, once, by what Kliko does for it today: answers for every address, for the addresses its calendar lists (`unlisted`), from a recorded first day (`starts`, no collector today), an announced move (`upcoming`, not routed), paused, or left out. It uses the inventory's own status (`Inventory.klikoOf`), so the README and `docs/INVENTORY.md` cannot disagree, and its first three rows add up to the stated count, which counts a dated start as served. A platform switched off at runtime (`KLIKO_DISABLED_PROVIDERS`) is not in the registries, so it is not in the breakdown either.

## Scheduled maintenance

Future obligations live next to the data they concern and fail the nightly live check with "due" before they matter:

A publication watch (Maashorst, Landsmeer, Texel) asks random homes each night through `PublicationWatch` (`@kliko/pdok/testing`). Each home is published, not yet (it has a calendar, still without what was missing) or unjudged. It draws until the homes it wants (four, two for a control) are judged, at most five draws per home wanted, and stops at the first failed lookup, so a few homes without a calendar never leave it unjudged (Maashorst, 21 December 2026: 4 of 4 drawn homes had no days). The watch is "due" when one home shows it published, "not yet" only when a home was judged and no lookup failed, and "could not judge" otherwise, which fails too: an empty answer is never read as "not yet" on its own. Texel's watch, which waits for addresses to appear, reads one so only beside a control in the same run (GSD must know an Oosterhout home); Landsmeer's has a control too (GSD lists days for an Oosterhout home). It never admits anything. GAD's watch judges a home with no pickups left only when GAD's own calendar for the year before has regular days for it (the oracle looks back one year), so it keeps judging after a calendar runs out, whether on 19 December or the 31st, while a flat or office GAD never had a calendar for judges nothing. A dated stream no icon maps, past the bar, counts as published: next year may arrive under new icons, so a "due" can mean unmapped 2027 streams (the report's `unknownAhead`), which are mapped before anything is proven. Best's undated paper reports through it too; the dated `starts` and each dated handover report through it as "not yet" until their day and as "switched" after, never due (`PublicationWatch.switched`): they stay in the registry for good. Each watch that uses it writes one counts-only line, and the nightly summary lists those under "Publication watches" as due, could not judge, or not yet; the other watches and reminders above still show only when they fail. The live-check issue gets a new comment when a failure or a watch's verdict changes, never for counts alone.

| Obligation | Where | Fails from |
|---|---|---|
| Drimmelen's 2027 calendar (Drimmelen left out at Straatbeeld until it is published) | `packages/straatbeeld/test/live.test.ts` | when a sampled Drimmelen home has pickups after January next year |
| Straatbeeld telling units apart | `packages/straatbeeld/test/live.test.ts` | when a unit's answer differs from its bare number's |
| Montferland's 2027 paper (Montferland left out while most homes' paper is listed only through February) | `packages/montferland/test/live.test.ts` | when no sampled home's 2027 paper stops by February |
| ROVA moves (Leusden from 2027-01-01) | `packages/rova/src/Registry.ts` `upcoming` | their date |
| Oost Gelre, left out at ROVA since 2026-12-18 (its address API refuses the addresses) | `packages/rova/src/Registry.ts` `excluded`; `packages/rova/test/withdrawn.ts` | nothing is dated: the nightly check fails with "due" once ROVA resolves a sampled home again; verify at 30 homes, then move it back to `served` and run `bun run coverage` |
| De Bilt moves from PreZero (outside Kliko) to ROVA on 2027-01-01 | `packages/rova/src/Registry.ts` `upcoming` (served with a dated start until the owner's decision of 18 December 2026) | from 1 January the nightly check fails with "due": recheck 30 homes, every one with 2027 days, then move it to `served` and run `bun run coverage` |
| Arnhem leaves PreZero (last day 2027-06-30) | `packages/opzet/src/Deployment.ts` `handovers`, ROVA's `upcoming` | applied by the Calendar on the date. ROVA's live test fails with "due" as soon as `/api/municipalities` lists Arnhem: prove it and add a ROVA `starts` entry from 2027-07-01 (no `previous`), so the days after PreZero's last are ROVA's, not a gap |
| A collector that takes a municipality over on a known date | its coverage's `starts`, with the previous collector's `handovers` | nothing to do on the day: the Calendar switches at midnight. Merge it once proven, any day before. Keep the entry after its date: it is what keeps a past day before the switch a gap ("before then the days were in …"), never the new collector's answer ("no pickups", or days it never collected). From the day after, the nightly summary lists it under "Switched", never as due. Remove nothing |
| Gennep moves from Remondis (outside Kliko) to Dar on 2027-01-01 | `packages/opzet/src/Deployment.ts` Dar's `starts` | nothing to do, on the day or after. The `starts` entry stays, so a past December day points to Remondis's calendar |
| Best moves from MijnAfvalwijzer (Best not served there) to its own Opzet host on 2027-01-01 | `packages/opzet/src/Deployment.ts` `best`'s `starts` | nothing to do, on the day or after. The `starts` entry stays, so a past December day points to Best's 2026 calendar, never "no pickups" (`apps/mcp/test/server.test.ts`, "Best after its switch") |
| Middelburg moves from the shared Middelburg and Vlissingen host to its own on 2027-01-01 | `packages/opzet/src/Deployment.ts` `middelburgvlissingen`'s `handovers`, `middelburg`'s `starts` | nothing to do, on the day or after. Both entries stay, so December stays the shared host's and January onward the new host's |
| Best's paper days, not published yet | `packages/opzet/src/Deployment.ts` `best`'s `undated` | answered as "not published" until then; the nightly check fails with "due" once Best's host dates paper: drop the icon from `undated` |
| Maashorst's 2028 calendar | `packages/deafvalapp/test/live.test.ts` | when DeAfvalApp lists December 2028 |
| Veere's 2027 calendar for every home (left out while ZRD had published for only some) | `packages/opzet/test/live.test.ts` (`Watches.partlyCounts`, 4 homes; a clean four is rechecked at 30 fresh homes) | when no sampled home still waits for 2027 |
| Edam-Volendam's recheck (left out until its 2027 calendar is online, 1 January) | `packages/icalendar/test/live.test.ts` (`test/rechecks.ts`, no request) | from the day after the date its reason names |
| Nissewaard's 2027 calendar for every home (left out while Reinis had published for only some) | `packages/reinis/test/live.test.ts` (`test/watches.ts`, 4 homes through Kliko alone; a clean four is rechecked at 30 fresh homes) | when no sampled home still waits for a regular pickup after January 2027 |
| Landsmeer's 2027 calendar | `packages/afvalinfolijn/test/live.test.ts` | when GSD lists December 2027 for Landsmeer |
| Texel on GSD's platform | `packages/afvalinfolijn/test/live.test.ts` | when Texel addresses resolve on GSD's API |
| Amsterdam even/odd weeks after a 53-week year | `packages/amsterdam/src/Registry.ts` `parity.turns` | five days before the last known week |
| Amsterdam API key | its `exp` claim | 30 days before expiry |
| Amsterdam planned-runs table | live test | when it has rows |
| Amsterdam's own app reads the table differently | live test, Mondays (`KLIKO_LIVE_WEEKLY=1`) | when Amsterdam changes its reading code |
| Effect patch (stateless MCP) | `patches/effect@4.2.1.patch` | delete on upgrading to Effect 4.3 |

A shared obligation type was considered and rejected. Each check reads different evidence (an upstream calendar, a JWT claim, a table count), so one type would only add a layer.

## Live verification

Each provider has a live test (`KLIKO_LIVE=1`). The test:

- samples random addresses per municipality from PDOK;
- runs them through the full stack;
- compares every home with the collector's own answer, read without the SDK's parsing code (an oracle);
- logs counts only.

The oracles stay separate per provider. Sharing parsing between the SDK and its oracle would make the test compare a function with itself.

Only the address sampling and the tolerance verdict are shared, because neither is the logic under test. `@kliko/pdok/testing` (`packages/pdok/testing/LiveSample.ts`, outside `src`, so never in `dist` or the Worker) holds:

- the PDOK draw: count the addresses in an area (a municipality, or a town or district through one more filter), then read one row at a random offset below PDOK's 10,000-row limit, two requests a draw;
- `randomAddresses` (draws one after another; a failed or empty draw is drawn again, after a `FAILED_DRAW_PAUSE` (1 s) if it failed, up to `DRAWS_PER_SAMPLE` (2) draws per address asked for (one or two PDOK requests each), and a sample still short fails with `SampleShort`, counts only, so a test never passes on fewer homes than it asked for), `someAddress` (draws again up to three times), `samplesWanted` (`KLIKO_LIVE_SAMPLES`, 4 by default) and `report` (one JSON line per call to `KLIKO_LIVE_REPORT`);
- `nextYearVerdict`, the tolerant rule (at most 1 in 30 homes without next year's calendar, MijnAfvalwijzer, DeAfvalApp, Opzet's RWM and Venray deployments and iCalendar; for Afvalhulp, at most 1 in 30 homes shown its page that is not a calendar page, `packages/mijnafvalhulp/test/allowance.ts`): a nightly sample of six would break it with a single home, so a sample under 30 that breaks it earns one recheck: `recheckSample` draws fresh addresses 30 at a time, up to 90, until it holds 30 homes with a calendar, and the verdict judges those alone, failing (`tooFew`) when it holds fewer. Every other assertion fails at once, on both samples. The first sample keeps the test's usual time limit and the recheck has its own (`recheckLimit`), so a hung lookup on a night without a recheck fails as soon as before;
- privacy: an address is returned, never logged, and a failed draw carries only the upstream error's tag.

A served entry whose first day is still ahead is checked through the real stack when no other collector of the platform serves the municipality: the `Calendar` resolves its addresses at the starting collector, and days are compared from `Testing.firstAsked(window, today)`. When another collector of the platform serves it until then, the real stack resolves there ("elsewhere"), so the entry is checked against its collector alone (with its start, as the `Calendar` answers a start with no collector before it); its report line carries `preview: true`, and that run checks the new collector's data, not the routing, which the `Calendar`'s own tests cover.

Everything else stays in each live test: the oracle, the outcomes and tallies, the strata (Amsterdam also draws from its own table), the report's leading keys, concurrency, pacing and time limits.

One rule is shared from `@kliko/core`'s `Testing`, because a dated switch changes it the same way everywhere: `reach(today, windowAt(calendar.collectors, at))`, the day a home's last regular pickup must come after to count as "next year". It is the end of January next year in December and two weeks out otherwise; at least two weeks past a collector's first day; and never later than two weeks before its last day, since Kliko shows nothing past it (the window to find a pickup in never shrinks under two weeks).

The nightly workflow publishes pass or fail per municipality. On failure it opens an issue, with `.github/live-check.md` as the brief. The live tests' homes are seeded: the workflow draws one `KLIKO_LIVE_SEED` per run, `LiveSample` (`@kliko/pdok/testing`) turns it, an area's key and a per-area draw index into each PDOK offset (a pure hash, so another area, its order or concurrency never moves a draw), and the summary prints the seed so a failing home can be sampled again without recording an address. The seed is left out of the issue's change comparison.

## Runtime verification

The unit and live tests run under Bun; production runs under workerd. Two checks cover the difference:

- **`bun run test:workerd`** (CI, every push; no network). It runs `turbo run build` first, since the harness imports the packages' `dist` (cached, so free when nothing changed). `scripts/workerd-check.ts` bundles `apps/mcp/test/workerd/harness.ts` and starts it in workerd with the Worker's compatibility date and flags. workerd's `globalOutbound` sends every request the harness makes to `fixtures.ts`, which answers provider hosts with each SDK's own in-memory upstream (`Testing.respond`, postcode 0000ZZ) and serves misbehaving bodies on a fake host. It checks, in workerd:
  - each platform's real SDK and collectors, through `FetchHttpClient`: address lookup and a year of schedules, including Circulus's and Afvalhulp's session cookies and redirects, Borsele's and Goes's result pages and calendar files, MijnAfvalwijzer's streamed page, DeAfvalApp's plain text, Irado's JSON calendar, Reinis's server action, session cookies and JSON calendar, Omrin's form session (cookie, tokens and redirect), Straatbeeld's JSON POST, Kliko Groep's JSON GET, and Amsterdam with and without a key;
  - PDOK's locator and address register;
  - the shared safeguards: a body past the cap fails and its download stops, a body that breaks off is a `TransportError`, UTF-8 split across chunks decodes, a redirect is not followed, a stalled body yields to a timeout, `Retry-After` reaches the SDK;
  - the sealed cache's WebCrypto round trip, and a failing encrypt staying in the error channel.
  - `InFlight` across concurrent requests (the runner sends them at once): waiters in other requests are answered by the leader's one load and can still fetch afterwards, and a waiter is answered when the leader's request is aborted, with nothing left in flight. Making waiters await instead of polling fails both; running the load outside `waitUntil` fails the second.

  Breaking the body cap in `Upstream.readText` makes two cases fail (about 512 MB downloaded before workerd stopped it).
- **`bun scripts/smoke.ts <mcp url> [samples]`** (by hand, live traffic). After a PR preview or a production deploy, it asks the deployed Worker, over MCP, about one random PDOK address per platform (never printed): lookup, upcoming pickups, the calendar, bins tonight, and the lookup again from the sealed KV cache. It prints counts, collector names and error kinds. It is not run on every PR, to keep traffic to the providers down.

Not covered by either: request isolation across concurrent requests in one isolate beyond `InFlight`'s cases, and real KV latency or write limits.

## Bundle and startup

Measured on 18 December 2026: main at 8b1c4cf in a clean worktree after `bun run build`, and with `@kliko/montferland` wired (the change that added it), so a change can be compared with it:

- **Bundle** (`bun scripts/bundle-size.ts [--minify] [--max-gzip=<bytes>]`): the Worker entry bundled with the rolldown Alchemy uses and workerd's conditions, counting only what loads at startup (deploy-time code Alchemy imports dynamically is left out). Fully minified, which is what Alchemy deploys (its bundles from 11 December were 0.89 MB): 973 KB, 310 KB gzip, 504 modules on main; 998 KB, 318 KB gzip, 516 modules with Montferland (+24.7 KB, +8.3 KB gzip). Before minification, effect is 2.24 MB of 3.36 MB, `@kliko/core` 120 KB, Alchemy and distilled about 370 KB, and each provider package 28 to 57 KB (Montferland 56 KB with its PDF reader, 1.7%). Cloudflare's limits (3 MB gzip on Workers Free, 10 MB on Paid) are far off. CI fails a change that takes the minified startup code past 400 KB gzip (`--minify --max-gzip=400000`, about 26% above today's 318 KB), so a large new dependency is a decision, not an accident.
- **Startup in V8** (`node scripts/startup.mjs` from `apps/mcp`, after `bun run build`; Node runs V8 like workerd, and workerd's clock stands still while code runs, so it cannot time itself). Unbundled, so each module is its own file and these overstate a bundled Worker: effect, its HTTP modules and `@kliko/core` take 210 to 380 ms to evaluate. Every provider imported, its SDK layer built and its collectors listed, after those, takes about 125 ms. Each provider alone, added last, takes 5 to 9 ms (Montferland 7 ms). No layer makes a request when it is built.
- **Requests, round trips, KV and outages per platform and tool** (`apps/mcp/test/bench.test.ts`, skipped unless `KLIKO_BENCH=1`; `KLIKO_BENCH_REPORT=<file>` writes JSON, `KLIKO_BENCH_CELLS=a,b` keeps some platforms; `-t structure|spread|outage|uncached|cpu` picks a pass): the production composition over every SDK's in-memory fake, each upstream request, PDOK lookup and KV round trip delayed on TestClock and counted, cold, warm and with the window expired, under 503s and hangs, and concurrently. Counts and simulated time, plus the cpu pass's process CPU; the spread pass's latency is a seeded model, not a measurement, for comparing a change with main.
- **Cold and warm calls** (in-process over MCP, fake collectors; measured on 17 December, not rerun): the first `get_next_pickup` takes 36 to 55 ms (a miss, the Amsterdam zone, first-run code); each later one 4 to 7 ms (sealed cache hits).

So no provider is loaded lazily: one that serves nothing yet (Montferland) costs about 1.7% of the code and about 7 ms of a cold start whose cost lies in effect and core, and a lazy import would complicate the startup check that no two collectors serve one municipality, which needs every collector's coverage.

## Exceptions to Effect-native code

- **Worker entrypoint.** `apps/mcp/src/worker.ts` is the Alchemy boundary. The test harness uses `Effect.promise` around the web handler.
- **Typed arrays and text decoding.** `TextEncoder`/`TextDecoder` in `SealedStore` are pure and synchronous.
- **Regular expressions.** Wire parsers, such as DeAfvalApp's `Wire.ts` and MijnAfvalwijzer's `Page.ts`, are pure functions over strings. They are deterministic and tested directly, and wrapping them in Effect would add nothing.
- **Rules.** oxlint (pinned exactly) enforces the rest with Kliko's own plugin, `scripts/oxlint/kliko.ts`, in each package's `lint`. It reads the syntax tree and resolves scopes: imports count by their specifier (`node:`, Node builtins, `bun`, the platform packages, in every module form), globals count when reached through `globalThis` or a computed key and not when shadowed, and strings and template literals never match. `unbounded-body` is name-based. An exception is one trailing `// oxlint-disable-line kliko/<rule> -- <reason>`; oxlint requires the reason and refuses unused or blanket disables. None exists today. The corpus in `scripts/oxlint/fixtures/` (tested by `apps/mcp/test/rules.test.ts`) pins each rule's bad and good cases. It replaced `scripts/check-rules.ts`, a regex line scanner that missed import rules entirely (it stripped strings) and flagged shadowed names; Reed was evaluated and not adopted (pre-1.0, published only on pkg.pr.new, pulls a second `effect`).

## Adding a provider

See [`packages/core/README.md`](../packages/core/README.md#adding-a-provider). In short:

1. Write an SDK package with its own registry.
2. Use `Upstream` for the host guard, body caps, failures and retries.
3. Map the provider's codes to `PickupType`, with unknown codes left as `Unknown`.
4. Record put-out rules only from the collector's own text.
5. Write adapter tests over a fake upstream, and a live test with an independent oracle.
6. Add the provider to `Collectors.ts` and `scripts/coverage.ts`.

## Follow-ups

Which municipalities come next, and what blocks each, is in [COVERAGE-ROADMAP.md](COVERAGE-ROADMAP.md) (per municipality: [INVENTORY.md](INVENTORY.md)).

Ranked, each its own PR:

1. **Weesp's 4-weekly residual waste (Amsterdam).**
   - About 1,334 table rows say "every 4 weeks" (Tuesdays odd weeks, or Wednesdays on the Ossenmarkt bag route) without a start week, so two Tuesday series fit.
   - It can be dated once one confirmed date per route is known: from Amsterdam's planned-runs table (`v2/planningen`, watched by the live test), from the city, or from a published Weesp calendar. Record it as an anchor in `packages/amsterdam/src/Registry.ts`, with its source, as `parity.turns` does.
   - Until then the stream has no days: answers name it under `unresolved_schedules` (reason `start_date_unknown`), so residents are told to check Amsterdam's calendar instead of seeing no residual waste at all.
   - Checked in December 2026, with no start week found: every field of the table's rows (start, end and note are empty), its acceptance copy (`acc_afvalwijzer`, no rows for the route), the planned-runs table (0 rows), Mijn Amsterdam and the Amsterdam App backend (both need dates in the note), two Home Assistant integrations (both ignore the interval and show every odd week), GAD's Opzet calendar (Weesp's collector before 2025; it no longer knows Weesp addresses), news and the Gemeenteblad. Not checked: weesp-afval.nl, a resident's site that computes its own calendar (a lead to confirm with the city, not a source). The Afvalstoffenverordening Amsterdam 2023 (art. 5.1a) says residual waste is collected at least every two weeks, which conflicts with the table's 4 weeks; the city's "Klopt de afvalwijzer?" form is the way to ask.
2. **`unbounded-body` by type.** The rule flags body reads on values named `response`, `res` or `r`. Following the value's type (an `HttpClientResponse`) would catch every name; oxlint's JS plugins have no type information yet.
3. **Concurrent cache misses.** An `effect/Cache` in front of KV would de-duplicate misses across requests within one isolate (within one tool call they already are). It is worth doing only if traffic grows.
4. **MijnAfvalwijzer's empty page.** A page without year sections reads as "no pickups", by design for container homes.
   - Surveyed 14 December 2026 (counts in `packages/mijnafvalwijzer/VERIFICATION.md`): the 7 pages without a calendar carry no "no calendar" notice; the whole calendar block is left out. So there is no positive marker to require, and the reader is unchanged.
   - What could be added: fail a page that has the calendar scaffolding (`month-sections`, `jaaroverzicht`) but no year sections. That catches a renamed anchor, not a removed block, and needs empty pages from collectors other than Cure first.
   - Such pages are read to the 2,000,000-character cap (their first waste-guide anchor comes later). The nightly check covers drift meanwhile.
5. **Maastricht's district rules.** The centre puts residual waste and GFT out on the day, other districts the evening before, and the calendar does not say which an address is. Both rules are quoted under `put_out_tomorrow`. A district source would let Kliko say which.
6. **`starts` on the other platforms.** Opzet's and ROVA's registries declare `starts`, and their live tests check an entry before its first day (alone when another deployment serves the municipality until then) and report a start as switched from the day after its first day, without failing (the entry stays, so days before it remain gaps). Ximmio, MijnAfvalwijzer, Circulus, Amsterdam, Rd4 and DeAfvalApp need the same: a `starts` field in their registry schema, passed to their collectors' coverage and coverage entries, the alone-before-start check and the switched line in their live test, and the live comparison capped at the window. A served entry past its last day reports switched too and stays: removing it would turn days before the switch into "no pickups".
7. **ROVA's `upcoming` as `starts`.** ROVA's registry declares `starts` (its live test compares days from the first day, and lists a start as switched from the day after; the entry stays). De Bilt was one until 18 December 2026, when ROVA was found to list homes there with no 2027 day and it went back to `upcoming`; De Bilt, Leusden and Arnhem can become `starts` entries once proven, with PreZero's Arnhem handover as the matching partner, instead of being added on the day.
