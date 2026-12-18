/**
 * The afvalwijzer's printable calendar ("Uw Afvalkalender",
 * `rpt_afvalkalender.aspx`), read strictly. It is one PDF page per year,
 * drawn by GSD ICT-Services' report:
 *
 * - the title, `Afvalwijzer 2027`, and the address in two lines
 *   (`Teststraat 12A 3`, `0000 ZZ Testdorp`);
 * - twelve month headings (`Januari` … `December`) in four columns and three
 *   rows;
 * - under each heading, one row per collection: the day (`04`), the stream's
 *   name (`GFT afval`) and the weekday in brackets (`(maandag)`);
 * - notes at the foot, in a smaller size, which the SDK does not read.
 *
 * Headings, days and the address are drawn in a CID font (`F0`, two bytes
 * per glyph, read through the font's own `ToUnicode` map, which is the only
 * compressed text in the file); names and weekdays in a plain font (`F1`).
 * The page's drawing is one uncompressed content stream that uses only a
 * handful of operators: text placed with `Td`, shown with `Tj`, and pictures.
 *
 * Every piece of text must be one of the above, every row must have its day,
 * name and weekday, every day must be a real date whose weekday is the one
 * printed, and every month must have its heading exactly once. Anything else
 * (another operator, a range in the font's map, a stray piece of text) is
 * `UpstreamDecodeError`: a changed report is an upstream error, never a
 * calendar read halfway. The error never quotes the file.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Stream from "effect/Stream"
import { UpstreamDecodeError } from "../errors.ts"
import type { Named } from "./Page.ts"

export const MONTHS = [
  "Januari",
  "Februari",
  "Maart",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Augustus",
  "September",
  "Oktober",
  "November",
  "December"
]

/** ISO weekday 1 (Monday) through 7, as the report writes them. */
export const WEEKDAYS = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]

/** One collection the report lists: a day and the stream's name, as printed. */
export interface Day {
  readonly date: PlainDate.PlainDate
  readonly name: string
}

/** One year of the printable calendar. */
export interface Printed {
  readonly year: number
  readonly address: Named
  readonly days: ReadonlyArray<Day>
}

const fail = (issue: string) => Effect.fail(new UpstreamDecodeError({ operation: "pdf", issue }))

/** One stream object: its dictionary and its bytes. */
interface Raw {
  readonly dict: string
  readonly bytes: Uint8Array
}

/** Every stream object in the file. Each must end where its `/Length` says. */
const streams = (text: string, bytes: Uint8Array): Option.Option<ReadonlyArray<Raw>> => {
  const found = Arr.map(Arr.fromIterable(text.matchAll(/\d+ 0 obj\s*<<((?:(?!endobj)[^])*?)>>\s*stream\r?\n/g)), (m) => {
    const [whole, dict = ""] = m
    const start = (m.index ?? 0) + whole.length
    const [, length = ""] = /\/Length (\d+)(?![\d ]*R)/.exec(dict) ?? []
    const size = length === "" ? Number.NaN : Number(length)
    return Number.isInteger(size) && /^\r?\n?endstream/.test(text.slice(start + size, start + size + 12))
      ? Option.some<Raw>({ dict, bytes: bytes.subarray(start, start + size) })
      : Option.none()
  })
  return Arr.every(found, Option.isSome) ? Option.some(Arr.getSomes(found)) : Option.none()
}

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(Arr.reduce(chunks, 0, (size, chunk) => size + chunk.length))
  Arr.reduce(chunks, 0, (offset, chunk) => {
    out.set(chunk, offset)
    return offset + chunk.length
  })
  return out
}

/**
 * The most a compressed stream may inflate to. The glyph map it holds is about
 * 2 KB; anything past this cap (a decompression bomb) fails the read, and the
 * inflating stops there.
 */
export const MAX_FONT_MAP_BYTES = 64 * 1024

/** A Flate stream, inflated, never past {@link MAX_FONT_MAP_BYTES}: the bytes are counted as they come, and the read stops at the cap. */
const inflate = (bytes: Uint8Array): Effect.Effect<Uint8Array, UpstreamDecodeError> =>
  Stream.fromReadableStream({
    evaluate: () => new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream("deflate")),
    onError: () => new UpstreamDecodeError({ operation: "pdf", issue: "a compressed stream does not inflate" })
  }).pipe(
    Stream.runFoldEffect(
      (): { readonly size: number; readonly chunks: ReadonlyArray<Uint8Array> } => ({ size: 0, chunks: [] }),
      (acc, chunk: Uint8Array) =>
        acc.size + chunk.length > MAX_FONT_MAP_BYTES
          ? Effect.fail(new UpstreamDecodeError({ operation: "pdf", issue: "a compressed stream inflates past the cap" }))
          : Effect.succeed({ size: acc.size + chunk.length, chunks: [...acc.chunks, chunk] })
    ),
    Effect.map((acc) => concat(acc.chunks))
  )

const latin1 = new TextDecoder("windows-1252")

/** The `ToUnicode` map of the CID font: glyph (four hex digits) to text. Only single-glyph entries, no ranges. */
const readMap = (cmap: string): Option.Option<Readonly<Record<string, string>>> => {
  if (!cmap.includes("begincmap") || cmap.includes("beginbfrange")) return Option.none()
  if (!/begincodespacerange\s*<0000>\s*<FFFF>\s*endcodespacerange/.test(cmap)) return Option.none()
  const blocks = Arr.fromIterable(cmap.matchAll(/(\d+) beginbfchar([^]*?)endbfchar/g))
  const pairs = Arr.flatMap(blocks, ([, count = "", body = ""]) => {
    const entries = Arr.map(Arr.fromIterable(body.matchAll(/<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]{4})>/g)), ([, glyph = "", code = ""]) => ({ glyph, code }))
    return entries.length === Number(count) ? entries : [{ glyph: "", code: "" }]
  })
  return Arr.isReadonlyArrayNonEmpty(pairs) && Arr.every(pairs, (pair) => pair.glyph !== "")
    ? Option.some(Object.fromEntries(Arr.map(pairs, (pair) => [pair.glyph.toUpperCase(), String.fromCharCode(Number.parseInt(pair.code, 16))])))
    : Option.none()
}

/** A piece of text the page draws. */
interface Item {
  readonly x: number
  readonly y: number
  readonly font: string
  readonly size: number
  readonly text: string
}

type Operand =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "name"; readonly value: string }
  | { readonly kind: "hex"; readonly value: string }
  | { readonly kind: "literal"; readonly value: string }

interface State {
  readonly operands: ReadonlyArray<Operand>
  readonly font: Option.Option<{ readonly name: string; readonly size: number }>
  readonly inText: boolean
  readonly at: Option.Option<{ readonly x: number; readonly y: number }>
  readonly items: ReadonlyArray<Item>
  readonly error: Option.Option<string>
}

const unescapeLiteral = (text: string): string =>
  text.replace(/\\([0-7]{1,3}|[^])/g, (_, c: string) =>
    /^[0-7]+$/.test(c) ? String.fromCharCode(Number.parseInt(c, 8)) : c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c)

const numbers = (operands: ReadonlyArray<Operand>, count: number): Option.Option<ReadonlyArray<number>> =>
  operands.length === count && Arr.every(operands, (o) => o.kind === "number")
    ? Option.some(Arr.map(operands, (o) => (o.kind === "number" ? o.value : Number.NaN)))
    : Option.none()

/** The pictures and colours the page draws take these operators, with this many numbers each. */
const GRAPHICS: Readonly<Record<string, number>> = { q: 0, Q: 0, re: 4, W: 0, n: 0, cm: 6, rg: 3 }

const step = (glyphs: Readonly<Record<string, string>>) => (state: State, token: RegExpExecArray): State => {
  if (Option.isSome(state.error)) return state
  const [, hex, literal, name, number, operator] = token
  const failed = (error: string): State => ({ ...state, error: Option.some(error) })
  const push = (operand: Operand): State => ({ ...state, operands: [...state.operands, operand] })
  if (hex !== undefined) return push({ kind: "hex", value: hex.toUpperCase() })
  if (literal !== undefined) return push({ kind: "literal", value: unescapeLiteral(literal) })
  if (name !== undefined) return push({ kind: "name", value: name })
  if (number !== undefined) return push({ kind: "number", value: Number(number) })
  if (operator === undefined) return failed("the drawing has a token the SDK does not know")
  const done = (next: Partial<State>): State => ({ ...state, ...next, operands: [] })
  const ops = state.operands
  if (operator in GRAPHICS) {
    return Option.isSome(numbers(ops, GRAPHICS[operator] ?? -1)) ? done({}) : failed(`a malformed ${operator}`)
  }
  if (operator === "Do") return ops.length === 1 && ops[0]?.kind === "name" && !state.inText ? done({}) : failed("a malformed Do")
  if (operator === "Tf") {
    const [font, size] = ops
    return ops.length === 2 && font?.kind === "name" && size?.kind === "number"
      ? done({ font: Option.some({ name: font.value, size: size.value }) })
      : failed("a malformed Tf")
  }
  if (operator === "BT") return ops.length === 0 && !state.inText ? done({ inText: true, at: Option.none() }) : failed("a malformed BT")
  if (operator === "ET") return ops.length === 0 && state.inText ? done({ inText: false, at: Option.none() }) : failed("a malformed ET")
  if (operator === "Td") {
    return Option.match(numbers(ops, 2), {
      onNone: () => failed("a malformed Td"),
      onSome: ([x, y]) =>
        state.inText && Option.isNone(state.at) && x !== undefined && y !== undefined
          ? done({ at: Option.some({ x, y }) })
          : failed("a Td outside text, or a second one")
    })
  }
  if (operator === "Tj") {
    const [shown] = ops
    if (!state.inText || ops.length !== 1 || shown === undefined || Option.isNone(state.at) || Option.isNone(state.font)) {
      return failed("a malformed Tj")
    }
    const { name: font, size } = state.font.value
    const { x, y } = state.at.value
    const text = font === "F0" && shown.kind === "hex" && shown.value.length % 4 === 0
      ? Arr.map(shown.value.match(/.{4}/g) ?? [], (glyph): string | undefined => glyphs[glyph])
      : font === "F1" && shown.kind === "literal"
      ? [shown.value]
      : [undefined]
    return Arr.every(text, (t) => t !== undefined)
      ? done({ items: [...state.items, { x, y, font, size, text: text.join("") }] })
      : failed("text in a font or glyph the SDK does not know")
  }
  return failed(`the drawing uses ${operator.length > 3 ? "an operator" : operator}, which the SDK does not know`)
}

/** Every piece of text the content stream draws. */
const drawn = (content: string, glyphs: Readonly<Record<string, string>>): Effect.Effect<ReadonlyArray<Item>, UpstreamDecodeError> => {
  const tokens = Arr.fromIterable(
    content.matchAll(/<([0-9A-Fa-f]*)>|\(((?:\\[^]|[^\\()])*)\)|\/([A-Za-z0-9]+)|(-?\d*\.?\d+)(?![A-Za-z])|([A-Za-z*'"]+)|(\S)/g)
  )
  const start: State = { operands: [], font: Option.none(), inText: false, at: Option.none(), items: [], error: Option.none() }
  const end = Arr.reduce(tokens, start, step(glyphs))
  return Option.match(end.error, {
    onSome: fail,
    onNone: () => end.inText || end.operands.length > 0 ? fail("the drawing ends mid-text") : Effect.succeed(end.items)
  })
}

const ROW = /^\d{2}$/
const WEEKDAY = /^\((\p{Ll}+)\)$/u

/** A heading's column and row, and the days drawn under it. */
interface Heading {
  readonly x: number
  readonly y: number
  readonly month: number
}

/** The calendar a page's text holds. */
const calendarOf = (items: ReadonlyArray<Item>): Effect.Effect<Printed, UpstreamDecodeError> =>
  Effect.gen(function*() {
    const known = Arr.every(items, (i) =>
      (i.size === 30 || i.size === 14 || i.size === 10 || i.size === 8) ? i.font === "F0" : i.size === 9)
    if (!known) return yield* fail("text in a size or font the SDK does not know")
    const titles = Arr.filter(items, (i) => i.size === 30)
    const [only] = titles
    const [, digits = ""] = (titles.length === 1 && only !== undefined ? /^Afvalwijzer (\d{4})$/.exec(only.text) : null) ?? []
    if (digits === "") return yield* fail("the title is not one year")
    const year = Number(digits)
    const lines = Arr.sort(Arr.filter(items, (i) => i.size === 14), Order.mapInput(Order.flip(Order.Number), (i: Item) => i.y))
    const [line, place] = lines
    if (lines.length !== 2 || line === undefined || place === undefined) return yield* fail("the address is not two lines")
    const headingItems = Arr.filter(items, (i) => i.size === 10)
    const headings = Arr.map(headingItems, (i): Heading => ({ x: i.x, y: i.y, month: MONTHS.indexOf(i.text) + 1 }))
    if (headings.length !== 12 || Arr.dedupe(Arr.map(headings, (h) => h.month)).length !== 12 || Arr.some(headings, (h) => h.month === 0)) {
      return yield* fail("the months are not each headed once")
    }
    const columns = Arr.dedupe(Arr.map(headings, (h) => h.x))
    /** The heading a row sits under: in the nearest column to its left, the nearest heading above it. */
    const headingOf = (item: Item): Option.Option<Heading> => {
      const column = Arr.reduce(columns, Option.none<number>(), (best, x) =>
        x <= item.x && Option.getOrElse(Option.map(best, (b) => x > b), () => true) ? Option.some(x) : best)
      return Option.flatMap(column, (x) =>
        Arr.reduce(Arr.filter(headings, (h) => h.x === x && h.y > item.y), Option.none<Heading>(), (best, h) =>
          Option.getOrElse(Option.map(best, (b) => h.y < b.y), () => true) ? Option.some(h) : best))
    }
    const cells = Arr.filter(items, (i) => i.size === 9)
    const placed = Arr.map(cells, (cell) => Option.map(headingOf(cell), (heading) => ({ cell, heading })))
    if (!Arr.every(placed, Option.isSome)) return yield* fail("a row is outside the month grid")
    const rows = Arr.groupBy(Arr.getSomes(placed), (p) => `${p.heading.month}:${p.cell.y}`)
    const days = Arr.map(Object.values(rows), (row) => {
      const day = Arr.filter(row, (p) => p.cell.font === "F0" && ROW.test(p.cell.text))
      const weekday = Arr.filter(row, (p) => p.cell.font === "F1" && WEEKDAY.test(p.cell.text))
      const name = Arr.filter(row, (p) => p.cell.font === "F1" && !WEEKDAY.test(p.cell.text) && p.cell.text.trim() !== "")
      const [d] = day
      const [w] = weekday
      const [n] = name
      if (row.length !== 3 || d === undefined || w === undefined || n === undefined) return Option.none()
      const [, weekdayName = ""] = WEEKDAY.exec(w.cell.text) ?? []
      const printed = WEEKDAYS.indexOf(weekdayName) + 1
      return Option.filter(
        Option.map(PlainDate.fromParts({ year, month: d.heading.month, day: Number(d.cell.text) }), (date): Day => ({ date, name: n.cell.text.trim() })),
        (found) => PlainDate.isoWeekday(found.date) === printed
      )
    })
    if (!Arr.every(days, Option.isSome)) return yield* fail("a row is not a day, a stream and its weekday")
    // The footnotes (size 8) are the page's fixed notes: they must sit below the whole grid, so no calendar text hides among them.
    const lowest = Arr.reduce([...cells, ...headingItems], Number.POSITIVE_INFINITY, (low, i) => Math.min(low, i.y))
    if (Arr.some(items, (i) => i.size === 8 && i.y >= lowest)) return yield* fail("a footnote is inside the month grid")
    return { year, address: { line: line.text.replace(/\s+/g, " ").trim(), place: place.text.replace(/\s+/g, " ").trim() }, days: Arr.getSomes(days) }
  })

/** One year of the printable calendar, from the PDF's bytes. */
export const read = (bytes: Uint8Array): Effect.Effect<Printed, UpstreamDecodeError> =>
  Effect.gen(function*() {
    const text = latin1.decode(bytes)
    if (!text.startsWith("%PDF-")) return yield* fail("the body is not a PDF")
    if (Arr.fromIterable(text.matchAll(/\/Type\s*\/Page(?![s\w])/g)).length !== 1) return yield* fail("the PDF is not one page")
    const all = yield* Option.match(streams(text, bytes), { onNone: () => fail("a stream does not end where its length says"), onSome: Effect.succeed })
    const contents = Arr.filter(all, (s) => !s.dict.includes("/Filter") && !s.dict.includes("/Subtype") && !s.dict.includes("/Length1"))
    const flate = Arr.filter(all, (s) => /\/Filter\s*\/FlateDecode/.test(s.dict) && !s.dict.includes("/Subtype") && !s.dict.includes("/Length1"))
    const [content] = contents
    const [cmap] = flate
    if (contents.length !== 1 || flate.length !== 1 || content === undefined || cmap === undefined) {
      return yield* fail("the PDF is not one drawing and one font map")
    }
    const glyphs = yield* Option.match(readMap(latin1.decode(yield* inflate(cmap.bytes))), {
      onNone: () => fail("the font map is not one the SDK knows"),
      onSome: Effect.succeed
    })
    return yield* calendarOf(yield* drawn(latin1.decode(content.bytes), glyphs))
  })
