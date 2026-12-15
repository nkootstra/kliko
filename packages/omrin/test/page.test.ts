/**
 * The readers of Omrin's pages and lookup, on their own: they read the form
 * they know, and fail on anything else rather than return fewer days.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import { OmrinPickupType, Page, Testing, Wire } from "../src/index.ts"

const sent = { zipCode: "0000ZZ", houseNumber: "1", addition: "" }
const html = (edit: (h: string) => string = (h) => h) => edit(Testing.resultPage(Testing.defaultHomes, Option.some(sent)))
const read = (text: string) => Page.readResult(text)

/** One stream in one year, its first table's columns renamed and its cells replaced. */
const oneStream = (heads: ReadonlyArray<string>, cells: ReadonlyArray<string>) =>
  `<div class="tabs"><input type="radio" name="tabs" id="tab0" checked />\n<label for="tab0">2027</label>\n` +
  `<div class="toggle__item" data-toggle-item>\n<h3 class="toggle__title" data-toggle-title>\n Biobak\n</h3>\n` +
  `<table class="table table--calendar-mobile"><thead><tr>${heads.map((h) => `<th scope="col">\n ${h}\n</th>`).join("")}</tr></thead>` +
  `<tbody><tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr></tbody></table>` +
  `<table class="table table--calendar-mobile"><thead><tr>${["Jul", "Aug", "Sep", "Okt", "Nov", "Dec"].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody></tbody></table>` +
  `</div></div><h3>Downloads</h3>`

const FIRST_HALF = ["Jan", "Feb", "Mrt", "Apr", "Mei", "Jun"]

describe("the result page", () => {
  it("reads every year, every stream and its days, a moved day as a day, and the address its links name", () => {
    const page = Result.getOrThrow(read(html()))
    assert.deepStrictEqual(page.echo, Option.some({ zipCode: "0000 ZZ", houseNumber: "1", addition: "" }))
    assert.deepStrictEqual(page.years.map((y) => y.year), [2026, 2027])
    const sortibak = page.years[1]?.streams.find((s) => s.name === "Sortibak")
    assert.strictEqual(sortibak?.days[0], "2027-01-04")
    assert.strictEqual(sortibak?.days.length, 26)
    assert.deepStrictEqual(page.years[1]?.streams.find((s) => s.name === "Textiel")?.days, [])
  })

  it("reads a day in each column under its own month", () => {
    const page = Result.getOrThrow(read(oneStream(FIRST_HALF, ["1", "", "3<span class=\"text--small\">*</span>", "", "", "30"])))
    assert.deepStrictEqual([...(page.years[0]?.streams[0]?.days ?? [])], ["2027-01-01", "2027-03-03", "2027-06-30"])
  })

  it("refuses a day that does not exist, a cell that is not a day, a month it does not know and a seventh column", () => {
    assert.isTrue(Result.isFailure(read(oneStream(["Feb", "Jan", "Mrt", "Apr", "Mei", "Jun"], ["30", "", "", "", "", ""]))))
    assert.isTrue(Result.isFailure(read(oneStream(FIRST_HALF, ["een", "", "", "", "", ""]))))
    assert.isTrue(Result.isFailure(read(oneStream(FIRST_HALF, ["<b>1</b>", "", "", "", "", ""]))))
    assert.isTrue(Result.isFailure(read(oneStream(["January", "Feb", "Mrt", "Apr", "Mei", "Jun"], ["1", "", "", "", "", ""]))))
    assert.isTrue(Result.isFailure(read(oneStream(FIRST_HALF, ["1", "", "", "", "", "", "2"]))))
  })

  it("refuses a page without its calendar section, a year listed twice, and links that disagree", () => {
    assert.isTrue(Result.isFailure(read("<html>Onderhoud</html>")))
    assert.isTrue(Result.isFailure(read(html((h) => h.replace("<label for=\"tab1\">2027</label>", "<label for=\"tab1\">2026</label>")))))
    assert.isTrue(Result.isFailure(read(html((h) => h.replace("houseNumber=1&amp;addition", "x").replace(/houseNumber=1&amp;year=2027/, "houseNumber=2&amp;year=2027")))))
  })

  it("lists no year for a session without an address Omrin knows", () => {
    const page = Result.getOrThrow(read(Testing.resultPage(Testing.defaultHomes, Option.some({ ...sent, houseNumber: "99" }))))
    assert.deepStrictEqual(page.years, [])
  })
})

describe("the form", () => {
  it("reads its two tokens, and nothing from a page without them", () => {
    const form = `<input name="__RequestVerificationToken" type="hidden" value="CfDJ8abcdefghijklmnop" /><input name="ufprt" type="hidden" value="0123456789ABCDEFGHIJ" />`
    assert.deepStrictEqual(Page.readTokens(form), Option.some({ verification: "CfDJ8abcdefghijklmnop", ufprt: "0123456789ABCDEFGHIJ" }))
    assert.isTrue(Option.isNone(Page.readTokens("<form></form>")))
  })
})

describe("the lookup's suffix", () => {
  it("is matched to exactly the letter and addition asked for", () => {
    const same = (written: string, letter: string, addition: string) =>
      Option.exists(Wire.readSuffix(written), (s) => Wire.sameSuffix(s, { letter, addition }))
    assert.isTrue(same("", "", ""))
    assert.isTrue(same("A", "A", ""))
    assert.isTrue(same("2", "", "2"))
    assert.isTrue(same("A   1", "A", "1"))
    assert.isTrue(same("A  12", "A", "12"))
    assert.isFalse(same("A   1", "", "A1"))
    assert.isFalse(same("A", "", ""))
    assert.isFalse(same("", "A", ""))
    assert.isFalse(same("A   1", "A", ""))
    assert.isFalse(same("B", "A", ""))
    assert.isTrue(Option.isNone(Wire.readSuffix("A-1/2")))
  })
})

describe("stream names", () => {
  it("map only the streams Omrin's own text settles, however the name is written", () => {
    assert.strictEqual(OmrinPickupType.fromName("Sortibak")._tag, "ResidualAndPackages")
    assert.strictEqual(OmrinPickupType.fromName("GFT-afval")._tag, "Green")
    assert.strictEqual(OmrinPickupType.fromName("GFT Afval")._tag, "Green")
    assert.strictEqual(OmrinPickupType.fromName("GFTe afval")._tag, "Green")
    assert.strictEqual(OmrinPickupType.fromName("Textiel")._tag, "Unknown")
    assert.strictEqual(OmrinPickupType.fromName("Klein chemisch afval")._tag, "MobileDropOff")
    assert.strictEqual(OmrinPickupType.fromName("Grofvuil aanmelden")._tag, "Unknown")
    assert.strictEqual(OmrinPickupType.fromName("Restafvalcontainers")._tag, "Unknown")
  })
})
