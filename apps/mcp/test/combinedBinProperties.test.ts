/**
 * The five pickup tools agree with each other over generated calendars, through the MCP client over HTTP: a
 * question about a type is the unfiltered answer filtered by what answers that type (a combined bin answers for
 * residual waste and for packaging, never the other way round, never more than once), the next pickup is the first
 * of that list, the month calendar holds the same pickups, and the bins to put out are the day's kerbside pickups. "Now" is TestClock; runs use a fixed seed.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { Calendar, PickupType, PlainDate, ResponseCache, Testing } from "@kliko/core"
import { connect, serve } from "./harness.ts"

const TODAY = PlainDate.PlainDate.make("2026-12-28")
const KNOWN = PickupType.KnownPickupTypeKey.literals

/** Every kind a registry can emit: the known keys, a collector-named kerbside bin and an unmapped type. */
const Kind = Schema.Literals([...KNOWN, "OTHER_KERBSIDE", "UNKNOWN"])
const typeOf = (kind: typeof Kind.Type): PickupType.PickupType =>
  kind === "OTHER_KERBSIDE"
    ? PickupType.otherKerbside("Rest/GFTe")
    : kind === "UNKNOWN"
    ? PickupType.PickupType.cases.Unknown.make({ text: "Keukenafval" })
    : PickupType.fromKey(kind)

/** One calendar: per kind, days from today on, within the 14 days a list answers by default. */
const Home = Schema.Array(Schema.Struct({
  kind: Kind,
  days: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 13 })))
}))

/**
 * What answers a question about `asked`, written out here rather than taken from `PickupType.answers`: the same type,
 * or the one bin for residual waste and packaging when either of those is asked.
 */
const answersFor = (asked: string) => (type: string) =>
  type === asked || (type === "GREY_PACKAGES" && (asked === "GREY" || asked === "PACKAGES"))

interface Shown {
  readonly date: string
  readonly type: string
  readonly dutch_name: string | null
  readonly days_from_today: number
}
const id = (p: Shown) => `${p.date} ${p.type}`
const ids = (ps: ReadonlyArray<Shown>) => Arr.map(ps, id)
/** What goes out at the door, as the output says it: a type Kliko knows or the collector names, never the truck. */
const kerbside = (p: Shown) => p.dutch_name !== null && p.type !== "MOBILE_DROP_OFF"

const serveHome = (home: typeof Home.Type) =>
  Effect.gen(function*() {
    // One schedule per type, each day once: a collector lists a type's day once.
    const byKind = Arr.groupBy(home, (s) => s.kind)
    const schedules = Arr.map(Object.entries(byKind), ([kind, list]) => ({
      type: typeOf(kind as typeof Kind.Type),
      dates: Arr.sort(Arr.dedupe(Arr.map(Arr.flatMap(list, (s) => s.days), (n) => PlainDate.addDays(TODAY, n))), PlainDate.Order)
    }))
    const fake = yield* Testing.makeFake({ entries: [{ address: Arr.headNonEmpty(Testing.sampleEntries).address, schedules }] })
    const calendar = Calendar.layerOf(fake).pipe(Layer.provide(ResponseCache.layerNone), Layer.provide(Testing.layerLocator()))
    const client = yield* connect(yield* serve({ calendar }))
    const tools = yield* client.listTools()
    return (name: string, args: Record<string, unknown> = {}) =>
      Effect.map(
        client.callTool({ tool: tools.find((t) => t.name === name)!, arguments: { postcode: "0000ZZ", house_number: 1, ...args } }),
        (result) => {
          assert.isFalse(result.isError ?? false, `${name} ${JSON.stringify(args)}: ${JSON.stringify(result.content)}`)
          return result.structuredContent as Record<string, unknown>
        }
      )
  })

const RUNS = { arbitrary: { runs: 25, seed: 505 } }

describe("Pickup tools over generated calendars", () => {
  it.effect.prop(
    "a type's list is the full list filtered by what answers it, its next pickup is that list's first, and the month calendar is the full list",
    { home: Home },
    ({ home }) =>
      Effect.gen(function*() {
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-28T09:00:00Z")))
        const call = yield* serveHome(home)
        const all = (yield* call("get_upcoming_pickups")).pickups as ReadonlyArray<Shown>
        const months = (yield* call("get_pickup_calendar", { months: 1 })).months as ReadonlyArray<{ readonly pickups: ReadonlyArray<Shown> }>
        assert.deepStrictEqual(ids(Arr.flatMap(months, (m) => m.pickups)), ids(all), "the month calendar")
        for (const asked of KNOWN) {
          const listed = (yield* call("get_upcoming_pickups", { types: [asked] })).pickups as ReadonlyArray<Shown>
          assert.deepStrictEqual(ids(listed), ids(Arr.filter(all, (p) => answersFor(asked)(p.type))), asked)
          const next = (yield* call("get_next_pickup", { type: asked })).next as Shown | null
          assert.deepStrictEqual(next === null ? null : id(next), listed.length === 0 ? null : id(listed[0]!), `next ${asked}`)
        }
        // Residual waste and packaging together: their one bin once, beside each of their own.
        const both = (yield* call("get_upcoming_pickups", { types: ["GREY", "PACKAGES"] })).pickups as ReadonlyArray<Shown>
        assert.deepStrictEqual(ids(both), ids(Arr.filter(all, (p) => answersFor("GREY")(p.type) || answersFor("PACKAGES")(p.type))))
        assert.strictEqual(Arr.dedupe(ids(both)).length, both.length, "a pickup listed twice")
      }),
    RUNS
  )

  it.effect.prop(
    "the bins to put out are exactly the kerbside pickups of today and tomorrow, as the day's own answer lists them",
    { home: Home },
    ({ home }) =>
      Effect.gen(function*() {
        yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-28T09:00:00Z")))
        const call = yield* serveHome(home)
        const bins = yield* call("get_bins_to_put_out")
        const dayOf = (offset: number) =>
          Effect.map(call("get_pickups_on_date", { date: PlainDate.addDays(TODAY, offset) }), (r) => r.pickups as ReadonlyArray<Shown>)
        const today = yield* dayOf(0)
        const tomorrow = yield* dayOf(1)
        const out = [...(bins.put_out_tonight as ReadonlyArray<Shown>), ...(bins.put_out_tomorrow as ReadonlyArray<Shown>)]
        assert.deepStrictEqual(Arr.sort(ids(out), Order.String), ids(Arr.filter(tomorrow, kerbside)))
        assert.deepStrictEqual(ids(bins.collected_today as ReadonlyArray<Shown>), ids(Arr.filter(today, kerbside)))
        const others = [...today, ...tomorrow]
        assert.deepStrictEqual(ids(bins.check_with_collector as ReadonlyArray<Shown>), ids(Arr.filter(others, (p) => p.dutch_name === null)))
        assert.deepStrictEqual(ids(bins.mobile_drop_off as ReadonlyArray<Shown>), ids(Arr.filter(others, (p) => p.type === "MOBILE_DROP_OFF")))
      }),
    RUNS
  )
})
