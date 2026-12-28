/**
 * Compares Kliko with the Home Assistant and Domoticz reference integrations, reproducibly.
 *
 *   bun scripts/home-assistant.ts <clones>   rewrites docs/inventory/home-assistant.json from the clones,
 *                                             then docs/HOME-ASSISTANT.md
 *   bun scripts/home-assistant.ts            rewrites docs/HOME-ASSISTANT.md from the committed JSON
 *                                             (`bun run inventory` and `bun run home-assistant` run this)
 *
 * The clones are read as text only: never imported, built or run. Only keys, names, paths and lines are kept;
 * a dictionary's values (ids, company codes, API keys, URLs) are never read into the output, and the writer
 * refuses text shaped like an id or a key. The script stops if a clone is not at its pinned commit.
 *
 * Pinned commits (26 December 2026). To make the clones:
 *
 *   mkdir clones && cd clones
 *   git clone https://github.com/xirixiz/homeassistant-afvalwijzer xirixiz
 *   git -C xirixiz checkout 22298bd39196b2fdbbb571a48a9df8ea3d4461b3
 *   git clone https://github.com/mampfes/hacs_waste_collection_schedule mampfes-master
 *   git -C mampfes-master checkout 84a9b937f62640a26bd675a3436a29110810bd38
 *   git clone --branch release/3.0.0 https://github.com/mampfes/hacs_waste_collection_schedule mampfes-3
 *   git -C mampfes-3 checkout 4a8a9323082f117ac8f73e950af1af578daeec95
 *   git clone https://github.com/jvanderzande/GarbageCalendar garbagecalendar
 *   git -C garbagecalendar checkout 463fa9b491fe4b18e951c1fa90e21817f2a1b05d
 *   git clone https://github.com/pippyn/Home-Assistant-Sensor-Afvalbeheer pippyn
 *   git -C pippyn checkout d4d1b6cd733511b4895406cc3108f47805cb32b8
 *   git clone https://github.com/GraafG/assen-afvalmonitor graafg
 *   git -C graafg checkout b071daf0552b000b3b607ff11c12892c87e5a8d5
 *
 * The same commits are in REPOS (scripts/home-assistant-extract.ts). Update both together.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Schema from "effect/Schema"
import { Inventory } from "../packages/core/src/index.ts"
import { extractKeys, FILES, type Files, mapKeys, REPOS, type RepoName } from "./home-assistant-extract.ts"
import { DATA, type Data, DataFromJson, dataJson, PAGE, render, RESEARCH, ResearchFromJson } from "./home-assistant-page.ts"
import { entries } from "./registries.ts"

const INVENTORY = "docs/inventory/municipalities.json"

/** The commit a clone's HEAD points at, read from .git as text. */
const headOf = Effect.fn("headOf")(function*(dir: string) {
  const fs = yield* FileSystem.FileSystem
  const head = (yield* fs.readFileString(`${dir}/.git/HEAD`)).trim()
  if (!head.startsWith("ref: ")) return head
  const ref = head.slice("ref: ".length)
  if (yield* fs.exists(`${dir}/.git/${ref}`)) return (yield* fs.readFileString(`${dir}/.git/${ref}`)).trim()
  const packed = yield* fs.readFileString(`${dir}/.git/packed-refs`)
  return packed.split("\n").find((l) => l.endsWith(` ${ref}`))?.split(" ")[0] ?? ""
})

const readRepo = Effect.fn("readRepo")(function*(root: string, repo: RepoName) {
  const fs = yield* FileSystem.FileSystem
  const dir = `${root}/${repo}`
  const pinned = REPOS.find((r) => r.name === repo)?.commit
  const head = yield* headOf(dir)
  if (head !== pinned) return yield* Effect.die(`${dir} is at ${head}, not the pinned ${pinned}`)
  const files = new Map<string, string>()
  for (const path of FILES[repo].paths) files.set(path, yield* fs.readFileString(`${dir}/${path}`))
  for (const sub of FILES[repo].dirs) {
    if (!(yield* fs.exists(`${dir}/${sub}`))) continue
    for (const name of (yield* fs.readDirectory(`${dir}/${sub}`)).toSorted()) {
      const path = `${sub}/${name}`
      if ((yield* fs.stat(`${dir}/${path}`)).type === "File") files.set(path, yield* fs.readFileString(`${dir}/${path}`))
    }
  }
  return files satisfies Files
})

const extract = Effect.fn("extract")(function*(root: string, file: Inventory.File) {
  const files = yield* Effect.all({
    xirixiz: readRepo(root, "xirixiz"),
    "mampfes-master": readRepo(root, "mampfes-master"),
    "mampfes-3": readRepo(root, "mampfes-3"),
    garbagecalendar: readRepo(root, "garbagecalendar"),
    pippyn: readRepo(root, "pippyn"),
    graafg: readRepo(root, "graafg")
  })
  const keys = extractKeys(files)
  const { mapped, platforms, skipped, unmapped } = mapKeys(keys, entries, file)
  const ids = new Map<string, string>()
  const references: Record<string, Data["references"][string]> = {}
  const idOf = (k: (typeof keys)[number]) => {
    const at = `${k.repo} ${k.path}:${k.line} ${k.key}`
    const known = ids.get(at)
    if (known !== undefined) return known
    const id = `${k.repo}#${ids.size + 1}`
    ids.set(at, id)
    references[id] = [k.repo, k.path, k.line, k.key, k.platform, k.status]
    return id
  }
  const municipalities: Record<string, { named?: Array<string>; collector?: Array<string> }> = {}
  for (const m of mapped) {
    const id = idOf(m.key)
    for (const code of m.codes) {
      const entry = municipalities[code] ?? {}
      const list = entry[m.basis] ?? []
      if (!list.includes(id)) list.push(id)
      entry[m.basis] = list
      municipalities[code] = entry
    }
  }
  const byPlatform: Record<string, Array<string>> = {}
  for (const [platform, key] of platforms) (byPlatform[platform] ??= []).push(idOf(key))
  const sortedMunicipalities = Object.fromEntries(Object.entries(municipalities).toSorted(([a], [b]) => a.localeCompare(b)))
  return {
    about: "Dutch provider keys in six reference integrations at pinned commits, mapped to CBS codes (named: the key names the municipality; collector: the key names a regional collector that serves it; platforms: keys for a platform that finds the municipality from the address; skipped: keys that reach no municipality, by reason). Keys and names only. Generated by scripts/home-assistant.ts.",
    repos: REPOS.map(({ name, url, ref, commit }) => ({ name, url, ref, commit })),
    references,
    platforms: byPlatform,
    municipalities: sortedMunicipalities,
    skipped: Object.fromEntries(
      [...new Set(skipped.map(([reason]) => reason))].toSorted().map((reason) => [
        reason,
        [...new Set(skipped.filter(([r]) => r === reason).map(([, k]) => `${k.repo}: ${k.key}`))].toSorted()
      ])
    ),
    unmapped: [...new Set(unmapped.map((k) => `${k.repo}: ${k.key}`))].toSorted()
  } satisfies Data
})

const program = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const file = yield* Schema.decodeUnknownEffect(Inventory.FileFromJson)(yield* fs.readFileString(INVENTORY))
  const root = process.argv[2]
  if (root !== undefined) {
    const text = dataJson(yield* extract(root, file))
    yield* fs.writeFileString(DATA, text)
    yield* Console.log(`${DATA} written`)
  }
  const data = yield* Schema.decodeUnknownEffect(DataFromJson)(yield* fs.readFileString(DATA))
  const research = yield* Schema.decodeUnknownEffect(ResearchFromJson)(yield* fs.readFileString(RESEARCH))
  const page = render(data, entries, file, research)
  const before = (yield* fs.exists(PAGE)) ? yield* fs.readFileString(PAGE) : ""
  if (page === before) return yield* Console.log(`${PAGE} is up to date`)
  yield* fs.writeFileString(PAGE, page)
  yield* Console.log(`${PAGE} rewritten`)
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
