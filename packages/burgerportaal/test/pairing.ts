/**
 * For each stream Kliko leaves unmapped, which of the portal's own streams fall on its days: so a live run says
 * what an unknown code is in the portal's words ("RESTHB≈Restafval (52/52 days)"). Stream names and counts only,
 * never a day, an address or an id. The live test reports them as `unknownCodePairs`, never as `unknownPairs`,
 * which the nightly summary lists as unmapped labels, one row each.
 */
export interface Dated {
  readonly date: string
  readonly name: string
}

export const pairUnknown = (unknown: ReadonlyArray<Dated>, portal: ReadonlyArray<Dated>): ReadonlyArray<string> => {
  const codes = [...new Set(unknown.map((u) => u.name))].sort()
  return codes.flatMap((code) => {
    const days = new Set(unknown.filter((u) => u.name === code).map((u) => u.date))
    const labels = [...new Set(portal.filter((p) => days.has(p.date)).map((p) => p.name))]
    const counted = labels
      .map((label) => ({ label, n: new Set(portal.filter((p) => p.name === label && days.has(p.date)).map((p) => p.date)).size }))
      .sort((a, b) => b.n - a.n || (a.label < b.label ? -1 : 1))
    return counted.length === 0
      ? [`${code}≈nothing (0/${days.size} days)`]
      : counted.map(({ label, n }) => `${code}≈${label} (${n}/${days.size} days)`)
  })
}
