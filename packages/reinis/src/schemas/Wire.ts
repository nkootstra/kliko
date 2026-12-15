/**
 * What Reinis's site answers, as the SDK reads it. Only the fields Kliko needs
 * are declared; the rest (Reinis's own address id, the session tokens, the
 * address's coordinates and district, the page the form re-renders) is
 * ignored and never kept.
 *
 * Observed December 2026 on `reinis.nl` (see the README, "What the live site
 * does"):
 *
 * - The address form's server action answers in React's flight format: one
 *   row per line, `<id>:<JSON>`. Row `0` points at the action's result
 *   (`{"a":"$@1",…}`), and that row is `{"ok":true,"data":{"addressId":…}}`
 *   or `{"ok":false,"error":"ADDRESS_NOT_FOUND"}` (or another code).
 * - On success it sets the cookie `scoop_address`: the address Reinis chose,
 *   as JSON (postcode, number, addition, street, town, municipality).
 * - `GET /api/proxy/pickups/calendar?addressId=&from=&to=` (in the session,
 *   at most 366 days) answers `{"ok":true,"data":{"days":[{date,pickups:[{date,
 *   streamId,…}]}]}}`, with `"noKerbsideRounds":true` for an address Reinis
 *   says has no rounds at the door and `"publishedThrough"` when the range
 *   runs past the last published day.
 *
 * Every reader fails closed: a shape it does not know is an error, never
 * fewer days. Failures say where, never what.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** Why an answer could not be read: where, never what (no address, date or stream). */
export class WireProblem extends Schema.TaggedError<WireProblem>()("WireProblem", {
  issue: Schema.String
}) {}

/** The action's answer for an address Reinis found. Its id stays in the session; Kliko never keeps it. */
export const Chosen = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({ addressId: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/, { expected: "a UUID" })) })
})
export interface Chosen extends Schema.Schema.Type<typeof Chosen> {}

/** The action's refusal: one of Reinis's codes (`ADDRESS_NOT_FOUND`, `RATE_LIMITED`, …). */
export const Refused = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.String.check(Schema.isPattern(/^[A-Z_]{1,40}$/, { expected: "an error code" }))
})
export interface Refused extends Schema.Schema.Type<typeof Refused> {}

export const ActionResult = Schema.Union([Chosen, Refused])
export type ActionResult = typeof ActionResult.Type

/** Codes that mean Reinis does not collect at this address: not found, never an outage. */
export const NOT_FOUND_CODES: ReadonlyArray<string> = ["ADDRESS_NOT_FOUND", "ADDRESS_OUT_OF_REGION", "ADDRESS_FORBIDDEN"]

/** The pointer in row 0 to the result's row: `$@1`. */
const Pointer = Schema.Struct({ a: Schema.String.check(Schema.isPattern(/^\$@[0-9a-f]{1,8}$/, { expected: "a row pointer" })) })

const ROW = /^([0-9a-f]{1,8}):(.*)$/

/** The flight rows by id: `<id>:<rest>`. A line in another form (a text chunk, a hint) is skipped. */
const rowsOf = (text: string): ReadonlyArray<readonly [string, string]> =>
  Arr.flatMap(text.split("\n"), (line) => {
    const [, id, rest] = ROW.exec(line) ?? []
    return id === undefined || rest === undefined ? [] : [[id, rest] as const]
  })

const rowJson = <A>(schema: Schema.Decoder<A>, rows: ReadonlyArray<readonly [string, string]>, id: string, what: string) =>
  Arr.findFirst(rows, ([row]) => row === id).pipe(
    Option.match({
      onNone: () => Effect.fail(new WireProblem({ issue: `no ${what} row` })),
      onSome: ([, json]) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(json).pipe(
          Effect.mapError(() => new WireProblem({ issue: `the ${what} row is not in the expected form` }))
        )
    })
  )

/** The action's result, found through row 0's pointer. */
export const actionResultOf = (text: string): Effect.Effect<ActionResult, WireProblem> =>
  Effect.gen(function*() {
    const rows = rowsOf(text)
    const pointer = yield* rowJson(Pointer, rows, "0", "pointer")
    return yield* rowJson(ActionResult, rows, pointer.a.slice(2), "result")
  })

/** The address Reinis chose, from the `scoop_address` cookie. */
export const Echo = Schema.Struct({
  postcode: Schema.String,
  huisnummer: Schema.String,
  /** Letter and addition together, as Reinis writes them; absent, null or empty for none. */
  toevoeging: Schema.optionalKey(Schema.NullOr(Schema.String)),
  straat: Schema.String,
  plaats: Schema.String,
  gemeente: Schema.String
})
export interface Echo extends Schema.Schema.Type<typeof Echo> {}

export const echoOf = (cookie: string): Effect.Effect<Echo, WireProblem> =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Echo))(cookie).pipe(
    Effect.mapError(() => new WireProblem({ issue: "the chosen address is not in the expected form" }))
  )

/** A day as Reinis writes it, `YYYY-MM-DD`, that exists. */
const Day = PlainDate.PlainDate

/** One pickup in Reinis's calendar: its day and its stream id (`gft`). Its other fields (the address's ids, postcode, town, district, route) are never read. */
const Pickup = Schema.Struct({ date: Day, streamId: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,40}$/, { expected: "a stream id" })) })

/**
 * `GET /api/proxy/pickups/calendar?addressId=&from=&to=` (at most 366 days):
 * the session's address's days in the range, each with its pickups.
 * `noKerbsideRounds` marks an address Reinis says has no rounds at the door;
 * `publishedThrough`, the last day Reinis has published, when the range runs
 * past it (Reinis's own page shows the days after it as "nog niet
 * gepubliceerd").
 */
export const CalendarAnswer = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    days: Schema.Array(Schema.Struct({ date: Day, pickups: Schema.Array(Pickup) })),
    noKerbsideRounds: Schema.optionalKey(Schema.Boolean),
    publishedThrough: Schema.optionalKey(Day)
  })
})
export interface CalendarAnswer extends Schema.Schema.Type<typeof CalendarAnswer> {}

/** One pickup: its day and Reinis's stream id (`gft`, `rest`, …). */
export interface Event {
  readonly date: PlainDate.PlainDate
  readonly stream: string
}

/** One answer of the calendar route, read: its pickups, and what Reinis says about the address. */
export interface Chunk {
  readonly events: ReadonlyArray<Event>
  readonly noKerbsideRounds: boolean
  readonly publishedThrough: Option.Option<PlainDate.PlainDate>
}

/**
 * The answer's pickups, in its order. Every pickup must sit under its own day,
 * and every day must lie in the range asked for: anything else is a problem,
 * never fewer days.
 */
export const chunkOf = (
  answer: CalendarAnswer,
  range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
): Effect.Effect<Chunk, WireProblem> => {
  const days = answer.data.days
  if (Arr.some(days, (day) => Arr.some(day.pickups, (pickup) => pickup.date !== day.date))) {
    return Effect.fail(new WireProblem({ issue: "a pickup filed under another day" }))
  }
  if (Arr.some(days, (day) => day.date < range.from || day.date > range.to)) {
    return Effect.fail(new WireProblem({ issue: "a day outside the range asked for" }))
  }
  return Effect.succeed({
    events: Arr.flatMap(days, (day) => Arr.map(day.pickups, (pickup): Event => ({ date: pickup.date, stream: pickup.streamId }))),
    noKerbsideRounds: answer.data.noKerbsideRounds === true,
    publishedThrough: Option.fromNullishOr(answer.data.publishedThrough)
  })
}
