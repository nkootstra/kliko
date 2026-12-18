/**
 * Each SDK's `cacheRevision`: part of every cache key of its collectors (with the registry entry, see
 * `Collector.cacheVersion`), so answers stored under an older reading of the upstream are never read again.
 * A change to the sources that read the upstream must be a decision: either the same upstream answer can now
 * give another address or schedule (bump `cacheRevision` in the SDK's `src/Client.ts`), or it cannot (record the
 * new hash alone). `cacheRevisions.json` holds both per SDK; this test fails until it matches.
 *
 * Not hashed: what never reaches a stored answer (`Config.ts`, `Retry.ts`, `errors.ts`, `index.ts`,
 * `Coverage.ts`, `Testing.ts`) and the registry file, whose data the cache version holds itself.
 */
import { assert, describe, it } from "@effect/vitest"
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
  for (const path of files) hash.update(`${path}\0${readFileSync(join(src, path), "utf8")}\0`)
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
    assert.deepStrictEqual(
      now,
      recorded[sdk],
      `packages/${sdk}/src changed. If the same upstream answer can now give another address or schedule (a code ` +
        `table, a date rule, an address id format), bump cacheRevision in packages/${sdk}/src/Client.ts; then ` +
        `record ${JSON.stringify(now)} for "${sdk}" in apps/mcp/test/cacheRevisions.json.`
    )
  })
})
