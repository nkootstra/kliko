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
 * - none: a day is named by the one stream the page lists on it (or by several, when each of them
 *   carries the picture on every listed day); anything else fails.
 * A stream only partly drawn with a picture (a grey day that also shows the GFT icon) never names it.
 * Where some picture is not named by one meaning, nothing can name its days past the page's last
 * listed day, so the comparison stops there (`until`).
 * A picture on the page's struck-out days only marks a moved collection's old day: not a collection.
 */
export const nameDays = (
  pdfs: ReadonlyArray<Pdf>,
  streams: ReadonlyArray<Stream>,
  cancelled: ReadonlyArray<string>,
  from: string,
  to: string
): Named => {
  const names = new Map<string, string>()
  const multi = new Map<string, ReadonlyArray<Stream>>()
  const lastListed = streams.flatMap((st) => st.days).reduce((a, b) => (a > b ? a : b), from)
  const cancelledOnly = new Set<string>()
  for (const pdf of pdfs) {
    for (const picture of new Set(pdf.days.map((d) => d.picture))) {
      const own = pdf.days.filter((d) => d.picture === picture).map((d) => d.date)
      const listedSpan = own.filter((day) => day >= from && day <= lastListed)
      if (listedSpan.length > 0 && listedSpan.every((day) => cancelled.includes(day))) cancelledOnly.add(picture)
      const covering = streams
        .map((s) => ({ name: s.name, days: s.days.filter((day) => day.startsWith(String(pdf.year))) }))
        .filter((s) => s.days.length > 0 && s.days.every((day) => own.includes(day)))
      const meanings = new Set(covering.map((s) => keyOf(s.name)))
      const [first] = covering
      if (meanings.size === 1 && first !== undefined) {
        names.set(picture, first.name)
        multi.delete(picture)
      } else if (meanings.size > 1) {
        multi.set(picture, streams.filter((s) => covering.some((c) => c.name === s.name)))
        names.delete(picture)
      }
    }
  }
  const inRange = pdfs.flatMap((pdf) =>
    pdf.days.filter((d) => d.date >= from && d.date <= to && !(cancelledOnly.has(d.picture) && !names.has(d.picture) && !multi.has(d.picture)))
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
  const shared = new Set(inRange.filter((d) => !names.has(d.picture)).map((d) => d.picture))
  const until = shared.size > 0 && lastListed < to ? lastListed : to
  const named: Array<string> = []
  for (const d of inRange.filter((day) => day.date <= until)) {
    const name = names.get(d.picture)
    if (name !== undefined) {
      named.push(`${d.date}|${keyOf(name)}`)
      continue
    }
    const sharing = multi.get(d.picture)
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
