/**
 * What DeAfvalApp's data service sends for `service=OPHAALSCHEMA`: plain text,
 * one line per waste stream (and, in Helmond, per stream and year), each a
 * code and its collection days, separated by semicolons and ending in one:
 *
 *   GFT;14-12-2026;28-12-2026;
 *   REST;21-12-2026;
 *
 * Observed (December 2026, Helmond, Land van Cuijk, Boekel): the codes are
 * capitals and underscores; days are `dd-mm-yyyy`; the answer holds the
 * current calendar year, past days included, and the next one once
 * published. An address the service does not know gets an empty body, and so
 * does a real one without kerbside pickups: the SDK checks the address against
 * the national register first (see `findAddresses`). No content type is sent.
 *
 * The parser fails closed: a line that is not a code and its days, or a day
 * that is not a real date, fails the whole answer, so a changed format is an
 * error and never fewer days. Failures name the line number, never its text.
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { PlainDate } from "@kliko/core"

/** One collection: the stream's code and a day. */
export interface Entry {
  readonly code: string
  readonly date: PlainDate.PlainDate
}

/** The most text the SDK reads for one address; a year of every stream is a few kilobytes. */
export const MAX_BODY_LENGTH = 256 * 1024

const LINE = /^([A-Z][A-Z0-9_]*)((?:;\d{2}-\d{2}-\d{4})*);?$/
const DAY = /(\d{2})-(\d{2})-(\d{4})/g

/**
 * Why an answer could not be read: where, never what. `line` is the 1-based
 * line that broke, for the reasons about one line; `issue` says it in words.
 */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  reason: Schema.Literals(["not_a_line", "not_a_date", "too_long"]),
  line: Schema.NullOr(Schema.Int)
}) {
  get issue(): string {
    return Match.value(this.reason).pipe(
      Match.when("not_a_line", () => `line ${this.line} is not a code and its days`),
      Match.when("not_a_date", () => `line ${this.line} has a day that is not a date`),
      Match.when("too_long", () => "the answer is too long"),
      Match.exhaustive
    )
  }

  override get message(): string {
    return this.issue
  }
}

const lineEntries = (line: string, index: number): Effect.Effect<ReadonlyArray<Entry>, WireProblem> => {
  const match = LINE.exec(line)
  if (match === null) return Effect.fail(new WireProblem({ reason: "not_a_line", line: index + 1 }))
  const code = match[1] ?? ""
  const days = Array.from((match[2] ?? "").matchAll(DAY), (d) => ({ year: Number(d[3]), month: Number(d[2]), day: Number(d[1]) }))
  return Effect.forEach(days, (parts) =>
    Option.match(PlainDate.fromParts(parts), {
      onNone: () => Effect.fail(new WireProblem({ reason: "not_a_date", line: index + 1 })),
      onSome: (date) => Effect.succeed<Entry>({ code, date })
    }))
}

/** Every collection the answer lists, in its order. An empty answer lists none. */
export const parse = (body: string): Effect.Effect<ReadonlyArray<Entry>, WireProblem> => {
  if (body.length > MAX_BODY_LENGTH) return Effect.fail(new WireProblem({ reason: "too_long", line: null }))
  const lines = Arr.filter(Arr.map(body.split(/\r?\n/), (l) => l.trim()), (l) => l !== "")
  return Effect.map(Effect.forEach(lines, lineEntries), Arr.flatten)
}
