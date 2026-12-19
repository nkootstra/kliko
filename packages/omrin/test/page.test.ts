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

  it("says which way a page's download links break, in fixed words: one not in the known form, or links that disagree", () => {
    const why = (text: string) => Result.match(read(text), { onFailure: (issue) => issue, onSuccess: () => "read" })
    assert.strictEqual(why(html()), "read")
    assert.strictEqual(why(html((h) => h.replace(/houseNumber=1&amp;year=2027/, "houseNumber=1&amp;year=2027&amp;street=Teststraat"))), "a download link not in the expected form")
    assert.strictEqual(why(html((h) => h.replace(/houseNumber=1&amp;year=2027/, "houseNumber=2&amp;year=2027"))), "the download links name different addresses")
    // A page with no link at all is read, with no address named: the SDK judges it against what was sent.
    assert.deepStrictEqual(Result.map(read(html((h) => h.replace(/<a id="trash-calender-download"[^\n]*/g, ""))), (p) => p.echo), Result.succeed(Option.none()))
  })

  it("refuses a link whose percent-escape is malformed, without throwing", () => {
    const malformed = html((h) => h.replace(/zipCode=[^&]*&amp;/, "zipCode=%E0%A4%A&amp;"))
    assert.notStrictEqual(malformed, html(), "the link was changed")
    assert.deepStrictEqual(read(malformed), Result.fail("a download link not in the expected form"))
  })

  it("reads Omrin's exact unknown-address page as unknown: an empty tab list and no text in the section", () => {
    const page = Result.getOrThrow(read(Testing.resultPage(Testing.defaultHomes, Option.some({ ...sent, houseNumber: "99" }))))
    assert.deepStrictEqual(page.years, [])
    assert.isTrue(page.unknown)
  })

  it("never reads a page that lists a year as unknown, even when no year has a day", () => {
    const dayless = Result.getOrThrow(read(Testing.resultPage(Testing.defaultHomes, Option.some({ ...sent, houseNumber: "8" }))))
    assert.isFalse(dayless.unknown)
    assert.deepStrictEqual(dayless.years.map((y) => y.year), [2026, 2027])
    assert.isTrue(dayless.years.every((y) => y.streams.length > 0 && y.streams.every((s) => s.days.length === 0)))
    assert.isFalse(Result.getOrThrow(read(html())).unknown)
  })

  it("refuses a section with no year that is not the exact unknown-address form", () => {
    const unknown = Testing.resultPage(Testing.defaultHomes, Option.some({ ...sent, houseNumber: "99" }))
    assert.isTrue(Result.isSuccess(read(unknown)))
    // Text in the tab list (a notice, a maintenance message) or anything before it closes is a changed page.
    assert.isTrue(Result.isFailure(read(unknown.replace(/<div class="tabs">\s*<\/div>/, "<div class=\"tabs\"><p>Onderhoud</p></div>"))))
    assert.isTrue(Result.isFailure(read(unknown.replace(/<div class="tabs">\s*<\/div>/, "<div class=\"tabs\"><div></div></div>"))))
    assert.isTrue(Result.isFailure(read(unknown.replace("<h3>Downloads</h3>", "<p>Geen kalender</p><h3>Downloads</h3>"))))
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

describe("stream names and notes", () => {
  const type = (name: string, note = "") => OmrinPickupType.fromStream({ name, note })._tag
  const AUTO = "Lever chemisch afval op de aangegeven datum in bij de inzamelauto in de buurt."

  it("map only the streams Omrin's own text settles, however the name is written", () => {
    assert.strictEqual(type("Sortibak"), "ResidualAndPackages")
    assert.strictEqual(type("GFT-afval"), "Green")
    assert.strictEqual(type("GFT Afval"), "Green")
    assert.strictEqual(type("GFTe afval"), "Green")
    assert.strictEqual(type("Restafvalcontainers"), "Grey")
    assert.strictEqual(type("Textiel"), "Unknown")
    assert.strictEqual(type("Grofvuil aanmelden"), "Unknown")
  })

  it("a GFT bin emptied only on request is never the GFT round: no home is told to put it out", () => {
    assert.strictEqual(type("Biobak op afroep"), "Unknown")
    assert.strictEqual(type("Biobak op afroep", "Zet de Biobak op de aangegeven datum voor 7.00 uur aan de weg."), "Unknown")
    assert.strictEqual(type("Biobak"), "Green")
  })

  it("chemical waste is a drop-off only when the note names the truck", () => {
    assert.strictEqual(type("Chemisch afval", AUTO), "MobileDropOff")
    assert.strictEqual(type("Klein chemisch afval", "Breng het chemisch afval op de aangegeven datum bij de inzamelauto op de milieustraat."), "MobileDropOff")
    assert.strictEqual(type("Chemisch afval", "Meld chemisch afval minimaal 2 werkdagen voor de aangegeven datum aan."), "Unknown")
    assert.strictEqual(type("Klein chemisch afval", "Kca kan aan huis worden gehaald."), "Unknown")
    assert.strictEqual(type("Chemisch afval"), "Unknown")
  })

  it("a stream whose note sends residents to a shared container is never a bin at the door", () => {
    assert.strictEqual(type("Restafval", "Restafval kan in de dichtstbijzijnde verzamelvoorziening."), "Unknown")
    assert.strictEqual(type("GFT afval", "Gft-afval + etensresten kunnen in de dichtstbijzijnde verzamelcontainer."), "Unknown")
  })

  it("a stream whose note tells residents to bring it somewhere is never a bin at the door", () => {
    const bring = "Breng oud papier en karton op de aangegeven datum naar het Testplein waar een container van de Testvereniging staat."
    assert.strictEqual(type("Oud papier en karton", bring), "Unknown")
    assert.strictEqual(type("Restafval", `Let op. ${bring}`), "Unknown")
    // The same name with a put-out sentence is a bin; chemical waste at the truck stays a drop-off.
    assert.strictEqual(type("Oud papier en karton", "Zet de papiercontainer op de aangegeven datum voor 7:30 uur aan de weg."), "Paper")
    assert.strictEqual(type("Chemisch afval", "Breng het chemisch afval op de aangegeven datum bij de inzamelauto op de milieustraat."), "MobileDropOff")
    assert.isTrue(Option.isNone(OmrinPickupType.putOutOf(OmrinPickupType.fromStream({ name: "Oud papier en karton", note: bring }), bring)))
    // A time inside the sentence does not end it.
    assert.strictEqual(type("Oud papier en karton", "Breng oud papier en karton op de aangegeven datum voor 9.00 uur naar het Testplein."), "Unknown")
    assert.strictEqual(type("Oud papier en karton", "Breng oud papier op de aangegeven datum tussen 9.00 en 12.00 uur naar het Testplein."), "Unknown")
  })

  it("a note that puts a bin out stays a bin with its rule, even when it also sends something elsewhere", () => {
    const both = "Zet de papiercontainer op de aangegeven datum voor 7.30 uur aan de weg. Breng grote dozen naar de milieustraat."
    assert.strictEqual(type("Oud papier en karton", both), "Paper")
    assert.strictEqual(
      Option.getOrUndefined(OmrinPickupType.putOutOf(OmrinPickupType.fromStream({ name: "Oud papier en karton", note: both }), both))?.instruction,
      "Zet de papiercontainer op de aangegeven datum voor 7.30 uur aan de weg."
    )
  })

  it("put-out is the note's own sentence, on the day, for a bin at the door only", () => {
    const putOut = (name: string, note: string) =>
      Option.getOrUndefined(OmrinPickupType.putOutOf(OmrinPickupType.fromStream({ name, note }), note))
    assert.deepStrictEqual(putOut("Sortibak", "Zet de Sortibak op de aangegeven datum voor 7.00 uur aan de weg. Voor de Sortibak wordt per aanbieding betaald."), {
      from: "SameDay",
      instruction: "Zet de Sortibak op de aangegeven datum voor 7.00 uur aan de weg."
    })
    // Omrin's own typo ("aangeven") and a container place are read as written.
    assert.strictEqual(
      putOut("Restafval", "Zet de restafvalcontainer op de aangeven datum voor 07:00 uur aan de weg.")?.instruction,
      "Zet de restafvalcontainer op de aangeven datum voor 07:00 uur aan de weg."
    )
    assert.strictEqual(
      putOut("Oud papier en karton", "Zet oud papier en karton stevig verpakt op de aangegeven datum voor 9.00 uur op de containeraanbiedplaats.")?.from,
      "SameDay"
    )
    assert.isUndefined(putOut("Oud papier en karton", "Papier en karton kan in de dichtstbijzijnde verzamelvoorziening."))
    assert.isUndefined(putOut("Chemisch afval", AUTO))
    assert.isUndefined(putOut("Takken en snoeiafval", "Meld takken- en snoeiafval vooraf aan en leg het voor 7.30 uur op de aangegeven datum aan de weg."))
    assert.isUndefined(putOut("Biobak", ""))
    // A stream Kliko does not know as a bin gets no rule, even when its note says how to put it out.
    assert.isUndefined(putOut("Klein tuinafval", "Zet het tuinafval op de aangegeven datum voor 7.30 uur aan de weg."))
  })

  it("reads a note's entities and drops its markup", () => {
    const page = Testing.resultPage(Testing.defaultHomes, Option.some({ zipCode: "0000ZZ", houseNumber: "5", addition: "" }))
    const read = Page.readResult(page)
    assert.isTrue(Result.isSuccess(read))
    const notes = Result.isSuccess(read) ? read.success.years.flatMap((y) => y.streams.map((s) => s.note)) : []
    assert.include(notes, "Gft-afval + etensresten kunnen in de dichtstbijzijnde verzamelcontainer.")
  })
})
