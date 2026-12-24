/**
 * Shares one in-flight load between callers that ask for the same key at the
 * same time, in one isolate: the first caller (the leader) starts the load,
 * and later callers wait for its outcome instead of starting their own.
 *
 * Nothing is kept once the load settles: its entry goes the moment it
 * succeeds or fails, so the next caller loads again. This is not a cache,
 * and a failure is never remembered.
 *
 * Built for the Workers runtime, where a request cannot do I/O inside
 * another's I/O context. Both rules below are checked in workerd
 * (`bun run test:workerd`), and each case fails when its rule is broken:
 * - The load runs through `detach`, which must keep it alive past the
 *   leader's own request: the Worker passes its `waitUntil`. A leader whose
 *   request is aborted then still settles the load for the others (with a
 *   plain fork instead, the waiter times out).
 * - The leader awaits the load directly: it settles in the leader's own
 *   context. A waiter never does: it would be woken inside the leader's
 *   context, where its later fetches hang (with `Deferred.await` instead of
 *   polling, 0 of 2 waiters are answered and the aborted-leader case times
 *   out, under `waitUntil` too). It looks on its own timer (`pollEvery`)
 *   instead, so it always resumes in its own request.
 * - A waiter gives up after `deadline` (a load whose context died never
 *   settles): it drops the stale entry and fails with the caller's
 *   `expired` error, a transient outage, never loading again; so a waiter's
 *   worst case is the deadline, and its own stale entry can still answer.
 * - Entries cannot pile up: each is dated when its load starts, and every
 *   caller drops those older than `deadline` before it looks (a load whose
 *   context died, under a key nobody asks again, would otherwise stay for the
 *   isolate's life). A dropped load that settles later changes nothing.
 *   A leader has no deadline of its own: a load still running past
 *   `deadline` is dropped all the same, so the next caller fetches again (a
 *   duplicate, never a wrong answer). Upstream timeouts do not keep every
 *   load under it: one `Upstream.send` can run for almost three timeouts (a
 *   retry may start up to one timeout after the first failure, and runs its
 *   own), so a host that hangs twice at Irado's 15 s takes about 30.25 s, and
 *   a session SDK chains several sends. Past the deadline its waiters fail
 *   with `expired` (transient, so a stale entry still answers), the next
 *   caller loads again, and the dropped load's answer reaches its own caller
 *   but is not written (`isCurrent`).
 * - A failure reaches every caller; an interrupted load (no answer at all)
 *   makes each caller load on its own.
 *
 * Sharing is per load. A waiter resumes up to one `pollEvery` after the
 * leader, so at a later step (the address after the postcode, the window
 * after the address) it joins the leader's load only if that is still in
 * flight: a step that settled sooner is read from the store, or, if its
 * deferred write has not landed yet, loaded again. Upstream calls take far
 * longer than a poll, so in practice every step is shared.
 *
 * Keys are used only to find the entry: never logged, never in a span.
 */
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"

export interface Options {
  /** Runs the shared load so that it outlives the caller that started it. */
  readonly detach: (load: Effect.Effect<void>) => Effect.Effect<void>
  /** How often a waiter looks whether the load has settled. */
  readonly pollEvery: Duration.Duration
  /** How long a waiter waits before it gives up with `expired`. */
  readonly deadline: Duration.Duration
}

/** What one caller brings besides its load. */
export interface RunOptions<A, E> {
  /** The error a waiter fails with at its deadline: a transient outage. */
  readonly expired: () => E
  /** Whether a shared success serves this caller; otherwise it loads on its own. Every success by default. */
  readonly usable?: (value: A) => boolean
}

/** A caller's answer, and whether it came from another caller's load. */
export interface Taken<A> {
  readonly value: A
  readonly shared: boolean
}

export const defaults: Options = {
  detach: (load) => Effect.asVoid(Effect.forkDetach(load)),
  pollEvery: Duration.millis(10),
  deadline: Duration.seconds(30)
}

export interface InFlight<A, E> {
  /**
   * `load`'s outcome, shared with every concurrent caller of the same `key`.
   * A waiter takes a shared success only when `usable` accepts it, and loads
   * on its own otherwise.
   */
  readonly run: (key: string, load: Effect.Effect<A, E>, options: RunOptions<A, E>) => Effect.Effect<A, E>
  /** As `run`, saying whether the answer was another caller's (`shared`). */
  readonly take: (key: string, load: Effect.Effect<A, E>, options: RunOptions<A, E>) => Effect.Effect<Taken<A>, E>
  /** How many loads are in flight (for tests: zero once everything settled). */
  readonly size: Effect.Effect<number>
}

/** One load in flight: its outcome, once settled, and when it started (epoch milliseconds). */
interface Entry<A, E> {
  readonly settled: Deferred.Deferred<Exit.Exit<A, E>>
  readonly since: number
}

const Current = Context.Reference<Effect.Effect<boolean>>("@kliko/core/InFlight/Current", {
  defaultValue: () => Effect.succeed(true)
})

/** A retired load can answer its callers but must not publish over a replacement. */
export const isCurrent = Effect.flatten(Current)

/** In-flight loads of one kind (one value and error type). */
export const make = <A, E>(options: Partial<Options> = {}): Effect.Effect<InFlight<A, E>> =>
  Effect.map(Ref.make<Record.ReadonlyRecord<string, Entry<A, E>>>({}), (entries) => {
    const settings = { ...defaults, ...options }
    const deadline = Duration.toMillis(settings.deadline)

    const owns = (all: Record.ReadonlyRecord<string, Entry<A, E>>, key: string, entry: Deferred.Deferred<Exit.Exit<A, E>>) =>
      Option.exists(Record.get(all, key), (held) => held.settled === entry)

    /** Drops the entry for `key`, if it is still this one. */
    const release = (key: string, entry: Deferred.Deferred<Exit.Exit<A, E>>) =>
      Ref.update(entries, (all) => owns(all, key, entry) ? Record.remove(all, key) : all)

    const own = (load: Effect.Effect<A, E>) => Effect.map(load, (value): Taken<A> => ({ value, shared: false }))

    /** A shared outcome, as this caller takes it: an interrupted load or an unusable value means loading on its own. */
    const outcome = (
      exit: Exit.Exit<A, E>,
      load: Effect.Effect<A, E>,
      usable: (value: A) => boolean,
      shared: boolean
    ): Effect.Effect<Taken<A>, E> =>
      Exit.match(exit, {
        onSuccess: (value) => usable(value) ? Effect.succeed({ value, shared }) : own(load),
        onFailure: (cause) => Cause.hasInterruptsOnly(cause) ? own(load) : Effect.failCause(cause)
      })

    /** Hands the load off (`detach`), settling `entry` and dropping it from the map whatever its outcome. */
    const handOff = (key: string, entry: Deferred.Deferred<Exit.Exit<A, E>>, load: Effect.Effect<A, E>) =>
      settings.detach(
        Effect.uninterruptibleMask((restore) =>
          Effect.flatMap(Effect.exit(restore(load)), (exit) => Effect.andThen(release(key, entry), Deferred.succeed(entry, exit))))
      )

    const follow = (
      key: string,
      entry: Deferred.Deferred<Exit.Exit<A, E>>,
      load: Effect.Effect<A, E>,
      options: RunOptions<A, E>
    ) => {
      const look: Effect.Effect<Exit.Exit<A, E>> = Effect.flatMap(Deferred.poll(entry), (settled) =>
        Option.match(settled, {
          onSome: (exit) => exit,
          onNone: () => Effect.andThen(Effect.sleep(settings.pollEvery), Effect.suspend(() => look))
        }))
      return Effect.flatMap(Effect.timeoutOption(look, settings.deadline), (settled) =>
        Option.match(settled, {
          onSome: (exit) => outcome(exit, load, options.usable ?? (() => true), true),
          onNone: () => Effect.andThen(release(key, entry), Effect.fail(options.expired()))
        }))
    }

    // Registering the entry and handing its load off happen together, uninterruptibly: an entry with no load behind
    // it would leave every waiter to its deadline. The leader awaits the load directly: it settles in its own context.
    const take = (key: string, load: Effect.Effect<A, E>, options: RunOptions<A, E>): Effect.Effect<Taken<A>, E> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function*() {
          const mine = yield* Deferred.make<Exit.Exit<A, E>>()
          const now = yield* Clock.currentTimeMillis
          const held = yield* Ref.modify(entries, (every) => {
            const all = Record.filter(every, (entry) => now - entry.since < deadline)
            return Option.match(Record.get(all, key), {
              onSome: (theirs) => [Option.some(theirs.settled), all] as const,
              onNone: () => [Option.none(), { ...all, [key]: { settled: mine, since: now } }] as const
            })
          })
          if (Option.isSome(held)) return yield* restore(follow(key, held.value, load, options))
          const current = Effect.map(Ref.get(entries), (all) => owns(all, key, mine))
          yield* handOff(key, mine, Effect.provideService(load, Current, current))
          return yield* restore(Effect.flatMap(Deferred.await(mine), (exit) => outcome(exit, load, () => true, false)))
        }))

    const inFlight: InFlight<A, E> = {
      run: (key, load, options) => Effect.map(take(key, load, options), (taken) => taken.value),
      take,
      size: Effect.map(Ref.get(entries), (all) => Record.size(all))
    }
    return inFlight
  })

/** No sharing: every caller loads on its own (the switch to turn it off). */
export const none = <A, E>(): InFlight<A, E> => ({
  run: (_key, load) => load,
  take: (_key, load) => Effect.map(load, (value): Taken<A> => ({ value, shared: false })),
  size: Effect.succeed(0)
})
