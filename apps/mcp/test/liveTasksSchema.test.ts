/**
 * The maintenance snapshot (`live-tasks.json`) against its checked-in JSON Schema (`.github/live-tasks.schema.json`):
 * the output of `maintenanceSnapshot` in every shape a night can take, and the snapshots written before the fields
 * added within version 1, must all validate; every key the output holds must be described; and the schema must stay
 * open (unknown verdicts and keys are allowed), as `.github/live-check.md`'s compatibility rule says.
 */
import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { maintenanceSnapshot, type PriorRun, summarise } from "../../../scripts/live-summary.ts"

type JsonSchema = { readonly [key: string]: unknown }
const schemaText = readFileSync(new URL("../../../.github/live-tasks.schema.json", import.meta.url), "utf8")
const schema: JsonSchema = JSON.parse(schemaText)

const ANNOTATIONS = new Set(["$schema", "$id", "title", "description"])
const typeOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const asSchema = (value: unknown): JsonSchema => (isObject(value) ? value : {})

/**
 * The JSON Schema 2020-12 keywords this schema uses, validated as the specification says; any other keyword throws,
 * so the schema cannot gain one this check would silently pass. Returns each violation's path.
 */
const validate = (node: JsonSchema, value: unknown, path = "$"): ReadonlyArray<string> => {
  const errors: Array<string> = []
  for (const [key, rule] of Object.entries(node)) {
    if (ANNOTATIONS.has(key) || key === "$defs") continue
    switch (key) {
      case "$ref": {
        const name = String(rule).replace(/^#\/\$defs\//, "")
        errors.push(...validate(asSchema(asSchema(schema["$defs"])[name]), value, path))
        break
      }
      case "type": {
        const types: ReadonlyArray<unknown> = Array.isArray(rule) ? rule : [rule]
        const actual = typeOf(value)
        if (!types.includes(actual) && !(actual === "integer" && types.includes("number"))) errors.push(`${path}: type ${actual}, not ${types.join(" or ")}`)
        break
      }
      case "const":
        if (value !== rule) errors.push(`${path}: not ${JSON.stringify(rule)}`)
        break
      case "enum":
        if (!(Array.isArray(rule) && rule.includes(value))) errors.push(`${path}: not one of ${JSON.stringify(rule)}`)
        break
      case "pattern":
        if (typeof value === "string" && !new RegExp(String(rule), "u").test(value)) errors.push(`${path}: does not match ${String(rule)}`)
        break
      case "minimum":
        if (typeof value === "number" && value < Number(rule)) errors.push(`${path}: below ${String(rule)}`)
        break
      case "required":
        if (isObject(value) && Array.isArray(rule)) for (const name of rule) if (!(String(name) in value)) errors.push(`${path}: lacks ${String(name)}`)
        break
      case "properties":
        if (isObject(value)) for (const [name, sub] of Object.entries(asSchema(rule))) if (name in value) errors.push(...validate(asSchema(sub), value[name], `${path}.${name}`))
        break
      case "items":
        if (Array.isArray(value)) value.forEach((item, i) => errors.push(...validate(asSchema(rule), item, `${path}[${i}]`)))
        break
      case "anyOf":
        if (Array.isArray(rule) && !rule.some((sub) => validate(asSchema(sub), value, path).length === 0)) errors.push(`${path}: matches no alternative`)
        break
      default:
        throw new Error(`${path}: the schema uses "${key}", which this check does not implement`)
    }
  }
  return errors
}

/** Every key path the value holds (array items as `[]`), to compare with the paths the schema describes. */
const keyPaths = (value: unknown, path = "$"): ReadonlyArray<string> =>
  Array.isArray(value) ? value.flatMap((item) => keyPaths(item, `${path}[]`))
  : isObject(value) ? Object.entries(value).flatMap(([key, sub]) => [`${path}.${key}`, ...keyPaths(sub, `${path}.${key}`)])
  : []
const described = (node: JsonSchema, path = "$"): ReadonlyArray<string> => {
  const resolved = typeof node["$ref"] === "string" ? asSchema(asSchema(schema["$defs"])[node["$ref"].replace(/^#\/\$defs\//, "")]) : node
  const props = Object.entries(asSchema(resolved["properties"])).flatMap(([key, sub]) => [`${path}.${key}`, ...described(asSchema(sub), `${path}.${key}`)])
  const items = resolved["items"] === undefined ? [] : described(asSchema(resolved["items"]), `${path}[]`)
  return [...props, ...items]
}

const assertion = (fullName: string, status: string, message = "private detail", ancestorTitles?: ReadonlyArray<string>, title?: string) =>
  ({ fullName, status, failureMessages: [message], ...(ancestorTitles === undefined || title === undefined ? {} : { ancestorTitles, title }) })
const night = (pkg: string, assertions: ReadonlyArray<ReturnType<typeof assertion>>, unfinished: ReadonlyArray<string> = []) => {
  const results = { testResults: [{ name: `/repo/packages/${pkg}/test/live.test.ts`, assertionResults: assertions }], unfinished }
  return { summary: summarise(results, [], 42, 6).markdown, results }
}

/** Snapshots of every shape the workflow can write: run one after another, each reading the ones before. */
const outputs = (() => {
  const nights = [
    night("opzet", [assertion("live: Testdorp", "failed"), assertion("live: zrd zrd: Teststad 12", "failed", "x", ["live", "zrd"], "zrd: Teststad 12"), assertion("live: due", "failed", "AssertionError: due: x")]),
    { summary: "", results: undefined },
    night("rd4", [assertion("live: Testdorp", "failed", "SampleShort: refused by PDOK: HTTP 429")], ["burgerportaal"]),
    // Passing, with an earlier check skipped: incomplete, the task carried.
    night("opzet", [assertion("live: Testdorp", "passed"), assertion("live: due", "skipped")]),
    { ...night("opzet", [assertion("live: Testdorp", "passed"), assertion("live: due", "passed")]), results: {
      testResults: [
        { name: "/repo/packages/opzet/test/live.test.ts", assertionResults: [assertion("live: Testdorp", "passed"), assertion("live: due", "passed"), assertion("live: zrd zrd: Teststad 12", "passed")] },
        { name: "/repo/packages/rd4/test/live.test.ts", assertionResults: [assertion("live: Testdorp", "passed")] }
      ],
      unfinished: []
    } }
  ]
  const out: Array<ReturnType<typeof maintenanceSnapshot>> = [
    maintenanceSnapshot("", "100", undefined),
    maintenanceSnapshot("", "100", [{ run: "99", text: "{" }]),
    // A newer run that kept no snapshot, above one that was read.
    maintenanceSnapshot("", "100", [{ run: "99", text: undefined, absent: true }, { run: "98", text: JSON.stringify(maintenanceSnapshot("", "98", [])) }]),
    // A label that names no valid package.
    maintenanceSnapshot("# Live check: FAILED\n\n## Failed\n\n- ../bad: live: Testdorp\n", "100", [], 42, 6, undefined, 130)
  ]
  let history: Array<PriorRun> = []
  nights.forEach(({ summary, results }, i) => {
    const run = String(101 + i)
    // The issue as asked: open, none open, or not asked (left out).
    const snapshot = maintenanceSnapshot(summary, run, history, 42, 6, results, [130, null, undefined][i % 3])
    out.push(snapshot)
    history = [{ run, text: JSON.stringify(snapshot) }, ...history]
  })
  return out
})()

describe("live-tasks.json against .github/live-tasks.schema.json", () => {
  it("validates the snapshot of every kind of night", () => {
    const kinds = new Set(outputs.map((s) => s.status))
    assert.deepStrictEqual([...new Set(outputs.flatMap((s) => s.previous.problems.map((p) => p.problem)))].sort(), ["absent", "unlisted", "unreadable"])
    assert.deepStrictEqual([...kinds].sort(), ["failed", "incomplete", "passed"])
    assert.isTrue(outputs.some((s) => s.tasks.some((t) => t.rerun !== null)) && outputs.some((s) => s.tasks.some((t) => !t.rechecked)))
    for (const snapshot of outputs) assert.deepStrictEqual(validate(schema, JSON.parse(JSON.stringify(snapshot))), [], snapshot.run)
  })

  it("describes each status as the writer gives it", () => {
    // A failing night lists the checks it did not judge as not rechecked; a passing one may have skipped checks with no open task.
    const night = (pkg: string) => {
      const results = { testResults: [{ name: `/repo/packages/${pkg}/test/live.test.ts`, assertionResults: [assertion("live: Testdorp", "failed")] }], unfinished: [] }
      return { summary: summarise(results, [], 42, 6).markdown, results }
    }
    const rova = night("rova")
    const opzet = night("opzet")
    const failed = maintenanceSnapshot(opzet.summary, "102", [{ run: "101", text: JSON.stringify(maintenanceSnapshot(rova.summary, "101", [], 42, 6, rova.results)) }], 42, 6, opzet.results)
    assert.strictEqual(failed.status, "failed")
    assert.deepStrictEqual(failed.tasks.map((t) => [t.package, t.rechecked]), [["opzet", true], ["rova", false]], "a failed night that did not run every check")
    assert.deepStrictEqual(validate(schema, JSON.parse(JSON.stringify(failed))), [])
    const status = JSON.parse(schemaText).properties.status.description as string
    assert.notMatch(status, /(?:passed|failed): every check ran/)
    assert.include(status, "listed as not rechecked")
    assert.include(status, "earlier tasks are known")
  })

  it("describes every key the snapshot holds", () => {
    const known = new Set(described(schema))
    const held = new Set(outputs.flatMap((s) => keyPaths(JSON.parse(JSON.stringify(s)))))
    assert.deepStrictEqual([...held].filter((p) => !known.has(p)), [], "a new field needs its place in the schema")
  })

  it("still validates the snapshots written before the fields added within version 1", () => {
    // The shape run 51236360417 and 51499206615 wrote (no previous, rechecked, lastRechecked, rerun, docs or issue).
    const before = {
      version: 1, run: "51499206615", status: "failed", seed: 148142354, samples: 6,
      tasks: [{ id: "Failing | rova: live: every served municipality ROVA: Testdorp", firstRun: "51236360417", verdict: "Failing", package: "rova", check: "live: every served municipality ROVA: Testdorp" }]
    }
    assert.deepStrictEqual(validate(schema, before), [])
    // Task shapes as the real artifacts of runs 51236360417 and 51499206615 hold them (scrubbed test names), and a
    // package whose name has a digit.
    const real = [
      "Failing | opzet: live: every served municipality spaarnelanden { id: 'spaarnelanden', …(#) }: { code: '#', name: 'Haarlem' }",
      "Failing | amsterdam: live: Amsterdam's own answers the planned-runs table is still empty (due: compare with real dates once it fills)",
      "Due | rova: live: left out until ROVA answers again Oost Gelre: due once ROVA answers its addresses again",
      "Failing | ximmio: live: every served municipality { id: 'meerlanden', …(#) }: { code: '#', name: 'Diemen' }",
      "Failing | rd4: live: every served municipality Testdorp"
    ].map((id) => {
      const [verdict = "", label = ""] = id.split(" | ")
      const split = label.indexOf(": ")
      return { id, firstRun: "51236360417", verdict, package: label.slice(0, split), check: label.slice(split + 2) }
    })
    assert.deepStrictEqual(validate(schema, { ...before, tasks: real }), [])
    // And as #384 carries them on: every shape survives being read back.
    const carried = maintenanceSnapshot("", "51600000000", [{ run: "51499206615", text: JSON.stringify({ ...before, tasks: real }) }])
    assert.lengthOf(carried.tasks, real.length)
    assert.deepStrictEqual(validate(schema, JSON.parse(JSON.stringify(carried))), [])
    assert.deepStrictEqual(validate(schema, { version: 1, run: "51304589206", status: "incomplete", tasks: [] }), [])
  })

  it("stays open: an unknown verdict and an unknown key are valid", () => {
    const task = outputs.flatMap((s) => s.tasks)[0]
    assert.deepStrictEqual(validate(schema, { version: 1, run: "1", status: "failed", later: true, tasks: [{ ...task, verdict: "Stale", later: 1 }] }), [])
    assert.notInclude(schemaText, "additionalProperties")
  })

  it("rejects what a version-1 reader cannot take", () => {
    const valid = JSON.parse(JSON.stringify(outputs[3]))
    const task = valid.tasks[0]
    const cases: ReadonlyArray<readonly [string, unknown]> = [
      ["no tasks", { ...valid, tasks: undefined }],
      ["another version", { ...valid, version: 2 }],
      ["an unknown status", { ...valid, status: "partial" }],
      ["a numeric run", { ...valid, run: 101 }],
      ["a digit in a check", { ...valid, tasks: [{ ...task, check: "live: Teststraat 12" }] }],
      ["a rerun a shell would read", { ...valid, tasks: [{ ...task, rerun: "live > $(id)" }] }],
      ["docs outside packages/", { ...valid, tasks: [{ ...task, docs: { readme: "../README.md", verification: "packages/opzet/VERIFICATION.md" } }] }],
      ["an unknown problem", { ...valid, previous: { run: null, complete: false, problems: [{ run: null, problem: "gone" }] } }]
    ]
    for (const [name, value] of cases) assert.isNotEmpty(validate(schema, value), name)
    assert.throws(() => validate({ ...schema, additionalProperties: false }, valid), /does not implement/)
  })
})
