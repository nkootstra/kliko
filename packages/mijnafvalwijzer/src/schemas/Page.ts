/**
 * A MijnAfvalwijzer address page, as a Schema: `PageFromHtml` decodes the
 * page's HTML into a {@link Page}, or fails with a `SchemaIssue` that says what
 * was not as expected (never with page content: the page shows the address).
 *
 * The page is untrusted HTML; nothing in it is executed or followed. Two
 * things are read:
 *
 * - The heading (`<title>`): `De Afvalwijzer - {street} {number} {postcode} {town}`.
 *   It never repeats a house letter or addition.
 * - The year sections, `<div id="jaar-YYYY" class="ophaaldagen">`, each read
 *   to its matching `</div>`. The page shows every date twice (a list and a
 *   month grid); only the list inside the year sections is read. Each entry is
 *   a link `#waste-{code}` titled with the collector's label, and a date
 *   `{weekday} {day} {month}` in Dutch whose year is the section's. A date
 *   whose weekday disagrees with its year fails the page.
 *
 * A page without year sections has no calendar (`entries` is empty), which is
 * an answer, not a failure.
 */
import { PlainDate, Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import type * as SchemaAST from "effect/SchemaAST"

/**
 * The first waste-guide anchor: every calendar entry comes before it, so
 * reading stops here. Only an optimization: without it, reading stops at the
 * size cap, and a year section cut off there fails to decode.
 */
export const CALENDAR_END = /\bid=["']waste-/

/** How many characters of a chunk boundary {@link CALENDAR_END} can span. */
export const CALENDAR_END_LENGTH = 10

const MONTHS = [
  "januari",
  "februari",
  "maart",
  "april",
  "mei",
  "juni",
  "juli",
  "augustus",
  "september",
  "oktober",
  "november",
  "december"
] as const

/** Dutch weekday names in ISO order (Monday is 1). */
const WEEKDAYS = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"] as const

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&#039;": "'",
  "&#39;": "'",
  "&quot;": "\"",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " "
}

/** Decodes the few entities the page uses in text; leaves others as they are. */
export const decodeEntities = (text: string): string =>
  text.replace(/&(?:amp|#0?39|quot|lt|gt|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)

const clean = (text: string): string => decodeEntities(text).replace(/\s+/g, " ").trim()

/** `EINDHOVEN` → `Eindhoven`, `DEN BOSCH` → `Den Bosch`; mixed case stays. */
export const townCase = (town: string): string =>
  town === town.toUpperCase()
    ? town.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, letter: string) => sep + letter.toUpperCase())
    : town

const NEVER_ENCODED = () => "a page is decoded only, never written"

/** Fixed wording only (constants and a year): `Upstream.issueOf` prints it, and the live check's log is public. */
const invalid = Upstream.invalid

// ---------------------------------------------------------------------------
// Dates

/** A date as a year section writes it: the section's year and `donderdag 10 december`. */
export const SectionDay = Schema.Struct({ year: Schema.Int, text: Schema.String })
export interface SectionDay extends Schema.Schema.Type<typeof SectionDay> {}

/** The day a {@link SectionDay} names, if it is a real day whose weekday agrees with the year. */
export const readDay = ({ text, year }: SectionDay): Option.Option<PlainDate.PlainDate> => {
  const match = /^(\p{L}+) (\d{1,2}) (\p{L}+)$/u.exec(clean(text).toLowerCase())
  return Option.flatMap(Option.fromNullishOr(match), ([, weekdayName, day, monthName]) =>
    Option.flatMap(
      Option.all({
        weekday: Arr.findFirstIndex(WEEKDAYS, (w) => w === weekdayName),
        month: Arr.findFirstIndex(MONTHS, (m) => m === monthName)
      }),
      ({ month, weekday }) =>
        Option.filter(
          PlainDate.fromParts({ year, month: month + 1, day: Number(day) }),
          (date) => PlainDate.isoWeekday(date) === weekday + 1
        )
    ))
}

/** A {@link SectionDay} decoded to the `PlainDate` it names. */
export const PlainDateFromSectionDay = SectionDay.pipe(
  Schema.decodeTo(
    PlainDate.PlainDate,
    {
      decode: SchemaGetter.transformEffect((day: SectionDay, options) =>
        Option.match(readDay(day), {
          onNone: () => Effect.fail(invalid(`a ${day.year} date could not be read`, day.year, options)),
          onSome: Effect.succeed
        })
      ),
      encode: SchemaGetter.forbidden(NEVER_ENCODED)
    }
  )
)

// ---------------------------------------------------------------------------
// The page

/** One calendar entry: the page's code (`restafval`, `takken`) and the collector's label. */
export const PageEntry = Schema.Struct({
  date: PlainDateFromSectionDay,
  code: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]+$/)),
  label: Schema.String
})
export interface PageEntry extends Schema.Schema.Type<typeof PageEntry> {}

/** The address as the heading names it. The postcode is written without a space. */
export const Heading = Schema.Struct({
  street: Schema.String,
  houseNumber: Schema.String,
  postCode: Schema.String,
  city: Schema.String
})
export interface Heading extends Schema.Schema.Type<typeof Heading> {}

export const Page = Schema.Struct({
  heading: Heading,
  entries: Schema.Array(PageEntry)
})
export interface Page extends Schema.Schema.Type<typeof Page> {}

/**
 * `De Afvalwijzer - Teststraat 1 0000 ZZ TESTDORP`, with or without the space in the postcode. Some pages name no
 * town (`De Afvalwijzer - Teststraat 1 0000ZZ`, seen in Tynaarlo on 20 December 2026): the town is then blank,
 * never guessed, and the page is read only if it has a calendar (see `extract`).
 */
const TITLE = /^De Afvalwijzer\s*-\s*(.+?) (\d{1,5})\S* (\d{4}) ?([A-Z]{2})(?: (.+))?$/

/** The heading's parts, if the title has the expected form. */
export const readHeading = (title: string): Option.Option<Heading> =>
  Option.map(Option.fromNullishOr(TITLE.exec(clean(title))), ([, street = "", houseNumber = "", digits, letters, town = ""]) => ({
    street,
    houseNumber,
    postCode: `${digits}${letters}`,
    city: townCase(town)
  }))

/** The index of the `</div>` that closes the `<div` at `start`, if any. */
export const closingDiv = (html: string, start: number): Option.Option<number> =>
  Arr.reduce(
    Arr.fromIterable(html.slice(start).matchAll(/<div\b|<\/div>/g)),
    { depth: 0, end: Option.none<number>() },
    (state, tag) =>
      Option.isSome(state.end) ? state : (() => {
        const depth = state.depth + (tag[0] === "</div>" ? -1 : 1)
        return { depth, end: depth === 0 ? Option.some(start + (tag.index ?? 0)) : Option.none<number>() }
      })()
  ).end

// The few anchors the parser relies on, written to survive cosmetic changes:
// attribute order, quotes, extra attributes and extra classes do not matter.
const SECTION = /<div\b[^>]*\bid=["']jaar-(\d{4})["'][^>]*>/g
const DATE_SPAN = String.raw`<span\b[^>]*\bclass=["'][^"']*\bspan-line-break\b[^"']*["'][^>]*>`
const ENTRY = new RegExp(
  String.raw`<a\b([^>]*\bhref=["']#waste-([^"']*)["'][^>]*)>[\s\S]*?` + DATE_SPAN + String.raw`([^<]*)<\/span>`,
  "g"
)
const DATE = new RegExp(DATE_SPAN, "g")
const TITLE_ATTRIBUTE = /\btitle=["']([^"']*)["']/

/** A heading with only the house number and postcode (`De Afvalwijzer - 1 0000ZZ`), no street and no town. */
const BARE_TITLE = /^De Afvalwijzer\s*-\s*\d{1,5}\S* \d{4} ?[A-Z]{2}$/

/**
 * Why a heading cannot be read, in fixed words. A heading with neither street nor town is told apart (seen in
 * Tynaarlo, 17 and 24 December 2026), and whether its page has any day: either way it stays unreadable, never
 * "no pickups" or "not found".
 */
const unreadHeading = (title: string, html: string): string =>
  !BARE_TITLE.test(clean(title))
    ? "the page heading is not in the expected form"
    : (html.match(DATE) ?? []).length === 0
    ? "the page heading names no street and no town and the page has no calendar"
    : "the page heading names no street and no town"

/** The page's parts, still as text, in the encoded form of {@link Page}. */
const extract = (html: string, options: SchemaAST.ParseOptions) =>
  Effect.gen(function*() {
    const title = yield* Option.match(Option.fromNullishOr(/<title\b[^>]*>([\s\S]*?)<\/title>/.exec(html)?.[1]), {
      onNone: () => Effect.fail(invalid("the page has no heading", undefined, options)),
      onSome: (text) => Effect.succeed(text)
    })
    const heading = yield* Option.match(readHeading(title), {
      onNone: () => Effect.fail(invalid(unreadHeading(title, html), undefined, options)),
      onSome: Effect.succeed
    })
    const entries = yield* Effect.forEach(Arr.fromIterable(html.matchAll(SECTION)), (section) => {
      const year = Number(section[1])
      const start = section.index ?? 0
      return Option.match(closingDiv(html, start), {
        onNone: () => Effect.fail(invalid(`the ${year} section is cut off`, year, options)),
        onSome: (end) => {
          const body = html.slice(start, end)
          const found = Arr.fromIterable(body.matchAll(ENTRY))
          return found.length === (body.match(DATE) ?? []).length
            ? Effect.succeed(Arr.map(found, ([, attributes = "", code = "", text = ""]) => ({
              date: { year, text },
              code,
              // Without a title the label is blank: the entry stays Unknown (shown by its code), never guessed.
              label: clean(TITLE_ATTRIBUTE.exec(attributes)?.[1] ?? "")
            })))
            : Effect.fail(invalid(`a ${year} entry is not in the expected form`, year, options))
        }
      })
    })
    const all = Arr.flatten(entries)
    // A heading that names no town is read only with a calendar: a page like that with no day at all is no proof
    // that the address has no kerbside pickups (Tynaarlo, the decision of 17 December 2026), so it stays unreadable.
    if (heading.city === "" && all.length === 0) {
      return yield* Effect.fail(invalid("the page heading names no town and the page has no calendar", undefined, options))
    }
    return { heading, entries: all }
  })

/** A page's HTML decoded to a {@link Page}. Decode only. */
export const PageFromHtml = Schema.String.pipe(
  Schema.decodeTo(
    Page,
    {
      decode: SchemaGetter.transformEffect(extract),
      encode: SchemaGetter.forbidden(NEVER_ENCODED)
    }
  )
)
