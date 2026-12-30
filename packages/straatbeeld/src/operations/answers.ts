/**
 * Straatbeeld's answer for one address, and each request's answer kept for a
 * moment. Internal to the SDK.
 *
 * **Units.** Straatbeeld does not keep one calendar per postcode, as it
 * seemed to in December 2026. On 24 December 2026, in Drimmelen, a unit with
 * a letter got other days than its bare number, on both of two requests. In
 * its postcode, the bare number and the numbers next to it got one calendar.
 * The real letter, a made-up letter and a made-up number got another, which
 * looks like a default for whatever Straatbeeld does not recognise (inferred;
 * see `VERIFICATION.md`). So Kliko cannot tell which of the two calendars is
 * the unit's. A unit with a letter or addition is asked twice: as its bare
 * number, and with its letter or addition in `house_letter`.
 *
 * - Both give the same days (or both have no calendar): that is the answer.
 * - They differ, or one has a calendar and the other none: `UnitUnclear`.
 *   Kliko shows neither, never "not found" and never "no pickups".
 *
 * A bare number is asked once, as before.
 *
 * **What goes in `house_letter`.** Drimmelen's own calendar page takes the
 * house number and at most one letter, and posts the letter in upper case. It
 * cannot express an addition. So:
 *
 * - a letter, with or without an addition: the letter alone, in upper case.
 *   That is what the page posts for the resident. The one unit tried with its
 *   letter and "-1" got the same days as a made-up letter, so adding the
 *   addition would ask for the default, not the unit. This is a decision
 *   without live evidence for the letter alone: the 24 December sample sent
 *   letter and addition together. The live test counts how the two forms
 *   compare (`letterAdditionSame`, `letterAdditionDiffers`);
 * - an addition alone: the addition, in upper case. It is the only way to ask
 *   Straatbeeld about the unit at all, and the 24 December sample sent it the
 *   same way. If Straatbeeld does not recognise it, the unit gets the default.
 *   Where that differs from the bare number, the unit is `UnitUnclear`: a
 *   refusal, never wrong days.
 *
 * **Kept answers.** The lookup always asks Straatbeeld and keeps each answer
 * for 30 seconds (`Upstream.keepAnswers`), in this Worker's memory, never in a
 * store, and never logged. The calendar that follows reads the kept answers
 * instead of asking again. A question costs one request for a bare number and
 * two for a unit. The key holds what goes in `house_letter`, so a unit's
 * answer is never read as its bare number's. A failure is never kept.
 */
import { Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { UnitUnclear, type UpstreamError } from "../errors.ts"
import type { Entry } from "../schemas/Wire.ts"
import { Answer, type Key, type Requester } from "./request.ts"

/** Answers kept at once. One question needs one, or two for a unit. */
export const CAPACITY = 64

/** The unit an address id names: postcode, number, letter and addition (`""` when it has none). */
export interface Unit {
  readonly postCode: string
  readonly houseNumber: string
  readonly houseLetter: string
  readonly addition: string
}

/** One request as a cache key: equal when the host, postcode, number and `house_letter` are. Holds the address: never logged. */
class AnswerKey extends Data.Class<Key & { readonly host: string }> {}

const keyOf = (host: string, key: Key) => new AnswerKey({ host, postCode: key.postCode, houseNumber: key.houseNumber, houseLetter: key.houseLetter })

export interface Answers {
  /** The answer to a request: the one kept from the last 30 seconds (`Upstream.ANSWER_TTL`), or asked now. */
  readonly get: (key: Key) => Effect.Effect<Answer, UpstreamError>
  /** Keeps an answer read elsewhere (the lookup's), for the calendar that follows. */
  readonly keep: (key: Key, answer: Answer) => Effect.Effect<void>
}

/** Builds the kept answers once per layer (`Upstream.keepAnswers`); each deployment reads them for its own host. */
export const makeAnswers = (requester: (host: string) => Requester): Effect.Effect<(host: string) => Answers> =>
  Effect.map(
    Upstream.keepAnswers((k: AnswerKey) => requester(k.host)("calendar", k), { capacity: CAPACITY }),
    (answers) => (host): Answers => ({
      get: (key) => answers.get(keyOf(host, key)),
      keep: (key, answer) => answers.keep(keyOf(host, key), answer)
    })
  )

/** What goes in `house_letter` for a unit: its letter, else its addition, in upper case; none for a bare number. */
export const suffixOf = (unit: Unit): Option.Option<string> =>
  unit.houseLetter !== "" ? Option.some(unit.houseLetter.toUpperCase()) : unit.addition !== "" ? Option.some(unit.addition.toUpperCase()) : Option.none()

/** The requests for a unit: its bare number, then itself when it has a letter or addition. */
export const keysOf = (unit: Unit): { readonly bare: Key; readonly own: Option.Option<Key> } => {
  const bare: Key = { postCode: unit.postCode, houseNumber: unit.houseNumber, houseLetter: null }
  return { bare, own: Option.map(suffixOf(unit), (houseLetter): Key => ({ ...bare, houseLetter })) }
}

/** The (day, stream) pairs of an answer, each once, in order: two answers list the same days when these are equal. */
const pairs = (entries: ReadonlyArray<Entry>): ReadonlyArray<string> =>
  Arr.sort(Arr.dedupe(Arr.map(entries, (e) => `${e.date}|${e.name}`)), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0))

const sameDays = (a: ReadonlyArray<Entry>, b: ReadonlyArray<Entry>): boolean => {
  const left = pairs(a)
  const right = pairs(b)
  return left.length === right.length && Arr.every(left, (pair, i) => pair === right[i])
}

/**
 * The unit's answer from its bare number's and its own: the same days, or no calendar for either. Anything else
 * (other days, or a calendar for one only) is `UnitUnclear`, never one of the two.
 */
export const decide = (operation: string, bare: Answer, own: Answer): Effect.Effect<Answer, UnitUnclear> =>
  Answer.$match(bare, {
    Unknown: () => Answer.$is("Unknown")(own),
    Known: ({ entries }) => Answer.$is("Known")(own) && sameDays(entries, own.entries)
  })
    ? Effect.succeed(bare)
    : Effect.fail(new UnitUnclear({ operation }))

/** Straatbeeld's answer for a unit, each request made with `ask`: once for a bare number, twice for a unit (see above). */
export const answerFor = (operation: string, unit: Unit, ask: (key: Key) => Effect.Effect<Answer, UpstreamError>) =>
  Effect.gen(function*() {
    const { bare, own } = keysOf(unit)
    const forBare = yield* ask(bare)
    return yield* Option.match(own, {
      onNone: () => Effect.succeed(forBare),
      onSome: (key) => Effect.flatMap(ask(key), (forUnit) => decide(operation, forBare, forUnit))
    })
  })
