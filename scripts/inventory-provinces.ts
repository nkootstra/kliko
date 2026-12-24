import provinces from "../docs/inventory/provinces.json" with { type: "json" }
import { CoverageReport, Inventory } from "../packages/core/src/index.ts"

type MunicipalityRow = ReturnType<typeof Inventory.rows>[number]

export const provinceTotals = (rows: ReadonlyArray<MunicipalityRow>) => {
  const byCode = new Map(rows.map((row) => [row.research.code, row]))
  if (byCode.size !== rows.length) throw new Error("Duplicate municipality code in the inventory")
  const totals = Object.entries(provinces).map(([name, codes]) => {
    const members = codes.flatMap((code) => {
      const row = byCode.get(code)
      // The 2027 municipal boundary joins Wijdemeren to Hilversum in the same province.
      if (row === undefined && code === "1696" && rows.length === 341) return []
      if (row === undefined) throw new Error(`Missing municipality ${code} in the inventory`)
      byCode.delete(code)
      return [row]
    })
    return {
      name,
      municipalities: members.length,
      population: members.reduce((sum, row) => sum + row.research.population, 0),
      statuses: Inventory.counts(members)
    }
  })
  if (byCode.size > 0) throw new Error(`Municipalities without a province: ${[...byCode.keys()].join(", ")}`)
  return totals
}

/** Each province with its municipalities' research rows, for the README's list. */
export const provincesOf = (file: Inventory.File): ReadonlyArray<CoverageReport.Province> =>
  provinceTotals(Inventory.rows([], file)).map(({ name }) => {
    const codes = new Set(Object.entries(provinces).find(([province]) => province === name)?.[1])
    return { name, municipalities: file.rows.filter((row) => codes.has(row.code)) }
  })

const populationFormat = new Intl.NumberFormat("en-US")

const provinceTable = (rows: ReadonlyArray<MunicipalityRow>): string =>
  [
    "### Population by province",
    "",
    "Province boundaries come from [CBS StatLine 86247NED](https://www.cbs.nl/nl-nl/cijfers/detail/86247ned). The [2027 classification](https://www.cbs.nl/nl-nl/cijfers/detail/86438ned) joins Wijdemeren to Hilversum within Noord-Holland. Each population column counts all inhabitants in municipalities with that status.",
    "",
    "| Province | Municipalities | Inhabitants | Admitted | Partial | Future-dated | Upcoming unverified | Other unsupported |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...provinceTotals(rows).map(({ name, municipalities, population, statuses }) => {
      const registered = (["admitted", "partial", "future-dated", "upcoming-unverified"] as const).map((status) =>
        statuses.find(([rowStatus]) => rowStatus === status)?.[2] ?? 0)
      const other = population - registered.reduce((sum, people) => sum + people, 0)
      const cells = [municipalities, population, ...registered, other].map((n) => populationFormat.format(n))
      return `| ${name} | ${cells.join(" | ")} |`
    }),
    "",
    ""
  ].join("\n")

export const renderInventory = (
  page: string,
  entries: Parameters<typeof Inventory.rows>[0],
  file: Inventory.File
): string =>
  Inventory.replaceIn(page, entries, file).replace(
    "### Registered coverage and announced moves, by provider platform",
    (heading) => provinceTable(Inventory.rows(entries, file)) + heading
  )
