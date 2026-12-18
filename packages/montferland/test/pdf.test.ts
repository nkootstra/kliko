/**
 * The printable calendar's reader is strict: the fake report reads back as
 * printed, and any piece of it the SDK does not know (another operator, a
 * stray piece of text, a weekday that is not the date's, a month headed
 * twice, a stream whose length lies, a broken font map, a glyph the map does
 * not name) fails the read, never yields a calendar read halfway.
 */
import { assert, describe, it } from "@effect/vitest"
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { deflateSync } from "node:zlib"
import { Pdf, Testing } from "../src/index.ts"

const [home] = Testing.defaultHomes
if (home === undefined) throw new Error("the fake has a home")
const pdf2027 = Testing.printable(home, 2027)

const latin1 = (bytes: Uint8Array): string => Array.from(bytes, (b) => String.fromCharCode(b)).join("")
const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0))

/** The PDF with its drawing changed, its `/Length` kept true. */
const tamper = (change: (content: string) => string): Uint8Array => {
  const text = latin1(pdf2027)
  const match = /5 0 obj\r<< \/Length (\d+) >>\rstream\r\n/.exec(text)
  if (match === null) throw new Error("no content stream")
  const start = match.index + match[0].length
  const content = text.slice(start, start + Number(match[1]))
  const changed = change(content)
  return bytesOf(text.slice(0, match.index) + `5 0 obj\r<< /Length ${changed.length} >>\rstream\r\n` + changed + text.slice(start + content.length))
}

const hex = (s: string) => `<${Array.from(s, (c) => (0x0300 + c.charCodeAt(0)).toString(16).toUpperCase().padStart(4, "0")).join("")}>`

const issue = (bytes: Uint8Array) =>
  Pdf.read(bytes).pipe(Effect.map(() => "read"), Effect.catchTag("UpstreamDecodeError", (e) => Effect.succeed(e.issue)))

describe("Pdf.read", () => {
  it.effect("reads the year, the address and every printed day", () =>
    Effect.gen(function*() {
      const printed = yield* Pdf.read(pdf2027)
      assert.strictEqual(printed.year, 2027)
      assert.deepStrictEqual(printed.address, { line: "Teststraat 1", place: "0000 ZZ Testdorp" })
      const want = Arr.filter(Testing.defaultDays, (d) => d.date.startsWith("2027-"))
      assert.deepStrictEqual(
        Arr.sort(Arr.map(printed.days, (d) => `${d.date}|${d.name}`), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)),
        Arr.sort(Arr.map(want, (d) => `${d.date}|${d.name}`), (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0))
      )
    }))

  it.effect("reads a year without days as a calendar without days", () =>
    Effect.gen(function*() {
      const printed = yield* Pdf.read(Testing.printable({ ...home, days: [] }, 2027))
      assert.deepStrictEqual(printed.days, [])
    }))

  it.effect("a weekday that is not the date's fails the read", () =>
    Effect.gen(function*() {
      const first = Arr.filter(Testing.defaultDays, (d) => d.date.startsWith("2027-"))[0]
      if (first === undefined) return assert.fail("no day")
      const weekday = Pdf.WEEKDAYS[PlainDate.isoWeekday(PlainDate.PlainDate.make(first.date)) - 1] ?? ""
      const other = Pdf.WEEKDAYS[PlainDate.isoWeekday(PlainDate.PlainDate.make(first.date)) % 7] ?? ""
      assert.strictEqual(yield* issue(tamper((c) => c.replace(`(\\(${weekday}\\))`, `(\\(${other}\\))`))), "a row is not a day, a stream and its weekday")
    }))

  it.effect("a stray piece of text in the grid fails the read", () =>
    Effect.gen(function*() {
      const extra = "/F1 9 Tf\nBT\n460 60 Td\n(Extra) Tj\nET \n"
      assert.strictEqual(yield* issue(tamper((c) => c + extra)), "a row is not a day, a stream and its weekday")
    }))

  it.effect("text outside the month grid fails the read", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issue(tamper((c) => c + "/F1 9 Tf\nBT\n10 60 Td\n(Extra) Tj\nET \n")), "a row is outside the month grid")
    }))

  it.effect("an operator the SDK does not know fails the read", () =>
    Effect.gen(function*() {
      assert.match(yield* issue(tamper((c) => `1 w\n${c}`)), /the drawing uses/)
    }))

  it.effect("a month headed twice fails the read", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issue(tamper((c) => c.replace(hex("Januari"), hex("Februari")))), "the months are not each headed once")
    }))

  it.effect("a title that is not one year fails the read", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issue(tamper((c) => c.replace(hex("Afvalwijzer 2027"), hex("Afvalwijzer")))), "the title is not one year")
    }))

  it.effect("a glyph the font map does not name fails the read", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issue(tamper((c) => c.replace(hex("Januari"), "<FFFF>"))), "text in a font or glyph the SDK does not know")
    }))

  it.effect("a stream whose length lies fails the read", () =>
    Effect.gen(function*() {
      const text = latin1(pdf2027).replace(/(5 0 obj\r<< \/Length )(\d+)/, (_, p: string, n: string) => `${p}${Number(n) - 1}`)
      assert.strictEqual(yield* issue(bytesOf(text)), "a stream does not end where its length says")
    }))

  it.effect("a font map that inflates past the cap (a decompression bomb) fails the read", () =>
    Effect.gen(function*() {
      // 10 MB of zeros deflates to about 10 KB: the read must stop at the cap, not inflate it all.
      const bomb = latin1(new Uint8Array(deflateSync(new Uint8Array(10 * 1024 * 1024))))
      assert.isBelow(bomb.length, Pdf.MAX_INFLATED_BYTES)
      const text = latin1(pdf2027)
      const match = /6 0 obj\r<< \/Length (\d+) \/Filter \/FlateDecode >>\rstream\r\n/.exec(text)
      if (match === null) return assert.fail("no font map stream")
      const start = match.index + match[0].length
      const swapped = text.slice(0, match.index) + `6 0 obj\r<< /Length ${bomb.length} /Filter /FlateDecode >>\rstream\r\n` + bomb + text.slice(start + Number(match[1]))
      assert.strictEqual(yield* issue(bytesOf(swapped)), "a compressed stream inflates past the cap")
    }))

  it.effect("a footnote inside the month grid fails the read: no text is left unread", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issue(tamper((c) => c.replace("/F0 8 Tf\nBT\n140 132 Td", "/F0 8 Tf\nBT\n140 700 Td"))), "a footnote is inside the month grid")
    }))

  it.effect("a font map that does not inflate fails the read", () =>
    Effect.gen(function*() {
      const text = latin1(pdf2027)
      const at = text.indexOf("beginbfchar")
      assert.strictEqual(yield* issue(bytesOf(text.slice(0, at) + "beginbfchaR" + text.slice(at + 11))), "a compressed stream does not inflate")
    }))

  it.effect("a body that is not a PDF fails the read", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issue(new TextEncoder().encode("<!DOCTYPE html><html></html>")), "the body is not a PDF")
    }))
})
