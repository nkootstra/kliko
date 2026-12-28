/**
 * The live test's oracle, offline: naming each PDF icon from its picture and the result page's own
 * listing, never from Kliko's answer. Shapes taken from Goes's PDFs (counts only), dates made up.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import { nameDays, type Pdf, type Stream } from "./oracleNames.ts"

const FROM = "2027-01-01"
const TO = "2027-12-31"

// Grey every other Monday; a home's green container on the other Mondays; the shared GFT container
// every Thursday and on two of the grey Mondays (so grey is only partly drawn with its picture); paper on Wednesdays. Goes draws green and GFT with one picture.
const grey = ["2027-01-04", "2027-01-18", "2027-02-01"]
const green = ["2027-01-11", "2027-01-25"]
const gft = ["2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28", "2027-01-04", "2027-01-18"]
const paper = ["2027-01-06", "2027-01-20"]

const page: ReadonlyArray<Stream> = [
  { name: "grijze container", days: grey },
  { name: "groene container", days: green },
  { name: "gft verzamelcontainer", days: gft },
  { name: "papierinzameling", days: paper }
]

const pdfOf = (extra: ReadonlyArray<{ date: string; picture: string }> = []): ReadonlyArray<Pdf> => [{
  year: 2027,
  days: [
    ...grey.map((date) => ({ date, picture: "grey" })),
    ...[...green, ...gft].map((date) => ({ date, picture: "gft" })),
    ...paper.map((date) => ({ date, picture: "paper" })),
    ...extra
  ]
}]

/** What Kliko shows when it shows exactly what Goes publishes. */
const kliko = [
  ...grey.map((d) => `${d}|GREY`),
  ...green.map((d) => `${d}|GREEN`),
  ...gft.map((d) => `${d}|GFT Verzamelcontainer`),
  ...paper.map((d) => `${d}|PAPER`)
]

const named = (pdfs: ReadonlyArray<Pdf>, streams: ReadonlyArray<Stream> = page) => {
  const result = nameDays(pdfs, streams, [], FROM, TO)
  if (!result.ok) throw new Error(result.reason)
  return result
}

describe("a picture two streams with different meanings share", () => {
  it("names each day exactly by the streams the page lists on it: the green container's days stay green", () => {
    const result = named(pdfOf())
    assert.strictEqual(CoreTesting.compareDays(result.days, kliko), "same")
    assert.isTrue(result.days.includes("2027-01-11|GREEN"))
    assert.isFalse(result.days.includes("2027-01-11|GFT Verzamelcontainer"))
    // A grey day that also shows the GFT icon is grey and GFT, never green.
    assert.includeMembers([...result.days], ["2027-01-04|GREY", "2027-01-04|GFT Verzamelcontainer"])
    assert.notInclude([...result.days], "2027-01-04|GREEN")
    assert.isTrue(result.sharedPicture)
  })

  it("still catches a green day Kliko invents on a day the page does not list as green (a GFT day with the shared icon)", () => {
    assert.strictEqual(CoreTesting.compareDays(named(pdfOf()).days, [...kliko, "2027-01-14|GREEN"]), "differs:0 missing, 1 extra")
  })

  it("still catches a green day Kliko invents on a day with no icon of that picture", () => {
    assert.strictEqual(CoreTesting.compareDays(named(pdfOf()).days, [...kliko, "2027-01-12|GREEN"]), "differs:0 missing, 1 extra")
  })

  it("still catches a green day Kliko drops", () => {
    assert.strictEqual(CoreTesting.compareDays(named(pdfOf()).days, kliko.filter((k) => k !== "2027-01-25|GREEN")), "differs:1 missing, 0 extra")
  })

  it("fails on an icon of the shared picture on a day none of its streams lists, rather than guess", () => {
    const result = nameDays(pdfOf([{ date: "2027-01-12", picture: "gft" }]), page, [], FROM, TO)
    assert.isFalse(result.ok)
  })

  it("names both streams on a day both list (two streams on the same days under one picture)", () => {
    const together: ReadonlyArray<Stream> = [{ name: "groene container", days: gft }, { name: "gft verzamelcontainer", days: gft }]
    const result = named([{ year: 2027, days: gft.map((date) => ({ date, picture: "gft" })) }], together)
    assert.includeMembers([...result.days], ["2027-01-07|GREEN", "2027-01-07|GFT Verzamelcontainer"])
  })
})

describe("a stream with a picture of its own whose days all fall on another stream's", () => {
  // The page lists three days a stream: green every other Tuesday, paper every fourth, always on a green day, each
  // with its own picture. The shape of a Borsele home in the nightly of 26 December 2026 (dates made up).
  const everyTwoWeeks = ["2027-01-05", "2027-01-19", "2027-02-02", "2027-02-16", "2027-03-02", "2027-03-16", "2027-03-30"]
  const everyFourth = ["2027-01-19", "2027-02-16", "2027-03-16"]
  const listing: ReadonlyArray<Stream> = [
    { name: "groene container", days: everyTwoWeeks.slice(0, 3) },
    { name: "papierinzameling", days: everyFourth }
  ]
  const drawn = (greenDays: ReadonlyArray<string>, extra: ReadonlyArray<{ date: string; picture: string }> = []): ReadonlyArray<Pdf> => [{
    year: 2027,
    days: [...greenDays.map((date) => ({ date, picture: "green" })), ...everyFourth.map((date) => ({ date, picture: "paper" })), ...extra]
  }]
  const shown = [...everyTwoWeeks.map((d) => `${d}|GREEN`), ...everyFourth.map((d) => `${d}|PAPER`)]

  it("does not share the other stream's picture: every day of both is named, through the whole range", () => {
    const result = named(drawn(everyTwoWeeks), listing)
    assert.strictEqual(CoreTesting.compareDays(result.days, shown), "same")
    assert.strictEqual(result.until, TO)
    assert.isFalse(result.sharedPicture)
  })

  it("still catches a green day Kliko drops, invents, or shows as paper, past the page's last green day", () => {
    const days = named(drawn(everyTwoWeeks), listing).days
    assert.strictEqual(CoreTesting.compareDays(days, shown.filter((d) => d !== "2027-03-30|GREEN")), "differs:1 missing, 0 extra")
    assert.strictEqual(CoreTesting.compareDays(days, [...shown, "2027-03-09|GREEN"]), "differs:0 missing, 1 extra")
    assert.strictEqual(CoreTesting.compareDays(days, shown.map((d) => (d === "2027-03-02|GREEN" ? "2027-03-02|PAPER" : d))), "differs:1 missing, 1 extra")
  })

  it("still shares it when the other stream does not list one of its days: a second picture on them changes nothing", () => {
    // Goes's green container and shared GFT container, with a picture of its own on the green days.
    const marked = pdfOf(green.map((date) => ({ date, picture: "mark" })))
    const result = named(marked)
    assert.isTrue(result.sharedPicture)
    assert.strictEqual(CoreTesting.compareDays(result.days, kliko), "same")
  })
})

describe("a picture one meaning names", () => {
  it("names its every day by that stream, and stops nowhere short of the range", () => {
    const result = named([{ year: 2027, days: paper.map((date) => ({ date, picture: "paper" })) }], [{ name: "papierinzameling", days: paper }])
    assert.deepStrictEqual([...result.days], paper.map((d) => `${d}|PAPER`))
    assert.strictEqual(result.until, TO)
    assert.isFalse(result.sharedPicture)
  })
})

describe("a picture no stream covers (none of the page's streams carries it on every listed day)", () => {
  it("names its day by the one stream the page lists on it", () => {
    const result = named(pdfOf([{ date: "2027-01-06", picture: "moved" }]))
    assert.include([...result.days], "2027-01-06|PAPER")
    assert.strictEqual(CoreTesting.compareDays(result.days, kliko), "same")
    // Nothing names such a picture past the page's last listed day.
    assert.strictEqual(result.until, "2027-02-01")
  })

  it("names its day by several streams when each of them carries the picture on every day it lists (a December file's January day)", () => {
    const together: ReadonlyArray<Stream> = [{ name: "groene container", days: ["2027-01-05"] }, { name: "gft verzamelcontainer", days: ["2027-01-05"] }]
    const result = named([{ year: 2026, days: [{ date: "2027-01-05", picture: "gft" }] }], together)
    assert.sameMembers([...result.days], ["2027-01-05|GREEN", "2027-01-05|GFT Verzamelcontainer"])
  })

  it("fails, rather than guess, when several streams list the day and one of them does not carry the picture", () => {
    const result = nameDays(pdfOf([{ date: "2027-01-04", picture: "moved" }]), page, [], FROM, TO)
    assert.isFalse(result.ok)
    if (!result.ok) assert.include(result.reason, "an icon no stream on the page names")
  })
})

describe("a picture whose meaning changes between this year's PDF and next year's", () => {
  // A home moved to the shared GFT container: this year its green container's last day and the shared
  // container's days carry one picture; next year only the shared container does. The shape of a Goes unit
  // in the nightly of 19 December 2026 (counts only, dates made up).
  const from = "2026-12-19"
  const to = "2027-01-31"
  const greenLast = ["2026-12-28"]
  const gftDays = ["2026-12-24", "2026-12-31", "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28"]
  const moved: ReadonlyArray<Stream> = [
    { name: "groene container", days: greenLast },
    { name: "gft verzamelcontainer", days: gftDays }
  ]
  const ofYear = (year: number): Pdf => ({
    year,
    days: [...greenLast, ...gftDays].filter((d) => d.startsWith(String(year))).map((date) => ({ date, picture: "gft" }))
  })
  const shown = [...greenLast.map((d) => `${d}|GREEN`), ...gftDays.map((d) => `${d}|GFT Verzamelcontainer`)]

  it("names this year's days by this year's PDF: next year's single meaning never renames the green day", () => {
    const result = nameDays([ofYear(2026), ofYear(2027)], moved, [], from, to)
    if (!result.ok) throw new Error(result.reason)
    assert.strictEqual(CoreTesting.compareDays(result.days, shown), "same")
    assert.notInclude([...result.days], "2026-12-28|GFT Verzamelcontainer")
  })

  it("gives the same names whichever PDF comes first", () => {
    const forward = nameDays([ofYear(2026), ofYear(2027)], moved, [], from, to)
    const backward = nameDays([ofYear(2027), ofYear(2026)], moved, [], from, to)
    if (!forward.ok || !backward.ok) throw new Error("not named")
    assert.sameMembers([...backward.days], [...forward.days])
  })

  it("still fails a this-year day Kliko names by next year's meaning (the green day shown as the shared container)", () => {
    const result = nameDays([ofYear(2026), ofYear(2027)], moved, [], from, to)
    if (!result.ok) throw new Error(result.reason)
    const wrongYear = shown.map((d) => (d === "2026-12-28|GREEN" ? "2026-12-28|GFT Verzamelcontainer" : d))
    assert.strictEqual(CoreTesting.compareDays(result.days, wrongYear), "differs:1 missing, 1 extra")
  })

  it("still catches a green day Kliko shows in next year, where the page lists none", () => {
    const result = nameDays([ofYear(2026), ofYear(2027)], moved, [], from, to)
    if (!result.ok) throw new Error(result.reason)
    assert.strictEqual(CoreTesting.compareDays(result.days, [...shown, "2027-01-07|GREEN"]), "differs:0 missing, 1 extra")
  })
})

describe("a picture whose own year gives it no meaning takes another year's", () => {
  // The page lists paper only in the last days of 2026, so next year's PDF alone cannot name the paper picture.
  const lastPaper = ["2026-12-23", "2026-12-30"]
  const nextPaper = ["2027-01-06", "2027-01-13"]
  const listing: ReadonlyArray<Stream> = [{ name: "papierinzameling", days: lastPaper }]
  const pdf = (year: number, days: ReadonlyArray<string>, picture = "paper"): Pdf => ({ year, days: days.map((date) => ({ date, picture })) })

  it("names next year's days with this year's meaning (the carry-forward)", () => {
    const result = nameDays([pdf(2026, lastPaper), pdf(2027, nextPaper)], listing, [], "2026-12-19", "2027-01-31")
    if (!result.ok) throw new Error(result.reason)
    assert.sameMembers([...result.days], [...lastPaper, ...nextPaper].map((d) => `${d}|PAPER`))
  })

  it("takes the nearest year's meaning, whatever order three or more PDFs come in", () => {
    // 2026 names the picture paper, 2027 green (each by the page's own listing), 2028 nothing: 2028 is read as 2027.
    const page: ReadonlyArray<Stream> = [
      { name: "papierinzameling", days: ["2026-12-30"] },
      { name: "groene container", days: ["2027-01-05"] }
    ]
    const pdfs = [pdf(2026, ["2026-12-30"]), pdf(2027, ["2027-01-05"]), pdf(2028, ["2028-01-04"])]
    const orders = [[0, 1, 2], [1, 0, 2], [2, 1, 0], [0, 2, 1], [1, 2, 0], [2, 0, 1]]
    for (const order of orders) {
      const result = nameDays(order.map((i) => pdfs[i]!), page, [], "2026-12-19", "2028-12-31")
      if (!result.ok) throw new Error(result.reason)
      assert.sameMembers([...result.days], ["2026-12-30|PAPER", "2027-01-05|GREEN", "2028-01-04|GREEN"], order.join(","))
    }
  })

  it("takes the earlier year's meaning when two years are as near, whatever the PDF order", () => {
    // 2026 names the picture paper, 2028 green (each by the page's own listing), 2027 nothing: 2027 is read as 2026.
    const page: ReadonlyArray<Stream> = [
      { name: "papierinzameling", days: ["2026-12-30"] },
      { name: "groene container", days: ["2028-01-04"] }
    ]
    const pdfs = [pdf(2026, ["2026-12-30"]), pdf(2027, ["2027-01-05"]), pdf(2028, ["2028-01-04"])]
    const orders = [[0, 1, 2], [1, 0, 2], [2, 1, 0], [0, 2, 1], [1, 2, 0], [2, 0, 1]]
    for (const order of orders) {
      const result = nameDays(order.map((i) => pdfs[i]!), page, [], "2026-12-19", "2028-12-31")
      if (!result.ok) throw new Error(result.reason)
      assert.sameMembers([...result.days], ["2026-12-30|PAPER", "2027-01-05|PAPER", "2028-01-04|GREEN"], order.join(","))
    }
  })
})

describe("a collection the page moved into another year", () => {
  // 1 January's grey collection takes place on 30 December: this year's PDF leaves it out, next year's cannot draw it.
  const pdfs: ReadonlyArray<Pdf> = [
    { year: 2026, days: [{ date: "2026-12-18", picture: "grey" }] },
    { year: 2027, days: [{ date: "2027-01-08", picture: "grey" }] }
  ]
  const listed: ReadonlyArray<Stream> = [{ name: "grijze container", days: ["2026-12-18", "2026-12-30", "2027-01-08"] }]
  const moved: ReadonlyArray<Stream> = [{ name: "grijze container", days: ["2026-12-30"] }]
  const days = (from: string) => nameDays(pdfs, listed, ["2027-01-01"], from, TO, moved)

  it("counts the new day, so a calendar without it differs", () => {
    const result = days("2026-12-15")
    if (!result.ok) throw new Error(result.reason)
    assert.sameMembers([...result.days], ["2026-12-18|GREY", "2026-12-30|GREY", "2027-01-08|GREY"])
    assert.notStrictEqual(CoreTesting.compareDays(result.days, ["2026-12-18|GREY", "2027-01-08|GREY"]), "same")
  })

  it("leaves it out before the range", () => {
    const result = days("2026-12-31")
    if (!result.ok) throw new Error(result.reason)
    assert.sameMembers([...result.days], ["2027-01-08|GREY"])
  })
})
