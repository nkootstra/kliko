/**
 * Every provider registry's coverage entries, in one list: what `bun run coverage` renders into the README,
 * what `bun run inventory` joins with the research file, and what their tests check against.
 * Adding a platform means one line here.
 */
import type { CoverageReport } from "../packages/core/src/index.ts"
import { Coverage as MawCoverage } from "../packages/mijnafvalwijzer/src/index.ts"
import { Coverage as OpzetCoverage } from "../packages/opzet/src/index.ts"
import { Coverage as AmsterdamCoverage } from "../packages/amsterdam/src/index.ts"
import { Coverage as CirculusCoverage } from "../packages/circulus/src/index.ts"
import { Coverage as Rd4Coverage } from "../packages/rd4/src/index.ts"
import { Coverage as DeAfvalAppCoverage } from "../packages/deafvalapp/src/index.ts"
import { Coverage as AfvalinfolijnCoverage } from "../packages/afvalinfolijn/src/index.ts"
import { Coverage as IradoCoverage } from "../packages/irado/src/index.ts"
import { Coverage as ICalendarCoverage } from "../packages/icalendar/src/index.ts"
import { Coverage as ReinisCoverage } from "../packages/reinis/src/index.ts"
import { Coverage as BurgerportaalCoverage } from "../packages/burgerportaal/src/index.ts"
import { Coverage as OmrinCoverage } from "../packages/omrin/src/index.ts"
import { Coverage as MijnAfvalhulpCoverage } from "../packages/mijnafvalhulp/src/index.ts"
import { Coverage as MontferlandCoverage } from "../packages/montferland/src/index.ts"
import { Coverage as StraatbeeldCoverage } from "../packages/straatbeeld/src/index.ts"
import { Coverage as KlikoGroepCoverage } from "../packages/klikogroep/src/index.ts"
import { Coverage as RovaCoverage } from "../packages/rova/src/index.ts"
import { Coverage as XimmioCoverage } from "../packages/ximmio/src/index.ts"

export const entries: ReadonlyArray<CoverageReport.Entry> = [
  ...XimmioCoverage.entries,
  ...OpzetCoverage.entries,
  ...MawCoverage.entries,
  ...RovaCoverage.entries,
  ...CirculusCoverage.entries,
  ...AmsterdamCoverage.entries,
  ...Rd4Coverage.entries,
  ...DeAfvalAppCoverage.entries,
  ...AfvalinfolijnCoverage.entries,
  ...IradoCoverage.entries,
  ...ReinisCoverage.entries,
  ...BurgerportaalCoverage.entries,
  ...OmrinCoverage.entries,
  ...MijnAfvalhulpCoverage.entries,
  ...ICalendarCoverage.entries,
  ...MontferlandCoverage.entries,
  ...StraatbeeldCoverage.entries,
  ...KlikoGroepCoverage.entries
]
