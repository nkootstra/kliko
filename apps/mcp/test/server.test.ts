/**
 * The MCP server over the real wire protocol (2026-07-28, Streamable HTTP),
 * against the in-memory Ximmio. "Now" is TestClock.
 */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { McpProtocol } from "effect/ai"
import { Calendar, CollectorUnavailable, FailureReason, Locator, Municipality, PickupType, PlainDate, ResponseCache, Testing } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Logger from "effect/Logger"
import { collectorsFor, Deployment, Opzet } from "@kliko/opzet"
import { Registry as StraatbeeldRegistry, Straatbeeld, Testing as StraatbeeldTesting, toCollector as toStraatbeeldCollector } from "@kliko/straatbeeld"
import { GuestLimiter } from "../src/Server.ts"
import { bestData, connect, OWNER_TOKEN, serve, settings } from "./harness.ts"

const ISSUES = "https://github.com/nkootstra/kliko/issues"

/** A collector that finds the address but cannot answer for its days for longer than an outage, as BurgerPortaal does for a home with an empty calendar. */
const lastingDown = (collector: Testing.FakeCollector) => ({
  ...collector,
  schedules: () =>
    Effect.fail(new CollectorUnavailable({ collector: collector.name, transient: false, reason: "noDays", detail: "calendar: no days are listed for this address" }))
})

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown> = {}) =>
  Effect.gen(function*() {
    const tools = yield* client.listTools()
    const tool = tools.find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: args })
  })

const text = (result: { readonly content: ReadonlyArray<unknown> }) =>
  JSON.stringify(result.content)

/** Every tool that answers with dates, each called with the address and only the options it takes (tools are strict). */
const everyDatedTool = (
  address: Record<string, unknown>,
  options: { readonly date: string; readonly days?: number; readonly months?: number }
) =>
  [
    ["get_next_pickup", address],
    ["get_pickup_calendar", options.months === undefined ? address : { ...address, months: options.months }],
    ["get_pickups_on_date", { ...address, date: options.date }],
    ["get_upcoming_pickups", options.days === undefined ? address : { ...address, days: options.days }],
    ["get_bins_to_put_out", address]
  ] as const

describe("MCP server", () => {
  it.effect("lists the six tools with descriptions and read-only annotations", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve())
      const tools = yield* client.listTools()
      assert.deepStrictEqual(tools.map((t) => t.name).sort(), [
        "get_bins_to_put_out",
        "get_next_pickup",
        "get_pickup_calendar",
        "get_pickups_on_date",
        "get_upcoming_pickups",
        "lookup_address"
      ])
      for (const tool of tools) {
        assert.isTrue((tool.description ?? "").length > 20, tool.name)
        assert.strictEqual(tool.annotations?.readOnlyHint, true, tool.name)
        const properties = Object.values((tool.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {})
        for (const property of properties) assert.isString(property.description, `${tool.name} parameter without description`)
      }
    }).pipe(Effect.scoped))

  it.effect("the reason a tool error carries is described with every value it can take", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve())
      const listed = JSON.stringify(yield* client.listTools())
      const described = Arr.filter(listed.split('"description":"'), (d) => d.startsWith("What kind of failure this is"))
      assert.isNotEmpty(described, "no tool output describes reason")
      for (const description of described) {
        for (const reason of FailureReason.literals) assert.match(description, new RegExp(`\\b${reason}\\b`), reason)
        assert.include(description, "treat an unknown value as a general failure")
      }
    }).pipe(Effect.scoped))

  it.effect("a guest gets pickups for the address it names", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const client = yield* connect(yield* serve())
      const result = yield* call(client, "get_upcoming_pickups", { postcode: "0000 zz", house_number: 1, days: 14 })
      assert.isFalse(result.isError ?? false)
      assert.deepStrictEqual(result.structuredContent, {
        address: "Teststraat 1, 0000ZZ Testdorp",
        today: "2026-12-10",
        pickups: [
          { date: "2026-12-11", weekday: "Friday", type: "PACKAGES", label: "packaging (plastic, metal and drink cartons)", dutch_name: "verpakkingen", days_from_today: 1 },
          { date: "2026-12-16", weekday: "Wednesday", type: "PAPER", label: "paper and cardboard", dutch_name: "papier", days_from_today: 6 },
          { date: "2026-12-21", weekday: "Monday", type: "GREEN", label: "garden and food waste (green bin)", dutch_name: "gft", days_from_today: 11 }
        ],
        calendar_known_until: "2027-06-30"
      })
    }).pipe(Effect.scoped))

  it.effect("a guest without an address is asked for one and never gets the owner's", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve())
      const result = yield* call(client, "get_next_pickup")
      assert.isTrue(result.isError)
      assert.include(text(result), "Which address?")
      assert.notInclude(text(result), "Teststraat")
      assert.notInclude(text(result), "0000ZZ")
      const resource = yield* client.readResource({ uri: "kliko://address/default" })
      assert.include(JSON.stringify(resource), "No default address")
      assert.notInclude(JSON.stringify(resource), "Teststraat")
    }).pipe(Effect.scoped))

  it.effect("the owner gets the default address", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const client = yield* connect(yield* serve(), { token: OWNER_TOKEN })
      const result = yield* call(client, "get_next_pickup", { type: "GREY" })
      assert.isFalse(result.isError ?? false)
      assert.deepStrictEqual(result.structuredContent, {
        address: "Teststraat 1, 0000ZZ Testdorp",
        today: "2026-12-10",
        next: { date: "2027-01-02", weekday: "Saturday", type: "GREY", label: "residual waste (grey bin)", dutch_name: "restafval", days_from_today: 23 },
        calendar_known_until: "2027-06-30"
      })
      const resource = yield* client.readResource({ uri: "kliko://address/default" })
      assert.include(JSON.stringify(resource), "Teststraat 1, 0000ZZ Testdorp")
    }).pipe(Effect.scoped))

  it.effect("an owner's partial address is refused, never swapped for the default", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const client = yield* connect(yield* serve(), { token: OWNER_TOKEN })
      const result = yield* call(client, "get_next_pickup", { house_number: 7, type: "GREY" })
      assert.isTrue(result.isError ?? false)
      assert.include(text(result), "postcode")
      assert.notInclude(text(result), "Teststraat")
    }).pipe(Effect.scoped))

  it.effect("a wrong token is refused with 401 and WWW-Authenticate", () =>
    Effect.gen(function*() {
      const fetch = yield* serve()
      const response = yield* fetch(new Request("http://kliko.test/mcp", {
        method: "POST",
        headers: { authorization: "Bearer wrong", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
      }))
      assert.strictEqual(response.status, 401)
      assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer realm="kliko", error="invalid_token"$/)
    }).pipe(Effect.scoped))

  it.effect("tells the agent which collectors it covers, and to quote Dutch names exactly", () =>
    Effect.gen(function*() {
      const fetch = yield* serve()
      const response = yield* fetch(new Request("http://kliko.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } }
        })
      }))
      const body = yield* Effect.promise(() => response.text())
      assert.include(body, "from Twente Milieu")
      assert.include(body, "English by default")
      assert.include(body, "never translate, respell or invent them")
    }).pipe(Effect.scoped))

  it.effect("a token is refused when the server has no owner", () =>
    Effect.gen(function*() {
      const fetch = yield* serve({ settings: settings({ authToken: Option.none() }) })
      const response = yield* fetch(new Request("http://kliko.test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${OWNER_TOKEN}`, "content-type": "application/json" },
        body: "{}"
      }))
      assert.strictEqual(response.status, 401)
    }).pipe(Effect.scoped))

  it.effect("an open server (no owner) serves guests", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve({ settings: settings({ authToken: Option.none() }) }))
      const result = yield* call(client, "lookup_address", { postcode: "0000ZZ", house_number: "1" })
      assert.isFalse(result.isError ?? false)
      assert.deepStrictEqual(result.structuredContent, {
        address: { formatted: "Teststraat 1, 0000ZZ Testdorp", collector: "Twente Milieu", street: "Teststraat", house_number: "1", house_letter: null, addition: null, postcode: "0000ZZ", city: "Testdorp" },
        is_default: false
      })
    }).pipe(Effect.scoped))

  it.effect("explains errors without leaking upstream detail", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve())
      const notFound = yield* call(client, "lookup_address", { postcode: "0000ZZ", house_number: 999 })
      assert.isTrue(notFound.isError)
      assert.include(text(notFound), "No address found for 0000ZZ 999")
      assert.include(text(notFound), ISSUES)
      const ambiguous = yield* call(client, "lookup_address", { postcode: "0000ZZ", house_number: 2, house_letter: "A" })
      assert.include(text(ambiguous), "2A-1, 2A-2")
      const badPostcode = yield* call(client, "lookup_address", { postcode: "nope", house_number: 1 })
      assert.isTrue(badPostcode.isError)
      const badDate = yield* call(client, "get_pickups_on_date", { postcode: "0000ZZ", house_number: 1, date: "02-01-2027" })
      assert.include(text(badDate), "YYYY-MM-DD")
      const missingNumber = yield* call(client, "get_next_pickup", { postcode: "0000ZZ" })
      assert.include(text(missingNumber), "house number")
    }).pipe(Effect.scoped))

  it.effect("when a collector is down, tells the model to retry and logs why, without the address", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake({ name: "Fake Afval" })
      yield* fake.setDown(true)
      const logs: Array<string> = []
      const capture = Logger.make((options) => logs.push(JSON.stringify([options.logLevel, options.message])))
      const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const result = yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve({ calendar }))
        return yield* call(client, "get_next_pickup", { postcode: "0000ZZ", house_number: 1 })
      }).pipe(Effect.provide(Logger.layer([capture])))
      assert.isTrue(result.isError)
      assert.include(text(result), "Fake Afval's calendar service is not answering right now")
      assert.include(text(result), "Try again in a few minutes.")
      assert.notInclude(text(result), ISSUES, "a short outage: ask again, nothing to report")
      assert.notInclude(text(result), "switched off", "the detail is for logs, not the model")
      const warning = logs.find((line) => line.includes("collector unavailable"))
      assert.isDefined(warning)
      assert.include(warning ?? "", "switched off by the test")
      assert.include(warning ?? "", `"reason":"network"`, "the kind of failure is a field of its own, for queries")
      // On the wire: the error and hint exactly as before, and the kind of failure after them.
      const content = result.content[0]
      assert.strictEqual(
        content !== undefined && "text" in content ? content.text : undefined,
        `{"error":"Fake Afval's calendar service is not answering right now.","hint":"Try again in a few minutes.","reason":"network"}`
      )
      assert.notInclude(logs.join(), "0000ZZ")
    }).pipe(Effect.scoped))

  it.effect("a collector that cannot answer for a home for longer than an outage: cannot be read, the issues page, never ask again", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const calendar = Calendar.layerOf(lastingDown(yield* Testing.makeFake({ name: "Fake Afval" }))).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Testing.layerLocator())
      )
      const client = yield* connect(yield* serve({ calendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      for (const [tool, args] of [
        ["get_next_pickup", address],
        ["get_upcoming_pickups", { ...address, days: 14 }],
        ["get_pickups_on_date", { ...address, date: "2026-12-11" }],
        ["get_pickup_calendar", address],
        ["get_bins_to_put_out", address]
      ] as const) {
        const result = yield* call(client, tool, args)
        assert.isTrue(result.isError ?? false, tool)
        assert.include(text(result), "Kliko cannot read Fake Afval's calendar for this address.", tool)
        assert.include(text(result), "point the user to Fake Afval's own calendar", tool)
        assert.include(text(result), ISSUES, tool)
        assert.notInclude(text(result), "few minutes", tool)
        assert.notInclude(text(result), "no days are listed", "the detail is for logs, not the model")
      }
    }).pipe(Effect.scoped))

  it.effect("says why a municipality is left out, and where to look instead", () =>
    Effect.gen(function*() {
      const client = yield* connect(yield* serve())
      const excluded = yield* call(client, "get_next_pickup", { postcode: "0002ZZ", house_number: 1 })
      assert.isTrue(excluded.isError)
      assert.include(text(excluded), "Twente Milieu collects in Haaksbergen, but Kliko does not answer for it")
      assert.include(text(excluded), "https://www.twentemilieu.nl/haaksbergen")
      assert.include(text(excluded), ISSUES)
      const nobody = yield* call(client, "get_next_pickup", { postcode: "0003ZZ", house_number: 1 })
      assert.include(text(nobody), "Kliko does not cover Nergenshuizen")
      assert.include(text(nobody), "https://github.com/nkootstra/kliko#coverage")
      assert.include(text(nobody), ISSUES)
    }).pipe(Effect.scoped))

  it.effect("when the address register is down, tells the model to retry and logs why", () =>
    Effect.gen(function*() {
      const register = yield* Testing.makeLocator()
      yield* register.setDown(true)
      const logs: Array<string> = []
      const capture = Logger.make((options) => logs.push(JSON.stringify([options.logLevel, options.message])))
      const calendar = Calendar.layerOf(yield* Testing.makeFake()).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Layer.succeed(Locator.Locator, register))
      )
      const result = yield* Effect.gen(function*() {
        const client = yield* connect(yield* serve({ calendar }))
        return yield* call(client, "get_next_pickup", { postcode: "0000ZZ", house_number: 1 })
      }).pipe(Effect.provide(Logger.layer([capture])))
      assert.include(text(result), "address register (PDOK) is not answering")
      assert.notInclude(text(result), ISSUES)
      const warning = logs.find((line) => line.includes("locator unavailable"))
      assert.isDefined(warning)
      assert.include(warning ?? "", `"reason":"network"`, "the kind of failure is a field of its own, for queries")
      assert.notInclude(logs.join(), "0000ZZ")
    }).pipe(Effect.scoped))

  it.effect("never tells a resident to put out a mobile drop-off truck", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T18:00:00Z")
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [
            { type: PickupType.MobileDropOff, dates: [PlainDate.PlainDate.make("2026-12-11")] },
            { type: PickupType.Paper, dates: [PlainDate.PlainDate.make("2026-12-14")] }
          ]
        }]
      })
      const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const client = yield* connect(yield* serve({ calendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      const tonight = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<unknown>
        mobile_drop_off: Array<{ type: string }>
      }
      assert.deepStrictEqual(tonight.put_out_tonight, [])
      assert.deepStrictEqual(tonight.mobile_drop_off.map((p) => p.type), ["MOBILE_DROP_OFF"])
      const next = (yield* call(client, "get_next_pickup", address)).structuredContent as { next: { type: string } }
      assert.strictEqual(next.next.type, "PAPER", "the next pickup is the next bin, not the truck")
    }).pipe(Effect.scoped))

  it.effect("asked for the grey bin or packaging, finds the one bin that holds both", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [{ type: PickupType.ResidualAndPackages, dates: [PlainDate.PlainDate.make("2027-01-08")] }]
        }]
      })
      const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const client = yield* connect(yield* serve({ calendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      for (const type of ["GREY", "PACKAGES"]) {
        const { next } = (yield* call(client, "get_next_pickup", { ...address, type })).structuredContent as { next: { date: string; type: string } | null }
        assert.deepStrictEqual([next?.date, next?.type], ["2027-01-08", "GREY_PACKAGES"], type)
        const { pickups } = (yield* call(client, "get_upcoming_pickups", { ...address, types: [type] })).structuredContent as { pickups: Array<{ type: string }> }
        assert.deepStrictEqual(pickups.map((p) => p.type), ["GREY_PACKAGES"], type)
      }
      const green = (yield* call(client, "get_next_pickup", { ...address, type: "GREEN" })).structuredContent as { next: unknown }
      assert.isNull(green.next)
    }).pipe(Effect.scoped))

  it.effect("says when a bin may go out tonight, and notes when the collector states no rule", () =>
    Effect.gen(function*() {
      const tomorrow = [PlainDate.PlainDate.make("2026-12-11")]
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [
            {
              type: PickupType.Packages,
              dates: tomorrow,
              putOut: { from: "EveningBefore", instruction: "Op de avond ervoor vanaf 22.00 uur.", earliest: "22:00" }
            },
            { type: PickupType.Grey, dates: tomorrow }
          ]
        }]
      })
      const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const client = yield* connect(yield* serve({ calendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      type Bins = { put_out_tonight: Array<{ type: string; put_out?: string; put_out_from?: string; not_before_now?: boolean }> }
      // 18:00 in Amsterdam: too early for the 22:00 rule.
      yield* at("2026-12-10T17:00:00Z")
      const early = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as Bins
      const packages = early.put_out_tonight.find((p) => p.type === "PACKAGES")
      assert.strictEqual(packages?.put_out_from, "22:00")
      assert.isTrue(packages?.not_before_now)
      const grey = early.put_out_tonight.find((p) => p.type === "GREY")
      assert.include(grey?.put_out ?? "", "states no time")
      assert.isUndefined(grey?.not_before_now)
      // 22:30 in Amsterdam: it may go out now.
      yield* at("2026-12-10T21:30:00Z")
      const late = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as Bins
      assert.isUndefined(late.put_out_tonight.find((p) => p.type === "PACKAGES")?.not_before_now)
    }).pipe(Effect.scoped))

  it.effect("judges tonight's bins at the time the call starts, even when the calendar read ends after midnight", () =>
    Effect.gen(function*() {
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [{
            type: PickupType.Packages,
            dates: [PlainDate.PlainDate.make("2026-12-11")],
            putOut: { from: "EveningBefore", instruction: "Op de avond ervoor vanaf 20.00 uur.", earliest: "20:00" }
          }]
        }]
      })
      // The calendar read takes long enough to carry the clock past midnight in Amsterdam.
      const slow: Testing.FakeCollector = {
        ...fake,
        schedules: (query) => Effect.andThen(TestClock.adjust("5 seconds"), fake.schedules(query))
      }
      const calendar = Calendar.layerOf(slow).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const client = yield* connect(yield* serve({ calendar }))
      type Bins = { today: string; put_out_tonight: Array<{ type: string; not_before_now?: boolean }> }
      // 23:59:58 in Amsterdam on 10 December: 20:00 has passed, so tomorrow's bin may go out now.
      yield* at("2026-12-10T22:59:58Z")
      const bins = (yield* call(client, "get_bins_to_put_out", { postcode: "0000ZZ", house_number: 1 })).structuredContent as Bins
      assert.strictEqual(bins.today, "2026-12-10")
      const packages = bins.put_out_tonight.find((p) => p.type === "PACKAGES")
      assert.isDefined(packages)
      assert.isUndefined(packages?.not_before_now, "never \"not before 20:00\" at 23:59")
    }).pipe(Effect.scoped))

  it.effect("never tells a resident to put out a type Kliko can't classify, but does put out a declared one", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T18:00:00Z")
      const tomorrow = [PlainDate.PlainDate.make("2026-12-11")]
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [
            { type: PickupType.PickupType.cases.Unknown.make({ text: "Oud ijzer" }), dates: tomorrow },
            { type: PickupType.otherKerbside("Duobak"), dates: tomorrow },
            { type: PickupType.Paper, dates: [PlainDate.PlainDate.make("2026-12-14")] }
          ]
        }]
      })
      const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const client = yield* connect(yield* serve({ calendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      const tonight = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; dutch_name: string | null }>
        mobile_drop_off: Array<unknown>
        check_with_collector: Array<{ type: string; dutch_name: string | null }>
      }
      assert.deepStrictEqual(tonight.put_out_tonight.map((p) => [p.type, p.dutch_name]), [["Duobak", "Duobak"]])
      assert.deepStrictEqual(tonight.check_with_collector.map((p) => [p.type, p.dutch_name]), [["Oud ijzer", null]])
      assert.deepStrictEqual(tonight.mobile_drop_off, [])
      const next = (yield* call(client, "get_next_pickup", address)).structuredContent as { next: { type: string } }
      assert.strictEqual(next.next.type, "Duobak", "the next pickup is a known collection, never an unclassified one")
    }).pipe(Effect.scoped))

  it.effect("says how far a calendar is known when asked about a day past it, never that nothing is collected", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T08:00:00Z")
      // A collector that publishes a quarter at a time: its calendar stops at the end of March.
      const fake = yield* Testing.makeFake({
        entries: [{
          address: Arr.headNonEmpty(Testing.sampleEntries).address,
          schedules: [{ type: PickupType.Grey, dates: Testing.every("2026-12-11", 14, "2027-03-26") }]
        }]
      })
      const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
      const client = yield* connect(yield* serve({ calendar }))
      const address = { postcode: "0000ZZ", house_number: 1 }
      const onDate = (yield* call(client, "get_pickups_on_date", { ...address, date: "2027-04-09" })).structuredContent as {
        pickups: Array<unknown>
        calendar_known_until: string | null
      }
      assert.deepStrictEqual(onDate.pickups, [])
      assert.strictEqual(onDate.calendar_known_until, "2027-03-19")
      const months = (yield* call(client, "get_pickup_calendar", { ...address, months: 6 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.strictEqual(months.calendar_known_until, "2027-03-19")
    }).pipe(Effect.scoped))

  it.effect("answers the other tools", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T18:00:00Z") // 19:00 in Amsterdam, the evening before the shifted grey pickup
      const client = yield* connect(yield* serve(), { token: OWNER_TOKEN })
      const tonight = yield* call(client, "get_bins_to_put_out")
      assert.deepStrictEqual(
        (tonight.structuredContent as { put_out_tonight: Array<{ type: string }> }).put_out_tonight.map((p) => p.type),
        ["GREY"]
      )
      const onDate = yield* call(client, "get_pickups_on_date", { date: "2027-01-09" })
      assert.deepStrictEqual((onDate.structuredContent as { pickups: Array<{ type: string }> }).pickups.map((p) => p.type), ["TREE"])
      const calendar = yield* call(client, "get_pickup_calendar", { months: 1 })
      const months = (calendar.structuredContent as { months: Array<{ month: string }> }).months.map((m) => m.month)
      assert.deepStrictEqual(months, ["2027-01", "2027-02"])
    }).pipe(Effect.scoped))

  it.effect("answers every tool for an Opzet address the same way, without being told the platform", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T18:00:00Z") // 19:00 in Amsterdam, the evening before HVC's residual pickup
      const client = yield* connect(yield* serve())
      const address = { postcode: "0004ZZ", house_number: 1 }
      const lookup = yield* call(client, "lookup_address", address)
      assert.deepStrictEqual(lookup.structuredContent, {
        address: {
          formatted: "Teststraat 1, 0004ZZ Testdorp",
          street: "Teststraat",
          house_number: "1",
          house_letter: null,
          addition: null,
          postcode: "0004ZZ",
          city: "Testdorp",
          collector: "HVC"
        },
        is_default: false
      })
      const upcoming = yield* call(client, "get_upcoming_pickups", { ...address, days: 15 })
      const types = (r: typeof upcoming) => (r.structuredContent as { pickups: Array<{ date: string; type: string }> }).pickups
      assert.deepStrictEqual(types(upcoming).map((p) => `${p.date} ${p.type}`), [
        "2026-12-15 GREY",
        "2026-12-22 GREEN",
        "2026-12-29 PACKAGES"
      ])
      assert.strictEqual((upcoming.structuredContent as { calendar_known_until: string }).calendar_known_until, "2027-12-14")
      const next = yield* call(client, "get_next_pickup", { ...address, type: "PAPER" })
      assert.strictEqual((next.structuredContent as { next: { date: string } }).next.date, "2027-01-07")
      const onDate = yield* call(client, "get_pickups_on_date", { ...address, date: "2027-01-05" })
      assert.deepStrictEqual(types(onDate).map((p) => p.type), ["GREEN"])
      const calendar = yield* call(client, "get_pickup_calendar", { ...address, months: 1 })
      const months = (calendar.structuredContent as { months: Array<{ month: string }> }).months.map((m) => m.month)
      assert.deepStrictEqual(months, ["2026-12", "2027-01"])
      const tonight = yield* call(client, "get_bins_to_put_out", address)
      assert.deepStrictEqual(
        (tonight.structuredContent as { put_out_tonight: Array<{ type: string }> }).put_out_tonight.map((p) => p.type),
        ["GREY"]
      )
    }).pipe(Effect.scoped))

  it.effect("answers every tool for a MijnAfvalwijzer address, read from its calendar page", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T18:00:00Z") // 19:00 in Amsterdam, the evening before Cure's residual and packaging pickups
      const client = yield* connect(yield* serve())
      const address = { postcode: "0005ZZ", house_number: 1 }
      const lookup = yield* call(client, "lookup_address", address)
      assert.deepStrictEqual(lookup.structuredContent, {
        address: {
          formatted: "Teststraat 1, 0005ZZ Testdorp",
          street: "Teststraat",
          house_number: "1",
          house_letter: null,
          addition: null,
          postcode: "0005ZZ",
          city: "Testdorp",
          collector: "Cure"
        },
        is_default: false
      })
      const upcoming = yield* call(client, "get_upcoming_pickups", { ...address, days: 15 })
      const types = (r: typeof upcoming) => (r.structuredContent as { pickups: Array<{ date: string; type: string }> }).pickups
      assert.deepStrictEqual(types(upcoming).map((p) => `${p.date} ${p.type}`), [
        "2026-12-15 GREY",
        "2026-12-15 PACKAGES",
        "2026-12-22 GREEN",
        "2026-12-29 GREY",
        "2026-12-29 PACKAGES"
      ])
      assert.strictEqual((upcoming.structuredContent as { calendar_known_until: string }).calendar_known_until, "2027-12-14")
      const next = yield* call(client, "get_next_pickup", { ...address, type: "TREE" })
      assert.strictEqual((next.structuredContent as { next: { date: string } }).next.date, "2027-01-12")
      const tonight = yield* call(client, "get_bins_to_put_out", address)
      assert.deepStrictEqual(
        (tonight.structuredContent as { put_out_tonight: Array<{ type: string }> }).put_out_tonight.map((p) => p.type),
        ["GREY", "PACKAGES"]
      )
      // A letter the site does not know is not found, never answered with the bare number's calendar.
      const lettered = yield* call(client, "lookup_address", { ...address, house_letter: "B" })
      assert.isTrue(lettered.isError ?? false)
    }).pipe(Effect.scoped))

  it.effect("answers every tool for a ROVA address, and never puts a bin out for the GRIP-wagen", () =>
    Effect.gen(function*() {
      yield* at("2027-01-08T18:00:00Z") // 19:00 in Amsterdam, the evening before the GRIP-wagen's stop
      const client = yield* connect(yield* serve())
      const address = { postcode: "0006ZZ", house_number: 1 }
      const lookup = yield* call(client, "lookup_address", address)
      assert.strictEqual((lookup.structuredContent as { address: { collector: string } }).address.collector, "ROVA")
      const onDay = yield* call(client, "get_pickups_on_date", { ...address, date: "2027-01-09" })
      assert.include(JSON.stringify(onDay.structuredContent), "MOBILE_DROP_OFF")
      // Tomorrow only the drop-off truck comes: nothing goes to the curb tonight.
      const tonight = yield* call(client, "get_bins_to_put_out", address)
      const bins = tonight.structuredContent as {
        put_out_tonight: Array<{ type: string }>
        mobile_drop_off: Array<{ type: string; date: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.mobile_drop_off.map((p) => `${p.date} ${p.type}`), ["2027-01-09 MOBILE_DROP_OFF"])
      // The next pickup is the next bin, not the truck.
      const next = yield* call(client, "get_next_pickup", address)
      assert.deepStrictEqual(
        (next.structuredContent as { next: { date: string; type: string } }).next,
        { ...(next.structuredContent as { next: object }).next, date: "2027-01-11", type: "GREEN" }
      )
      const calendar = yield* call(client, "get_pickup_calendar", { ...address, months: 1 })
      assert.isFalse(calendar.isError ?? false)
      const upcoming = yield* call(client, "get_upcoming_pickups", { ...address, days: 7 })
      assert.deepStrictEqual(
        (upcoming.structuredContent as { pickups: Array<{ date: string; type: string }> }).pickups.map((p) => `${p.date} ${p.type}`),
        ["2027-01-09 MOBILE_DROP_OFF", "2027-01-11 GREEN", "2027-01-12 PACKAGES", "2027-01-14 GREY"]
      )
    }).pipe(Effect.scoped))

  it.effect("answers every tool for a Circulus address, and says to check with Circulus for a collection on request", () =>
    Effect.gen(function*() {
      yield* at("2027-02-09T18:00:00Z") // 19:00 in Amsterdam, the evening before a BEST-tas on request
      const client = yield* connect(yield* serve())
      const address = { postcode: "0008ZZ", house_number: 1 }
      const lookup = yield* call(client, "lookup_address", address)
      assert.strictEqual((lookup.structuredContent as { address: { collector: string } }).address.collector, "Circulus")
      assert.notProperty((lookup.structuredContent as { address: object }).address, "source")
      const tonight = yield* call(client, "get_bins_to_put_out", address)
      const bins = tonight.structuredContent as { put_out_tonight: Array<{ type: string }>; check_with_collector: Array<{ type: string }> }
      // Tomorrow only the bag on request is listed: nothing goes out tonight, and Circulus is the one to ask.
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.check_with_collector.map((p) => p.type), ["BEST-tas op afroep"])
      for (const tool of ["get_next_pickup", "get_pickup_calendar", "get_upcoming_pickups"]) {
        assert.isFalse((yield* call(client, tool, address)).isError ?? false, tool)
      }
    }).pipe(Effect.scoped))

  it.effect("shows each Circulus unit its own calendar, and refuses the bare number of a building with units", () =>
    Effect.gen(function*() {
      yield* at("2027-01-01T10:00:00Z")
      const client = yield* connect(yield* serve())
      const days = (input: object) =>
        Effect.map(call(client, "get_upcoming_pickups", { postcode: "0008ZZ", house_number: 2, days: 30, ...input }), (r) =>
          (r.structuredContent as { pickups: Array<{ date: string; type: string }> }).pickups.map((p) => `${p.date} ${p.type}`))
      assert.deepStrictEqual(yield* days({ house_letter: "A" }), ["2027-01-11 GREEN"])
      assert.deepStrictEqual(yield* days({ house_letter: "b" }), ["2027-01-12 GREY"])
      const bare = yield* call(client, "lookup_address", { postcode: "0008ZZ", house_number: 2 })
      assert.isTrue(bare.isError ?? false)
    }).pipe(Effect.scoped))

  it.effect("answers every tool for an Amsterdam home with bins, with Amsterdam's own put-out instruction", () =>
    Effect.gen(function*() {
      yield* at("2026-12-16T18:00:00Z") // Wednesday 19:00 in Amsterdam; garden waste goes Thursday (odd week)
      const client = yield* connect(yield* serve())
      const address = { postcode: "0009ZZ", house_number: 1 }
      const lookup = yield* call(client, "lookup_address", address)
      const found = (lookup.structuredContent as { address: { collector: string; source?: string } }).address
      assert.strictEqual(found.collector, "Gemeente Amsterdam")
      assert.include(found.source ?? "", "Gemeente Amsterdam, Afval en Grondstoffen")
      assert.include(found.source ?? "", "CC BY 4.0")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
        put_out_tomorrow: Array<unknown>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => [p.type, p.put_out]), [
        ["GREEN", "Woensdag vanaf 21.00 tot donderdag 07.00 uur; Aan de rand van de stoep of op de vaste plek"]
      ])
      assert.deepStrictEqual(bins.put_out_tomorrow, [])
      // The calendar runs on past week 53: the numbering after it is decided.
      const upcoming = (yield* call(client, "get_upcoming_pickups", { ...address, days: 60 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.isTrue((upcoming.calendar_known_until ?? "") > "2027-01-03")
      // Every answer with dates credits Amsterdam, as its CC BY licence asks.
      for (const [tool, args] of everyDatedTool(address, { date: "2026-12-17" })) {
        const result = yield* call(client, tool, args)
        assert.isFalse(result.isError ?? false, tool)
        assert.include((result.structuredContent as { source?: string }).source ?? "", "CC BY 4.0", tool)
      }
    }).pipe(Effect.scoped))

  it.effect("a Weesp home's 4-weekly residual waste is named as undated in every answer, never given a day", () =>
    Effect.gen(function*() {
      yield* at("2026-12-16T18:00:00Z")
      const client = yield* connect(yield* serve())
      const address = { postcode: "0009ZZ", house_number: 4 }
      type Answer = {
        unresolved_schedules?: Array<{ type: string; dutch_name: string | null; reason: string; message: string }>
      }
      for (const [tool, args] of everyDatedTool(address, { date: "2026-12-17", days: 366, months: 12 })) {
        const result = yield* call(client, tool, args)
        assert.isFalse(result.isError ?? false, tool)
        const answer = result.structuredContent as Answer
        assert.deepStrictEqual(
          Arr.map(answer.unresolved_schedules ?? [], (u) => [u.type, u.dutch_name, u.reason]),
          [["GREY", "restafval", "start_date_unknown"]],
          tool
        )
        assert.include(answer.unresolved_schedules?.[0]?.message ?? "", "check the collector's own calendar", tool)
        // No day anywhere for it: not as a pickup, a next pickup, or a bin to put out.
        assert.notInclude(JSON.stringify(Object.assign({}, answer, { unresolved_schedules: undefined })), "\"GREY\"", tool)
      }
      const nextGrey = (yield* call(client, "get_next_pickup", { ...address, type: "GREY" })).structuredContent as { next: unknown }
      assert.isNull(nextGrey.next)
    }).pipe(Effect.scoped))

  it.effect("an answer without undated collections has no unresolved_schedules field", () =>
    Effect.gen(function*() {
      yield* at("2026-12-16T18:00:00Z")
      const client = yield* connect(yield* serve())
      const upcoming = (yield* call(client, "get_upcoming_pickups", { postcode: "0009ZZ", house_number: 1 })).structuredContent
      assert.notProperty(upcoming, "unresolved_schedules")
    }).pipe(Effect.scoped))

  it.effect("after week 53 of 2026, an Amsterdam home's even/odd bin carries on with week 1 as odd, as in Amsterdam's app", () =>
    Effect.gen(function*() {
      yield* at("2027-01-05T10:00:00Z")
      const client = yield* connect(yield* serve())
      const upcoming = (yield* call(client, "get_upcoming_pickups", { postcode: "0009ZZ", house_number: 1, days: 14 })).structuredContent as {
        pickups: Array<{ date: string; type: string }>
        calendar_known_until: string | null
      }
      assert.deepStrictEqual(upcoming.pickups.map((p) => `${p.date} ${p.type}`), [
        "2027-01-06 GREY",
        "2027-01-07 GREEN",
        "2027-01-08 grof afval",
        "2027-01-11 PAPER",
        "2027-01-13 GREY",
        "2027-01-15 grof afval"
      ])
      assert.isNotNull(upcoming.calendar_known_until)
    }).pipe(Effect.scoped))

  it.effect("never says to put Amsterdam's morning bags out tonight: they go out tomorrow, as Amsterdam says", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T19:00:00Z") // Monday 20:00 in Amsterdam; bags are collected Tuesday morning
      const client = yield* connect(yield* serve())
      const bins = (yield* call(client, "get_bins_to_put_out", { postcode: "0009ZZ", house_number: 2, house_letter: "A" }))
        .structuredContent as {
          put_out_tonight: Array<unknown>
          put_out_tomorrow: Array<{ type: string; put_out?: string }>
        }
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.put_out_tomorrow.map((p) => [p.type, p.put_out]), [
        ["GREY", "In afvalzak; Tussen 06.00 en 07.30 uur; Aan de rand van de stoep of op de vaste plek"]
      ])
    }).pipe(Effect.scoped))

  it.effect("an Amsterdam flat with only containers is found and has no pickups at the door", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T10:00:00Z")
      const client = yield* connect(yield* serve())
      const upcoming = (yield* call(client, "get_upcoming_pickups", { postcode: "0009ZZ", house_number: 3, days: 60 })).structuredContent as {
        pickups: Array<unknown>
        calendar_known_until: string | null
      }
      assert.deepStrictEqual(upcoming, { ...upcoming, pickups: [], calendar_known_until: null })
    }).pipe(Effect.scoped))

  it.effect("answers for an Rd4 home without inventing a street, credits Rd4, and puts the BEST-tas out tonight as Rd4 says", () =>
    Effect.gen(function*() {
      yield* at("2026-12-21T18:00:00Z") // Monday 19:00 in Heerlen; the BEST-tas goes Tuesday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0010ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { formatted: string; collector: string; source?: string; street: string; city: string }
      }).address
      assert.deepStrictEqual([found.formatted, found.collector, found.street, found.city], ["1, 0010ZZ", "Rd4", "", ""])
      assert.include(found.source ?? "", "Reinigingsdiensten Rd4")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; dutch_name: string | null; put_out?: string }>
        put_out_tomorrow: Array<unknown>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => [p.type, p.dutch_name]), [["BEST-tas", "BEST-tas"]])
      assert.include(bins.put_out_tonight[0]?.put_out ?? "", "uiterlijk om 08.00 uur")
      assert.deepStrictEqual(bins.put_out_tomorrow, [])
      // Rd4's 2027 is published to its last day, and no further.
      const calendar = (yield* call(client, "get_pickup_calendar", { ...address, months: 12 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.isTrue((calendar.calendar_known_until ?? "").startsWith("2027-12"))
      // Pruning-waste rounds are by appointment only: never on the calendar as a collection.
      const pruningDay = (yield* call(client, "get_pickups_on_date", { ...address, date: "2027-03-20" })).structuredContent as {
        pickups: Array<unknown>
      }
      assert.deepStrictEqual(pruningDay.pickups, [])
    }).pipe(Effect.scoped))

  it.effect("never says 'tonight' for Maastricht's GFT: tomorrow, with both neighbourhoods' times quoted", () =>
    Effect.gen(function*() {
      yield* at("2027-01-05T18:00:00Z") // Tuesday 19:00 in Maastricht; GFT is collected Wednesday
      const client = yield* connect(yield* serve())
      const bins = (yield* call(client, "get_bins_to_put_out", { postcode: "0011ZZ", house_number: 1 })).structuredContent as {
        collector: string
        put_out_tonight: Array<unknown>
        put_out_tomorrow: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.put_out_tomorrow.map((p) => p.type), ["GREEN"])
      assert.include(bins.put_out_tomorrow[0]?.put_out ?? "", "Binnenstad: op de ophaaldag tussen 17.00 en 19.00 uur")
      assert.include(bins.put_out_tomorrow[0]?.put_out ?? "", "Andere buurten: De avond vóór de ophaaldag vanaf 19.00 uur")
    }).pipe(Effect.scoped))

  it.effect("answers for a Vlaardingen home, credits Irado, and never says 'tonight' for its GFT: on the day, from 6.00", () =>
    Effect.gen(function*() {
      yield* at("2026-12-16T18:00:00Z") // Wednesday 19:00 in Vlaardingen; GFT is collected Thursday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0030ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { formatted: string; collector: string; source?: string; street: string; city: string }
      }).address
      assert.deepStrictEqual([found.formatted, found.collector, found.street, found.city], ["1, 0030ZZ", "Irado", "", ""])
      assert.include(found.source ?? "", "Calendar from Irado")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<unknown>
        put_out_tomorrow: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.put_out_tomorrow.map((p) => p.type), ["GREEN"])
      assert.include(bins.put_out_tomorrow[0]?.put_out ?? "", "op de ophaaldag tussen 6.00 en 7.30 uur")
      // Irado's 2027 is published to its last day, and no further.
      const calendar = (yield* call(client, "get_pickup_calendar", { ...address, months: 12 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.isTrue((calendar.calendar_known_until ?? "").startsWith("2027-12"))
    }).pipe(Effect.scoped))

  it.effect("Schiedam's GFT goes out the evening before: Irado publishes no time there", () =>
    Effect.gen(function*() {
      yield* at("2026-12-16T18:00:00Z")
      const client = yield* connect(yield* serve())
      const bins = (yield* call(client, "get_bins_to_put_out", { postcode: "0031ZZ", house_number: 1 })).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREEN"])
      assert.notInclude(bins.put_out_tonight[0]?.put_out ?? "", "ophaaldag")
    }).pipe(Effect.scoped))

  it.effect("an Irado unit is found only as Irado knows it, never its bare number or letter alone; Voorne aan Zee is not Irado's", () =>
    Effect.gen(function*() {
      yield* at("2026-12-23T18:00:00Z")
      const client = yield* connect(yield* serve())
      const unit = yield* call(client, "lookup_address", { postcode: "0031ZZ", house_number: 4, house_letter: "A", addition: "2" })
      assert.isFalse(unit.isError)
      for (const other of [{ house_number: 4 }, { house_number: 4, house_letter: "A" }]) {
        const missing = yield* call(client, "lookup_address", { postcode: "0031ZZ", ...other })
        assert.isTrue(missing.isError, JSON.stringify(other))
      }
      const voorne = yield* call(client, "get_next_pickup", { postcode: "0032ZZ", house_number: 1 })
      // Irado only cleans the streets there; Reinis collects (see below), and has no home at 0032ZZ.
      assert.isTrue(voorne.isError)
      assert.notInclude(text(voorne), "Irado")
    }).pipe(Effect.scoped))

  it.effect("answers for a Voorne aan Zee home with Reinis's street, credits Reinis, and puts GFT out tonight; Nissewaard is left out", () =>
    Effect.gen(function*() {
      yield* at("2026-12-23T18:00:00Z") // Wednesday 19:00 in Voorne aan Zee; GFT is collected Thursday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0060ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { formatted: string; collector: string; source?: string; street: string; city: string }
      }).address
      assert.deepStrictEqual([found.formatted, found.collector], ["Teststraat 1, 0060ZZ Testdorp", "Reinis"])
      assert.include(found.source ?? "", "Calendar from Reinis")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREEN"])
      // Reinis's route repeats its rounds into 2028; Kliko shows them only to the last published day.
      const calendar = (yield* call(client, "get_pickup_calendar", { ...address, months: 12 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.isTrue((calendar.calendar_known_until ?? "").startsWith("2027-12"), calendar.calendar_known_until ?? "null")
      // Nissewaard: Reinis collects there, but has not published 2027 for every home.
      const nissewaard = yield* call(client, "get_next_pickup", { postcode: "0061ZZ", house_number: 1 })
      assert.isTrue(nissewaard.isError)
      assert.include(text(nissewaard), "Reinis")
      assert.include(text(nissewaard), "has not published 2027")
    }).pipe(Effect.scoped))

  it.effect("a Reinis unit is found only as typed: the bare number Reinis answers with a unit is 'not found'", () =>
    Effect.gen(function*() {
      yield* at("2026-12-23T18:00:00Z")
      const client = yield* connect(yield* serve())
      const unit = yield* call(client, "lookup_address", { postcode: "0060ZZ", house_number: 4, house_letter: "A", addition: "2" })
      assert.isFalse(unit.isError ?? false)
      for (const other of [{ house_number: 4 }, { house_number: 4, house_letter: "A" }]) {
        const missing = yield* call(client, "lookup_address", { postcode: "0060ZZ", ...other })
        assert.isTrue(missing.isError, JSON.stringify(other))
      }
    }).pipe(Effect.scoped))

  it.effect("a Reinis flat without rounds has no pickups at the door; a home Reinis has no data for is unavailable, never 'no pickups'", () =>
    Effect.gen(function*() {
      yield* at("2026-12-23T18:00:00Z")
      const client = yield* connect(yield* serve())
      const flat = (yield* call(client, "get_upcoming_pickups", { postcode: "0060ZZ", house_number: 3, days: 60 })).structuredContent as {
        pickups: Array<unknown>
        calendar_known_until: string | null
      }
      assert.deepStrictEqual(flat, { ...flat, pickups: [], calendar_known_until: null })
      const nodata = yield* call(client, "get_upcoming_pickups", { postcode: "0060ZZ", house_number: 6, days: 60 })
      assert.isTrue(nodata.isError)
      assert.include(text(nodata), "Reinis's calendar service is not answering right now")
      assert.notInclude(text(nodata), "no pickups")
    }).pipe(Effect.scoped))

  it.effect("answers for a Helmond home with the register's street, credits DeAfvalApp, and quotes Helmond's PMD rule", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z") // Sunday 19:00 in Helmond; GFT and PMD go Monday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0012ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { formatted: string; collector: string; source?: string; street: string; city: string }
      }).address
      assert.deepStrictEqual([found.collector, found.street, found.city], ["Blink", "Teststraat", "Testdorp"])
      assert.include(found.source ?? "", "DeAfvalApp")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREEN", "PACKAGES"])
      assert.include(bins.put_out_tonight[1]?.put_out ?? "", "vóór 7.30 uur")
      // An address the national register does not list is not found, whatever DeAfvalApp would say.
      const missing = yield* call(client, "lookup_address", { postcode: "0012ZZ", house_number: 9 })
      assert.isTrue(missing.isError)
    }).pipe(Effect.scoped))

  it.effect("a DeAfvalApp unit's 'not found' never answers for its bare number or another unit, through the cache", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z")
      const client = yield* connect(yield* serve())
      const lookup = (input: Record<string, unknown>) => call(client, "lookup_address", { postcode: "0012ZZ", ...input })
      // 2A: listed in the register, no days, while 2 has days: not found, before and after asking for 2.
      assert.isTrue((yield* lookup({ house_number: 2, house_letter: "A" })).isError)
      assert.isNotTrue((yield* lookup({ house_number: 2 })).isError)
      assert.isTrue((yield* lookup({ house_number: 2, house_letter: "A" })).isError)
      // 4A-2 is listed (no days for it or for 4): found; 4A is not listed: not found, even after 4A-2.
      const unit = (yield* lookup({ house_number: 4, house_letter: "A", addition: "2" })).structuredContent as { address: { formatted: string } }
      assert.include(unit.address.formatted, "4A")
      assert.isTrue((yield* lookup({ house_number: 4, house_letter: "A" })).isError)
    }).pipe(Effect.scoped))

  it.effect("answers for a Terneuzen home on Afvalhulp, credits Afvalhulp and the municipality, and puts the grey bin with PMD out tonight", () =>
    Effect.gen(function*() {
      yield* at("2027-01-07T18:00:00Z") // Thursday 19:00 in Terneuzen; the grey bin (PMD+) goes Friday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0018ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { collector: string; source?: string; street: string; city: string }
      }).address
      assert.deepStrictEqual([found.collector, found.street, found.city], ["Gemeente Terneuzen", "Teststraat", "Testdorp"])
      assert.include(found.source ?? "", "Afvalhulp")
      assert.include(found.source ?? "", "OMS")
      assert.include(found.source ?? "", "Gemeente Terneuzen")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREY_PACKAGES"])
      // Terneuzen publishes no put-out rule: none is quoted, and Kliko says so.
      assert.include(bins.put_out_tonight[0]?.put_out ?? "", "The collector states no time")
      // Afvalhulp lists 2027 through December, and nothing after it: the calendar is known that far, no further.
      const calendar = (yield* call(client, "get_pickup_calendar", { ...address, months: 12 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.isTrue((calendar.calendar_known_until ?? "").startsWith("2027-12"))
    }).pipe(Effect.scoped))

  it.effect("an Afvalhulp unit is found only when Afvalhulp names that unit, never its bare number, through the cache", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T18:00:00Z")
      const client = yield* connect(yield* serve())
      const lookup = (input: Record<string, unknown>) => call(client, "lookup_address", { postcode: "0018ZZ", ...input })
      const unit = (yield* lookup({ house_number: 2, house_letter: "A" })).structuredContent as { address: { formatted: string } }
      assert.include(unit.address.formatted, "2A")
      // Afvalhulp does not list 2 itself.
      assert.isTrue((yield* lookup({ house_number: 2 })).isError)
      // Afvalhulp accepts 3A but names 3: not found, before and after asking for 3.
      assert.isTrue((yield* lookup({ house_number: 3, house_letter: "A" })).isError)
      assert.isNotTrue((yield* lookup({ house_number: 3 })).isError)
      assert.isTrue((yield* lookup({ house_number: 3, house_letter: "A" })).isError)
    }).pipe(Effect.scoped))

  it.effect("a real Terneuzen home Afvalhulp does not list is told so, never not found; a listed one carries Afvalhulp's note", () =>
    Effect.gen(function*() {
      yield* at("2027-01-03T18:00:00Z")
      const client = yield* connect(yield* serve())
      const unlisted = yield* call(client, "get_next_pickup", { postcode: "0018ZZ", house_number: 4 })
      assert.isTrue(unlisted.isError)
      assert.include(text(unlisted), "0018ZZ 4 is an address in Terneuzen, but Gemeente Terneuzen's calendar does not list it.")
      assert.include(text(unlisted), "Look the address up at mijn.afvalhulp.nl")
      assert.notInclude(text(unlisted), "No address found")
      // Not in the register either: not found.
      assert.include(text(yield* call(client, "lookup_address", { postcode: "0018ZZ", house_number: 9 })), "No address found for 0018ZZ 9")
      const listed = (yield* call(client, "get_next_pickup", { postcode: "0018ZZ", house_number: 1 })).structuredContent as {
        partial_calendar?: string
      }
      assert.include(listed.partial_calendar ?? "", "Afvalhulp's address list is not the national one")
    }).pipe(Effect.scoped))

  it.effect("quotes Land van Cuijk's put-out rule for its blue bag, and finds Maashorst's kitchen caddy after two events", () =>
    Effect.gen(function*() {
      yield* at("2027-01-04T18:00:00Z") // Monday 19:00; the blue bag goes Tuesday
      const client = yield* connect(yield* serve())
      const bins = (yield* call(client, "get_bins_to_put_out", { postcode: "0013ZZ", house_number: 1 })).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREY"])
      assert.include(bins.put_out_tonight[0]?.put_out ?? "", "op zijn vroegst ná 22.00 uur")
      const maashorst = yield* call(client, "get_next_pickup", { postcode: "0014ZZ", house_number: 1 })
      assert.isNotTrue(maashorst.isError)
      assert.include(text(maashorst), "Keukenemmer")
      assert.include(text(maashorst), "2027-01-07")
    }).pipe(Effect.scoped))

  it.effect("says Kliko leaves Montferland out: next year's paper is not published in full yet", () =>
    Effect.gen(function*() {
      yield* at("2026-12-17T18:00:00Z")
      const client = yield* connect(yield* serve())
      const montferland = yield* call(client, "get_next_pickup", { postcode: "0190ZZ", house_number: 1 })
      assert.include(text(montferland), "Gemeente Montferland collects in Montferland, but Kliko does not answer for it")
      assert.include(text(montferland), "only through February")
    }).pipe(Effect.scoped))

  it.effect("answers for a Drimmelen home from Straatbeeld, crediting it", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T18:00:00Z")
      const client = yield* connect(yield* serve())
      const drimmelen = yield* call(client, "get_next_pickup", { postcode: "0191ZZ", house_number: 1 })
      assert.notInclude(text(drimmelen), "does not answer for it")
      assert.include(text(drimmelen), "Straatbeeld")
      assert.match(text(drimmelen), /2026-12-2\d/)
    }).pipe(Effect.scoped))

  it.effect("a Straatbeeld unit whose calendar differs from its house number's gets neither, and is told to ask the municipality", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T18:00:00Z")
      // Drimmelen's entry as if it served Testdorp; Straatbeeld gives 0000ZZ 2 one calendar and its letter A another.
      const [entry] = StraatbeeldRegistry.entries
      const served = { ...entry, served: [Testing.testMunicipality], excluded: [] }
      const other = [...StraatbeeldTesting.defaultEntries, { name: "gft", date: "2027-01-06" }]
      const fake = { ...StraatbeeldTesting.defaultStraatbeeld, schedules: { "0000ZZ": other }, own: { "0000ZZ 2": StraatbeeldTesting.defaultEntries } }
      const calendar = Calendar.layer(Effect.map(Effect.service(Straatbeeld), (api) => [toStraatbeeldCollector(served, api)] as const)).pipe(
        Layer.provide(Straatbeeld.layerTest(fake)),
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Testing.layerLocator())
      )
      const client = yield* connect(yield* serve({ calendar }))
      const unit = yield* call(client, "get_upcoming_pickups", { postcode: "0000ZZ", house_number: 2, house_letter: "A", days: 30 })
      const first = unit.content[0]
      const answer = JSON.parse(first !== undefined && "text" in first ? first.text : "{}") as { readonly error?: string; readonly hint?: string; readonly reason?: string }
      assert.strictEqual(answer.reason, "unitUnclear")
      assert.include(answer.error ?? "", "Kliko cannot tell which days are right")
      assert.include(answer.hint ?? "", "ask Gemeente Drimmelen itself which days apply")
      assert.notMatch(text(unit), /20\d\d-\d\d-\d\d/, "no day of either calendar")
      // Its bare number still gets its days.
      const bare = yield* call(client, "get_upcoming_pickups", { postcode: "0000ZZ", house_number: 2, days: 30 })
      assert.match(text(bare), /2026-12-2\d/)
    }).pipe(Effect.scoped))

  it.effect("answers for Oude IJsselstreek and Maassluis homes on Kliko Groep, crediting it, with each calendar's note", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T18:00:00Z")
      const client = yield* connect(yield* serve())
      for (const [postcode, note] of [["0192ZZ", "does not know every real address"], ["0193ZZ", "homes at street level"]] as const) {
        const next = (yield* call(client, "get_next_pickup", { postcode, house_number: 1 })).structuredContent as {
          next: unknown
          partial_calendar?: string
          source?: string
        }
        assert.isNotNull(next.next, postcode)
        assert.include(next.partial_calendar ?? "", note)
        assert.include(next.source ?? "", "Kliko Groep")
      }
    }).pipe(Effect.scoped))

  it.effect("a real Oude IJsselstreek address Kliko Groep does not know, and a unit, are told so, never not found", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T18:00:00Z")
      const client = yield* connect(yield* serve())
      const unknown = yield* call(client, "get_next_pickup", { postcode: "0192ZZ", house_number: 3 })
      assert.isTrue(unknown.isError)
      assert.include(text(unknown), "0192ZZ 3 is an address in Oude IJsselstreek")
      assert.include(text(unknown), "does not know this address")
      assert.notInclude(text(unknown), "No address found")
      const unit = yield* call(client, "get_next_pickup", { postcode: "0192ZZ", house_number: 2, house_letter: "A" })
      assert.isTrue(unit.isError)
      assert.include(text(unit), "0192ZZ 2A is an address in Oude IJsselstreek, but Kliko does not answer for this unit")
      assert.include(text(unit), "cannot tell from its answer which unit it is")
      assert.notInclude(text(unit), "does not know this address")
      assert.notInclude(text(unit), "does not list it")
      assert.include(text(yield* call(client, "lookup_address", { postcode: "0192ZZ", house_number: 9 })), "No address found for 0192ZZ 9")
    }).pipe(Effect.scoped))

  it.effect("an Oude IJsselstreek address Kliko Groep knows with no day is 'check with your collector', never no pickups", () =>
    Effect.gen(function*() {
      yield* at("2026-12-20T18:00:00Z")
      const client = yield* connect(yield* serve())
      const result = yield* call(client, "get_pickup_calendar", { postcode: "0192ZZ", house_number: 2 })
      assert.isNotTrue(result.isError)
      assert.include(text(result), "no_days_published")
      assert.include(text(result), "Afvalportaal Oude IJsselstreek (Kliko Groep): geen ophaaldagen voor dit adres")
    }).pipe(Effect.scoped))

  it.effect("answers for a Bergen (L) home on Afvalinfolijn, credits GSD and the municipality, and puts GFT out tonight with Bergen (L)'s text", () =>
    Effect.gen(function*() {
      yield* at("2027-01-12T18:00:00Z") // Tuesday 19:00 in Bergen (L); GFT+E is collected Wednesday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0020ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { formatted: string; collector: string; source?: string }
      }).address
      assert.deepStrictEqual([found.formatted, found.collector], ["Teststraat 1, 0020ZZ Testdorp", "Gemeente Bergen (L)"])
      assert.include(found.source ?? "", "Afvalinfolijn")
      assert.include(found.source ?? "", "GSD ICT-Services")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
        put_out_tomorrow: Array<unknown>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREEN"])
      assert.include(bins.put_out_tonight[0]?.put_out ?? "", "In de overige maanden om 7.30 uur")
      assert.deepStrictEqual(bins.put_out_tomorrow, [])
      // The API's window runs into January 2028; Kliko shows 2027 to its end, and no further.
      const calendar = (yield* call(client, "get_pickup_calendar", { ...address, months: 12 })).structuredContent as {
        calendar_known_until: string | null
      }
      assert.isTrue((calendar.calendar_known_until ?? "").startsWith("2027-12"), calendar.calendar_known_until ?? "")
      // Paper ended with 2026: no paper in 2027.
      const paper = (yield* call(client, "get_next_pickup", { ...address, type: "PAPER" })).structuredContent as { next: unknown }
      assert.isNull(paper.next)
      // 3 is known, its unit 3B is not: "not found", never the bare number's calendar.
      assert.isNotTrue((yield* call(client, "lookup_address", { postcode: "0020ZZ", house_number: 3 })).isError)
      assert.isTrue((yield* call(client, "lookup_address", { postcode: "0020ZZ", house_number: 3, house_letter: "B" })).isError)
    }).pipe(Effect.scoped))

  it.effect("answers for an Oosterhout home on Afvalinzicht, with no put-out rule of its own", () =>
    Effect.gen(function*() {
      yield* at("2026-12-14T18:00:00Z") // Monday 19:00 in Oosterhout; GFT is collected Tuesday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0021ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { formatted: string; collector: string; source?: string }
      }).address
      assert.deepStrictEqual([found.formatted, found.collector], ["Teststraat 1, 0021ZZ Testdorp", "Gemeente Oosterhout"])
      assert.include(found.source ?? "", "Afvalinzicht")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => [p.type, p.put_out]), [["GREEN", "The collector states no time; usually the evening before."]])
      // Landsmeer is on GSD's platform, but its 2027 calendar is not published: Kliko says it leaves Landsmeer out.
      const landsmeer = yield* call(client, "get_next_pickup", { postcode: "0022ZZ", house_number: 1 })
      assert.include(text(landsmeer), "Gemeente Landsmeer collects in Landsmeer, but Kliko does not answer for it")
    }).pipe(Effect.scoped))

  it.effect("answers for a Borsele home from the municipality's own calendar file, credits the Gemeente Borsele, and never says 'tonight' for its same-day rule", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z") // Sunday 19:00 in Borsele; the green container goes Monday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0040ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { collector: string; source?: string; street: string; city: string }
      }).address
      assert.deepStrictEqual([found.collector, found.street, found.city], ["Gemeente Borsele", "Teststraat", "Testdorp"])
      assert.include(found.source ?? "", "Gemeente Borsele")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<unknown>
        put_out_tomorrow: Array<{ type: string; put_out?: string }>
      }
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.put_out_tomorrow.map((p) => p.type), ["GREEN"])
      assert.include(bins.put_out_tomorrow[0]?.put_out ?? "", "uiterlijk om 07.30 uur")
      // An addition is never answered with the bare number's calendar; a number the register lacks is not found.
      assert.isTrue((yield* call(client, "lookup_address", { ...address, addition: "2" })).isError)
      assert.isTrue((yield* call(client, "lookup_address", { postcode: "0040ZZ", house_number: 9 })).isError)
    }).pipe(Effect.scoped))

  it.effect("answers for a Goes home, an addition included, credits the Gemeente Goes, and puts the bin out from 22.00 the evening before", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z") // Sunday 19:00 in Goes; the green container goes Monday
      const client = yield* connect(yield* serve())
      const address = { postcode: "0041ZZ", house_number: 1 }
      const found = ((yield* call(client, "lookup_address", address)).structuredContent as {
        address: { collector: string; source?: string }
      }).address
      assert.strictEqual(found.collector, "Gemeente Goes")
      assert.include(found.source ?? "", "Gemeente Goes")
      const bins = (yield* call(client, "get_bins_to_put_out", address)).structuredContent as {
        put_out_tonight: Array<{ type: string; put_out?: string; put_out_from?: string; not_before_now?: boolean }>
      }
      assert.deepStrictEqual(bins.put_out_tonight.map((p) => p.type), ["GREEN"])
      assert.include(bins.put_out_tonight[0]?.put_out ?? "", "vanaf 22.00 uur")
      assert.strictEqual(bins.put_out_tonight[0]?.not_before_now, true)
      // Goes knows units by their addition: 4A-2 is answered as itself, and 2A (unknown to Goes) is not found.
      const unit = ((yield* call(client, "lookup_address", { postcode: "0041ZZ", house_number: 4, house_letter: "A", addition: "2" })).structuredContent as {
        address: { addition: string | null }
      }).address
      assert.strictEqual(unit.addition, "2")
      assert.isTrue((yield* call(client, "lookup_address", { postcode: "0041ZZ", house_number: 2, house_letter: "A" })).isError)
    }).pipe(Effect.scoped))

  it.effect("a Goes unit with a letter and an addition and an empty calendar is 'check with your collector', with the issues page; other shapes unchanged", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z")
      const client = yield* connect(yield* serve())
      const unresolved = (answer: { readonly structuredContent?: unknown }) =>
        (answer.structuredContent as { unresolved_schedules?: Array<{ type: string; reason: string; message: string }> }).unresolved_schedules
      const pickupsOf = (answer: { readonly structuredContent?: unknown }) =>
        (answer.structuredContent as { pickups?: Array<unknown> }).pickups ?? []
      const tools = (address: Record<string, unknown>) => [
        ["get_upcoming_pickups", { ...address, days: 30 }],
        ["get_pickups_on_date", { ...address, date: "2027-01-11" }],
        ["get_next_pickup", address],
        ["get_bins_to_put_out", address]
      ] as const
      // The owner's decision of 20 December 2026: Kliko cannot tell "nothing collected" from "not published".
      const lettered = { postcode: "0042ZZ", house_number: 4, house_letter: "A", addition: "2" }
      for (const [tool, args] of tools(lettered)) {
        const answer = yield* call(client, tool, args)
        assert.isFalse(answer.isError ?? false, tool)
        const [only, ...rest] = unresolved(answer) ?? []
        assert.deepStrictEqual(rest, [], tool)
        assert.strictEqual(only?.reason, "no_days_published", tool)
        assert.include(only?.type ?? "", "afvalkalender.goes.nl", tool)
        assert.include(only?.message ?? "", "publishes no collection days for it", tool)
        assert.include(only?.message ?? "", "never say nothing is collected", tool)
        assert.include(only?.message ?? "", "check with the collector", tool)
        assert.include(only?.message ?? "", "without their address", tool)
        assert.include(only?.message ?? "", "https://github.com/nkootstra/kliko/issues", tool)
        assert.deepStrictEqual(pickupsOf(answer), [], tool)
      }
      // A plain home with an empty calendar stays "no kerbside pickups"; a lettered unit with days keeps its days.
      for (const [tool, args] of tools({ postcode: "0042ZZ", house_number: 1 })) {
        const answer = yield* call(client, tool, args)
        assert.isFalse(answer.isError ?? false, tool)
        assert.isUndefined(unresolved(answer), tool)
      }
      for (const [tool, args] of tools({ postcode: "0041ZZ", house_number: 4, house_letter: "A", addition: "2" })) {
        const answer = yield* call(client, tool, args)
        assert.isFalse(answer.isError ?? false, tool)
        assert.isUndefined(unresolved(answer), tool)
      }
      const days = yield* call(client, "get_upcoming_pickups", { postcode: "0041ZZ", house_number: 4, house_letter: "A", addition: "2", days: 30 })
      assert.isAbove(pickupsOf(days).length, 0)
    }).pipe(Effect.scoped))

  it.effect("puts the bin out the evening before a ROVA collection", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T18:00:00Z")
      const client = yield* connect(yield* serve())
      const tonight = yield* call(client, "get_bins_to_put_out", { postcode: "0006ZZ", house_number: 1 })
      assert.deepStrictEqual(
        (tonight.structuredContent as { put_out_tonight: Array<{ type: string }> }).put_out_tonight.map((p) => p.type),
        ["GREEN"]
      )
    }).pipe(Effect.scoped))

  it.effect("never shows PreZero's Arnhem days after its handover to ROVA, then says ROVA collects", () =>
    Effect.gen(function*() {
      const address = { postcode: "0007ZZ", house_number: 1 }
      yield* at("2027-06-10T08:00:00Z")
      const before = yield* connect(yield* serve())
      const upcoming = yield* call(before, "get_upcoming_pickups", { ...address, days: 60 })
      const body = upcoming.structuredContent as { pickups: Array<{ date: string }>; calendar_known_until: string }
      assert.deepStrictEqual(body.pickups.map((p) => p.date), ["2027-06-16", "2027-06-30"])
      assert.strictEqual(body.calendar_known_until, "2027-06-30")
      // ROVA is not yet verified for Arnhem: the answer says so, not that Kliko switches.
      assert.strictEqual(
        (upcoming.structuredContent as { collector_change?: string }).collector_change,
        "From 2027-07-01 ROVA collects at this address. Kliko does not answer for ROVA there yet, " +
          "so no pickups after 2027-06-30 are shown: point the user to ROVA for those."
      )
      yield* at("2027-07-02T08:00:00Z")
      const after = yield* connect(yield* serve())
      const lookup = yield* call(after, "lookup_address", address)
      assert.isTrue(lookup.isError ?? false)
      assert.include(text(lookup), "ROVA")
      assert.notInclude(text(lookup), "Teststraat")
    }).pipe(Effect.scoped))

  describe("a dated switch between collectors", () => {
    const muni = Testing.testMunicipality
    const d = (date: string) => PlainDate.PlainDate.make(date)
    // The new collector's own round: paper every Friday, listed before its first day too.
    const newEntries = Testing.sampleEntries.map((entry) => ({
      ...entry,
      schedules: [{ type: PickupType.Paper, dates: Testing.every("2026-12-04", 7, "2027-06-30") }]
    }))
    const fakeOld = Testing.makeFake({
      id: "old",
      name: "Old Collector",
      coverage: { served: [muni], excluded: [], handovers: [{ municipality: muni, lastDay: d("2026-12-31"), to: "Nieuw" }] }
    })
    const fakeNew = Testing.makeFake({
      id: "new",
      name: "New Collector",
      entries: newEntries,
      coverage: { served: [muni], excluded: [], starts: [{ municipality: muni, firstDay: d("2027-01-01") }] }
    })
    const over = (...collectors: Parameters<typeof Calendar.layerOf>) =>
      Calendar.layerOf(...collectors).pipe(
        Layer.provide(ResponseCache.layerNone),
        Layer.provide(Testing.layerLocator({ "0000ZZ": [muni] }))
      )
    const address = { postcode: "0000ZZ", house_number: 1 }
    type Body = {
      pickups?: Array<{ date: string; type: string }>
      put_out_tonight?: Array<{ date: string; type: string }>
      next?: { date: string } | null
      calendar_known_until?: string | null
      collector_change?: string
      not_covered?: Array<{ from: string; to: string; message: string }>
      unavailable?: Array<{ from: string; to: string; message: string }>
      address?: { collector: string | null }
    }
    const body = (result: { readonly structuredContent?: unknown }) => result.structuredContent as Body

    it.effect("collector to collector: each day from the collector whose window holds it, the last evening included", () =>
      Effect.gen(function*() {
        const calendar = over(yield* fakeOld, yield* fakeNew)
        yield* at("2026-12-31T18:00:00Z")
        const before = yield* connect(yield* serve({ calendar }))
        const change = "Old Collector collects at this address through 2026-12-31; from 2027-01-01 New Collector does, " +
          "and Kliko shows New Collector's days from then."
        const upcoming = body(yield* call(before, "get_upcoming_pickups", { ...address, days: 14 }))
        assert.strictEqual(upcoming.collector_change, change)
        // Stitched: none of the old collector's days after its last, the new one's from its first.
        assert.deepStrictEqual(upcoming.pickups?.map((p) => `${p.date} ${p.type}`), ["2027-01-01 PAPER", "2027-01-08 PAPER"])
        assert.isUndefined(upcoming.not_covered)
        assert.strictEqual(upcoming.calendar_known_until, "2027-06-25")
        // A date after the switch is the new collector's, asked before the switch.
        const onDay = body(yield* call(before, "get_pickups_on_date", { ...address, date: "2027-01-01" }))
        assert.deepStrictEqual(onDay.pickups?.map((p) => p.type), ["PAPER"])
        // The last evening: tomorrow's collection is the new collector's.
        const bins = body(yield* call(before, "get_bins_to_put_out", address))
        assert.deepStrictEqual(bins.put_out_tonight?.map((p) => `${p.date} ${p.type}`), ["2027-01-01 PAPER"])
        assert.strictEqual(bins.collector_change, change)
        const lookup = body(yield* call(before, "lookup_address", address))
        assert.strictEqual(lookup.collector_change, change)
        // Just after midnight in Amsterdam, the new collector answers, and there is nothing to announce.
        yield* at("2026-12-31T23:30:00Z")
        const after = yield* connect(yield* serve({ calendar }))
        const next = body(yield* call(after, "get_next_pickup", address))
        assert.isUndefined(next.collector_change)
        assert.strictEqual(next.next?.date, "2027-01-01")
        const found = yield* call(after, "lookup_address", address)
        assert.strictEqual((found.structuredContent as { address: { collector: string } }).address.collector, "New Collector")
      }).pipe(Effect.scoped))

    it.effect("none to collector: before the first day points to the collector outside Kliko", () =>
      Effect.gen(function*() {
        const later = Testing.makeFake({
          id: "new",
          name: "New Collector",
          entries: newEntries,
          coverage: {
            served: [muni],
            excluded: [],
            starts: [{ municipality: muni, firstDay: d("2027-01-01"), previous: { collector: "Vorige", website: "https://vorige.example" } }]
          }
        })
        const fake = yield* later
        const calendar = over(fake)
        yield* at("2026-12-30T10:00:00Z")
        const client = yield* connect(yield* serve({ calendar }))
        const lookup = body(yield* call(client, "lookup_address", address))
        assert.include(lookup.collector_change ?? "", "Until then Vorige collects: its calendar is at https://vorige.example.")
        // Who collects today is the one before: the new collector is named only in collector_change.
        assert.strictEqual(lookup.address?.collector, "Vorige")
        const upcoming = body(yield* call(client, "get_upcoming_pickups", { ...address, days: 7 }))
        assert.deepStrictEqual(upcoming.pickups?.map((p) => p.date), ["2027-01-01"])
        assert.include(upcoming.not_covered?.[0]?.message ?? "", "Until then Vorige collects: point the user to its calendar at https://vorige.example.")
        const bins = yield* call(client, "get_bins_to_put_out", address)
        assert.isTrue(bins.isError ?? false, "today and tomorrow are before the first day")
        const refused = yield* call(client, "get_next_pickup", address)
        assert.isTrue(refused.isError ?? false)
        assert.include(text(refused), "https://vorige.example")
        // The new collector down before its first day: still pointed to the one collecting until then.
        yield* fake.setDown(true)
        for (const [tool, args] of [
          ["lookup_address", address],
          ["get_upcoming_pickups", { ...address, days: 7 }],
          ["get_pickups_on_date", { ...address, date: "2026-12-31" }]
        ] as const) {
          const down = yield* call(client, tool, args)
          assert.isTrue(down.isError ?? false, tool)
          assert.include(text(down), "Kliko cannot reach New Collector's calendar right now. New Collector starts collecting in Testgemeente on 2027-01-01.", tool)
          assert.include(text(down), "Until then Vorige collects: point the user to its calendar at https://vorige.example.", tool)
          assert.include(text(down), "Ask again in a few minutes for days from 2027-01-01.", tool)
        }
        // Asking again once it is back answers: the outage is never remembered.
        yield* fake.setDown(false)
        const back = body(yield* call(client, "lookup_address", address))
        assert.strictEqual(back.address?.collector, "Vorige")
      }).pipe(Effect.scoped))

    it.effect("none to collector: a collector that starts later and fails for good at the lookup is never retried", () =>
      Effect.gen(function*() {
        const fake = yield* Testing.makeFake({
          id: "new",
          name: "New Collector",
          entries: newEntries,
          coverage: {
            served: [muni],
            excluded: [],
            starts: [{ municipality: muni, firstDay: d("2027-01-01"), previous: { collector: "Vorige", website: "https://vorige.example" } }]
          }
        })
        const calendar = over({
          ...fake,
          findAddresses: () => Effect.fail(new CollectorUnavailable({ collector: fake.name, transient: false, reason: "unreadable", detail: "unreadable" }))
        })
        yield* at("2026-12-30T10:00:00Z")
        const client = yield* connect(yield* serve({ calendar }))
        for (const [tool, args] of [
          ["lookup_address", address],
          ["get_upcoming_pickups", { ...address, days: 7 }],
          ["get_next_pickup", address]
        ] as const) {
          const down = yield* call(client, tool, args)
          assert.isTrue(down.isError ?? false, tool)
          assert.include(text(down), "Kliko cannot read New Collector's calendar for this address.", tool)
          assert.include(text(down), "Until then Vorige collects: point the user to its calendar at https://vorige.example.", tool)
          assert.include(text(down), "Trying again will not help.", tool)
          assert.include(text(down), "Never say nothing is collected there.", tool)
          assert.include(text(down), ISSUES, tool)
          assert.notInclude(text(down), "few minutes", tool)
          assert.notInclude(text(down), "cannot reach", tool)
          assert.notInclude(text(down), "unreadable", "the detail is for logs, not the model")
        }
      }).pipe(Effect.scoped))

    it.effect("Gennep: Dar's days from 1 January, Remondis named for the days before", () =>
      Effect.gen(function*() {
        const gennep = { postcode: "0015ZZ", house_number: 1 }
        yield* at("2026-12-20T10:00:00Z")
        const client = yield* connect(yield* serve())
        const early = yield* call(client, "get_upcoming_pickups", { ...gennep, days: 7 })
        assert.isTrue(early.isError ?? false, "every day asked about is before Dar's first")
        assert.include(text(early), "Dar collects here from 2027-01-01")
        assert.include(text(early), "Until then Remondis collects: point the user to its calendar at https://gennep.afvalinfolijn.nl.")
        const lookup = body(yield* call(client, "lookup_address", gennep))
        assert.strictEqual(lookup.address?.collector, "Remondis")
        const month = body(yield* call(client, "get_upcoming_pickups", { ...gennep, days: 21 }))
        assert.deepStrictEqual(month.pickups?.map((p) => p.date), ["2027-01-05"])
        assert.deepStrictEqual(month.not_covered?.map((g) => `${g.from}..${g.to}`), ["2026-12-20..2026-12-31"])
        // From 1 January (00:30 in Amsterdam) Dar answers with its own days, with nothing to announce.
        yield* at("2026-12-31T23:30:00Z")
        const after = yield* connect(yield* serve())
        const next = body(yield* call(after, "get_next_pickup", gennep))
        assert.strictEqual(next.next?.date, "2027-01-05")
        assert.isUndefined(next.collector_change)
        assert.isUndefined(next.not_covered)
      }).pipe(Effect.scoped))

    it.effect("De Bilt: not covered, before and after 1 January, though ROVA knows the home (the owner's decision of 18 December)", () =>
      Effect.gen(function*() {
        const deBilt = { postcode: "0180ZZ", house_number: 1 }
        // ROVA lists days for this home, December's included; none is shown, and nothing says nothing is collected.
        yield* at("2026-12-20T10:00:00Z")
        const before = yield* connect(yield* serve())
        const lookup = yield* call(before, "lookup_address", deBilt)
        assert.isTrue(lookup.isError ?? false, "De Bilt is not routed to ROVA")
        assert.include(text(lookup), "Kliko does not cover De Bilt (yet).")
        const early = yield* call(before, "get_pickups_on_date", { ...deBilt, date: "2026-12-31" })
        assert.isTrue(early.isError ?? false, "never answered as no pickups")
        assert.include(text(early), "Kliko does not cover De Bilt (yet).")
        // From 1 January too, until a 30-home recheck moves it back to served.
        yield* at("2027-01-04T10:00:00Z")
        const after = yield* connect(yield* serve())
        const next = yield* call(after, "get_next_pickup", deBilt)
        assert.isTrue(next.isError ?? false, "still not routed to ROVA after its date")
        assert.include(text(next), "Kliko does not cover De Bilt (yet).")
        const upcoming = yield* call(after, "get_upcoming_pickups", { ...deBilt, days: 14 })
        assert.isTrue(upcoming.isError ?? false, "never a list of ROVA's days")
        assert.notInclude(text(upcoming), "2027-01-11")
      }).pipe(Effect.scoped))

    it.effect("Oost Gelre: not covered, with ROVA's refusal as the reason, though the fake ROVA answers for it (the owner's decision of 18 December)", () =>
      Effect.gen(function*() {
        yield* at("2026-12-20T10:00:00Z")
        const client = yield* connect(yield* serve())
        const oostGelre = { postcode: "0183ZZ", house_number: 1 }
        for (const tool of ["lookup_address", "get_next_pickup", "get_upcoming_pickups"]) {
          const answer = yield* call(client, tool, oostGelre)
          assert.isTrue(answer.isError ?? false, `${tool}: Oost Gelre is not routed to ROVA`)
          assert.include(text(answer), "ROVA collects in Oost Gelre, but Kliko does not answer for it", tool)
          assert.include(text(answer), "adres_niet_in_werkgebied", tool)
        }
        const day = yield* call(client, "get_pickups_on_date", { ...oostGelre, date: "2027-01-11" })
        assert.isTrue(day.isError ?? false, "never answered as no pickups")
      }).pipe(Effect.scoped))

    it.effect("Nieuwegein and Houten on BurgerPortaal: RMN's days, Houten's from 1 January only, an empty calendar never 'no pickups'", () =>
      Effect.gen(function*() {
        yield* at("2026-12-20T10:00:00Z")
        const before = yield* connect(yield* serve())
        const nieuwegein = body(yield* call(before, "get_next_pickup", { postcode: "0070ZZ", house_number: 1 }))
        assert.strictEqual(nieuwegein.next?.date, "2027-01-04")
        assert.include(JSON.stringify(nieuwegein), "RMN (Reinigingsbedrijf Midden Nederland) through 21south's BurgerPortaal")
        // Houten before RMN's first day: never BurgerPortaal's December day, PreZero named for the days before.
        const houten = body(yield* call(before, "get_upcoming_pickups", { postcode: "0071ZZ", house_number: 1, days: 21 }))
        assert.deepStrictEqual(houten.pickups?.map((p) => p.date), ["2027-01-05", "2027-01-07"])
        assert.deepStrictEqual(houten.not_covered?.map((g) => `${g.from}..${g.to}`), ["2026-12-20..2026-12-31"])
        assert.include(houten.collector_change ?? "", "Until then PreZero collects")
        // A home BurgerPortaal lists without a day: Kliko cannot read it, never "no pickups".
        const empty = yield* call(before, "get_next_pickup", { postcode: "0070ZZ", house_number: 2 })
        assert.isTrue(empty.isError ?? false, "an empty calendar is never an answer")
        assert.include(text(empty), "Kliko cannot read RMN (Reinigingsbedrijf Midden Nederland)'s calendar for this address.")
        assert.include(text(empty), "Never say nothing is collected there.")
        yield* at("2027-01-04T10:00:00Z")
        const after = yield* connect(yield* serve())
        const january = body(yield* call(after, "get_upcoming_pickups", { postcode: "0071ZZ", house_number: 1, days: 14 }))
        assert.deepStrictEqual(january.pickups?.map((p) => p.date), ["2027-01-05", "2027-01-07", "2027-01-12"])
        assert.isUndefined(january.not_covered)
      }).pipe(Effect.scoped))

    it.effect("Tilburg and Oisterwijk on BurgerPortaal: BAT's days, Oisterwijk's from 4 January only", () =>
      Effect.gen(function*() {
        yield* at("2026-12-20T10:00:00Z")
        const client = yield* connect(yield* serve())
        const tilburg = body(yield* call(client, "get_next_pickup", { postcode: "0182ZZ", house_number: 1 }))
        assert.strictEqual(tilburg.next?.date, "2027-01-04")
        assert.include(JSON.stringify(tilburg), "BAT (Brabants Afval Team) through 21south's BurgerPortaal")
        // Before BAT's first day in Oisterwijk: BAT's days from 4 January, the days before a gap naming Afvalstoffendienst.
        const oisterwijk = body(yield* call(client, "get_upcoming_pickups", { postcode: "0181ZZ", house_number: 1, days: 21 }))
        assert.deepStrictEqual(oisterwijk.pickups?.map((p) => p.date), ["2027-01-05"])
        assert.deepStrictEqual(oisterwijk.not_covered?.map((g) => `${g.from}..${g.to}`), ["2026-12-20..2027-01-03"])
        assert.include(oisterwijk.collector_change ?? "", "Afvalstoffendienst")
        yield* at("2027-01-04T10:00:00Z")
        const after = yield* connect(yield* serve())
        const january = body(yield* call(after, "get_upcoming_pickups", { postcode: "0181ZZ", house_number: 1, days: 14 }))
        assert.deepStrictEqual(january.pickups?.map((p) => p.date), ["2027-01-05"])
        assert.isUndefined(january.not_covered)
      }).pipe(Effect.scoped))

    it.effect("Middelburg: the shared host's days through 31 December, Middelburg's own host's from 1 January", () =>
      Effect.gen(function*() {
        const middelburg = { postcode: "0016ZZ", house_number: 1 }
        // Only the calendar moves: never a new collector announced.
        const change = "The collector does not change on 2027-01-01, only its calendar: Kliko shows this address's days " +
          "from Gemeenten Middelburg en Vlissingen's calendar through 2026-12-31, and from Gemeente Middelburg's own " +
          "calendar from 2027-01-01."
        yield* at("2026-12-20T10:00:00Z")
        const client = yield* connect(yield* serve())
        // Never the new host's December days (it lists them), never the shared host's January ones (it lists them too).
        const upcoming = body(yield* call(client, "get_upcoming_pickups", { ...middelburg, days: 21 }))
        assert.deepStrictEqual(upcoming.pickups?.map((p) => p.date), ["2026-12-23", "2026-12-30", "2027-01-01", "2027-01-08"])
        assert.strictEqual(upcoming.collector_change, change)
        assert.notInclude(upcoming.collector_change ?? "", "collects at this address")
        assert.isUndefined(upcoming.not_covered)
        const lookup = body(yield* call(client, "lookup_address", middelburg))
        assert.strictEqual(lookup.address?.collector, "Gemeenten Middelburg en Vlissingen")
        assert.strictEqual(lookup.collector_change, change)
        yield* at("2026-12-31T23:30:00Z")
        const after = yield* connect(yield* serve())
        const next = body(yield* call(after, "get_next_pickup", middelburg))
        assert.strictEqual(next.next?.date, "2027-01-01")
        assert.isUndefined(next.collector_change)
        assert.strictEqual(body(yield* call(after, "lookup_address", middelburg)).address?.collector, "Gemeente Middelburg")
        // A second after midnight, a day before the switch: only the calendar moved, and the old one holds the day.
        yield* at("2026-12-31T23:00:01Z")
        const past = yield* call(yield* connect(yield* serve()), "get_pickups_on_date", { ...middelburg, date: "2026-12-30" })
        assert.isTrue(past.isError ?? false, "a day before the first is never answered as no pickups")
        assert.include(text(past), "Gemeente Middelburg moves its calendar on 2027-01-01, and Kliko reads the new one from then")
        assert.include(text(past), "Before then the days were in Gemeenten Middelburg en Vlissingen's calendar")
        assert.notInclude(text(past), "collects here from")
        assert.notInclude(text(past), "current collector")
      }).pipe(Effect.scoped))

    it.effect("Best: its own host's days from 1 January, Best's 2026 calendar on MijnAfvalwijzer named for the days before", () =>
      Effect.gen(function*() {
        const best = { postcode: "0017ZZ", house_number: 1 }
        yield* at("2026-12-20T10:00:00Z")
        const client = yield* connect(yield* serve())
        const early = yield* call(client, "get_upcoming_pickups", { ...best, days: 7 })
        assert.isTrue(early.isError ?? false, "every day asked about is before Best's first")
        // Only the calendar moves: never "Gemeente Best collects here from", never "until then Gemeente Best collects".
        assert.include(text(early), "Gemeente Best moves its calendar on 2027-01-01, and Kliko reads the new one from then")
        assert.include(text(early), "Until then the days are in Best's 2026 calendar on MijnAfvalwijzer: point the user to https://www.mijnafvalwijzer.nl.")
        assert.notInclude(text(early), "collects here from")
        const month = body(yield* call(client, "get_upcoming_pickups", { ...best, days: 21 }))
        assert.deepStrictEqual(month.pickups?.map((p) => p.date), ["2027-01-07"])
        assert.deepStrictEqual(month.not_covered?.map((g) => `${g.from}..${g.to}`), ["2026-12-20..2026-12-31"])
        assert.include(month.collector_change ?? "", "Until then the days are in Best's 2026 calendar on MijnAfvalwijzer")
        const lookup = body(yield* call(client, "lookup_address", best))
        assert.strictEqual(lookup.address?.collector, "Gemeente Best")
      }).pipe(Effect.scoped))

    it.effect("Best after its switch: a past day before the first is a gap, never 'no pickups' (the start is kept)", () =>
      Effect.gen(function*() {
        const best = { postcode: "0017ZZ", house_number: 1 }
        // A week after the switch, about a day Best collected from its 2026 calendar, which Kliko never read.
        yield* at("2027-01-08T10:00:00Z")
        const client = yield* connect(yield* serve())
        const past = yield* call(client, "get_pickups_on_date", { ...best, date: "2026-12-29" })
        assert.isTrue(past.isError ?? false, "a day before the first is never answered as no pickups")
        assert.notInclude(text(past), "\"pickups\":[]")
        assert.include(text(past), "Gemeente Best moves its calendar on 2027-01-01")
        assert.include(text(past), "Best's 2026 calendar on MijnAfvalwijzer")
        // The first day itself is Best's own: its first collection is answered as usual.
        const first = yield* call(client, "get_pickups_on_date", { ...best, date: "2027-01-07" })
        assert.isFalse(first.isError ?? false)
        assert.deepStrictEqual(body(first).pickups?.map((p) => p.date), ["2027-01-07"])
      }).pipe(Effect.scoped))

    it.effect("a collection the registry lists as not dated yet: every answer says its days are not published yet", () =>
      Effect.gen(function*() {
        const best = { postcode: "0017ZZ", house_number: 1 }
        // Best as it was served until its host dated paper on 23 December 2026: the icon listed under `undated`.
        const served = Option.getOrThrow(Arr.findFirst(Deployment.deployments, (deployment) => deployment.id === "best"))
        const calendar = Calendar.layer(collectorsFor([{ ...served, undated: ["doos-karton-papier"] }])).pipe(
          Layer.provide(Opzet.layerTest(bestData)),
          Layer.provide(ResponseCache.layerNone),
          Layer.provide(Testing.layerLocator({ "0017ZZ": [Municipality.make("0753", "Best")] }))
        )
        const paper = {
          type: "PAPER",
          reason: "not_published",
          message: "The collector lists this collection, but has not published its days yet, so Kliko cannot give them. " +
            "It is collected: tell the resident its days are not published yet and to check with the municipality."
        }
        const unresolved = (answer: { readonly structuredContent?: unknown }) =>
          ((answer.structuredContent as { unresolved_schedules?: Array<{ type: string; reason: string; message: string }> })
            .unresolved_schedules ?? []).map(({ message, reason, type }) => ({ type, reason, message }))
        // Before the first day, only questions that reach it are answered (the rest point to MijnAfvalwijzer).
        const reaching = [
          ["get_upcoming_pickups", { ...best, days: 30 }],
          ["get_pickups_on_date", { ...best, date: "2027-01-07" }]
        ] as const
        const everyTool = [...reaching, ["get_next_pickup", best], ["get_bins_to_put_out", best]] as const
        for (const [now, tools] of [["2026-12-20T10:00:00Z", reaching], ["2027-01-02T10:00:00Z", everyTool]] as const) {
          yield* at(now)
          const client = yield* connect(yield* serve({ calendar }))
          for (const [tool, args] of tools) {
            const answer = yield* call(client, tool, args)
            assert.isFalse(answer.isError ?? false, `${now} ${tool}`)
            assert.deepStrictEqual(unresolved(answer), [paper], `${now} ${tool}`)
          }
        }
      }).pipe(Effect.scoped))

    it.effect("collector to collector: a question inside the old window never reaches the next collector, even when it is down", () =>
      Effect.gen(function*() {
        const next = yield* fakeNew
        yield* next.setDown(true)
        const calendar = over(yield* fakeOld, next)
        yield* at("2026-12-29T10:00:00Z")
        const client = yield* connect(yield* serve({ calendar }))
        for (const [tool, args] of [
          ["lookup_address", address],
          ["get_bins_to_put_out", address],
          ["get_pickups_on_date", { ...address, date: "2026-12-29" }],
          ["get_upcoming_pickups", { ...address, days: 2 }]
        ] as const) {
          const answer = yield* call(client, tool, args)
          assert.isFalse(answer.isError ?? false, tool)
          assert.isUndefined(body(answer).not_covered, tool)
        }
        assert.deepStrictEqual(yield* next.calls, { findAddresses: 0, schedules: 0 })
        // A question that reaches the switch day degrades: the old collector's days, and the rest marked unavailable.
        const across = body(yield* call(client, "get_upcoming_pickups", { ...address, days: 7 }))
        assert.deepStrictEqual(across.unavailable?.map((g) => `${g.from}..${g.to}`), ["2027-01-01..2027-01-05"])
        assert.include(across.unavailable?.[0]?.message ?? "", "New Collector's calendar could not be reached")
        assert.isUndefined(across.not_covered)
        // The last evening with the next collector down: nothing to put out is never said without the marker.
        yield* at("2026-12-31T18:00:00Z")
        const evening = yield* connect(yield* serve({ calendar }))
        const bins = body(yield* call(evening, "get_bins_to_put_out", address))
        assert.deepStrictEqual(bins.put_out_tonight, [])
        assert.deepStrictEqual(bins.unavailable?.map((g) => `${g.from}..${g.to}`), ["2027-01-01..2027-01-01"])
        // A question wholly on the next collector's days, with it down, fails as an outage.
        const day = yield* call(evening, "get_pickups_on_date", { ...address, date: "2027-01-08" })
        assert.isTrue(day.isError ?? false)
        assert.include(text(day), "could not be reached")
        assert.include(text(day), "Ask again in a few minutes.")
        assert.notInclude(text(day), ISSUES)
        assert.notInclude(text(day), "Kliko has no days to give here")
        // No next pickup before the switch, and the next collector down: never "none within a year".
        const tree = yield* call(evening, "get_next_pickup", { ...address, type: "TREE" })
        assert.isTrue(tree.isError ?? false)
        assert.include(text(tree), "Ask again in a few minutes.")
        assert.notInclude(text(tree), ISSUES)
        yield* next.setDown(false)
        const none = body(yield* call(evening, "get_next_pickup", { ...address, type: "TREE" }))
        assert.isNull(none.next ?? null, "up, and no tree pickup: a plain null")
      }).pipe(Effect.scoped))

    it.effect("collector to collector: days the next collector cannot answer for, for longer than an outage, are never retried", () =>
      Effect.gen(function*() {
        const calendar = over(yield* fakeOld, lastingDown(yield* fakeNew))
        yield* at("2026-12-29T10:00:00Z")
        const client = yield* connect(yield* serve({ calendar }))
        // A question across the switch: the old collector's days, and the rest marked as unreadable.
        const across = body(yield* call(client, "get_upcoming_pickups", { ...address, days: 7 }))
        assert.deepStrictEqual(across.unavailable?.map((g) => `${g.from}..${g.to}`), ["2027-01-01..2027-01-05"])
        const message = across.unavailable?.[0]?.message ?? ""
        assert.include(message, "Kliko cannot read New Collector's calendar for this address.")
        assert.include(message, "Never say nothing is collected.")
        assert.include(message, ISSUES)
        assert.notInclude(message, "few minutes")
        // Wholly on the next collector's days: fails with the same, never "ask again".
        yield* at("2026-12-31T18:00:00Z")
        const evening = yield* connect(yield* serve({ calendar }))
        const day = yield* call(evening, "get_pickups_on_date", { ...address, date: "2027-01-08" })
        assert.isTrue(day.isError ?? false)
        assert.include(text(day), "Kliko cannot read New Collector's calendar for this address.")
        assert.include(text(day), ISSUES)
        assert.notInclude(text(day), "few minutes")
        // No next pickup before the switch: never "none within a year", and never "ask again".
        const tree = yield* call(evening, "get_next_pickup", { ...address, type: "TREE" })
        assert.isTrue(tree.isError ?? false)
        assert.include(text(tree), "point the user to New Collector's own calendar")
        assert.include(text(tree), ISSUES)
        assert.notInclude(text(tree), "few minutes")
      }).pipe(Effect.scoped))

    it.effect("one question asks the next collector once", () =>
      Effect.gen(function*() {
        const next = yield* fakeNew
        const calendar = over(yield* fakeOld, next)
        yield* at("2026-12-31T10:00:00Z")
        const client = yield* connect(yield* serve({ calendar }))
        yield* call(client, "get_upcoming_pickups", { ...address, days: 14 })
        assert.strictEqual((yield* next.calls).findAddresses, 1)
        yield* call(client, "get_next_pickup", { ...address, type: "PAPER" })
        assert.strictEqual((yield* next.calls).findAddresses, 2, "one more question, one more lookup")
      }).pipe(Effect.scoped))

    it.effect("none to collector: days before the first day are marked as not covered, never as no pickups", () =>
      Effect.gen(function*() {
        const calendar = over(yield* fakeNew)
        yield* at("2026-12-20T10:00:00Z")
        const client = yield* connect(yield* serve({ calendar }))
        const lookup = body(yield* call(client, "lookup_address", address))
        assert.strictEqual(
          lookup.collector_change,
          "From 2027-01-01 New Collector collects at this address, and Kliko answers with its days from then. " +
            "Kliko has no data for the days before 2027-01-01: never say nothing is collected then."
        )
        // Before its first day the new collector does not collect here yet: the address says nobody Kliko knows does.
        assert.isNull(lookup.address?.collector)
        const upcoming = body(yield* call(client, "get_upcoming_pickups", { ...address, days: 14 }))
        assert.deepStrictEqual(upcoming.pickups?.map((p) => p.date), ["2027-01-01"])
        assert.deepStrictEqual(upcoming.not_covered?.map((g) => `${g.from}..${g.to}`), ["2026-12-20..2026-12-31"])
        assert.include(upcoming.not_covered?.[0]?.message ?? "", "Never say nothing is collected")
        // Questions all of whose days are before the first day, or that need today, fail.
        const next = yield* call(client, "get_next_pickup", address)
        assert.isTrue(next.isError ?? false)
        assert.include(text(next), "call get_upcoming_pickups with enough days to reach 2027-01-01")
        for (const [tool, args] of [
          ["get_next_pickup", address],
          ["get_bins_to_put_out", address],
          ["get_pickups_on_date", { ...address, date: "2026-12-24" }]
        ] as const) {
          const refused = yield* call(client, tool, args)
          assert.isTrue(refused.isError ?? false, tool)
          assert.include(text(refused), "Kliko has no data for these days: New Collector collects here from 2027-01-01", tool)
          assert.notInclude(text(refused), "Kliko has no days to give here", tool)
        }
        const december = yield* call(client, "get_pickups_on_date", { ...address, date: "2026-12-24" })
        assert.include(text(december), "New Collector's days start on 2027-01-01: ask for days from then.")
        // The last evening: tomorrow is the new collector's first day.
        yield* at("2026-12-31T18:00:00Z")
        const evening = yield* connect(yield* serve({ calendar }))
        const bins = body(yield* call(evening, "get_bins_to_put_out", address))
        assert.deepStrictEqual(bins.put_out_tonight?.map((p) => `${p.date} ${p.type}`), ["2027-01-01 PAPER"])
        assert.deepStrictEqual(bins.not_covered?.map((g) => `${g.from}..${g.to}`), ["2026-12-31..2026-12-31"])
      }).pipe(Effect.scoped))

    it.effect("collector to none: days after the last day are marked as not covered; after it, who collects is named", () =>
      Effect.gen(function*() {
        const calendar = over(yield* fakeOld)
        yield* at("2026-12-31T10:00:00Z")
        const before = yield* connect(yield* serve({ calendar }))
        const upcoming = body(yield* call(before, "get_upcoming_pickups", { ...address, days: 14 }))
        assert.strictEqual(
          upcoming.collector_change,
          "From 2027-01-01 Nieuw collects at this address. Kliko does not answer for Nieuw there yet, " +
            "so no pickups after 2026-12-31 are shown: point the user to Nieuw for those."
        )
        assert.deepStrictEqual(upcoming.not_covered?.map((g) => `${g.from}..${g.to}`), ["2027-01-01..2027-01-14"])
        // The next collector is outside Kliko: the user can ask for it on the issues page.
        assert.include(upcoming.not_covered?.[0]?.message ?? "", `To ask Kliko to answer for Nieuw, the user can open an issue at ${ISSUES}`)
        const later = yield* call(before, "get_pickups_on_date", { ...address, date: "2027-01-04" })
        assert.isTrue(later.isError ?? false)
        assert.include(text(later), "Nieuw collects here after 2026-12-31")
        assert.include(text(later), ISSUES)
        yield* at("2026-12-31T23:30:00Z")
        const after = yield* connect(yield* serve({ calendar }))
        const lookup = yield* call(after, "lookup_address", address)
        assert.isTrue(lookup.isError ?? false)
        assert.include(text(lookup), "Old Collector collected in Testgemeente until 2026-12-31; Nieuw collects there now.")
        assert.notInclude(text(lookup), "Teststraat")
      }).pipe(Effect.scoped))
  })

  it.effect("rate limits guests' tool calls but not the owner's", () =>
    Effect.gen(function*() {
      const limiter = Layer.succeed(GuestLimiter, { allow: () => Effect.succeed(false) })
      const fetch = yield* serve({ limiter })
      const guest = yield* connect(fetch, { ip: "192.0.2.1" })
      const refused = yield* call(guest, "lookup_address", { postcode: "0000ZZ", house_number: 1 })
      assert.isTrue(refused.isError ?? false)
      assert.include(text(refused), "Too many requests")
      const owner = yield* connect(fetch, { token: OWNER_TOKEN })
      const allowed = yield* call(owner, "lookup_address")
      assert.isFalse(allowed.isError ?? false)
    }).pipe(Effect.scoped))

  it.effect("rate limits every tool call in a JSON-RPC batch, not just the batch", () =>
    Effect.gen(function*() {
      const asked = yield* Ref.make(0)
      const limiter = Layer.succeed(GuestLimiter, {
        allow: () => Ref.updateAndGet(asked, (n) => n + 1).pipe(Effect.map((n) => n <= 1))
      })
      const fetch = yield* serve({ limiter })
      const call = (id: number) => ({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "lookup_address", arguments: { postcode: "0000ZZ", house_number: 1 } }
      })
      // 2025-03-26 is the protocol revision that allows batches.
      const response = yield* fetch(new Request("http://kliko.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-03-26",
          "cf-connecting-ip": "192.0.2.9"
        },
        body: JSON.stringify([call(1), call(2), call(3)])
      }))
      const body = yield* Effect.promise(() => response.text())
      assert.strictEqual(yield* Ref.get(asked), 3, body)
      assert.strictEqual(body.split("Too many requests").length - 1, 2, body)
    }).pipe(Effect.scoped))

  it.effect("serves the bins_tonight prompt and /healthz", () =>
    Effect.gen(function*() {
      const fetch = yield* serve()
      const client = yield* connect(fetch)
      const prompts = yield* client.listPrompts()
      assert.deepStrictEqual(prompts.map((p) => p.name), ["bins_tonight"])
      const health = yield* fetch(new Request("http://kliko.test/healthz"))
      assert.strictEqual(health.status, 200)
    }).pipe(Effect.scoped))

  it.effect.each([
    ["2026-07-28", McpProtocol.v2026_07_28],
    ["2025-11-25", McpProtocol.v2025_11_25],
    ["2025-06-18", McpProtocol.v2025_06_18],
    ["2025-03-26", McpProtocol.v2025_03_26]
  ] as const)("refuses a misnamed parameter on %s, naming it and the ones the tool takes, rather than dropping it", ([version, protocol]) =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const client = yield* connect(yield* serve(), { protocol, token: OWNER_TOKEN })
      const tools = yield* client.listTools()
      // Since 2025-11-25 a refused input is a tool error the model reads; before, a JSON-RPC invalid params error.
      const refusal = (name: string, args: Record<string, unknown>) =>
        Effect.match(client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: args }), {
          onSuccess: (result) => {
            assert.isTrue(result.isError, `${name} answered ${JSON.stringify(args)}`)
            return text(result)
          },
          onFailure: (error) => {
            const reason = error.reason
            assert.strictEqual(reason._tag, "ProtocolError", name)
            if (reason._tag !== "ProtocolError") return ""
            assert.strictEqual(reason.code, -32602, name)
            return JSON.stringify(reason.description)
          }
        })
      // get_upcoming_pickups filters on types, get_next_pickup on type: the sibling's name must not answer for every bin.
      const nextWithTypes = yield* refusal("get_next_pickup", { types: ["PAPER"] })
      assert.include(nextWithTypes, "Unknown parameter. This tool takes only postcode, house_number, house_letter, addition, type")
      assert.include(nextWithTypes, "types")
      const upcomingWithType = yield* refusal("get_upcoming_pickups", { type: "PAPER" })
      assert.include(upcomingWithType, "This tool takes only postcode, house_number, house_letter, addition, days, types")
      assert.include(upcomingWithType, "[\\\"type\\\"]")
      for (const tool of tools) {
        const params = Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})
        assert.include(yield* refusal(tool.name, { stray: 1 }), `This tool takes only ${params.join(", ")}`, tool.name)
        // 2025-03-26's tool listing has no additionalProperties; the server refuses all the same.
        if (version !== "2025-03-26") {
          assert.strictEqual((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties, false, tool.name)
        }
      }
      // The right name still answers.
      assert.include(text(yield* call(client, "get_next_pickup", { type: "TREE" })), "2027-01-09")
    }).pipe(Effect.scoped))

  it.effect.each([
    ["2026-07-28", McpProtocol.v2026_07_28],
    ["2025-11-25", McpProtocol.v2025_11_25],
    ["2025-06-18", McpProtocol.v2025_06_18],
    ["2025-03-26", McpProtocol.v2025_03_26]
  ] as const)("advertises house_number on %s as a number or text, never NaN or Infinity, and says what a wrong one should be", ([, protocol]) =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const client = yield* connect(yield* serve(), { protocol, token: OWNER_TOKEN })
      const tools = yield* client.listTools()
      for (const tool of tools) {
        const properties = (tool.inputSchema as { properties?: Record<string, { anyOf?: unknown }> }).properties ?? {}
        assert.deepStrictEqual(properties["house_number"]?.anyOf, [
          { type: "number" },
          { type: "string" }
        ], tool.name)
      }
      for (const house_number of [1.5, 0, "Infinity", "NaN", "12A", "012"]) {
        // A tool error on every revision, never a protocol error: the assistant reads where the letter goes.
        const answer = yield* call(client, "get_next_pickup", { postcode: "0000ZZ", house_number })
        assert.isTrue(answer.isError, JSON.stringify(house_number))
        assert.include(text(answer), "house_number must be the number alone, in digits", JSON.stringify(house_number))
        assert.include(text(answer), "12A-2 is house_number 12, house_letter A, addition 2", JSON.stringify(house_number))
      }
      for (const house_number of [1, "1", " 1 "]) {
        assert.include(text(yield* call(client, "get_next_pickup", { postcode: "0000ZZ", house_number })), "Teststraat 1,")
      }
    }).pipe(Effect.scoped))

  it.effect.each([
    ["2025-11-25", McpProtocol.v2025_11_25],
    ["2025-06-18", McpProtocol.v2025_06_18],
    ["2025-03-26", McpProtocol.v2025_03_26]
  ] as const)("speaks the sessionful %s protocol too", ([, protocol]) =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const client = yield* connect(yield* serve(), { protocol, token: OWNER_TOKEN })
      assert.strictEqual(client.protocolVersion, protocol.protocolVersion)
      const result = yield* call(client, "get_next_pickup", { type: "TREE" })
      // 2025-03-26 predates structuredContent; every revision carries the JSON as text.
      assert.include(text(result), "2027-01-09")
    }).pipe(Effect.scoped))

  it.effect("is stateless for legacy clients: no session id, and every POST stands alone", () =>
    Effect.gen(function*() {
      yield* at("2026-12-10T12:00:00Z")
      const post = (fetch: (request: Request) => Effect.Effect<Response>, body: unknown, headers: Record<string, string>) =>
        fetch(new Request("http://kliko.test/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
          body: JSON.stringify(body)
        }))
      const legacy = { "mcp-protocol-version": "2025-06-18" }
      const init = yield* post(yield* serve(), {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }
      }, {})
      assert.strictEqual(init.status, 200)
      assert.isNull(init.headers.get("mcp-session-id"))
      // A fresh server stands in for another isolate, or the Worker after a deploy.
      const elsewhere = yield* serve()
      const owner = yield* post(elsewhere, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_next_pickup", arguments: { type: "TREE" } }
      }, { ...legacy, authorization: `Bearer ${OWNER_TOKEN}` })
      assert.strictEqual(owner.status, 200)
      assert.include(yield* Effect.promise(() => owner.text()), "2027-01-09")
      const guest = yield* post(elsewhere, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "lookup_address", arguments: {} }
      }, legacy)
      const body = yield* Effect.promise(() => guest.text())
      assert.include(body, "Which address?")
      assert.notInclude(body, "Teststraat")
    }).pipe(Effect.scoped))
})
