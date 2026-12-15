/**
 * What one call (an MCP tool call, say) asked of the cache, for a log line
 * that says where its time went: per lookup, which collector or locator,
 * what kind of entry, and whether the store answered (`hit`), the upstream
 * answered (`miss`), another request's in-flight fetch answered
 * (`shared`, see `InFlight.ts`), the upstream failed and a stale entry stood in
 * (`stale`), the upstream was unavailable with nothing to stand in (`fail`,
 * transient or not; a "not found" is an answer, so a `miss`), or the
 * range lay outside the cached window and went to the collector unasked
 * (`uncached`).
 *
 * Privacy: an event holds a collector id or locator name, a kind and an
 * outcome, never a cache key, postcode, address, address id or error detail.
 *
 * Outside {@link collect} nothing is recorded: {@link record} is a no-op, so
 * the cache behaves the same with or without a listener.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"

/** What kind of entry a lookup was for. */
export const Kind = Schema.Literals(["address", "schedule", "municipality"])
export type Kind = typeof Kind.Type

/** How a lookup was answered. */
export const Outcome = Schema.Literals(["hit", "miss", "shared", "stale", "fail", "uncached"])
export type Outcome = typeof Outcome.Type

/** One lookup: `source` is a collector id or a locator name, never an address. */
export const Event = Schema.Struct({ source: Schema.String, kind: Kind, outcome: Outcome })
export type Event = typeof Event.Type

const Current = Context.Reference<Option.Option<Ref.Ref<ReadonlyArray<Event>>>>("@kliko/core/CallEvents/Current", {
  defaultValue: () => Option.none()
})

/** Records `event` for the current call; nothing when no call is collecting. */
export const record = (event: Event): Effect.Effect<void> =>
  Effect.flatMap(Current, Option.match({
    onNone: () => Effect.void,
    onSome: (events) => Ref.update(events, (all) => [...all, event])
  }))

/**
 * Runs `effect` as one call, collecting its events, and hands them with the
 * call's exit to `done` when it ends (success, failure or interruption).
 * `effect`'s own result is unchanged.
 */
export const collect = <A, E, R, R2>(
  effect: Effect.Effect<A, E, R>,
  done: (events: ReadonlyArray<Event>, exit: Exit.Exit<A, E>) => Effect.Effect<void, never, R2>
): Effect.Effect<A, E, R | R2> =>
  Effect.flatMap(Ref.make<ReadonlyArray<Event>>([]), (events) =>
    effect.pipe(
      Effect.provideService(Current, Option.some(events)),
      Effect.onExit((exit) => Effect.flatMap(Ref.get(events), (all) => done(all, exit)))
    ))
