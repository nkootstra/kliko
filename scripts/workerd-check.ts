/**
 * Runs the SDKs inside workerd, the runtime Cloudflare deploys to, with no
 * network: `apps/mcp/test/workerd/harness.ts` makes every call, and workerd
 * sends every outbound request to `fixtures.ts` (the SDKs' own in-memory
 * upstreams, at the fake postcode 0000ZZ, plus misbehaving bodies).
 *
 *   bun run test:workerd
 *
 * Uses the Worker's compatibility date and flags. Exits non-zero when any
 * case fails. Prints case names, counts and error tags only.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import workerd from "workerd"

const COMPATIBILITY_DATE = "2026-11-24"
const COMPATIBILITY_FLAGS = ["nodejs_compat"]
const here = join(import.meta.dir, "..", "apps", "mcp", "test", "workerd")
const dir = await mkdtemp(join(tmpdir(), "kliko-workerd-"))

const bundle = async (entry: string, out: string) => {
  const result = await Bun.build({ entrypoints: [join(here, entry)], target: "browser", format: "esm", minify: false })
  if (!result.success) throw new Error(result.logs.map(String).join("\n"))
  const [output] = result.outputs
  if (output === undefined) throw new Error(`nothing bundled from ${entry}`)
  await writeFile(join(dir, out), await output.text())
}

await Promise.all([bundle("harness.ts", "harness.js"), bundle("fixtures.ts", "fixtures.js")])

const port = 18_000 + Math.floor(Math.random() * 1_000)
const worker = (module: string, extra = "") => `(
  modules = [(name = "${module}", esModule = embed "${module}")],
  compatibilityDate = "${COMPATIBILITY_DATE}",
  compatibilityFlags = [${COMPATIBILITY_FLAGS.map((f) => `"${f}"`).join(", ")}],
  ${extra}
)`
await writeFile(
  join(dir, "config.capnp"),
  `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "harness", worker = ${worker("harness.js", `globalOutbound = "fixtures",`)}),
    (name = "fixtures", worker = ${worker("fixtures.js")}),
  ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "harness")],
);
`
)

const server = Bun.spawn([workerd, "serve", join(dir, "config.capnp"), "--verbose"], { stdout: "inherit", stderr: "inherit" })

const waitUntilUp = async (deadline: number): Promise<void> => {
  const up = await fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false)
  if (up) return
  if (Date.now() > deadline) throw new Error("workerd did not start")
  await Bun.sleep(200)
  return waitUntilUp(deadline)
}

const exitCode = await waitUntilUp(Date.now() + 30_000)
  .then(() => fetch(`http://127.0.0.1:${port}/run`))
  .then((response) => response.text())
  .then((body) => {
    const results = body.trim().split("\n").map((line) => JSON.parse(line) as { name: string; ok: boolean; detail: string })
    for (const r of results) console.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}: ${r.detail}`)
    const failed = results.filter((r) => !r.ok).length
    console.log(`\n${results.length - failed} of ${results.length} workerd cases passed (workerd ${COMPATIBILITY_DATE}, ${COMPATIBILITY_FLAGS.join(", ")})`)
    return failed === 0 ? 0 : 1
  })
  .catch((error: unknown) => {
    console.error(String(error))
    return 1
  })
  .finally(() => {
    server.kill()
    return rm(dir, { recursive: true, force: true })
  })

process.exit(exitCode)
