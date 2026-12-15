// expect-this-line: kliko/disable-reason (disable7 below disables the reason rule itself)
// The oxlint corpus: every line after an `// expect: <ids>` comment must report
// exactly those ids (`unused-directive` is oxlint's report of a disable comment
// that silences nothing), and no other line may report anything.
// apps/mcp/test/rules.test.ts runs it. Not application code: never imported.

// node: imports by their specifier (the regex scanner this replaced stripped
// string contents, so it never saw these), Node builtins with or without `node:`, and every module form.
// expect: kliko/node
import * as Fs from "node:fs"
// expect: kliko/node
import * as Path from "path"
// expect: kliko/node
import "fs/promises"
// expect: kliko/node
import { NodeRuntime } from "@effect/platform-node"
// expect: kliko/node
export { NodeServices } from "@effect/platform-node/NodeServices"
// expect: kliko/node
export const node1 = import("node:crypto")
// expect: kliko/node
export type Node2 = typeof import("node:buffer")

// bun: the module and the global.
// expect: kliko/bun
import { BunRuntime } from "@effect/platform-bun"
// expect: kliko/bun
import { $ } from "bun"
// expect: kliko/bun
export * from "bun:sqlite"
// expect: kliko/bun
export const bun1 = Bun.version
// expect: kliko/bun
export const bun2 = globalThis.Bun

import { PlainDate } from "@kliko/core"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
// expect: kliko/data-error
import { TaggedError } from "effect/Data"

export const used = [Fs, Path, NodeRuntime, BunRuntime, $, TaggedError]

// async
// expect: kliko/async
export const async1 = async () => 1
// expect: kliko/async
export async function async2() {}
// expect: kliko/async
export const async3 = { async method() {} }
// expect: kliko/async, kliko/async, kliko/async, kliko/loop
export const async4 = async (xs: AsyncIterable<number>) => { for await (const x of xs) await x }

// try-catch
// expect: kliko/try-catch
export const try1 = () => { try { async1() } catch { 1 } }
// expect: kliko/try-catch
export const try2 = () => { try { async1() } finally { 1 } }

// fetch: the global, also through globalThis, self or a computed key.
// expect: kliko/fetch
export const fetch1 = fetch("https://example.invalid")
// expect: kliko/fetch
export const fetch2 = globalThis.fetch("https://example.invalid")
// expect: kliko/fetch
export const fetch3 = self["fetch"]
// expect: kliko/fetch
export const fetch4 = [1].map(fetch)

// promise: the global, the type, and `.then`.
// expect: kliko/promise
export const promise1 = Promise.resolve(1)
// expect: kliko/promise
export const promise2 = (): Promise<number> => promise1
// expect: kliko/promise
export const promise3 = (p: PromiseLike<number>) => p
// expect: kliko/promise
export const promise4 = promise1.then((n) => n)
// expect: kliko/promise
export const promise5 = new globalThis.Promise(() => {})

// throw
// expect: kliko/throw
export const throw1 = (): never => { throw new Error("no") }

// any
// expect: kliko/any
export const any1 = (v: unknown): any => v
// expect: kliko/any
export const any2: Array<any> = []

// cast: `as` and angle brackets, anything but `as const`.
// expect: kliko/cast
export const cast1 = (v: unknown) => v as string
// expect: kliko/cast
export const cast2 = (v: unknown) => <string> v
// expect: kliko/cast, kliko/cast
export const cast3 = (v: unknown) => v as unknown as { readonly a: 1 }

// process-env: dotted, computed and destructured.
// expect: kliko/process-env
export const env1 = process.env.KLIKO
// expect: kliko/process-env
export const env2 = process["env"]
// expect: kliko/process-env
export const env3 = globalThis.process.env
// expect: kliko/process-env
export const { env: env4 } = process

// date: `new Date`, `Date()` and `Date.now()`, also through globalThis.
// expect: kliko/date
export const date1 = new Date()
// expect: kliko/date
export const date2 = Date.now()
// expect: kliko/date
export const date3 = new globalThis.Date()
// expect: kliko/date
export const date4 = Date()

// switch
// expect: kliko/switch
export const switch1 = (n: number) => { switch (n) { default: return 1 } }

// data-error
// expect: kliko/data-error
export class DataError1 extends Data.TaggedError("DataError1") {}
// expect: kliko/data-error
export class DataError2 extends Data.Error {}

// tag-compare
// expect: kliko/tag-compare
export const tag1 = (x: { readonly _tag: string }) => x._tag === "A"
// expect: kliko/tag-compare
export const tag2 = (x: { readonly _tag: string }) => "A" !== x["_tag"]

// mutable-collection
// expect: kliko/mutable-collection
export const collection1 = new Map()
// expect: kliko/mutable-collection
export const collection2 = new Set([1])
// expect: kliko/mutable-collection
export const collection3 = new WeakMap()
// expect: kliko/mutable-collection
export const collection4 = new globalThis.WeakSet()

// loop
// expect: kliko/loop
export const loop1 = (xs: ReadonlyArray<number>) => { for (const x of xs) x }
// expect: kliko/loop
export const loop2 = (o: object) => { for (const k in o) k }
// expect: kliko/loop, kliko/let
export const loop3 = () => { for (let i = 0; i < 1; i++) i }
// expect: kliko/loop
export const loop4 = () => { while (Math.random() > 1) 1 }
// expect: kliko/loop
export const loop5 = () => { do 1; while (Math.random() > 1) }

// let, and var
// expect: kliko/let
export const let1 = () => { let y = 1; return y }
// expect: kliko/let
export const let2 = () => { var y = 1; return y }

// native-sort
// expect: kliko/native-sort
export const sort1 = [2, 1].sort()
// expect: kliko/native-sort
export const sort2 = [2, 1].toSorted()
// expect: kliko/native-sort
export const sort3 = ["a"].map((s) => s.localeCompare("b"))

// unbounded-body: name-based.
// expect: kliko/unbounded-body
export const body1 = (response: Response) => response.json()
// expect: kliko/unbounded-body
export const body2 = (res: Response) => res.text()
// expect: kliko/unbounded-body
export const body3 = (r: Response) => r.arrayBuffer()
// expect: kliko/unbounded-body
export const body4 = (x: { readonly res: Response }) => x.res.json()

// die-message
// expect: kliko/die-message
export const die1 = Effect.die("boom")
// expect: kliko/die-message
export const die2 = (n: number) => Effect.die(`boom ${n}`)

// string-error: `Effect.fail` with text, written plainly, as a template or cast.
// expect: kliko/string-error
export const stringError1 = Effect.fail("boom")
// expect: kliko/string-error
export const stringError2 = (n: number) => Effect.fail(`line ${n} is not a date`)
// expect: kliko/string-error
export const stringError3 = Effect.fail("too_long" as const)

// regex-index-default: a numeric index defaulted with a string, a regex group or any other array.
// expect: kliko/regex-index-default
export const regexDefault1 = (m: RegExpExecArray) => m[1] ?? ""
// expect: kliko/regex-index-default
export const regexDefault2 = (m: RegExpExecArray) => (m[2] ?? "none").toLowerCase()
// expect: kliko/regex-index-default
export const regexDefault3 = (line: string) => line.split(",")[0] ?? ""

// json: JSON's own parse and stringify, also through globalThis.
// expect: kliko/json
export const json1 = (text: string) => JSON.parse(text)
// expect: kliko/json
export const json2 = (value: unknown) => JSON.stringify(value)
// expect: kliko/json
export const json3 = globalThis.JSON.stringify

// brand-make: PlainDate's throwing make, written plainly or with a template.
// expect: kliko/brand-make
export const brandMake1 = PlainDate.PlainDate.make("2027-01-01")
// expect: kliko/brand-make
export const brandMake2 = (year: number) => PlainDate.PlainDate.make(`${year}-12-31`)

// non-null: a `!` assertion, on a member, a call or an index.
// expect: kliko/non-null
export const nonNull1 = (v: string | undefined) => v!.length
// expect: kliko/non-null
export const nonNull2 = (vs: ReadonlyArray<string>) => vs[0]!
// expect: kliko/non-null
export const nonNull3 = (f: (() => string) | undefined) => f!()

// hand-union: `_tag` written by hand, in a type, an interface or an object literal.
// expect: kliko/hand-union, kliko/hand-union
export type Hand1 = { readonly _tag: "A" } | { readonly _tag: "B" }
export interface Hand2 {
  // expect: kliko/hand-union
  readonly _tag: "C"
}
// expect: kliko/hand-union
export const hand3 = { _tag: "D", value: 1 }
// expect: kliko/hand-union
export const hand4 = { "_tag": "E" }
// expect: kliko/hand-union
export const hand5 = { _tag: "F" as const }
// expect: kliko/hand-union
export const hand6 = { _tag: "G" satisfies string }
export class Hand7 {
  // expect: kliko/hand-union
  readonly _tag = "H"
}

// Disable comments name their rules and give a reason after `--`.
// expect: kliko/disable-reason
export const disable1 = (v: unknown) => v as string // oxlint-disable-line kliko/cast
// expect: kliko/disable-reason
export const disable2 = (v: unknown) => v as string // oxlint-disable-line kliko/cast --
// expect: kliko/disable-reason
export const disable3 = (v: unknown) => v as string // eslint-disable-line kliko/cast
// expect: kliko/disable-reason
// oxlint-disable-next-line kliko/cast
export const disable4 = (v: unknown) => v as string
// A blanket disable: oxlint's own unicorn rule reports it, which the comment cannot silence.
// expect: unicorn/no-abusive-eslint-disable
export const disable5 = (v: unknown) => v as string // oxlint-disable-line -- a reason, but no rule
// A disable that silences nothing.
// expect: unused-directive
export const disable6 = 1 // oxlint-disable-line kliko/cast -- nothing to silence
// Disabling the reason rule itself: reported on the first line, which it cannot cover.
export const disable7 = (v: unknown) => v as string // oxlint-disable-line kliko/cast, kliko/disable-reason
