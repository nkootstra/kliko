import { PlainDate } from "@kliko/core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Rule from "../src/schemas/Rule.ts"
import { clean, RuleRow } from "../src/schemas/Wire.ts"
import type { SurveyRow } from "./survey.ts"

/** The address fields of a survey row, blank: Rule.read reads none of them, nor `Waar` but for its instruction text. */
export const BLANK_ADDRESS = {
  bagNummeraanduidingId: "",
  straatnaam: null,
  huisnummer: 0,
  huisletter: null,
  huisnummertoevoeging: null,
  postcode: null,
  woonplaatsnaam: null,
  gebruiksdoelWoonfunctie: true,
  afvalwijzerWaar: null
}

export const paperCounts = () => ({
  rows: 0, bare: 0, stated: 0, otherSyntax: 0, nonstandardSpacing: 0,
  statedStale: 0, statedCurrent: 0, statedNext: 0, statedLater: 0,
  fitPrevious: 0, fitCurrent: 0, fitNext: 0, ambiguous: 0, allPast: 0,
  invalid: 0, unordered: 0, weekdayUnknown: 0, weekdayMismatch: 0,
  complete: 0, short: 0, irregular: 0, cycleUnknown: 0,
  anchorMatch: 0, anchorMismatch: 0, anchorUnknown: 0,
  noticeAbsent: 0, noticeOverlap: 0, noticeClear: 0, noticeUnknown: 0
})

const decode = Schema.decodeUnknownOption(RuleRow)

/** A weekday fit describes only the three years checked. It cannot establish publication. */
const datesOf = (counts: ReturnType<typeof paperCounts>, row: SurveyRow, frequency: string, today: PlainDate.PlainDate) => {
  const match = /^(?:data (\d{4})\s*:\s*)?(\d{1,2}-\d{1,2}(?:\s*\/\s*\d{1,2}-\d{1,2})+)$/.exec(frequency)
  if (!match?.[2]) {
    counts.otherSyntax++
    return
  }
  const stated = match[1] === undefined ? undefined : Number(match[1])
  counts[stated === undefined ? "bare" : "stated"]++
  if (!/^(?:data \d{4} : )?\d{1,2}-\d{1,2}(?: \/ \d{1,2}-\d{1,2})+$/.test(frequency)) counts.nonstandardSpacing++
  const parts = match[2].split("/").map((pair) => {
    const [day, month] = pair.split("-").map(Number)
    return { day: day ?? 0, month: month ?? 0 }
  })
  const { year } = PlainDate.toParts(today)
  const years = stated === undefined ? [year - 1, year, year + 1] : [stated]
  const valid = years.flatMap((y) => {
    const dates = Option.all(parts.map((part) => PlainDate.fromParts({ ...part, year: y })))
    return Option.isSome(dates) ? [dates.value] : []
  })
  if (!valid.length) {
    counts.invalid++
    return
  }
  if (stated !== undefined) counts[stated < year ? "statedStale" : stated === year ? "statedCurrent" : stated === year + 1 ? "statedNext" : "statedLater"]++
  if (valid.some((dates) => dates.some((date, i) => i > 0 && date <= (dates[i - 1] ?? date)))) {
    counts.unordered++
    return
  }
  const days = Rule.readDays(typeof row.afvalwijzerOphaaldagen2 === "string" ? row.afvalwijzerOphaaldagen2 : null)
  if (Option.isNone(days)) {
    counts.weekdayUnknown++
    return
  }
  const fits = valid.filter((dates) => dates.every((date) => days.value.includes(PlainDate.isoWeekday(date))))
  const dates = fits[0]
  if (!dates || fits.length > 1) {
    counts[dates ? "ambiguous" : "weekdayMismatch"]++
    return
  }
  const first = dates[0]
  const last = dates.at(-1)
  if (!first || !last) return
  const fitted = PlainDate.toParts(first).year
  if (fitted === year && last < today) counts.allPast++
  if (stated === undefined) counts[fitted < year ? "fitPrevious" : fitted === year ? "fitCurrent" : "fitNext"]++
  if (dates.some((date, i) => i > 0 && PlainDate.daysBetween(dates[i - 1] ?? date, date) !== 28)) counts.irregular++
  else if (PlainDate.daysBetween(PlainDate.firstOfYear(fitted), first) >= 28 ||
    PlainDate.daysBetween(last, PlainDate.lastOfYear(fitted)) >= 28) counts.short++
  else counts.complete++
  return dates
}

export const countPaper = (counts: ReturnType<typeof paperCounts>, row: SurveyRow, today: PlainDate.PlainDate) => {
  const frequency = row.afvalwijzerAfvalkalenderFrequentie
  if (typeof frequency !== "string" || !frequency.includes("/")) return
  const fraction = row.afvalwijzerFractieCode
  const interval = row.afvalwijzerPerXWeken
  if (typeof fraction !== "string" || clean(fraction) !== "Papier" ||
    typeof interval !== "string" || clean(interval) !== "1") return
  counts.rows++
  const dates = datesOf(counts, row, Rule.normalizeFrequency(frequency), today)
  if (!dates) counts.cycleUnknown++
  const anchor = Rule.anchorOf(typeof row.afvalwijzerRoutenaam === "string" ? row.afvalwijzerRoutenaam : null)
  if (!dates || Option.isNone(anchor)) counts.anchorUnknown++
  else if (dates.every((date) => date >= anchor.value && PlainDate.daysBetween(anchor.value, date) % 28 === 0)) counts.anchorMatch++
  else counts.anchorMismatch++

  const notice = row.afvalwijzerAfvalkalenderMelding
  if (notice === null || (typeof notice === "string" && clean(notice) === null)) counts.noticeAbsent++
  else {
    const skips = Option.flatMap(decode({ ...BLANK_ADDRESS, ...row }), Rule.noticeSkips)
    if (!dates || Option.isNone(skips)) counts.noticeUnknown++
    else counts[dates.some((date) => skips.value.includes(date)) ? "noticeOverlap" : "noticeClear"]++
  }
}
