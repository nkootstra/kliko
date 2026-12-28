/**
 * The live test's oracle, its naming step: which stream each icon in a municipality's printable
 * calendar (PDF) stands for, from the PDF's pictures and the result page's own listing of next
 * days alone. It never reads Kliko's answer or the calendar file. Pure, so it is tested offline
 * (`oracleNames.test.ts`); the live test fetches the page and PDFs and calls it.
 */

/** The page's stream names as the oracle keys them (Kliko's `PickupType.key`). */
export const ORACLE_KEYS: Record<string, string> = {
  "groene container": "GREEN",
  "grijze container": "GREY",
  "papierinzameling": "PAPER",
  // Goes's page notes it on a GFT day: "U kunt op deze dag ook uw kerstboom aanbieden."
  "kerstboom": "TREE",
  // Left unmapped on purpose: Kliko shows it under the file's own name, as "check with your collector".
  "gft verzamelcontainer": "GFT Verzamelcontainer"
}

const keyOf = (name: string) => ORACLE_KEYS[name] ?? name

/** One icon in a PDF: its day and its picture. */
export interface PdfDay {
  readonly date: string
  readonly picture: string
}

/** One year's PDF. */
export interface Pdf {
  readonly year: number
  readonly days: ReadonlyArray<PdfDay>
}

/** One stream as the result page lists it: its name (lower case) and its next days. */
export interface Stream {
  readonly name: string
  readonly days: ReadonlyArray<string>
}

export type Named =
  | { readonly ok: true; readonly days: ReadonlyArray<string>; readonly until: string; readonly sharedPicture: boolean }
  | { readonly ok: false; readonly reason: string }

/**
 * Every day and stream the PDFs show between two dates, as `date|KEY`.
 *
 * A picture is named by the streams whose listed days (in that PDF's year) all carry it:
 * - one meaning (one stream, or one listed twice): every day of the picture is that stream's;
 * - several meanings (Goes draws a home's green container and the shared GFT container with one
 *   picture): each day of the picture is exactly the streams among those that the page lists on
 *   that day, and a day none of them lists fails. Never wider than the page;
 *   A stream that another picture names alone is not one of them when its days all fall on another of the picture's
 *   streams, as far as the page lists that one: Borsele lists three days a stream, and at a home whose paper is always
 *   on a green day the green picture carries all three paper days, though paper has its own picture;
 * - none: a day is named by the one stream the page lists on it (or by several, when each of them
 *   carries the picture on every listed day); anything else fails.
 * A stream only partly drawn with a picture (a grey day that also shows the GFT icon) never names it.
 * A picture is named per PDF: a day takes the meaning its own PDF's year gives the picture, and only where that
 * year gives none, the nearest other year's that does (an earlier one first at the same distance: a next year's PDF
 * is read with the names learned from this year's), whatever order the PDFs come in. One year
 * never renames another's days: Goes draws a home's green container and the shared GFT container with one picture,
 * and a home moved to the shared container has one meaning in next year's PDF and two in this year's.
 * Where some picture is not named by one meaning, nothing can name its days past the page's last
 * listed day, so the comparison stops there (`until`).
 * A picture on the page's struck-out days only marks a moved collection's old day: not a collection.
 * A collection the page moved into another year (`acrossYears`: 1 January's, to 30 December) is in no PDF: the old
 * day's year does not hold the new day, and the new day's own PDF leaves it out. The page alone names it.
 */
export const nameDays = (
  pdfs: ReadonlyArray<Pdf>,
  streams: ReadonlyArray<Stream>,
  cancelled: ReadonlyArray<string>,
  from: string,
  to: string,
  acrossYears: ReadonlyArray<Stream> = []
): Named => {
  type Meaning = { readonly single: string } | { readonly multi: ReadonlyArray<Stream> }
  const byYear = new Map<number, Map<string, Meaning>>()
  const lastListed = streams.flatMap((st) => st.days).reduce((a, b) => (a > b ? a : b), from)
  const cancelledOnly = new Set<string>()
  for (const pdf of pdfs) {
    const ofYear = byYear.get(pdf.year) ?? new Map<string, Meaning>()
    byYear.set(pdf.year, ofYear)
    const coveringBy = new Map<string, ReadonlyArray<Stream>>()
    for (const picture of new Set(pdf.days.map((d) => d.picture))) {
      const own = pdf.days.filter((d) => d.picture === picture).map((d) => d.date)
      const listedSpan = own.filter((day) => day >= from && day <= lastListed)
      if (listedSpan.length > 0 && listedSpan.every((day) => cancelled.includes(day))) cancelledOnly.add(picture)
      coveringBy.set(picture, streams
        .map((s) => ({ name: s.name, days: s.days.filter((day) => day.startsWith(String(pdf.year))) }))
        .filter((s) => s.days.length > 0 && s.days.every((day) => own.includes(day))))
    }
    const alone = new Set([...coveringBy.values()].map((all) => new Set(all.map((s) => keyOf(s.name)))).filter((keys) => keys.size === 1).flatMap((keys) => [...keys]))
    for (const [picture, all] of coveringBy) {
      // The streams this picture must name: those no other picture names alone.
      const needed = all.filter((s) => !alone.has(keyOf(s.name)))
      const elsewhere = (s: Stream) =>
        alone.has(keyOf(s.name)) && needed.length > 0 && s.days.every((day) => needed.some((o) => o.days.includes(day) || o.days.every((d) => d < day)))
      const covering = all.filter((s) => !elsewhere(s))
      const meanings = new Set(covering.map((s) => keyOf(s.name)))
      const [first] = covering
      const meaning: Meaning | undefined = meanings.size === 1 && first !== undefined
        ? { single: first.name }
        : meanings.size > 1
        ? { multi: streams.filter((s) => covering.some((c) => c.name === s.name)) }
        : undefined
      if (meaning !== undefined) ofYear.set(picture, meaning)
    }
  }
  // Another year's meaning, where a year gives none: the nearest year that gives one, an earlier year before a later
  // one at the same distance (a next year's PDF is read with this year's names). By year, never by PDF order.
  const carried = (year: number, picture: string): Meaning | undefined =>
    [...byYear.keys()]
      .filter((other) => other !== year && byYear.get(other)?.has(picture) === true)
      .sort((a, b) => Math.abs(a - year) - Math.abs(b - year) || a - b)
      .map((other) => byYear.get(other)?.get(picture))[0]
  const meaningOf = (year: number, picture: string) => byYear.get(year)?.get(picture) ?? carried(year, picture)
  const singleOf = (year: number, picture: string) => {
    const meaning = meaningOf(year, picture)
    return meaning !== undefined && "single" in meaning ? meaning.single : undefined
  }
  const inRange = pdfs.flatMap((pdf) =>
    pdf.days
      .filter((d) => d.date >= from && d.date <= to && !(cancelledOnly.has(d.picture) && meaningOf(pdf.year, d.picture) === undefined))
      .map((d) => ({ ...d, year: pdf.year }))
  )
  const pictureDays = (picture: string) => pdfs.flatMap((pdf) => pdf.days.filter((d) => d.picture === picture).map((d) => d.date))
  // Counts only, for the failure: how the picture's days relate to the page's streams.
  const shape = (picture: string) => {
    const own = pictureDays(picture)
    const top = streams
      .map((st) => ({ name: ORACLE_KEYS[st.name] ?? "other", shared: st.days.filter((day) => own.includes(day)).length, listed: st.days.length }))
      .sort((x, y) => y.shared - x.shared)
      .slice(0, 3)
    return `${own.length} days, ${own.filter((day) => cancelled.includes(day)).length} struck out, ` +
      `${pdfs.length} pdfs, ${streams.length} streams; most shared: ${top.map((t) => `${t.name} ${t.shared} of ${t.listed}`).join(", ")}`
  }
  const shared = new Set(inRange.filter((d) => singleOf(d.year, d.picture) === undefined).map((d) => d.picture))
  const until = shared.size > 0 && lastListed < to ? lastListed : to
  const named: Array<string> = acrossYears.flatMap((stream) =>
    stream.days.filter((day) => day >= from && day <= until).map((day) => `${day}|${keyOf(stream.name)}`))
  for (const d of inRange.filter((day) => day.date <= until)) {
    const name = singleOf(d.year, d.picture)
    if (name !== undefined) {
      named.push(`${d.date}|${keyOf(name)}`)
      continue
    }
    const meaning = meaningOf(d.year, d.picture)
    const sharing = meaning !== undefined && "multi" in meaning ? meaning.multi : undefined
    if (sharing !== undefined) {
      const keys = [...new Set(sharing.filter((st) => st.days.includes(d.date)).map((st) => keyOf(st.name)))]
      if (keys.length === 0) return { ok: false, reason: `pdf: an icon of a shared picture on a day none of its streams lists (${shape(d.picture)})` }
      named.push(...keys.map((key) => `${d.date}|${key}`))
      continue
    }
    const own = pictureDays(d.picture)
    const listing = streams.filter((st) => st.days.includes(d.date))
    const keys = [...new Set(listing.map((st) => keyOf(st.name)))]
    const allCarry = listing.every((st) => st.days.every((day) => own.includes(day)))
    if (keys.length === 1 || (keys.length > 1 && allCarry)) named.push(...keys.map((key) => `${d.date}|${key}`))
    else return { ok: false, reason: `pdf: an icon no stream on the page names (${shape(d.picture)}; ${keys.length} streams list the day)` }
  }
  return { ok: true, days: [...new Set(named)], until, sharedPicture: shared.size > 0 }
}
