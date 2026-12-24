/**
 * A calendar that has run out: the collector's last published day has passed
 * and next year is not published. The tools must say how far the calendar was
 * known (a day before today), never `calendar_known_until: null`, which tells
 * the model the address has no kerbside pickups at all. Checked on both sides
 * of midnight on 31 December, with the cache warm and cold.
 *
 * The look-back finds last year's days only where the upstream still lists
 * them after 1 January: Opzet (a year per request), Rd4, ROVA, Ximmio and
 * Circulus do; MijnAfvalwijzer's page and DeAfvalApp's data service hold the
 * current calendar year only, so they are not used here.
 */
import { assert, describe, it } from "@effect/vitest"
import { Opzet, Retry as OpzetRetry, Testing as OpzetTesting } from "@kliko/opzet"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import {
  bestData,
  calendarWith,
  connect,
  darData,
  middelburgData,
  middelburgVlissingenData,
  opzetData,
  OWNER_TOKEN,
  prezeroData,
  serve
} from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Record<string, unknown>) =>
  Effect.gen(function*() {
    const tools = yield* client.listTools()
    const tool = tools.find((t) => t.name === name)
    assert.isDefined(tool, name)
    return (yield* client.callTool({ tool: tool!, arguments: args })).structuredContent as {
      readonly next?: unknown
      readonly pickups?: ReadonlyArray<unknown>
      readonly calendar_known_until: string | null
    }
  })

/**
 * HVC on Opzet, which answers a calendar year it has not published with `[]` and keeps listing last
 * year (`kalender/2026`) after 1 January, as the live hosts do: `0004ZZ 1` has its 2026 days only,
 * the last on 22 December, and `0004ZZ 2A` is a flat with shared containers, listed with no days.
 */
const ranOut = Opzet.layerTest(
  {
    ...opzetData,
    calendar: {
      "0000010000000001": OpzetTesting.defaultCalendar.filter((entry) => entry.date <= "2026-12-22"),
      "0000010000000002": []
    }
  },
  prezeroData,
  darData,
  middelburgVlissingenData,
  middelburgData,
  bestData
)

const home = { postcode: "0004ZZ", house_number: "1" }
const flat = { postcode: "0004ZZ", house_number: "2", house_letter: "A" }

/** The three questions a resident asks, as the model sees them: the next pickup, the coming days and one day. */
const ask = (client: Effect.Success<ReturnType<typeof connect>>, address: Record<string, string | null>, date = "2027-01-05") =>
  Effect.gen(function*() {
    const next = yield* call(client, "get_next_pickup", address)
    const upcoming = yield* call(client, "get_upcoming_pickups", { ...address, days: 14 })
    const onDay = yield* call(client, "get_pickups_on_date", { ...address, date })
    assert.isNull(next.next ?? null)
    assert.deepStrictEqual(upcoming.pickups, [])
    assert.deepStrictEqual(onDay.pickups, [])
    return [next.calendar_known_until, upcoming.calendar_known_until, onDay.calendar_known_until]
  })

const clientOver = (store: Layer.Layer<KeyValueStore.KeyValueStore>) =>
  Effect.flatMap(serve({ calendar: calendarWith({ opzet: ranOut, store }) }), (fetch) => connect(fetch, { token: OWNER_TOKEN }))

describe("a calendar that has run out", () => {
  it.effect.each([
    ["23:59 on 31 December", "2026-12-31T22:59:00Z"],
    ["00:00:01 on 1 January", "2026-12-31T23:00:01Z"],
    ["4 January", "2027-01-04T08:00:00Z"]
  ] as const)("is known until its last day, not read as no pickups, at %s", ([, iso]) =>
    Effect.gen(function*() {
      yield* at(iso)
      const client = yield* clientOver(KeyValueStore.layerMemory)
      assert.deepStrictEqual(yield* ask(client, home), ["2026-12-22", "2026-12-22", "2026-12-22"])
      // A flat with no kerbside pickups still reads as one.
      assert.deepStrictEqual(yield* ask(client, flat), [null, null, null])
    }).pipe(Effect.scoped))

  it.effect("the cache written at 23:59 answers the same after midnight", () =>
    Effect.gen(function*() {
      const store = Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory))
      yield* at("2026-12-31T22:59:00Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(store), home), ["2026-12-22", "2026-12-22", "2026-12-22"])
      yield* at("2026-12-31T23:00:01Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(store), home), ["2026-12-22", "2026-12-22", "2026-12-22"])
    }).pipe(Effect.scoped))

  it.effect("looks back about two months, no further", () =>
    Effect.gen(function*() {
      // 62 days after 22 December is 22 February.
      yield* at("2027-02-22T10:00:00Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(KeyValueStore.layerMemory), home, "2027-03-01"), ["2026-12-22", "2026-12-22", "2026-12-22"])
      yield* at("2027-02-23T10:00:00Z")
      assert.deepStrictEqual(yield* ask(yield* clientOver(KeyValueStore.layerMemory), home, "2027-03-01"), [null, null, null])
    }).pipe(Effect.scoped))

  it.effect("an Rd4 home after its last 2027 day, with 2028 not published", () =>
    Effect.gen(function*() {
      // Rd4's fixture lists 2026 and 2027; its last 2027 day is 20 December.
      yield* at("2027-12-22T10:00:00Z")
      const client = yield* clientOver(KeyValueStore.layerMemory)
      assert.deepStrictEqual(yield* ask(client, { postcode: "0010ZZ", house_number: "1" }, "2028-01-10"), ["2027-12-20", "2027-12-20", "2027-12-20"])
    }).pipe(Effect.scoped))
})

/** What the bins to put out tell the model about tomorrow, decoded from the tool's answer. */
const Bins = Schema.Struct({
  put_out_tonight: Schema.Array(Schema.Unknown),
  calendar_known_until: Schema.NullOr(Schema.String),
  unavailable: Schema.optionalKey(Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String, message: Schema.String })))
})

const binsOf = (client: Effect.Success<ReturnType<typeof connect>>, address: Record<string, string>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === "get_bins_to_put_out")
    assert.isDefined(tool)
    const result = yield* client.callTool({ tool, arguments: address })
    assert.isFalse(result.isError ?? false)
    return yield* Schema.decodeUnknownEffect(Bins)(result.structuredContent)
  })

/** What the tool and the bins_tonight prompt tell the model, as one text each. */
const instructions = (client: Effect.Success<ReturnType<typeof connect>>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === "get_bins_to_put_out")
    assert.isDefined(tool)
    const prompt = (yield* client.listPrompts()).find((p) => p.name === "bins_tonight")
    assert.isDefined(prompt)
    return { tool: tool.description ?? "", prompt: JSON.stringify((yield* client.getPrompt({ prompt })).messages) }
  })

/** The descriptions of the tools that answer a day or months, which can reach past calendar_known_until. */
const rangeDescriptions = (client: Effect.Success<ReturnType<typeof connect>>) =>
  Effect.map(client.listTools(), (tools) =>
    ["get_pickups_on_date", "get_pickup_calendar"].map((name) => {
      const tool = tools.find((t) => t.name === name)
      assert.isDefined(tool, name)
      return [name, tool.description ?? ""] as const
    }))

/**
 * The shared host hands Middelburg over after 31 December; Middelburg's own host, which answers from 1 January,
 * is down. Every other host answers.
 */
const middelburgDown = Opzet.layerWith({}).pipe(
  Layer.provide(Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      url.origin === middelburgData.host
        ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 })))
        : OpzetTesting.respond([opzetData, prezeroData, darData, middelburgVlissingenData, middelburgData, bestData])(request, url))
  )),
  Layer.provide(OpzetRetry.layer(OpzetRetry.noRetries))
)

describe("the bins to put out in the evenings before New Year", () => {
  it.effect.each([
    ["23 December", "2026-12-23T19:00:00Z"],
    ["30 December", "2026-12-30T19:00:00Z"],
    ["31 December", "2026-12-31T19:00:00Z"]
  ] as const)("at 20:00 on %s say the last pickup Kliko knows, so nothing tonight is not read as no pickup tomorrow", ([, iso]) =>
    Effect.gen(function*() {
      yield* at(iso)
      const client = yield* clientOver(KeyValueStore.layerMemory)
      // The last pickup was on 22 December: nothing is listed for tomorrow, and the next calendar may not be out.
      assert.deepStrictEqual(yield* binsOf(client, home), { put_out_tonight: [], calendar_known_until: "2026-12-22" })
      // A flat with no kerbside pickup at all: no date to give.
      assert.deepStrictEqual(yield* binsOf(client, flat), { put_out_tonight: [], calendar_known_until: null })
      // A full calendar with nothing tomorrow answers the same bins, told apart by this field only.
      assert.deepStrictEqual(yield* binsOf(client, { postcode: "0010ZZ", house_number: "1" }), { put_out_tonight: [], calendar_known_until: "2027-12-20" })
    }).pipe(Effect.scoped))

  it.effect("the tool and the prompt claim only what Kliko knows about a tomorrow after the last known pickup", () =>
    Effect.gen(function*() {
      const client = yield* clientOver(KeyValueStore.layerMemory)
      const said = yield* instructions(client)
      for (const text of [said.tool, said.prompt]) {
        // A day without a listed pickup may still be published: never "not published", never a flat "nothing".
        assert.include(text, "if calendar_known_until is not null and before tomorrow")
        assert.include(text, "no collection is listed for tomorrow")
        assert.include(text, "the last one Kliko knows is on calendar_known_until")
        assert.include(text, "the next calendar may not be published yet")
        assert.include(text, "check with the collector")
        assert.include(text, "never say flatly that nothing is collected tomorrow")
        assert.notInclude(text, "not published yet: say")
        // A gap's own message wins: it says whether to ask again or elsewhere.
        assert.include(text, "If tomorrow is in not_covered or unavailable, say what its message says. Otherwise")
      }
      // A day or a month after the last known pickup: the same claim, and no more.
      for (const [name, text] of yield* rangeDescriptions(client)) {
        assert.include(text, "After calendar_known_until Kliko knows no pickup and the next calendar may not be published yet", name)
        assert.include(text, "is not known to be free of pickups", name)
        assert.match(text, /never (say )?(that )?nothing is collected/, name)
        assert.notInclude(text, "is not published yet", name)
        assert.notInclude(text, "are not published yet", name)
      }
    }).pipe(Effect.scoped))

  it.effect("a tomorrow the next collector cannot answer for is unavailable, with the last known pickup today", () =>
    Effect.gen(function*() {
      yield* at("2026-12-31T19:00:00Z") // 20:00 on 31 December: Middelburg's own host answers from tomorrow, and is down
      const client = yield* connect(yield* serve({ calendar: calendarWith({ opzet: middelburgDown }) }), { token: OWNER_TOKEN })
      const bins = yield* binsOf(client, { postcode: "0016ZZ", house_number: "1" })
      // calendar_known_until is today, before tomorrow: the gap's message, not "nothing listed", tells the model what to say.
      assert.strictEqual(bins.calendar_known_until, "2026-12-31")
      assert.deepStrictEqual(bins.put_out_tonight, [])
      assert.deepStrictEqual(bins.unavailable?.map((gap) => [gap.from, gap.to]), [["2027-01-01", "2027-01-01"]])
      assert.include(bins.unavailable?.[0]?.message ?? "", "ask again in a few minutes")
    }).pipe(Effect.scoped))
})

describe("calendar_known_until, at any moment around New Year", () => {
  /** Every calendar tool's answer, as the model gets it. */
  const answers = (client: Effect.Success<ReturnType<typeof connect>>, address: Record<string, string>) =>
    Effect.gen(function*() {
      const tools = yield* client.listTools()
      const content = (name: string, args: Record<string, unknown>) =>
        Effect.gen(function*() {
          const tool = tools.find((t) => t.name === name)
          assert.isDefined(tool, name)
          const result = yield* client.callTool({ tool, arguments: { ...address, ...args } })
          assert.isFalse(result.isError ?? false, name)
          return [name, result.structuredContent as Record<string, unknown>] as const
        })
      return [
        yield* content("get_next_pickup", {}),
        yield* content("get_upcoming_pickups", { days: 14 }),
        yield* content("get_pickup_calendar", {}),
        yield* content("get_bins_to_put_out", {}),
        yield* content("get_pickups_on_date", { date: "2027-01-05" })
      ]
    })

  // A calendar that runs out on 22 December, a flat with no kerbside days, and a full calendar (Rd4): each one collector.
  const homes = [home, flat, { postcode: "0010ZZ", house_number: "1" }]

  /** Every calendar tool carries the key at this moment, and the range tools agree on it for each home. */
  const agreeAt = (minutes: number) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T00:00:00Z")) + minutes * 60_000)
      const client = yield* clientOver(KeyValueStore.layerMemory)
      for (const address of homes) {
        const all = yield* answers(client, address)
        for (const [name, content] of all) assert.isTrue("calendar_known_until" in content, `${name} lacks calendar_known_until`)
        const ranges = all.filter(([name]) => name !== "get_pickups_on_date").map(([name, content]) => [name, content["calendar_known_until"]])
        const [first] = ranges
        for (const range of ranges) assert.deepStrictEqual(range[1], first?.[1], `${minutes}: ${JSON.stringify(ranges)}`)
      }
    }).pipe(Effect.scoped)

  it.effect.prop(
    "every calendar tool carries it, and the range tools agree on it for a home with one collector",
    // Minutes from 00:00 UTC on 20 December 2026 to 10 January 2027.
    { minutes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 21 * 24 * 60 })) },
    ({ minutes }) => agreeAt(minutes),
    { arbitrary: { runs: 6 } }
  )

  it.effect("so do they on either side of Amsterdam midnight after the last day of the calendar that runs out, and at New Year", () =>
    // 23:00 UTC on 22 and 31 December is midnight in Amsterdam.
    Effect.forEach([2 * 1440 + 1379, 2 * 1440 + 1380, 11 * 1440 + 1379, 11 * 1440 + 1380], agreeAt, { discard: true }))
})
