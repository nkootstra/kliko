# @kliko/core

The provider-neutral part of Kliko: what an address, a pickup type and a pickup day are, what a waste collector must answer, the `Calendar` that answers people's questions over any number of collectors, and the encrypted cache in front of them. Its only dependency is `effect` (a peer dependency). Provider SDKs such as [`@kliko/ximmio`](../ximmio) and the [`@kliko/pdok`](../pdok) locator depend on it, not the other way round.

## The model

| Module | What it holds |
|---|---|
| `PostCode`, `HouseNumber`, `HouseLetter`, `HouseNumberAddition` | Branded, normalizing schemas: `" 1234 ab "` decodes to `1234AB` |
| `Address` | `AddressInput` (what a person types), `AddressQuery` (validated), `Address` (what a collector knows), `toQuery`, `format` |
| `PlainDate` | A `YYYY-MM-DD` calendar day with no time and no zone, its `Order`, day arithmetic, and `today()` in `Europe/Amsterdam` from Effect's `Clock` |
| `PickupType` | `Grey`, `Green`, `Paper`, `Tree`, `Packages`, …, `MobileDropOff`, `OtherKerbside { text }` (put out, under the collector's own name, only when a registry declares it) or `Unknown { text }` (never shown as a bin to put out), with Dutch and English labels |
| `PickupSchedule` | `{ type, dates, putOut?, unresolved? }` as a collector returns it; `Pickup` and `UpcomingPickup` as the `Calendar` returns them |
| `unresolvedSchedule` | A collection the collector lists but Kliko cannot date (`start_date_unknown`, `rule_not_understood`, `not_published`), or an address whose calendar publishes no day for it while Kliko does not know whether it is collected (`no_days_published`), or a collection the calendar leaves out from some day on (`no_further_days`): no dates, never shown as days, never "no pickups"; `Calendar.unresolved` lists them |
| `AddressRegister` | The addresses under a postcode (number, letter, addition, street, town), for a collector that cannot check an address itself, and `exactMatch`, which accepts only the unit asked for, never dropping or adding a letter or addition (`@kliko/pdok` is one) |
| `errors` | `InvalidParameters`, `AddressNotFound`, `NotListed` (a real address a calendar that lists some addresses only does not list), `AmbiguousAddress`, `CollectorUnavailable` |

## Collectors

A collector is anything that implements `Collector.WasteCollector`:

```ts
interface WasteCollector {
  readonly id: string    // stable: part of every cache key
  readonly cacheVersion: string // Collector.cacheVersion(cacheRevision, EntrySchema, entry): part of every cache key
  readonly name: string  // shown to people, e.g. "Twente Milieu"
  readonly coverage: { served: Municipality[]; excluded: Exclusion[]; handovers?: Handover[]; starts?: Start[]; unlisted?: Unlisted[]; uncarried?: Uncarried[] }  // an allowlist
  readonly findAddresses: (query: AddressQuery) =>
    Effect<NonEmptyReadonlyArray<Address>, AddressNotFound | NotListed | CollectorUnavailable>
  readonly schedules: (query: { addressId; from; to; municipality? }) =>
    Effect<ReadonlyArray<PickupSchedule>, CollectorUnavailable>
}
```

- `coverage` lists the municipalities (CBS codes) the collector answers for, and the ones it works in but Kliko leaves out, with a reason shown to people. List only municipalities you have proven.
- `handovers` names served municipalities the collector stops serving on a known date (a contract ends), with its last day and who follows. The `Calendar` never shows that collector's pickups there after the last day, even if its API lists them, and its days after the last day come from the next collector when that one is in Kliko with a `starts` entry for the day after (asked only when a question reaches those days; `calendar_known_until` is then the next collector's), and are a gap in `Calendar.answer` otherwise (`AfterLastDay`, or `NotFoundAtNext` when the next collector does not know the address, or `NotListedAtNext` when its partial calendar does not list this real one; `calendar_known_until` is the last day). After the last day the address is `NotCovered`, naming who collects now, unless the next collector serves it.
- `starts` names served municipalities the collector takes over on a known date (a contract starts), with its first day. Its pickups before the first day are never shown, even for a range in the past. When no collector in Kliko hands the municipality over the day before, an address there resolves to it before the first day too, with `start: { firstDay }`, and `Calendar.answer` reports the days before the first day as a `BeforeStart` gap, so they are never read as days without pickups. If that collector is switched off, or cannot be reached when the address is looked up (then with `transient: true`), `NotCovered` keeps the day (and the previous collector) in `starts`; if it goes down later, its days are an `Unavailable` gap and `knownUntil` is the day before its first day.
- Same collector, new calendar: a handover with `sameCollector: true`, or a start whose `previous` names the `calendar` residents use until then, says only the calendar moves (a municipality moving its calendar to a host of its own). The MCP tools then never announce a new collector: the handover reads "The collector does not change on <day>, only its calendar", the start "<collector> moves its calendar on <day>", and the days before point to that calendar.
- A dated switch: when collector A hands a municipality over with `lastDay` and collector B starts there the next day, both list it under `served`. The `Calendar` resolves each address with the one whose window holds today (Europe/Amsterdam), and answers each date from the collector whose window holds that date: a range across the switch is stitched, A's days through the last day and B's from the first, so the evening before the switch already shows B's first collection. B is asked only when a question reaches its days, at most once per question; in `Calendar.answer` an outage there leaves its days as an `Unavailable` gap (the strict `pickups` fails), and an address B does not know leaves them as `NotFoundAtNext`. Before the switch, A's answers carry `handover` (`Switches { lastDay, id, to }` or `Ends { lastDay, to }` when B is not in Kliko), which the MCP tools show as `collector_change`. This lets a new collector be registered, proven and merged before its first day. A municipality served by two collectors is refused at startup unless they meet exactly like this; a gap, an overlap, a start with no handover (or the reverse), a third collector, a start or handover for a municipality the collector does not serve or names twice, and a first day after the same collector's last day are refused too.
- `unlisted` names served municipalities where the collector's calendar lists some addresses only, the owner's decision (Rotterdam on MijnAfvalwijzer lists homes with their own bins; homes on neighbourhood containers, emptied by sensor with no fixed days, are not on it). Each entry has `listed` (who the calendar lists, shown in the README's coverage list), `reason` (for a real address it does not list: the collector's own reasons, and where to look instead) and `note` (shown with every answer for a listed address there, so a type the calendar leaves out is never read as "not collected"), and optionally `unitReason` (for a real unit with a letter or addition a collector never asks for because its answer cannot tell units apart, Kliko Groep's case: given in place of `reason`, and the `NotListed` carries `unit`, whose first sentence says Kliko does not answer for the unit rather than that the calendar does not list it). The collector wraps its lookup in `Collector.confirmUnlisted`: a miss is checked against the `AddressRegister` (postcode only), and the exact unit is `NotListed`, one the register lacks stays `AddressNotFound`, and a register outage is `CollectorUnavailable`; an exact unit the register places in another municipality (each `RegisteredAddress` carries its own `municipality`, PDOK's `gemeentecode`) stays `AddressNotFound` too, so an address across a border is never said to lie here. The `Calendar` takes `NotListed` only for a municipality in `unlisted`, with the registry's reason (anywhere else it is `AddressNotFound`), never stores it in the cache, ranks it above "not found" and below an outage across collectors, and at the next collector of a switch leaves its days as a `NotListedAtNext` gap with the registry's reason and note (never `NotFoundAtNext`); an answer that reaches the days of a next collector that lists the address carries that collector's note for them (`Answer.nextPartial`). It refuses to start when `unlisted` names a municipality the collector does not serve, or one twice. A municipality is "covered" here only with the owner's decision and its share of listed homes recorded in the package's `VERIFICATION.md`.
- `uncarried` names served municipalities where the collector's calendar does not carry some collections at all (paper collected by local clubs, say), the owner's decision. Each entry has `types` (pickup type keys) and `note` (for residents: what the calendar does not carry, who collects it, where to look instead). The `Calendar` reads it from the registry when a question is answered, never from the cache: `Answer.uncarried` and `Calendar.uncarried(at)` give the note for a home whose calendar holds no day of those types from `LOOKBACK_DAYS` back to a year ahead (none for a home that has one, every note when the collector cannot answer), and the MCP server joins it into `partial_calendar` in every tool. It changes no address answer and no day, and is outside `cacheVersion`. The note never crosses a switch to the next collector, so the `Calendar` refuses to start with an `uncarried` entry for a municipality the collector does not serve, one named twice, or one with a dated switch (a start or a handover, at any collector). The SDK's live test fails when a declared type shows up at a sampled home: the declaration is then out of date.
- `schedules` gets, from the `Calendar`, the served `municipality` the address was found under. A collector that reads its calendar differently in one municipality of a tenant shared by several (Ximmio's `leftOut`, Oudewater) uses it; every other collector ignores it. It is never part of a cache key: an address id is found under one municipality only.
- `findAddresses` returns every address the provider has for the query, including every unit behind a house letter. The `Calendar` picks the one the person means.
- A provider maps its own failures to `CollectorUnavailable`. It sets `transient` when asking again later may help (timeouts, 5xx), which is what lets the cache serve stale data, and `reason`, what kind of failure it was (`FailureReason`: `Upstream.toUnavailable` derives it from the shared failures; the SDK names its own, such as `noDays` for an address with no day it cannot tell from "no pickups", or `notPublished`). Anything that tells failures apart reads `reason`, never `detail`. `detail` is for logs, and must never contain an address or a response body.

### Adding a provider

1. Write an SDK package (see `packages/ximmio`, `packages/opzet`, `packages/mijnafvalwijzer` and `packages/rova` for the shape). It depends on `effect` and `@kliko/core`, and exports its collectors as `Effect<NonEmptyReadonlyArray<WasteCollector>, never, YourService>`, each with its coverage. (A collector on Ximmio or Opzet needs no new package: add a tenant to `packages/ximmio/src/Tenant.ts`, a deployment to `packages/opzet/src/Deployment.ts` or an entry to `packages/mijnafvalwijzer/src/Registry.ts`.)
   Its requests go through `Upstream`: `guard` for the client, `send` for each request (the SDK writes only `read`, what a response means), `clientConfig` for its `<PREFIX>_USER_AGENT` and `<PREFIX>_REQUEST_TIMEOUT`, `makeRetry` for its `Retry` reference, and `toUnavailable` for its adapter's `CollectorUnavailable`. `packages/rova` is the smallest example.
   An address id the SDK builds itself (postcode, number and addition, or upstream's own ids) is an `AddressKey`: `AddressKey.make(names, patterns, "not a … address id")` gives `encode` and `decode`, which accepts only ids whose every part matches its pattern and fails with `InvalidParameters` otherwise. Never log an id: it holds the address.
2. Map its pickup types onto `PickupType`. `PickupType.fromText` covers the usual names; anything else becomes `Unknown` with its text, which Kliko shows as "check with your collector", never as a bin. Never force a stream you are unsure of into a bin type: decide from the collector's own description of it, and declare a bin Kliko has no word for as `OtherKerbside`. Make the live test fail on any unmapped dated type, apart from a short list of known ones.
3. Bridge its calendar to date ranges inside the SDK: `schedules` gets any range, so a provider that publishes per year (like Opzet) fetches every year the range touches and filters. Return only published dates; `knownUntil` relies on it. `schedulesByType` turns dated pickups into schedules: one per type, each day once, in `PickupType.ScheduleOrder`, with the put-out rule of each type's first pickup.
4. Test it against `Testing.makeFake` behaviour: the adapter tests in `packages/ximmio/test/http.test.ts` and `packages/opzet/test/client.test.ts` show what to check. Its live test (`test/live.test.ts`, skipped unless `KLIKO_LIVE=1`) draws its addresses with `LiveSample` from `@kliko/pdok/testing` (a dev dependency on `@kliko/pdok`, and in `vitest.config.ts` an alias for `@kliko/pdok/testing` listed before the one for `@kliko/pdok`): `randomAddresses(area, yield* LiveSample.samplesWanted)` for a municipality or part of one, `someAddress` for a single home, and `report` for its line of counts. Its oracle, the collector's own answer read without the SDK, stays in the test file.
5. Give each collector `cacheVersion: Collector.cacheVersion(cacheRevision, EntrySchema, entry)`, with `export const cacheRevision = 1` in the SDK's `src/Client.ts`, and record the SDK in `apps/mcp/test/cacheRevisions.json` (the test's failure prints the line). Bump `cacheRevision` whenever the same upstream answer would give another address or schedule, so answers stored under the old reading are never read again.
6. Export its registry as `CoverageReport.Entry`s (a `Coverage` module, with `handovers` and `starts` when the collector has them, so the README shows "until …" and "from …"), add its collectors and SDK layer to `apps/mcp/src/Collectors.ts`, and its entries to `scripts/coverage.ts`. The `Calendar` refuses to start if two collectors claim one municipality (other than a dated switch, above) or one id.
7. A collector that takes a municipality over on a known date can be added before that date with a `starts` entry, and the previous collector, if it is in Kliko, gets the matching `handovers` entry. When no collector in Kliko collects until then, the `starts` entry can name the one that does (`previous: { collector, website }`), and answers before the first day point to its calendar. Its live test checks it before the first day through the real `Calendar` (which resolves there when no collector in the stack serves the municipality until then) or, when another collector of the platform does, through that collector alone; it compares days from `Testing.firstAsked(window, today)`, and `Testing.startsLater(window, today)` says whether the first day is still ahead. From the day after the first day, the live test lists it as switched (`Testing.startsPassed(collectors, today)`, `PublicationWatch.switched`), never due: the entry stays for good, because without it a past day before the switch would be the new collector's answer ("no pickups", or days it never collected) instead of a gap. Opzet's live test does this (Gennep at Dar, Best at its own host, Middelburg from the shared Middelburg and Vlissingen host to its own); the other platforms' registries cannot declare `starts` yet. For "next year's pickups", live tests compare with `Testing.reach(today, Testing.windowAt(calendar.collectors, at))`, which holds a collector to its own window: two weeks past its first day at least, and never later than two weeks before its last day.

## The Calendar

```ts
const calendar = yield* Calendar.Calendar
const home = yield* calendar.resolve({ postCode: "0000 zz", houseNumber: 1 })
yield* calendar.upcoming(home, { days: 14 })          // from today, with daysFromToday
yield* calendar.on(home, PlainDate.PlainDate.make("2027-01-02"))
yield* calendar.next(home, PickupType.Grey)           // Option
yield* calendar.pickups(home, { from, to })           // any range up to two years (731 days)
```

`Calendar.layer(collectors)` needs a `Locator`, which says which municipality a postcode is in (`@kliko/pdok` is one). `resolve` then:

- asks the locator (cached). An unknown postcode is `AddressNotFound`.
- sends the address only to the collector(s) whose coverage serves that municipality. Nobody else hears of it.
- answers `NotCovered` when no collector serves the municipality, with the collector and reason if one leaves it out.
- answers `NotListed` for a real address the calendar does not list, where the collector lists some addresses only (`unlisted`), and carries `partial: { listed, note }` on every address found there.
- answers `LocatorUnavailable` when the locator is down: it never falls back to asking every collector.
- picks the exact unit (`12A-2`), or fails with `AmbiguousAddress` and the candidates.

`knownUntil(at)` is the last published pickup within a year, or none for an address without kerbside pickups. A collector that keeps no history across New Year declares `emptyInJanuary`: in January in Amsterdam, `unresolved(at)` and every answer then list one collection Kliko cannot date (`empty_in_january`, type `ALL_COLLECTIONS`) for an address with no day at all, decided when the question is answered, never when the cache is filled. A municipality declared in `Coverage.treeDayOnly` gets one `no_bin_day_confirmed` collection (type `BIN_COLLECTIONS`) for an address with no regular bin day from today to a year ahead, whatever else it lists, decided the same way.

## Caching

`ResponseCache.layer({ secret })` wraps every collector in a cache over any Effect `KeyValueStore` (Cloudflare KV, Redis, memory). `ResponseCache.layerNone` turns caching off.

```ts
import { Calendar, ResponseCache } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import * as Ximmio from "@kliko/ximmio"

const Live = Calendar.layer(Ximmio.collectors).pipe(
  Layer.provide(Ximmio.Ximmio.layer.pipe(Layer.provide(Pdok.layerRegister()))),
  Layer.provide(Pdok.layer()),
  Layer.provide(ResponseCache.layer({ secret })),  // a Redacted<CacheSecret>, 32+ characters
  Layer.provide(myKeyValueStore),
  Layer.provide(FetchHttpClient.layer)
)
```

- **Municipalities:** one entry per locator and postcode. Fresh for 30 days; an unknown postcode for 1 hour. Served stale during a locator outage, like the rest.
- **Addresses:** one entry per collector, postcode, number, letter and addition, so one unit's "not found" never answers for the bare number or another unit. Fresh for 30 days. A "not found" is fresh for 1 hour.
- **Schedules:** one entry per collector and address, covering the first of the month 62 days back through 430 days after the first of this month, but never past 31 December of next year, unless a question a year ahead reaches further: on 31 December the window reaches 1 January of the year after next (today + 366). Every range inside it, and so every question, is answered from that one entry. Fresh for 12 hours, and never past the end of the year it was fetched in (Amsterdam time): some collectors cut their answer by the year they are asked in, so the first question after New Year's midnight reads it again. A collector whose empty answer can be an outage sets `emptyScheduleFresh` (Ximmio: 5 minutes): a window from it with no pickup at all is fresh only that long and never served stale. Ranges outside the window go to the collector uncached.
- **Outages:** when a collector fails with a transient `CollectorUnavailable`, an expired entry is served for up to 7 more days. Answers like "not found", and failures that aren't transient, are never covered up.
- **Privacy:** nothing readable is stored. Keys are `kliko:v3:` plus `HMAC-SHA256(secret, …)`, so a key doesn't reveal a postcode. A plain hash would not be enough, because there are only a few million postcode and number pairs to try. Values are AES-256-GCM encrypted, with the stored key as associated data, so an entry copied to another key doesn't open. Rotating the secret turns every entry into a miss.
- **Failures:** the cache never fails a question. Store errors and unreadable entries count as misses.
- **One request, one read:** inside `ResponseCache.perRequest(effect)`, each schedule window is read from the store (or fetched) once, and every question in `effect` about that address is answered from it. Nothing is kept after `effect` ends, so the next request judges freshness against the store again. Outside `perRequest` every question reads the store. The MCP server opens one per tool call.
- **Writes:** the `defer` option decides how a write runs. By default it runs inline; the Worker hands it to `Cloudflare.waitUntil`, so the answer does not wait for KV. A write never fails a question either way.

These lifetimes are assumptions, not provider guarantees: collectors publish a year at a time and announce holiday shifts weeks ahead. All of them can be changed through the layer options.

The secret is a `SealedStore.CacheSecret`. Read it with `Config.schema(SealedStore.RedactedCacheSecret, "KLIKO_CACHE_SECRET")`, so a short secret fails at startup, and the error never repeats it.

## Testing

`Testing.makeFake()` is an in-memory collector over the sample data (postcode `0000ZZ`, which no real address has), serving the made-up municipality `Testing.testMunicipality`. `Testing.makeLocator()` is an in-memory register that puts `0000ZZ` there, and `Testing.makeRegister()` an in-memory address register listing Teststraat, Testdorp under it (`Testing.testAddresses`). Both count calls and can be switched into an outage with `setDown(true)`. The core tests use it for the `Calendar`, the cache and routing, and `effect/Arbitrary` for the laws that must hold for every input (`test/properties.test.ts`).
