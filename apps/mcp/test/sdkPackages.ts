/**
 * The provider SDK packages: every directory under `packages/` with a `src`, except core and PDOK. A list in a test
 * or the workerd harness that must name every SDK is checked against this, so a new SDK cannot be left out of it.
 */
import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"

export const root = join(import.meta.dirname, "../../..")

export const sdkPackages = (): ReadonlyArray<string> =>
  readdirSync(join(root, "packages"))
    .filter((name) => !["core", "pdok"].includes(name) && statSync(join(root, "packages", name, "src"), { throwIfNoEntry: false })?.isDirectory() === true)
    .sort()
