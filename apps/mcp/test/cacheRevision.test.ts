/**
 * Each SDK's `cacheRevision`: part of every cache key of its collectors (with the registry entry, see
 * `Collector.cacheVersion`), so answers stored under an older reading of the upstream are never read again.
 * A change to the sources that read the upstream must be a decision: either the same upstream answer can now
 * give another address or schedule (bump `cacheRevision` in the SDK's `src/Client.ts`), or it cannot (record the
 * new hash alone). `cacheRevisions.json` holds both per SDK; this test fails until it matches. A change to
 * failures only (`CollectorUnavailable` and its reason, retries, timeouts) never needs a bump: they are never
 * stored. A "not found" (`AddressNotFound`) is the one failure stored, for an hour and never served stale
 * (`ResponseCache`'s `notFoundFresh`), so a change to when an SDK answers it needs no bump either: the old
 * answers end within the hour.
 *
 * Not hashed: what never reaches a stored answer (`Config.ts`, `Retry.ts`, `errors.ts`, `index.ts`,
 * `Coverage.ts`, `Testing.ts`), the registry file, whose data the cache version holds itself, and the
 * `cacheRevision` line, so a bump changes only the recorded revision.
 */
import { assert, describe, it } from "@effect/vitest"
import { Registry as Burgerportaal } from "@kliko/burgerportaal"
import { Collector } from "@kliko/core"
import { Registry as DeAfvalApp } from "@kliko/deafvalapp"
import { Deployment } from "@kliko/opzet"
import { Tenant } from "@kliko/ximmio"
import * as Schema from "effect/Schema"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const root = join(import.meta.dirname, "../../..")
const recorded: Record<string, { readonly revision: number; readonly sources: string }> = JSON.parse(
  readFileSync(join(import.meta.dirname, "cacheRevisions.json"), "utf8")
)

const NOT_HASHED = new Set([
  "Config.ts",
  "Retry.ts",
  "errors.ts",
  "index.ts",
  "Coverage.ts",
  "Testing.ts",
  "Registry.ts",
  "Tenant.ts",
  "Deployment.ts"
])

const filesUnder = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })

/** The SHA-256 of every hashed source file of one SDK, by path relative to its `src`, in path order. */
export const sourcesHash = (sdk: string): string => {
  const src = join(root, "packages", sdk, "src")
  const hash = createHash("sha256")
  const files = filesUnder(src)
    .map((path) => relative(src, path))
    .filter((path) => path.endsWith(".ts") && !(NOT_HASHED.has(path)))
    .sort()
  // The revision's own line is not hashed: a bump changes the recorded revision only, not the recorded hash.
  for (const path of files) {
    const text = readFileSync(join(src, path), "utf8").replace(/^export const cacheRevision = \d+$/m, "export const cacheRevision")
    hash.update(`${path}\0${text}\0`)
  }
  return hash.digest("hex")
}

/** Every package that is an SDK: everything but the core and the locator. */
const sdks = readdirSync(join(root, "packages"))
  .filter((name) => !["core", "pdok"].includes(name) && statSync(join(root, "packages", name, "src")).isDirectory())
  .sort()

describe("cache revisions", () => {
  it("every SDK is recorded", () => {
    assert.deepStrictEqual(Object.keys(recorded).sort(), sdks)
  })

  it.each(sdks)("%s: its sources are recorded with its revision (bump cacheRevision if answers can change)", async (sdk) => {
    const { cacheRevision } = await import(`../../../packages/${sdk}/src/Client.ts`)
    const now = { revision: cacheRevision, sources: sourcesHash(sdk) }
    const record = (value: typeof now) => `record ${JSON.stringify(value)} for "${sdk}" in apps/mcp/test/cacheRevisions.json`
    assert.deepStrictEqual(
      now,
      recorded[sdk],
      now.revision !== recorded[sdk]?.revision
        ? `cacheRevision of ${sdk} is now ${now.revision}: ${record(now)}.`
        : `packages/${sdk}/src changed. If the same upstream answer can now give another address or schedule (a ` +
          `code table, a date rule, an address id format), bump cacheRevision in packages/${sdk}/src/Client.ts to ` +
          `${now.revision + 1} and ${record({ ...now, revision: now.revision + 1 })}; otherwise (errors only, which are ` +
          `never stored, never need a bump) ${record(now)}.`
    )
  })
})

describe("cache versions of the real registries", () => {
  /** The entry with one field of its encoded form replaced, decoded again with its own schema. */
  const changed = <S extends Schema.Codec<unknown, Record<string, unknown>, never, never>>(
    schema: S,
    entry: S["Type"],
    field: string,
    change: (value: unknown) => unknown
  ): S["Type"] => {
    const encoded = Schema.encodeSync(schema)(entry)
    return Schema.decodeUnknownSync(schema)({ ...encoded, [field]: change(encoded[field]) })
  }
  const withoutFirstKey = (value: unknown) => Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(1))
  const avri = Tenant.tenants.find((t) => t.id === "avri")!
  const hvc = Deployment.deployments.find((d) => d.id === "hvc")!
  const helmond = DeAfvalApp.entries[0]!
  const bar = Burgerportaal.entries[0]!

  it.each([
    ["a Ximmio tenant's put-out rules", () => [Collector.cacheVersion(1, Tenant.Tenant, avri), Collector.cacheVersion(1, Tenant.Tenant, changed(Tenant.Tenant, avri, "putOut", withoutFirstKey))]],
    ["a Ximmio tenant's host", () => [Collector.cacheVersion(1, Tenant.Tenant, avri), Collector.cacheVersion(1, Tenant.Tenant, changed(Tenant.Tenant, avri, "host", (h) => h === "https://wasteapi.ximmio.com" ? "https://wasteprod2api.ximmio.com" : "https://wasteapi.ximmio.com"))]],
    ["an Opzet deployment's title rules", () => [Collector.cacheVersion(1, Deployment.Deployment, hvc), Collector.cacheVersion(1, Deployment.Deployment, changed(Deployment.Deployment, hvc, "titles", () => [{ startsWith: "Papier door ", rule: "MOBILE_DROP_OFF" }]))]],
    ["an Opzet deployment's host", () => [Collector.cacheVersion(1, Deployment.Deployment, hvc), Collector.cacheVersion(1, Deployment.Deployment, changed(Deployment.Deployment, hvc, "host", () => "https://other.example.test"))]],
    ["a DeAfvalApp entry's codes", () => [Collector.cacheVersion(1, DeAfvalApp.Entry, helmond), Collector.cacheVersion(1, DeAfvalApp.Entry, changed(DeAfvalApp.Entry, helmond, "codes", withoutFirstKey))]],
    ["a BurgerPortaal entry's codes", () => [Collector.cacheVersion(1, Burgerportaal.Entry, bar), Collector.cacheVersion(1, Burgerportaal.Entry, changed(Burgerportaal.Entry, bar, "codes", withoutFirstKey))]],
    ["a BurgerPortaal entry's put-out rules", () => [Collector.cacheVersion(1, Burgerportaal.Entry, bar), Collector.cacheVersion(1, Burgerportaal.Entry, changed(Burgerportaal.Entry, bar, "putOut", (p) => ({ ...(p as object), byMunicipality: {} })))]]
  ] as const)("changing %s changes the collector's cache version", (_, versions) => {
    const [before, after] = versions()
    assert.notStrictEqual(after, before)
  })
})
