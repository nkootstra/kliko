import * as Arr from "effect/Array"

// Dates from docs/INVENTORY.md. Remove each reminder when the survey is recorded.
export const RECHECKS = [
  { code: "0957", name: "Roermond", after: "2026-12-28", survey: "MijnAfvalwijzer" },
  { code: "0845", name: "Sint-Michielsgestel", after: "2027-01-01", survey: "Opzet's afvalstoffendienst first, then MijnAfvalwijzer" }
]

export const recheckDue = (after: string, today: string): boolean => after < today

export const pendingRechecks = (codesUnderTest: ReadonlyArray<string>) =>
  Arr.filter(RECHECKS, (r) => !Arr.contains(codesUnderTest, r.code))
