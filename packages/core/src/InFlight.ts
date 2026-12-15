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
 * another's I/O context (checked in workerd: `bun run test:workerd`):
 * - The load runs through `detach`, which must keep it alive past the
 *   leader's own request: the Worker passes its `waitUntil`. A leader whose
 *   request is aborted then still settles the load for the others.
 * - The leader awaits the load directly: it settles in the leader's own
 *   context. A waiter never does: it would be woken inside the leader's
 *   context, where its later fetches hang. It looks on its own timer
 *   (`pollEvery`) instead, so it always resumes in its own request.
 * - A waiter gives up after `deadline` (a load whose context died never
 *   settles): it drops the stale entry and loads on its own.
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
  /** How long a waiter waits before it loads on its own. */
  readonly deadline: Duration.Duration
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
  readonly run: (key: string, load: Effect.Effect<A, E>, usable?: (value: A) => boolean) => Effect.Effect<A, E>
  /** How many loads are in flight (for tests: zero once everything settled). */
  readonly size: Effect.Effect<number>
}

/** In-flight loads of one kind (one value and error type). */
export const make = <A, E>(options: Partial<Options> = {}): Effect.Effect<InFlight<A, E>> =>
  Effect.map(Ref.make<Record.ReadonlyRecord<string, Deferred.Deferred<Exit.Exit<A, E>>>>({}), (entries) => {
    const settings = { ...defaults, ...options }

    /** Drops the entry for `key`, if it is still this one. */
    const release = (key: string, entry: Deferred.Deferred<Exit.Exit<A, E>>) =>
      Ref.update(entries, (all) => Record.get(all, key).pipe(Option.filter((held) => held === entry), Option.isSome) ? Record.remove(all, key) : all)

    /** A shared outcome, as this caller takes it: an interrupted load or an unusable value means loading on its own. */
    const take = (exit: Exit.Exit<A, E>, load: Effect.Effect<A, E>, usable: (value: A) => boolean): Effect.Effect<A, E> =>
      Exit.match(exit, {
        onSuccess: (value) => usable(value) ? Effect.succeed(value) : load,
        onFailure: (cause) => Cause.hasInterruptsOnly(cause) ? load : Effect.failCause(cause)
      })

    /** Hands the load off (`detach`), settling `entry` and dropping it from the map whatever its outcome. */
    const handOff = (key: string, entry: Deferred.Deferred<Exit.Exit<A, E>>, load: Effect.Effect<A, E>) =>
      settings.detach(
        Effect.flatMap(Effect.exit(load), (exit) => Effect.andThen(release(key, entry), Deferred.succeed(entry, exit)))
      )

    const follow = (
      key: string,
      entry: Deferred.Deferred<Exit.Exit<A, E>>,
      load: Effect.Effect<A, E>,
      usable: (value: A) => boolean
    ) => {
      const look: Effect.Effect<Exit.Exit<A, E>> = Effect.flatMap(Deferred.poll(entry), (settled) =>
        Option.match(settled, {
          onSome: (exit) => exit,
          onNone: () => Effect.andThen(Effect.sleep(settings.pollEvery), Effect.suspend(() => look))
        }))
      return Effect.flatMap(Effect.timeoutOption(look, settings.deadline), (settled) =>
        Option.match(settled, {
          onSome: (exit) => take(exit, load, usable),
          onNone: () => Effect.andThen(release(key, entry), load)
        }))
    }

    // Registering the entry and handing its load off happen together, uninterruptibly: an entry with no load behind
    // it would leave every waiter to its deadline. The leader awaits the load directly: it settles in its own context.
    const run = (key: string, load: Effect.Effect<A, E>, usable: (value: A) => boolean = () => true) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function*() {
          const mine = yield* Deferred.make<Exit.Exit<A, E>>()
          const held = yield* Ref.modify(entries, (all) =>
            Option.match(Record.get(all, key), {
              onSome: (theirs) => [Option.some(theirs), all] as const,
              onNone: () => [Option.none(), { ...all, [key]: mine }] as const
            }))
          if (Option.isSome(held)) return yield* restore(follow(key, held.value, load, usable))
          yield* handOff(key, mine, load)
          return yield* restore(Effect.flatMap(Deferred.await(mine), (exit) => take(exit, load, () => true)))
        }))

    const inFlight: InFlight<A, E> = { run, size: Effect.map(Ref.get(entries), (all) => Record.size(all)) }
    return inFlight
  })

/** No sharing: every caller loads on its own (the switch to turn it off). */
export const none = <A, E>(): InFlight<A, E> => ({ run: (_key, load) => load, size: Effect.succeed(0) })
