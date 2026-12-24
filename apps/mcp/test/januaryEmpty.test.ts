/**
 * The owner's decision of 23 December 2026: in January, a home at MijnAfvalwijzer, DeAfvalApp, Irado or
 * Afvalinfolijn whose calendar lists no day at all is answered "Kliko does not know, check with your collector"
 * (`empty_in_january`), never as a home without kerbside pickups, and without the issues page the other empty
 * calendars (`no_days_published`, Goes) point to. These four keep no history across New Year,
 * so an empty calendar in January can be one not published yet. Asked over HTTP through the real SDK layers, with
 * the clock either side of both boundaries in Amsterdam: midnight on 1 January and on 1 February.
 */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
import { ISSUES_URL } from "../src/Handlers.ts"
import { calendarWith, connect, OWNER_TOKEN, serve } from "./harness.ts"

const at = (iso: string) => TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(iso)))

/**
 * An MCP client over HTTP, over the given store, as a function that asks every tool about an address: its days,
 * the last known day, and the reasons it cannot date any.
 */
const client = (store: Layer.Layer<KeyValueStore.KeyValueStore>) =>
  Effect.gen(function*() {
    const mcp = yield* connect(yield* serve({ calendar: calendarWith({ store }) }), { token: OWNER_TOKEN })
    const tools = yield* mcp.listTools()
    return (address: Record<string, unknown>) =>
      Effect.gen(function*() {
        const call = (name: string, args: Record<string, unknown>) =>
          Effect.map(mcp.callTool({ tool: tools.find((t) => t.name === name)!, arguments: { ...address, ...args } }), (r) => {
            const content = (r.structuredContent ?? {}) as Record<string, unknown>
            const unresolved = (content["unresolved_schedules"] ?? []) as ReadonlyArray<
              { readonly reason: string; readonly label: string; readonly dutch_name: string | null; readonly message: string }
            >
            return {
              error: r.isError ?? false,
              pickups: ((content["pickups"] ?? []) as ReadonlyArray<unknown>).length,
              knownUntil: content["calendar_known_until"] ?? null,
              reasons: unresolved.map((u) => u.reason),
              said: unresolved.map((u) => `${u.label} | ${u.dutch_name} | ${u.message}`)
            }
          })
        return {
          upcoming: yield* call("get_upcoming_pickups", { days: 14 }),
          next: yield* call("get_next_pickup", {}),
          calendar: yield* call("get_pickup_calendar", {}),
          putOut: yield* call("get_bins_to_put_out", {})
        }
      })
  })

type Answer = {
  readonly error: boolean
  readonly pickups: number
  readonly knownUntil: unknown
  readonly reasons: ReadonlyArray<string>
  readonly said: ReadonlyArray<string>
}
type Seen = { readonly upcoming: Answer; readonly next: Answer; readonly calendar: Answer; readonly putOut: Answer }

const EMPTY = [
  ["MijnAfvalwijzer", { postcode: "0005ZZ", house_number: 2 }],
  ["DeAfvalApp", { postcode: "0012ZZ", house_number: 3 }],
  ["Afvalinfolijn", { postcode: "0020ZZ", house_number: 5 }],
  ["Irado", { postcode: "0030ZZ", house_number: 2 }]
] as const

const WITH_DAYS = [
  ["MijnAfvalwijzer", { postcode: "0005ZZ", house_number: 1 }],
  ["DeAfvalApp", { postcode: "0012ZZ", house_number: 1 }],
  ["Afvalinfolijn", { postcode: "0020ZZ", house_number: 1 }],
  ["Irado", { postcode: "0030ZZ", house_number: 1 }]
] as const

/** The reasons every tool gives for collections it cannot date, the same in all of them. */
const reasonsOf = (seen: Seen) => {
  const all = [seen.upcoming, seen.next, seen.calendar, seen.putOut]
  assert.deepStrictEqual(all.map((a) => a.error), [false, false, false, false])
  assert.deepStrictEqual(all.map((a) => a.reasons), all.map(() => seen.upcoming.reasons), "every tool says the same")
  assert.deepStrictEqual(all.map((a) => a.knownUntil), [null, null, null, null])
  assert.deepStrictEqual(all.map((a) => a.said), all.map(() => seen.upcoming.said), "in the same words")
  return seen.upcoming.reasons
}

/** What the January answer must say, and must not: the owner approved "we don't know, check with your collector". */
const saysJanuary = (seen: Seen) => {
  const [said, ...rest] = seen.upcoming.said
  assert.deepStrictEqual(rest, [])
  assert.include(said, "Kliko does not know whether this home has kerbside pickups")
  assert.include(said, "check with the collector")
  assert.include(said, "Never say nothing is collected")
  assert.notInclude(said, ISSUES_URL, "no issues page: it would reach every home without bins")
  assert.notInclude(said, "told them")
  assert.notInclude(said, "another collection")
  assert.notInclude(said, "nog geen")
}

describe("an empty calendar in January, at the collectors that keep no history across New Year", () => {
  it.effect.each(EMPTY)("%s: unknown from midnight on 1 January to midnight on 1 February, read from a store filled before", ([, address]) =>
    Effect.gen(function*() {
      const ask = yield* client(Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory)))
      yield* at("2026-12-31T22:59:00Z") // 23:59 on 31 December in Amsterdam
      assert.deepStrictEqual(reasonsOf(yield* ask(address)), [], "December: as before")
      yield* at("2026-12-31T23:01:00Z") // 00:01 on 1 January
      const first = yield* ask(address)
      assert.deepStrictEqual(reasonsOf(first), ["empty_in_january"])
      saysJanuary(first)
      yield* at("2027-01-31T22:59:00Z") // 23:59 on 31 January
      const last = yield* ask(address)
      assert.deepStrictEqual(reasonsOf(last), ["empty_in_january"])
      saysJanuary(last)
      yield* at("2027-01-31T23:01:00Z") // 00:01 on 1 February: the store filled two minutes before is read as before
      assert.deepStrictEqual(reasonsOf(yield* ask(address)), [], "February: as before")
    }).pipe(Effect.scoped), 30_000)

  it.effect.each(WITH_DAYS)("%s: a home with days is answered the same in January", ([, address]) =>
    Effect.gen(function*() {
      yield* at("2027-01-10T10:00:00Z")
      const seen = yield* (yield* client(KeyValueStore.layerMemory))(address)
      assert.isAbove(seen.upcoming.pickups, 0)
      assert.deepStrictEqual(seen.upcoming.reasons, [])
      assert.isNotNull(seen.upcoming.knownUntil)
    }).pipe(Effect.scoped), 30_000)

  it.effect("Goes' empty calendar keeps its own answer in January, with the issues page", () =>
    Effect.gen(function*() {
      yield* at("2027-01-10T10:00:00Z")
      const seen = yield* (yield* client(KeyValueStore.layerMemory))({ postcode: "0042ZZ", house_number: 4, house_letter: "A", addition: "2" })
      assert.deepStrictEqual(reasonsOf(seen), ["no_days_published"])
      assert.include(seen.upcoming.said[0], ISSUES_URL)
      assert.include(seen.upcoming.said[0], "without their address")
    }).pipe(Effect.scoped), 30_000)
})
