/**
 * The owner's decision of 23 December 2026: in January, a home at MijnAfvalwijzer, DeAfvalApp, Irado or
 * Afvalinfolijn whose calendar lists no day at all is answered "Kliko does not know, check with your collector"
 * (`no_days_published`), never as a home without kerbside pickups. These four keep no history across New Year,
 * so an empty calendar in January can be one not published yet. Asked over HTTP through the real SDK layers, with
 * the clock either side of both boundaries in Amsterdam: midnight on 1 January and on 1 February.
 */
import { assert, describe, it } from "@effect/vitest"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import { TestClock } from "effect/testing"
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
            const unresolved = (content["unresolved_schedules"] ?? []) as ReadonlyArray<{ readonly reason: string }>
            return {
              error: r.isError ?? false,
              pickups: ((content["pickups"] ?? []) as ReadonlyArray<unknown>).length,
              knownUntil: content["calendar_known_until"] ?? null,
              reasons: unresolved.map((u) => u.reason)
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

type Answer = { readonly error: boolean; readonly pickups: number; readonly knownUntil: unknown; readonly reasons: ReadonlyArray<string> }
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
  return seen.upcoming.reasons
}

describe("an empty calendar in January, at the collectors that keep no history across New Year", () => {
  it.effect.each(EMPTY)("%s: unknown from midnight on 1 January to midnight on 1 February, read from a store filled before", ([, address]) =>
    Effect.gen(function*() {
      const ask = yield* client(Layer.succeedContext(yield* Layer.build(KeyValueStore.layerMemory)))
      yield* at("2026-12-31T22:59:00Z") // 23:59 on 31 December in Amsterdam
      assert.deepStrictEqual(reasonsOf(yield* ask(address)), [], "December: as before")
      yield* at("2026-12-31T23:01:00Z") // 00:01 on 1 January
      assert.deepStrictEqual(reasonsOf(yield* ask(address)), ["no_days_published"])
      yield* at("2027-01-31T22:59:00Z") // 23:59 on 31 January
      assert.deepStrictEqual(reasonsOf(yield* ask(address)), ["no_days_published"])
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
})
