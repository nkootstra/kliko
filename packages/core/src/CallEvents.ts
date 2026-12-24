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
 * It also counts the call's requests to upstream ({@link Attempts}), one per
 * attempt, retries included, by how each ended: answered (`ok`, whatever the
 * SDK made of the answer), timed out, a network failure, an HTTP 3xx (a
 * redirect, never followed), 4xx or 5xx, an answer the SDK could not read
 * (`unreadable`), or cut off before it ended (`interrupted`: another request
 * of the same call failed first, or a deadline above it passed).
 *
 * A fetch another request shares counts in the call that made it (the
 * leader), once, and never in the waiters'. If the leader's own request ends
 * first (aborted by its client), the shared fetch runs on under the Worker's
 * `waitUntil`, and its requests after that moment are in no log line: the
 * leader's line was written when it ended, and the waiters count none.
 *
 * A `fail` event also holds its reason ({@link FailureReason}), the enum
 * value alone, so a call's line can count its failures by kind ({@link failures}).
 *
 * Privacy: an event holds a collector id or locator name, a kind, an
 * outcome and a failure's reason, and an attempt only how it ended: never a cache key, postcode,
 * address, address id, URL, status text or error detail.
 *
 * Outside {@link collect} nothing is recorded: {@link record} is a no-op, so
 * the cache behaves the same with or without a listener.
 */
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import type * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { FailureReason } from "./errors.ts"

/** What kind of entry a lookup was for. */
export const Kind = Schema.Literals(["address", "schedule", "municipality"])
export type Kind = typeof Kind.Type

/** How a lookup was answered. */
export const Outcome = Schema.Literals(["hit", "miss", "shared", "stale", "fail", "uncached"])
export type Outcome = typeof Outcome.Type

/**
 * One lookup: `source` is a collector id or a locator name, never an address. `ms` is how long it waited on
 * upstream (its own fetch, retries included, or another request's it shared), for every outcome but `hit`, which
 * asked no one. The fetch includes its cache write only when the host cannot defer it: the Worker hands writes to
 * `waitUntil` (`ResponseCache`'s `defer`), so there they are not in the time, unless `waitUntil` is unavailable and
 * the write runs inline.
 */
export const Event = Schema.Struct({
  source: Schema.String,
  kind: Kind,
  outcome: Outcome,
  ms: Schema.optionalKey(Schema.Number),
  /** Why a `fail` failed: the enum value alone, never the error's detail or issue. */
  reason: Schema.optionalKey(FailureReason)
})
export type Event = typeof Event.Type

/** How one request to upstream ended. */
export const AttemptOutcome = Schema.Literals(["ok", "timeout", "network", "http3xx", "http4xx", "http5xx", "unreadable", "interrupted"])
export type AttemptOutcome = typeof AttemptOutcome.Type

/** A call's requests to upstream, counted by how each ended. */
export type Attempts = { readonly [K in AttemptOutcome]: number }

/** No requests at all. */
export const noAttempts: Attempts = { ok: 0, timeout: 0, network: 0, http3xx: 0, http4xx: 0, http5xx: 0, unreadable: 0, interrupted: 0 }

/** How many requests in all. */
export const total = (attempts: Attempts): number =>
  Arr.reduce(AttemptOutcome.literals, 0, (sum, outcome) => sum + attempts[outcome])

/** A call's failed lookups (`fail`), counted by reason: only the reasons that occurred, each key an enum value. */
export type Failures = { readonly [K in FailureReason]?: number }

/** How many of `events` failed for each reason, keyed by {@link FailureReason}'s own literals only. */
export const failures = (events: ReadonlyArray<Event>): Failures =>
  Arr.reduce(FailureReason.literals, {}, (counts: Failures, reason) => {
    const n = Arr.filter(events, (e) => e.outcome === "fail" && e.reason === reason).length
    return n === 0 ? counts : { ...counts, [reason]: n }
  })

/** What one call has collected so far: its events in order, and its requests to upstream by outcome. */
interface Collected {
  readonly events: ReadonlyArray<Event>
  readonly attempts: Attempts
}

const Current = Context.Reference<Option.Option<Ref.Ref<Collected>>>("@kliko/core/CallEvents/Current", {
  defaultValue: () => Option.none()
})

/** Updates what the current call has collected; nothing when no call is collecting. */
const update = (f: (collected: Collected) => Collected): Effect.Effect<void> =>
  Effect.flatMap(Current, Option.match({ onNone: () => Effect.void, onSome: (collected) => Ref.update(collected, f) }))

/** Counts one request to upstream for the current call; nothing when no call is collecting. */
export const attempt = (outcome: AttemptOutcome): Effect.Effect<void> =>
  update((all) => ({ ...all, attempts: { ...all.attempts, [outcome]: all.attempts[outcome] + 1 } }))

/** Records `event` for the current call; nothing when no call is collecting. */
export const record = (event: Event): Effect.Effect<void> => update((all) => ({ ...all, events: [...all.events, event] }))

/** Runs `effect` outside the current call: work done for later questions (a refresh ahead) is not part of this call's line. */
export const unrecorded = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, Current, Option.none())

/**
 * Runs `effect` as one call, collecting its events and counting its requests
 * to upstream, and hands them with the call's exit to `done` when it ends
 * (success, failure or interruption). `effect`'s own result is unchanged.
 */
export const collect = <A, E, R, R2>(
  effect: Effect.Effect<A, E, R>,
  done: (events: ReadonlyArray<Event>, exit: Exit.Exit<A, E>, attempts: Attempts) => Effect.Effect<void, never, R2>
): Effect.Effect<A, E, R | R2> =>
  Effect.flatMap(Ref.make<Collected>({ events: [], attempts: noAttempts }), (collected) =>
    effect.pipe(
      Effect.provideService(Current, Option.some(collected)),
      Effect.onExit((exit) => Effect.flatMap(Ref.get(collected), (all) => done(all.events, exit, all.attempts)))
    ))
