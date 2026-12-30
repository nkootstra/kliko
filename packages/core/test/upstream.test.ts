/** The shared upstream safeguards: a body cap that stops the download, a fixed host, no redirects followed. */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as SchemaAST from "effect/SchemaAST"
import * as SchemaGetter from "effect/SchemaGetter"
import * as SchemaIssue from "effect/SchemaIssue"
import { TestClock } from "effect/testing"
import { Upstream } from "../src/index.ts"

/** A client that answers every request with `body`, recording URLs and the redirect mode. */
const answering = (body: string, seen: Ref.Ref<ReadonlyArray<string>>) =>
  HttpClient.make((request) =>
    Effect.gen(function*() {
      const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit)
      const redirect = init._tag === "Some" ? init.value.redirect ?? "follow" : "follow"
      yield* Ref.update(seen, (all) => [...all, `${request.url} ${redirect}`])
      return HttpClientResponse.fromWeb(request, new Response(body, { headers: { "content-type": "application/json" } }))
    }))

describe("Upstream", () => {
  it.effect("reads a body within the cap, and refuses one past it", () =>
    Effect.gen(function*() {
      const seen = yield* Ref.make<ReadonlyArray<string>>([])
      const client = Upstream.guard(answering(JSON.stringify({ ok: "x".repeat(100) }), seen), {
        host: "https://upstream.test",
        headers: { "User-Agent": "test" }
      })
      const response = yield* client.get("/calendar")
      const json = yield* Upstream.readJson("calendar", response, 1_000)
      assert.deepStrictEqual(json, { ok: "x".repeat(100) })
      const big = yield* client.get("/calendar")
      const error = yield* Effect.flip(Upstream.readText("calendar", big, 50))
      assert.strictEqual(error._tag, "UpstreamDecodeError")
      assert.isFalse(Upstream.isTransient(error))
      assert.deepStrictEqual(yield* Ref.get(seen), [
        "https://upstream.test/calendar manual",
        "https://upstream.test/calendar manual"
      ])
    }))

  it.effect("retries only transient failures, and not past a long Retry-After", () =>
    Effect.sync(() => {
      const http = (status: number, retryAfterSeconds: number | null = null) =>
        new Upstream.UpstreamHttpError({ operation: "x", status, retryAfterSeconds })
      assert.isTrue(Upstream.isRetryable(http(503)))
      assert.isTrue(Upstream.isRetryable(http(429, 2)))
      assert.isFalse(Upstream.isRetryable(http(429, 60)))
      assert.isFalse(Upstream.isRetryable(http(404)))
      assert.isFalse(Upstream.isRetryable(new Upstream.UpstreamDecodeError({ operation: "x", issue: "y" })))
    }))
})

/** 2026-10-21T07:28:00Z, a whole second. */
const T = Date.UTC(2026, 9, 21, 7, 28, 0)
const IMF = "Wed, 21 Oct 2026 07:28:00 GMT"

/** The pure parser, with "now" given in epoch milliseconds. */
const at = (header: string | undefined, nowMillis: number = T) =>
  Upstream.retryAfterSecondsAt(header, DateTime.makeUnsafe(nowMillis))

/** The error every SDK builds for a 503 with this `Retry-After`, "now" from the Clock. */
const unavailable = (header: string | undefined) =>
  Upstream.httpError(
    "x",
    HttpClientResponse.fromWeb(
      HttpClientRequest.get("https://upstream.test/calendar"),
      new Response(null, { status: 503, headers: header === undefined ? {} : { "retry-after": header } })
    )
  )

describe("Retry-After", () => {
  it.effect("reads delay-seconds, trimmed; a sign, a fraction or junk is no Retry-After", () =>
    Effect.sync(() => {
      assert.strictEqual(at("0"), 0)
      assert.strictEqual(at("120"), 120)
      assert.strictEqual(at(" 5 "), 5)
      assert.strictEqual(at("\t5"), 5)
      assert.strictEqual(at("007"), 7)
      const absent = [undefined, "", "   ", "-5", "+5", "1.5", "1e3", "Infinity", "NaN", "soon"]
      absent.forEach((header) => assert.isNull(at(header), String(header)))
    }))

  it.effect("a huge delay stays finite and is never retried early", () =>
    Effect.forEach(["99999999999999999999999", "9".repeat(400)], (header) =>
      Effect.gen(function*() {
        const seconds = at(header)
        assert.isTrue(seconds !== null && Number.isFinite(seconds) && seconds > 3)
        const error = yield* unavailable(header)
        assert.isTrue(Upstream.isTransient(error))
        assert.isFalse(Upstream.isRetryable(error))
      })))

  it.effect("reads an HTTP-date in all three forms", () =>
    Effect.sync(() => {
      const now = T - 2_000
      assert.strictEqual(at(IMF, now), 2)
      assert.strictEqual(at("Wednesday, 21-Oct-26 07:28:00 GMT", now), 2)
      assert.strictEqual(at("Wed Oct 21 07:28:00 2026", now), 2)
      assert.strictEqual(at(`  ${IMF}  `, now), 2)
      // asctime pads a one-digit day with a space
      const padded = at("Mon Nov  2 07:28:00 2026", now)
      assert.isNotNull(padded)
      assert.strictEqual(padded, at("Mon, 02 Nov 2026 07:28:00 GMT", now))
    }))

  it.effect("rounds a date up to whole seconds, and a date now or past is 0", () =>
    Effect.sync(() => {
      assert.strictEqual(at(IMF, T - 2_500), 3)
      assert.strictEqual(at(IMF, T - 1), 1)
      assert.strictEqual(at(IMF, T), 0)
      assert.strictEqual(at(IMF, T + 86_400_000), 0)
    }))

  it.effect("reads an RFC 850 year with Effect's fixed pivot, not RFC 9110's 50 years", () =>
    Effect.sync(() => {
      // Accepted difference (Headers.parseRetryAfter): 00-69 is 2000-2069, 70-99 is 1970-1999.
      // RFC 9110 would read 76 as 2076 (50 years ahead); Effect reads 1976, long past, so 0.
      // So a 503 with such a date is now retried on the backoff, where before it failed at once.
      assert.isTrue((at("Wednesday, 21-Oct-69 07:28:00 GMT") ?? 0) > 3)
      assert.strictEqual(at("Wednesday, 21-Oct-76 07:28:00 GMT"), 0)
      assert.strictEqual(at("Thursday, 21-Oct-77 07:28:00 GMT"), 0)
    }))

  it.effect("reads a leap second as the next second, as Effect does", () =>
    Effect.sync(() => {
      // Accepted difference: 07:27:60 was no Retry-After before; Headers.parseRetryAfter reads it as 07:28:00.
      assert.strictEqual(at("Wed, 21 Oct 2026 07:27:60 GMT", T - 2_000), 2)
    }))

  it.effect("reads day and month names in any case, as Effect does", () =>
    Effect.sync(() => {
      // Accepted difference: RFC 9110's names are case-sensitive; Headers.parseRetryAfter is not.
      assert.strictEqual(at("wed, 21 oct 2026 07:28:00 gmt", T - 2_000), 2)
    }))

  it.effect("a malformed date is no Retry-After", () =>
    Effect.gen(function*() {
      const malformed = [
        "Wed, 31 Feb 2026 07:28:00 GMT", // no such day
        "Wed, 21 Oct 2026 24:00:00 GMT", // no such hour
        "Wed, 21 Oct 2026 07:60:00 GMT",
        "Wed, 21 Oct 2026 07:28:00 UTC", // not GMT
        "Wed, 21 Oct 2026 07:28:00 +0000",
        "Wed, 21 Oct 26 07:28:00 GMT",
        "Wed, 1 Oct 2026 07:28:00 GMT",
        "2026-10-21T07:28:00Z",
        "Wed Oct 21 07:28:00 2026 GMT",
        "Wednesday, 21-Oct-2026 07:28:00 GMT",
        "Wed, 21 Oct 2026"
      ]
      malformed.forEach((header) => assert.isNull(at(header, T - 2_000), header))
      assert.isTrue(Upstream.isRetryable(yield* unavailable(malformed[0])))
    }))

  it.effect("httpError reads an HTTP-date against the TestClock", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 2_000)
      assert.strictEqual((yield* unavailable(IMF)).retryAfterSeconds, 2)
      yield* TestClock.setTime(T - 1_000)
      assert.strictEqual((yield* unavailable(IMF)).retryAfterSeconds, 1)
      yield* TestClock.setTime(T + 5_000)
      assert.strictEqual((yield* unavailable(IMF)).retryAfterSeconds, 0)
      const error = yield* unavailable("7")
      assert.strictEqual(error.status, 503)
      assert.strictEqual(error.retryAfterSeconds, 7)
      assert.isNull((yield* unavailable(undefined)).retryAfterSeconds)
    }))

  it.effect("a date further away than the maximum is a transient failure, not retried", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 60_000)
      const error = yield* unavailable(IMF)
      assert.strictEqual(error.retryAfterSeconds, 60)
      assert.isTrue(Upstream.isTransient(error))
      assert.isFalse(Upstream.isRetryable(error))
    }))

  it.effect.each([
    ["delay-seconds", "3"],
    ["an HTTP-date", IMF]
  ])("the retry waits at least as long as %s asks", ([, header]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 2_500)
      const attempts = yield* Ref.make(0)
      const call = Ref.updateAndGet(attempts, (n) => n + 1).pipe(
        Effect.flatMap((n) => n === 1 ? Effect.flatMap(unavailable(header), Effect.fail) : Effect.succeed("ok"))
      )
      const fiber = yield* call.pipe(
        Effect.retry({ schedule: Upstream.defaultPolicy, while: Upstream.isRetryable }),
        Effect.forkChild
      )
      // the date is 2.5 s away and rounds up to 3 s; the backoff alone would retry within 300 ms
      yield* TestClock.adjust("2999 millis")
      assert.strictEqual(yield* Ref.get(attempts), 1)
      yield* TestClock.adjust("1 millis")
      assert.strictEqual(yield* Fiber.join(fiber), "ok")
      assert.strictEqual(yield* Ref.get(attempts), 2)
    }))

  it.effect("a Retry-After past the maximum fails at once with the transient error", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(T - 60_000)
      const attempts = yield* Ref.make(0)
      const error = yield* Ref.update(attempts, (n) => n + 1).pipe(
        Effect.flatMap(() => Effect.flatMap(unavailable(IMF), Effect.fail)),
        Effect.retry({ schedule: Upstream.defaultPolicy, while: Upstream.isRetryable }),
        Effect.flip
      )
      assert.strictEqual(error.retryAfterSeconds, 60)
      assert.strictEqual(yield* Ref.get(attempts), 1)
    }))

  it.effect.prop("any delay-seconds value round-trips", [Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 }))], ([seconds]) =>
    Effect.sync(() => {
      assert.strictEqual(at(String(seconds)), seconds)
    }))

  it.effect.prop(
    "an IMF-fixdate s seconds ahead asks for s seconds, and once past for 0",
    [
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4_000_000_000 })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }))
    ],
    ([nowSeconds, ahead]) =>
      Effect.sync(() => {
        const date = new Date((nowSeconds + ahead) * 1000).toUTCString()
        assert.strictEqual(at(date, nowSeconds * 1000), ahead)
        assert.strictEqual(at(date, (nowSeconds + ahead) * 1000 + 1), 0)
      })
  )
})

/**
 * `issueOf` is what an SDK's `UpstreamDecodeError` says, and it reaches the
 * nightly live check's public log as a failure tag: it may name where a
 * response broke the schema, never a value or a key from the response.
 */
describe("issueOf", () => {
  const address = "Teststraat 1 0000ZZ Testdorp"
  const issueOf = (schema: Schema.Decoder<unknown>, input: unknown, options?: { readonly onExcessProperty: "error" }) =>
    Schema.decodeUnknownEffect(schema)(input, options).pipe(
      Effect.flip,
      Effect.map(Upstream.issueOf)
    )

  it.effect("names a record's key from the response as [key], never the key", () =>
    Effect.gen(function*() {
      const byAddress = Schema.Record(Schema.String, Schema.Struct({ days: Schema.Array(Schema.String) }))
      assert.strictEqual(yield* issueOf(byAddress, { [address]: { days: [1] } }), "[key].days.0: InvalidType")
      assert.strictEqual(yield* issueOf(byAddress, { "0000ZZ": { days: "x" } }), "[key].days: InvalidType")
      const byYear = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Number))
      assert.strictEqual(yield* issueOf(byYear, { "2027": { "Teststraat-1": "x" } }), "[key].[key]: InvalidType")
      // Letters first, then a number: still the address.
      assert.strictEqual(yield* issueOf(byAddress, { Teststraat12: { days: "x" } }), "[key].days: InvalidType")
      assert.strictEqual(yield* issueOf(byAddress, { ZZ0000: { days: "x" } }), "[key].days: InvalidType")
      // A bare word is the response's too (a street name): only a key the schema declares is printed.
      assert.strictEqual(yield* issueOf(byAddress, { Teststraat: { days: "x" } }), "[key].days: InvalidType")
      assert.strictEqual(yield* issueOf(byAddress, { Testdorp: { days: [1] } }), "[key].days.0: InvalidType")
    }))

  it.effect("names a declared field even with a digit, and a struct inside a record by its fields only", () =>
    Effect.gen(function*() {
      const rule = Schema.Struct({ afvalwijzerOphaaldagen2: Schema.String })
      assert.strictEqual(yield* issueOf(rule, { afvalwijzerOphaaldagen2: 1 }), "afvalwijzerOphaaldagen2: InvalidType")
      // A struct inside a record: its own fields are named, the record's key is not.
      const byStreet = Schema.Record(Schema.String, rule)
      assert.strictEqual(yield* issueOf(byStreet, { Teststraat: { afvalwijzerOphaaldagen2: 1 } }), "[key].afvalwijzerOphaaldagen2: InvalidType")
    }))

  it.effect("names a schema's own fields and indexes", () =>
    Effect.gen(function*() {
      const answer = Schema.Struct({ ResponseCode: Schema.String, data_list: Schema.Array(Schema.Struct({ $id: Schema.Number })) })
      assert.strictEqual(yield* issueOf(answer, { ResponseCode: "00", data_list: [{ $id: 1 }, { $id: address }] }), "data_list.1.$id: InvalidType")
      assert.strictEqual(yield* issueOf(answer, { data_list: [] }), "ResponseCode: MissingKey")
    }))

  it.effect("never quotes a value, in a field, a check, a union or an unexpected key", () =>
    Effect.gen(function*() {
      const answer = Schema.Struct({
        street: Schema.Number,
        postcode: Schema.String.check(Schema.isPattern(/^\d{4}[A-Z]{2}$/)),
        waar: Schema.Union([Schema.Literal("a"), Schema.Null])
      })
      const issues = [
        yield* issueOf(answer, { street: address, postcode: address, waar: address }),
        // Effect's own wording for an unexpected key quotes its value: "Unexpected key with value ...".
        yield* issueOf(Schema.Struct({ id: Schema.String }), { id: "x", street: address }, { onExcessProperty: "error" })
      ]
      // An unexpected key is the response's own, not the schema's: never printed.
      assert.deepStrictEqual(issues[1], "[key]: UnexpectedKey")
      Arr.forEach(issues, (issue) => {
        assert.notInclude(issue, "Teststraat")
        assert.notInclude(issue, "0000")
        assert.notInclude(issue, "Testdorp")
      })
    }))

  it.effect.prop(
    "for any record key and any wrong value under it, prints [key], never the key",
    {
      // Address-like keys by construction: a street, a street and number, a postcode, a year, a field name the
      // struct under the record declares, and any text at all.
      shape: Schema.Literals(["word", "wordDigits", "postcode", "year", "declared", "any"]),
      word: Schema.Literals(["Teststraat", "Testdorp", "straat", "$id", "_x"]),
      number: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9999 })),
      letters: Schema.Literals(["ZZ", "zz"]),
      any: Schema.NonEmptyString,
      fault: Schema.Literals(["wrongType", "wrongItem", "missing"])
    },
    ({ any, fault, letters, number, shape, word }) =>
      Effect.gen(function*() {
        const key = {
          word,
          wordDigits: `${word}${number}`,
          postcode: `0000${letters}`,
          year: String(2000 + (number % 100)),
          declared: "days",
          any
        }[shape]
        const byAddress = Schema.Record(Schema.String, Schema.Struct({ days: Schema.Array(Schema.String) }))
        const value = { wrongType: { days: 1 }, wrongItem: { days: [1] }, missing: {} }[fault]
        const expected = { wrongType: "[key].days: InvalidType", wrongItem: "[key].days.0: InvalidType", missing: "[key].days: MissingKey" }[fault]
        assert.strictEqual(yield* issueOf(byAddress, { [key]: value }), expected)
      })
  )
})

/**
 * An SDK's own fixed wording of what broke (`Upstream.invalid`) is what
 * `issueOf` says; any other message, Effect's or an SDK's, is not printed,
 * because it may quote the input.
 */
describe("Upstream.invalid", () => {
  const address = "Teststraat 1 0000ZZ Testdorp"
  const failing = (issue: (input: string, options: SchemaAST.ParseOptions) => SchemaIssue.Issue) =>
    Schema.String.pipe(Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transformEffect((input: string, options) => Effect.fail(issue(input, options))),
      encode: SchemaGetter.passthrough()
    }))
  const issueOf = (schema: Schema.Decoder<unknown>) =>
    Schema.decodeUnknownEffect(schema)(address).pipe(Effect.flip, Effect.map(Upstream.issueOf))

  it.effect("its message is said", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* issueOf(failing((input, options) => Upstream.invalid("the page has no heading", input, options))), "(root): the page has no heading")
    }))

  it.effect("a message set any other way is not, nor Effect's own wording", () =>
    Effect.gen(function*() {
      const quoted = yield* issueOf(failing((input, options) => new SchemaIssue.InvalidValue({ message: `no heading in ${input}` }, input, options)))
      const plain = yield* issueOf(failing((input, options) => new SchemaIssue.InvalidValue({}, input, options)))
      assert.deepStrictEqual([quoted, plain], ["(root): InvalidValue", "(root): InvalidValue"])
    }))
})

describe("Upstream's response helpers", () => {
  const response = (body: string, headers: Record<string, string>, status = 200) =>
    HttpClientResponse.fromWeb(HttpClientRequest.get("https://upstream.test/x"), new Response(body, { status, headers }))
  const Item = Schema.Struct({ id: Schema.Number })

  it.effect("readJsonAs decodes a body that says it is JSON, any parameters included", () =>
    Effect.gen(function*() {
      const read = yield* Upstream.readJsonAs("x", response(`{"id":1}`, { "content-type": "application/json; charset=utf-8" }), Item)
      assert.deepStrictEqual(read, { id: 1 })
    }))

  it.effect("readJsonAs refuses a body that does not say it is JSON, without reading it", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Upstream.readJsonAs("x", response(`{"id":1}`, { "content-type": "text/html" }), Item))
      assert.deepStrictEqual([error._tag, error.message], ["UpstreamDecodeError", Upstream.notJson("x").message])
    }))

  it.effect("readJsonAs names where a body broke the schema, never quoting the value", () =>
    Effect.gen(function*() {
      // A check whose own message quotes the value, as a schema's may: the error must not repeat it.
      const Quoting = Schema.Struct({ id: Schema.String.check(Schema.makeFilter((s: string) => s === "ok" ? true : `not ok: ${s}`)) })
      const error = yield* Effect.flip(Upstream.readJsonAs("x", response(`{"id":"0000ZZ"}`, { "content-type": "application/json" }), Quoting))
      assert.strictEqual(error._tag, "UpstreamDecodeError")
      assert.include(error.message, "id")
      assert.notInclude(error.message, "0000ZZ")
    }))

  it.effect("failHttp fails with the status's HTTP error, its Retry-After read", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Upstream.failHttp("x", response("", { "retry-after": "2" }, 503)))
      assert.deepStrictEqual([error.status, error.retryAfterSeconds], [503, 2])
    }))

  it.effect("isTransientStatus is what makes an HTTP error transient, for every status", () =>
    Effect.sync(() => {
      const disagree = Arr.filter(Arr.range(100, 599), (status) =>
        Upstream.isTransientStatus(status) !==
          Upstream.isTransient(new Upstream.UpstreamHttpError({ operation: "x", status, retryAfterSeconds: null })))
      assert.deepStrictEqual(disagree, [])
      assert.deepStrictEqual(Arr.filter(Arr.range(400, 499), Upstream.isTransientStatus), [408, 429])
    }))
})
