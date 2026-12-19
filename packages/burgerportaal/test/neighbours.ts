/**
 * The live test's neighbour rules, kept apart so they run offline too
 * (`neighbours.test.ts`): every organisation that serves a municipality names
 * neighbours it does not collect for, and each sampled neighbour address is
 * refused, either as not found or as placed in a municipality the collector
 * does not serve. Test-only.
 */

export interface Neighbour {
  readonly code: string
  readonly name: string
}

/** The collectors that serve something but name no neighbour: the live test fails while any is left. */
export const missingNeighbours = (
  serving: ReadonlyArray<string>,
  table: Readonly<Record<string, ReadonlyArray<Neighbour>>>
): ReadonlyArray<string> => [...new Set(serving)].filter((id) => (table[id] ?? []).length === 0)

/** The wording `toCollector` gives an address BurgerPortaal places in a municipality the collector does not serve (its reason is `outOfArea`). */
export const NOT_SERVED = "the address is in a municipality this collector does not serve"

/**
 * One neighbour lookup's verdict, from the error alone (a success is "found", never printed):
 * "refused" when the address is not found or not served here (`reason` `outOfArea`), otherwise the error's tag, with a
 * `CollectorUnavailable`'s detail (fixed words from `Upstream`: the operation and "timeout", "network",
 * "HTTP <status>" or "unreadable response", never a body or an address).
 */
export const neighbourVerdict = (error: unknown): string => {
  if (typeof error !== "object" || error === null || !("_tag" in error)) return "error"
  const tag = String(error._tag)
  if (tag === "AddressNotFound") return "refused"
  const detail = "detail" in error ? String(error.detail) : undefined
  if (tag === "CollectorUnavailable" && "reason" in error && error.reason === "outOfArea") return "refused"
  return tag === "CollectorUnavailable" && detail !== undefined ? `${tag} (${detail})` : tag
}
