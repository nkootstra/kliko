/**
 * A small, strict iCalendar (RFC 5545) reader for waste calendars: the days a
 * calendar file lists, and what each is called. Not a calendar framework: it
 * reads only what municipal waste calendars use, and fails on anything that
 * could change which days a file means rather than guess.
 *
 * Read:
 * - one `VCALENDAR` holding `VEVENT`s; other components (`VTIMEZONE`,
 *   `VALARM`, a `VALARM` inside an event) are skipped whole, but must be
 *   balanced;
 * - folded lines (a line starting with a space or tab continues the one
 *   before), CRLF or LF line ends, a UTF-8 byte order mark;
 * - `DTSTART` as a date (`VALUE=DATE`, `20270111`), a floating or
 *   `TZID=Europe/Amsterdam` date-time (its calendar day), or a UTC date-time
 *   (`...Z`, its day in Amsterdam); `DTEND` is ignored: a collection is the
 *   day it starts;
 * - `SUMMARY` with its escapes (`\\`, `\;`, `\,`, `\n`), `UID`, and
 *   `STATUS:CANCELLED`, which marks the event cancelled (returned, flagged).
 *
 * Refused (the whole file fails): a recurrence (`RRULE`, `RDATE`, `EXDATE`,
 * `EXRULE`), since expanding it is exactly where days would go missing or be
 * invented; a date-time in any other time zone; an event without exactly one
 * `DTSTART`; an unbalanced or unknown structure; anything after the calendar
 * ends. Duplicates are returned as listed: the caller decides what one day
 * listed twice means.
 *
 * Errors name the line number and what was wrong, never a value: a calendar
 * file belongs to an address.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

/** One event as the file lists it. */
export interface Event {
  /** The calendar day it starts (Europe/Amsterdam for a UTC time). */
  readonly date: PlainDate.PlainDate
  /** `SUMMARY`, unescaped, or null when the event has none. */
  readonly summary: string | null
  readonly uid: string | null
  /** `STATUS:CANCELLED`. */
  readonly cancelled: boolean
}

/** Why a file could not be read: the (unfolded) line it broke on, and what was wrong, never a value. */
export class IcsParseError extends Schema.TaggedError<IcsParseError>()("IcsParseError", {
  line: Schema.NullOr(Schema.Number),
  reason: Schema.String
}) {
  override get message(): string {
    return this.line === null ? this.reason : `line ${this.line}: ${this.reason}`
  }
}

/** A content line after unfolding: its first physical line number and its text. */
interface Line {
  readonly number: number
  readonly text: string
}

/** A content line's parts: name and parameters uppercased, the value as written. */
export interface ContentLine {
  readonly name: string
  readonly params: Readonly<Record<string, string>>
  readonly value: string
}

/** A parameter value: quoted (anything but `"`) or plain (no `"`, `;`, `:` or `,`), several joined by commas. */
const PARAM_VALUE = `(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*`
const CONTENT_LINE = new RegExp(`^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=${PARAM_VALUE})*):(.*)$`, "s")
const PARAM = new RegExp(`;([A-Za-z0-9-]+)=(${PARAM_VALUE})`, "g")

/** A content line split into name, parameters and value; none when it is not one. */
export const contentLine = (text: string): Option.Option<ContentLine> => {
  const match = CONTENT_LINE.exec(text)
  if (match === null) return Option.none()
  // The pattern always captures all three groups; the checks only narrow their types.
  const [, name, rawParams, value] = match
  if (name === undefined || rawParams === undefined || value === undefined) return Option.none()
  const params = Record.fromEntries(
    Arr.flatMap(Array.from(rawParams.matchAll(PARAM)), ([, key, raw]) =>
      key === undefined || raw === undefined ? [] : [[key.toUpperCase(), raw.replace(/"/g, "")] as const])
  )
  return Option.some({ name: name.toUpperCase(), params, value })
}

/** RFC 5545 §3.3.11: `\\`, `\;`, `\,`, and `\n` or `\N` for a line break. */
export const unescapeText = (value: string): string =>
  value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c))

/** Physical lines joined where a line starts with a space or tab (RFC 5545 §3.1), blank lines dropped. */
const unfold = (text: string): Effect.Effect<ReadonlyArray<Line>, IcsParseError> => {
  const physical = text.replace(/^﻿/, "").split(/\r\n|\n|\r/)
  const [first = ""] = physical
  if (first.startsWith(" ") || first.startsWith("\t")) {
    return Effect.fail(new IcsParseError({ line: 1, reason: "the file starts with a continuation line" }))
  }
  const lines = Arr.reduce(physical, Arr.empty<Line>(), (acc, raw, index) =>
    raw.startsWith(" ") || raw.startsWith("\t")
      ? Option.match(Arr.last(acc), {
        onNone: () => acc,
        onSome: (last) => Arr.append(Arr.dropRight(acc, 1), { number: last.number, text: last.text + raw.slice(1) })
      })
      : Arr.append(acc, { number: index + 1, text: raw }))
  return Effect.succeed(Arr.filter(lines, (line) => line.text.trim() !== ""))
}

const RECURRENCE: ReadonlyArray<string> = ["RRULE", "RDATE", "EXDATE", "EXRULE"]
const AMSTERDAM_ZONES: ReadonlyArray<string> = ["Europe/Amsterdam"]

/** A `DTSTART` as the calendar day it names, or why it can't be read. */
export const startDate = (line: ContentLine): Read<PlainDate.PlainDate> => {
  const value = line.value.trim()
  const kind = (line.params["VALUE"] ?? "").toUpperCase()
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  const dateTime = /^(\d{4})(\d{2})(\d{2})T([01]\d|2[0-3])([0-5]\d)([0-5]\d|60)(Z?)$/.exec(value)
  const day = (m: RegExpExecArray) =>
    PlainDate.fromParts({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) })
  if (date !== null && (kind === "" || kind === "DATE")) {
    return Option.match(day(date), { onNone: () => left("DTSTART is not a real date"), onSome: right })
  }
  if (dateTime === null || kind === "DATE" || (kind !== "" && kind !== "DATE-TIME")) {
    return left("DTSTART is neither a date nor a date-time")
  }
  const utc = dateTime[7] === "Z"
  const zone = line.params["TZID"]
  if (utc && zone !== undefined) return left("DTSTART names a time zone and UTC at once")
  if (zone !== undefined && !Arr.contains(AMSTERDAM_ZONES, zone)) return left("DTSTART is in a time zone this reader does not convert")
  if (Option.isNone(day(dateTime))) return left("DTSTART is not a real date")
  if (!utc) return Option.match(day(dateTime), { onNone: () => left("DTSTART is not a real date"), onSome: right })
  return Option.match(
    DateTime.make({
      year: Number(dateTime[1]),
      month: Number(dateTime[2]),
      day: Number(dateTime[3]),
      hour: Number(dateTime[4]),
      minute: Number(dateTime[5]),
      // A leap second (60) is read as the last second of its minute.
      second: Math.min(Number(dateTime[6]), 59)
    }),
    { onNone: () => left("DTSTART is not a real date-time"), onSome: (instant) => right(PlainDate.fromDateTime(instant, PlainDate.amsterdam())) }
  )
}

/** A value, or the reason it could not be read. */
type Read<A> = Result.Result<A, string>
const right = <A>(value: A): Read<A> => Result.succeed(value)
const left = <A>(reason: string): Read<A> => Result.fail(reason)

/** What is known about the event being read. */
interface Draft {
  readonly line: number
  readonly starts: ReadonlyArray<PlainDate.PlainDate>
  readonly summaries: ReadonlyArray<string>
  readonly uid: string | null
  readonly cancelled: boolean
}

interface State {
  /** Open components, outermost first. */
  readonly stack: ReadonlyArray<string>
  readonly draft: Draft | null
  readonly events: ReadonlyArray<Event>
  /** The calendar has ended: nothing may follow. */
  readonly ended: boolean
  readonly problem: IcsParseError | null
}

const initial: State = { stack: [], draft: null, events: [], ended: false, problem: null }

const fail = (state: State, line: number, reason: string): State => ({ ...state, problem: new IcsParseError({ line, reason }) })

/** The finished event, or why it can't be one. */
const finish = (draft: Draft): Read<Event> => {
  const [start, ...more] = draft.starts
  if (start === undefined) return left("an event has no DTSTART")
  if (Arr.isReadonlyArrayNonEmpty(more)) return left("an event has more than one DTSTART")
  if (draft.summaries.length > 1) return left("an event has more than one SUMMARY")
  return right({ date: start, summary: draft.summaries[0] ?? null, uid: draft.uid, cancelled: draft.cancelled })
}

/** A property directly inside the event being read. */
const eventProperty = (state: State, draft: Draft, line: Line, content: ContentLine): State => {
  if (Arr.contains(RECURRENCE, content.name)) return fail(state, line.number, `a recurring event (${content.name}) is not supported`)
  if (content.name === "DTSTART") {
    const start = startDate(content)
    return Result.match(start, {
      onSuccess: (date) => ({ ...state, draft: { ...draft, starts: Arr.append(draft.starts, date) } }),
      onFailure: (reason) => fail(state, line.number, reason)
    })
  }
  if (content.name === "SUMMARY") {
    return { ...state, draft: { ...draft, summaries: Arr.append(draft.summaries, unescapeText(content.value)) } }
  }
  if (content.name === "UID") return { ...state, draft: { ...draft, uid: content.value } }
  if (content.name === "STATUS") return { ...state, draft: { ...draft, cancelled: content.value.trim().toUpperCase() === "CANCELLED" } }
  return state
}

const begin = (state: State, line: Line, component: string): State => {
  if (state.ended) return fail(state, line.number, "something follows the end of the calendar")
  if (state.stack.length === 0 && component !== "VCALENDAR") return fail(state, line.number, "the file is not a VCALENDAR")
  if (state.stack.length > 0 && component === "VCALENDAR") return fail(state, line.number, "a VCALENDAR inside another")
  const atTop = state.stack.length === 1
  if (component === "VEVENT" && !atTop) return fail(state, line.number, "a VEVENT outside the calendar's top level")
  return {
    ...state,
    stack: Arr.append(state.stack, component),
    draft: component === "VEVENT" ? { line: line.number, starts: [], summaries: [], uid: null, cancelled: false } : state.draft
  }
}

const end = (state: State, line: Line, component: string): State => {
  if (Arr.last(state.stack).pipe(Option.getOrUndefined) !== component) return fail(state, line.number, `END:${component} does not close what is open`)
  const stack = Arr.dropRight(state.stack, 1)
  const draft = state.draft
  if (component === "VEVENT" && draft !== null) {
    return Result.match(finish(draft), {
      onSuccess: (finished) => ({ ...state, stack, draft: null, events: Arr.append(state.events, finished) }),
      onFailure: (reason) => fail(state, draft.line, reason)
    })
  }
  return { ...state, stack, ended: stack.length === 0 }
}

const step = (state: State, line: Line): State => {
  if (state.problem !== null) return state
  if (state.ended) return fail(state, line.number, "something follows the end of the calendar")
  return Option.match(contentLine(line.text), {
    onNone: () => fail(state, line.number, "not an iCalendar content line"),
    onSome: (content) => {
      const component = content.value.trim().toUpperCase()
      if (content.name === "BEGIN") return begin(state, line, component)
      if (content.name === "END") return end(state, line, component)
      if (state.stack.length === 0) return fail(state, line.number, "a property outside the calendar")
      // Only the event's own properties count; those of a VALARM inside it do not.
      const inEvent = state.stack.length === 2 && state.stack[1] === "VEVENT"
      return inEvent && state.draft !== null ? eventProperty(state, state.draft, line, content) : state
    }
  })
}

/**
 * Every event in a calendar file, in the file's order, cancelled ones
 * flagged. A calendar without events lists none. Fails on anything this
 * reader does not understand (see the module comment).
 */
export const parse = Effect.fn("Ics.parse")(function*(text: string): Effect.fn.Return<ReadonlyArray<Event>, IcsParseError> {
  const lines = yield* unfold(text)
  if (!Arr.isReadonlyArrayNonEmpty(lines)) return yield* new IcsParseError({ line: null, reason: "the file is empty" })
  const state = Arr.reduce(lines, initial, step)
  if (state.problem !== null) return yield* state.problem
  if (!state.ended) return yield* new IcsParseError({ line: null, reason: "the calendar does not end" })
  return state.events
})
