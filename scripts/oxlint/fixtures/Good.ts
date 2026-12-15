// The oxlint corpus's near misses: none of these may report anything.
// apps/mcp/test/rules.test.ts runs it. Not application code: never imported.
import { Address, PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HashMap from "effect/HashMap"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import type { HttpClientResponse } from "effect/http/HttpClientResponse"

// Words in strings, templates and comments are not code: async, try {, fetch(, throw,
// `as Foo`, process.env, new Date(), switch (, Bun., from "node:fs", for (let i;;).
export const strings = ["async await", "try { } catch (e)", "fetch(url)", "throw", "x as Foo", "new Date()"]
export const template = `
  for (let i = 0; i < 1; i++) { switch (i) { default: throw new Date() } }
  import * as Fs from "node:fs"; Bun.version; process.env.X; x._tag === "A"
`
export const module = ["node:fs", "@effect/platform-bun", "bun"]

// async: Effect.gen, and a property called async.
export const async1 = Effect.gen(function*() { return yield* Effect.succeed(1) })
export const async2 = { async: true }.async

// try-catch: typed errors.
export const try1 = Effect.fail(new Typed()).pipe(Effect.catch(() => Effect.succeed(1)))

// fetch, Promise, Date, Bun, Map: a local binding or a property of the same name is fine.
export const fetch1 = (client: { readonly fetch: (url: string) => number }) => client.fetch("u")
export const fetch2 = (fetch: (url: string) => number) => fetch("u")
export const promise1 = (Promise: { readonly resolve: (n: number) => number }) => Promise.resolve(1)
export const promise2 = Effect.promise
export const promise3 = { then: 1 }
export const date1 = (Date: new() => object) => new Date()
export const date2 = DateTime.now
export const date3 = Schema.Date
export const bun1 = (x: { readonly Bun: number }) => x.Bun
export const map1 = (Map: new() => object) => new Map()
export const map2 = HashMap.empty<string, number>()

// throw: Effect.fail.
export const throw1 = Effect.fail(new Typed())

// string-error: a typed error, or text that is not the error itself.
export const stringError1 = (reason: "a" | "b") => Effect.fail(new Typed()).pipe(Effect.as(reason))
export const stringError2 = { fail: (text: string) => text }.fail("not Effect")
export const stringError3 = Effect.succeed("text")

// regex-index-default: a group destructured and checked, no match read as empty, an index that is not a number, a default that is not text.
export const regexDefault1 = (text: string) => {
  const [, code] = /^([A-Z]+)$/.exec(text) ?? []
  return code === undefined ? Option.none() : Option.some(code)
}
export const regexDefault2 = (text: string) => /^([A-Z]+)$/.exec(text)?.[1] ?? ""
export const regexDefault3 = (names: ReadonlyArray<string>, i: number) => names[i] ?? ""
export const regexDefault4 = (counts: ReadonlyArray<number>) => counts[0] ?? 0
export const regexDefault5 = (labels: Readonly<Record<string, string>>) => labels["code"] ?? ""

// json: a Schema, and a local or a property named JSON.
export const json1 = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
export const json2 = (JSON: { readonly parse: (text: string) => number }) => JSON.parse("1")
export const json3 = { JSON: { stringify: (n: number) => String(n) } }.JSON.stringify(1)

// brand-make: dates from parts, a year's bounds, or a Schema.
export const brandMake1 = PlainDate.fromParts({ year: 2027, month: 1, day: 1 })
export const brandMake2 = (year: number) => PlainDate.lastOfYear(year)
export const brandMake3 = Schema.decodeUnknownEffect(PlainDate.PlainDate)
export const brandMake4 = Address.AddressId.make("0000ZZ:1:")

// any and cast: unknown, and `as const`.
export const any1 = (v: unknown): unknown => v
export const cast1 = ["a", "b"] as const
export const cast2 = <const T>(t: T) => t
export const cast3 = { a: 1 } satisfies { readonly a: number }

// process-env: an env that is not process's.
export const env1 = (config: { readonly env: string }) => config.env

// switch: Match.
export const switch1 = Match.type<number>().pipe(Match.orElse(() => 1))

// data-error: Schema.TaggedError, and Data's other members.
export class Typed extends Schema.TaggedErrorClass<Typed>()("Typed", {}) {}
export const data1 = Data.struct

// tag-compare: a _tag read without comparing it.
export const tag1 = (x: { readonly _tag: string }) => x._tag

// loop: Effect.forEach and Arr.map.
export const loop1 = Effect.forEach([1, 2], (n) => Effect.succeed(n))
export const loop2 = Arr.map([1, 2], (n) => n + 1)

// let: const.
export const let1 = () => {
  const y = 1
  return y
}

// native-sort: Arr.sort and an Order.
export const sort1 = Arr.sort([2, 1], Order.Number)

// unbounded-body: other names and other members (the rule is name-based).
export const body1 = (response: HttpClientResponse) => response.status
export const body2 = (page: { readonly text: string }) => page.text

// die-message: die with an Error.
export const die1 = Effect.die(new Error("boom"))

// non-null: comparisons, negation and Option are not assertions.
export const nonNull1 = (v: string | undefined) => v !== undefined && !v.includes("x") ? v.length : 0

// hand-union: Data.taggedEnum builds them; reading `_tag` or destructuring it is fine.
export type Shape = Data.TaggedEnum<{ Circle: { readonly r: number }; Square: { readonly s: number } }>
export const Shape = Data.taggedEnum<Shape>()
export const hand1 = Shape.Circle({ r: 1 })
export const hand2 = ({ _tag }: Shape) => _tag
// A Schema field named `_tag` is a schema, not a tag written by hand.
export const hand3 = Schema.Struct({ _tag: Schema.tag("A"), n: Schema.Number })
export interface Hand4 {
  readonly _tag: Shape["_tag"]
}
// A class field that is not a string: a TypeId, a Schema, a computed value.
export class Hand5 {
  readonly _tag = Shape.Circle({ r: 1 })._tag
}

// A reasoned exception, in the form both checkers accept on one line.
export const allowed = (v: unknown) => v as string // oxlint-disable-line kliko/cast -- corpus example
// oxlint-disable-next-line kliko/let -- corpus example
export const allowed2 = () => { let y = 1; return y }
