/**
 * One log line per tool call, for Workers logs: the tool, who called (owner
 * or guest), how it ended, how long it took, how the cache answered each
 * lookup it made (`CallEvents`: collector or locator, kind, outcome), its
 * failed lookups counted by reason (`failures`: `FailureReason` values only,
 * those that occurred), and its
 * requests to upstream, counted by how each ended (`upstream`: retries
 * included, the fetches other requests shared counted once, where made).
 *
 * Privacy: never the arguments (they hold the postcode and number), the
 * guest's client key, a cache key, an address id, an error's detail or its issue. The
 * tool name is the server's own, never the caller's text. A call to a tool
 * the server lacks never reaches the middleware, so it gets no line; should
 * one ever arrive, `toolName` logs it as "unknown".
 */
import { CallEvents } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"

/** How a call ended: answered (a tool error included, which is an answer to the model), failed, or cut off. */
export type Ending = "answered" | "failed" | "interrupted"

const endingOf = <A, E>(exit: Exit.Exit<A, E>): Ending =>
  Exit.isSuccess(exit) ? "answered" : Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failed"

/** A failed call's error code (JSON-RPC), never its message. */
const codeOf = <A, E>(exit: Exit.Exit<A, E>): number | null =>
  Exit.isSuccess(exit)
    ? null
    : Option.match(Cause.findErrorOption(exit.cause), {
      onNone: () => null,
      onSome: (error) => (Predicate.hasProperty(error, "code") && typeof error.code === "number" ? error.code : null)
    })

/** Whether a call's answer is a tool error ("not found", "not covered", "try again"). */
const isToolError = <A, E>(exit: Exit.Exit<A, E>): boolean =>
  Exit.isSuccess(exit) && Predicate.hasProperty(exit.value, "isError") && exit.value.isError === true

/**
 * Runs `effect`, one tool call, and logs its line when it ends. `tool` must be
 * a name the server knows (see {@link toolName}).
 */
export const logged = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  call: { readonly tool: string; readonly caller: "owner" | "guest" }
): Effect.Effect<A, E, R> =>
  Effect.flatMap(Clock.currentTimeMillis, (start) =>
    CallEvents.collect(effect, (events, exit, attempts) =>
      Effect.flatMap(Clock.currentTimeMillis, (end) =>
        Effect.logInfo("tool call", {
          tool: call.tool,
          caller: call.caller,
          ending: endingOf(exit),
          toolError: isToolError(exit),
          code: codeOf(exit),
          ms: end - start,
          failures: CallEvents.failures(events),
          lookups: Arr.map(events, (e) => `${e.source} ${e.kind} ${e.outcome}${e.ms === undefined ? "" : ` ${e.ms}ms`}`),
          upstream: { requests: CallEvents.total(attempts), ...attempts }
        }))))

/** The tool's name if the server has it, else "unknown": the caller's own text never reaches the log. */
export const toolName = (target: string, known: ReadonlyArray<string>): string =>
  Arr.contains(known, target) ? target : "unknown"
