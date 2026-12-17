/**
 * What Kliko tells a unit the portal can't find (`no unit list`), against what the portal shows its bare number:
 * fixed words and counts only, never a day, an address or an id. Days are `date|type` keys, both sides mapped the
 * same way (Kliko's types; the portal's names through `ORACLE_LABELS`).
 */
import { Testing } from "@kliko/core"

/**
 * - `bare number opens no calendar`: the portal shows the bare number nothing to compare;
 * - `Kliko unavailable, bare number has n days`: Kliko lists no day for the unit;
 * - `same as the bare number (n days)`, or `differs from the bare number: …` (days missing in Kliko, days extra).
 */
export const bareVerdict = (kliko: ReadonlyArray<string> | undefined, bareNumber: ReadonlyArray<string> | undefined): string => {
  if (bareNumber === undefined) return "bare number opens no calendar"
  if (kliko === undefined) return `Kliko unavailable, bare number has ${bareNumber.length} days`
  const compared = Testing.compareDays(bareNumber, kliko)
  return compared === "same" ? `same as the bare number (${bareNumber.length} days)` : `${compared.replace(/^differs:/, "differs from the bare number: ")}`
}
