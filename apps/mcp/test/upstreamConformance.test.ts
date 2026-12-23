/**
 * The shared upstream safeguards (`Upstream.guard`, `Upstream.readText`), held
 * by every provider SDK on every request it makes, not only the ones its own
 * tests pick. Each SDK runs for real, from address lookup to schedules
 * (0000ZZ only), over its own in-memory upstream wrapped in a client that
 * records each request and can change each answer:
 *
 * - every request goes out over HTTPS with redirects left to the SDK
 *   (`redirect: "manual"`) and no client span (its attributes would hold the
 *   URL); Ximmio keeps its span, because its URLs hold no address;
 * - every answer padded with an endless tail (same status and headers) is
 *   read only up to a cap: no SDK pulls more than `Upstream.DEFAULT_MAX_BYTES`
 *   and a chunk from one response, whatever it then makes of it;
 * - every answer turned into a redirect to another host ends the lookup: no
 *   request reaches that host;
 * - every JSON answer with each string replaced by a marker fails without the
 *   marker in the failure or in any log line.
 *
 * In every case nothing logged, at any level, holds the postcode, a street or
 * a URL with a path or query.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Afvalinfolijn from "@kliko/afvalinfolijn"
import * as Amsterdam from "@kliko/amsterdam"
import * as Burgerportaal from "@kliko/burgerportaal"
import * as Circulus from "@kliko/circulus"
import { Address, type Collector, Municipality, PlainDate, Testing as CoreTesting, Upstream } from "@kliko/core"
import * as DeAfvalApp from "@kliko/deafvalapp"
import * as ICalendar from "@kliko/icalendar"
import * as Irado from "@kliko/irado"
import * as KlikoGroep from "@kliko/klikogroep"
import * as MijnAfvalhulp from "@kliko/mijnafvalhulp"
import * as MijnAfvalwijzer from "@kliko/mijnafvalwijzer"
import * as Montferland from "@kliko/montferland"
import * as Omrin from "@kliko/omrin"
import * as Opzet from "@kliko/opzet"
import * as Rd4 from "@kliko/rd4"
import * as Reinis from "@kliko/reinis"
import * as Rova from "@kliko/rova"
import * as Straatbeeld from "@kliko/straatbeeld"
import * as Ximmio from "@kliko/ximmio"
import * as Arr from "effect/Array"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as References from "effect/References"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"

/** How the wrapping client changes each answer of the SDK's in-memory upstream. */
type Mode = "observe" | "endless" | "redirect" | "marker"

interface Seen {
  readonly url: URL
  readonly redirect: string
  readonly tracerDisabled: boolean
}

interface Recorder {
  /** Which answer to change: its index among the run's requests, or every one. */
  readonly target: number | "all"
  readonly seen: Array<Seen>
  /** Bytes each padded response handed out, read when the run is over. */
  readonly pulled: Array<() => number>
  /** Values and keys the marker replaced. */
  injected: number
}

const CHUNK = 64 * 1024
/** Where an endless tail stops, so an SDK without a cap fails this test instead of running out of memory. */
const ENDLESS_LIMIT = 16 * 1024 * 1024
const ELSEWHERE = "elsewhere.kliko.test"
const MARKER = "KLIKO-CONFORMANCE-MARKER"
/** Statuses a web `Response` may not give a body. */
const NULL_BODY = [101, 103, 204, 205, 304]

/** Every string replaced by the marker, and every key holding a digit (a record's key: a year, a date, an id). */
const markJson = (value: unknown, recorder: Recorder): unknown => {
  if (typeof value === "string") {
    recorder.injected++
    return MARKER
  }
  if (Array.isArray(value)) return value.map((v) => markJson(v, recorder))
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([k, v], i) => {
    if (/\d/.test(k)) recorder.injected++
    return [/\d/.test(k) ? `${MARKER}${i}` : k, markJson(v, recorder)]
  }))
}

/** In a page or calendar file: every date, the fakes' street and town, and the postcode, replaced by the marker. */
const DATA_IN_TEXT = /\d{4}-\d{2}-\d{2}|\d{1,2}[-/]\d{1,2}[-/]\d{4}|\d{8}|Teststraat|Testdorp|0000 ?ZZ/g

const markText = (text: string, recorder: Recorder): string =>
  text.replace(DATA_IN_TEXT, () => {
    recorder.injected++
    return MARKER
  })

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const marked = (head: Uint8Array<ArrayBuffer>, contentType: string, recorder: Recorder): Uint8Array<ArrayBuffer> | string => {
  const text = new TextDecoder().decode(head)
  return Option.match(parseJson(text), {
    onSome: (json) => JSON.stringify(markJson(json, recorder)),
    // A PDF is left as it is: its text is not plain in the bytes.
    onNone: () => contentType.startsWith("application/pdf") ? head : markText(text, recorder)
  })
}

const headersWithout = (headers: Readonly<Record<string, string>>, name: string) =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => k !== name))

const changed = (
  mode: Mode,
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse,
  recorder: Recorder
): Effect.Effect<HttpClientResponse.HttpClientResponse, never> => {
  if (mode === "observe") return Effect.succeed(response)
  if (mode === "redirect") {
    return Effect.succeed(HttpClientResponse.fromWeb(
      request,
      new Response(null, { status: 302, headers: { location: `https://${ELSEWHERE}/` } })
    ))
  }
  return Effect.map(Effect.orDie(response.arrayBuffer), (buffer) => {
    const head = new Uint8Array(buffer)
    const headers = headersWithout(response.headers, "content-length")
    if (mode === "marker") {
      const body = NULL_BODY.includes(response.status) ? null : marked(head, response.headers["content-type"] ?? "", recorder)
      return HttpClientResponse.fromWeb(request, new Response(body, { status: response.status, headers }))
    }
    if (NULL_BODY.includes(response.status)) return HttpClientResponse.fromWeb(request, new Response(null, { status: response.status, headers }))
    const pad = new Uint8Array(CHUNK).fill(0x20)
    const state = { pulled: 0, headSent: false }
    recorder.pulled.push(() => state.pulled)
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (!state.headSent) {
          state.headSent = true
          state.pulled += head.length
          controller.enqueue(head)
        } else if (state.pulled >= ENDLESS_LIMIT) {
          controller.close()
        } else {
          state.pulled += pad.length
          controller.enqueue(pad)
        }
      }
    }, { highWaterMark: 0 })
    return HttpClientResponse.fromWeb(request, new Response(stream, { status: response.status, headers }))
  })
}

/** The SDK's in-memory upstream behind a client that records each request and changes each answer as `mode` says. */
const wrap = (fake: HttpClient.HttpClient, mode: Mode, recorder: Recorder): HttpClient.HttpClient =>
  HttpClient.make((request, url, _signal, fiber) => {
    const index = recorder.seen.length
    recorder.seen.push({
      url,
      redirect: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect ?? "follow",
      tracerDisabled: fiber.getRef(HttpClient.TracerDisabledWhen)(request)
    })
    const change = recorder.target === "all" || recorder.target === index
    return url.host === ELSEWHERE
      ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 })))
      : Effect.flatMap(fake.execute(request), (response) => change ? changed(mode, request, response, recorder) : Effect.succeed(response))
  })

const client = (fake: HttpClient.HttpClient, mode: Mode, recorder: Recorder) =>
  Layer.succeed(HttpClient.HttpClient, wrap(fake, mode, recorder))

/** Every organisation serving the fake's municipality, as the workerd check does: none is served until a live test proves it. */
const servingUtrecht: readonly [Burgerportaal.Registry.Entry, ...Array<Burgerportaal.Registry.Entry>] = [
  { ...Burgerportaal.Registry.entries[0], served: [Municipality.make("0344", "Utrecht")] },
  ...Burgerportaal.Registry.entries.slice(1).map((entry) => ({ ...entry, served: [Municipality.make("0344", "Utrecht")] }))
]

const montferlandServing = Effect.map(Effect.service(Montferland.Montferland), (sdk) => [
  Montferland.toCollector({ ...Montferland.Registry.entries[0], served: [Municipality.make("1955", "Montferland")], excluded: [] }, sdk)
])

interface Platform {
  readonly name: string
  /** Whether the SDK's client keeps its own span (its URLs hold no address). */
  readonly keepsSpan?: true
  readonly collectors: (mode: Mode, recorder: Recorder) => Effect.Effect<ReadonlyArray<Collector.WasteCollector>>
}

const platform = <S>(
  name: string,
  collectors: Effect.Effect<ReadonlyArray<Collector.WasteCollector>, never, S>,
  layer: (mode: Mode, recorder: Recorder) => Layer.Layer<S>,
  options: { readonly keepsSpan?: true } = {}
): Platform => ({ name, ...options, collectors: (mode, recorder) => Effect.provide(collectors, layer(mode, recorder)) })

const platforms: ReadonlyArray<Platform> = [
  platform(
    "Ximmio",
    Ximmio.collectors,
    (m, r) =>
      Ximmio.Ximmio.layerWith({}).pipe(
        Layer.provide(client(Ximmio.Testing.fakeHttpClient(), m, r)),
        Layer.provide(CoreTesting.layerRegister({})),
        // The fake knows one tenant; the others' "company code unknown" is an outage, retried on a clock that stands still.
        Layer.provide(Ximmio.Retry.layer(Ximmio.Retry.noRetries))
      ),
    { keepsSpan: true }
  ),
  platform("Opzet", Opzet.collectors, (m, r) => Opzet.Opzet.layerWith({}).pipe(Layer.provide(client(Opzet.Testing.fakeHttpClient(), m, r)))),
  platform(
    "MijnAfvalwijzer",
    MijnAfvalwijzer.collectors,
    (m, r) =>
      MijnAfvalwijzer.MijnAfvalwijzer.layerWith({}).pipe(
        Layer.provide(client(MijnAfvalwijzer.Testing.fakeHttpClient(), m, r)),
        Layer.provide(CoreTesting.layerRegister({}))
      )
  ),
  platform("ROVA", Rova.collectors, (m, r) => Rova.Rova.layerWith({}).pipe(Layer.provide(client(Rova.Testing.fakeHttpClient(), m, r)))),
  platform("Circulus", Circulus.collectors, (m, r) => Circulus.Circulus.layerWith({}).pipe(Layer.provide(client(Circulus.Testing.fakeHttpClient(), m, r)))),
  platform("Amsterdam", Amsterdam.collectors, (m, r) => Amsterdam.Amsterdam.layerWith({}).pipe(Layer.provide(client(Amsterdam.Testing.fakeHttpClient(), m, r)))),
  platform("Rd4", Rd4.collectors, (m, r) => Rd4.Rd4.layerWith({}).pipe(Layer.provide(client(Rd4.Testing.fakeHttpClient(), m, r)))),
  platform(
    "DeAfvalApp",
    DeAfvalApp.collectors,
    (m, r) => DeAfvalApp.DeAfvalApp.layerWith({}).pipe(Layer.provide(client(DeAfvalApp.Testing.fakeHttpClient(), m, r)), Layer.provide(DeAfvalApp.Testing.fakeRegister()))
  ),
  platform(
    "Afvalinfolijn",
    Afvalinfolijn.collectors,
    (m, r) => Afvalinfolijn.Afvalinfolijn.layerWith({}).pipe(Layer.provide(client(Afvalinfolijn.Testing.fakeHttpClient(), m, r)))
  ),
  platform("Irado", Irado.collectors, (m, r) => Irado.Irado.layerWith({}).pipe(Layer.provide(client(Irado.Testing.fakeHttpClient(), m, r)))),
  platform("Reinis", Reinis.collectors, (m, r) => Reinis.Reinis.layerWith({}).pipe(Layer.provide(client(Reinis.Testing.fakeHttpClient(), m, r)))),
  platform(
    "BurgerPortaal",
    Burgerportaal.collectorsOf(servingUtrecht),
    (m, r) =>
      Burgerportaal.Burgerportaal.layerWith({ apiKey: Option.some(Redacted.make(Burgerportaal.Testing.FAKE_API_KEY)) }).pipe(
        Layer.provide(client(Burgerportaal.Testing.fakeHttpClient(), m, r))
      )
  ),
  platform("Omrin", Omrin.collectors, (m, r) => Omrin.Omrin.layerWith({}).pipe(Layer.provide(client(Omrin.Testing.fakeHttpClient(), m, r)))),
  platform(
    "Afvalhulp",
    MijnAfvalhulp.collectors,
    (m, r) =>
      MijnAfvalhulp.MijnAfvalhulp.layerWith({}).pipe(
        Layer.provide(client(MijnAfvalhulp.Testing.fakeHttpClient(), m, r)),
        Layer.provide(MijnAfvalhulp.Testing.fakeRegister())
      )
  ),
  platform(
    "iCalendar",
    ICalendar.collectors,
    (m, r) => ICalendar.ICalendar.layerWith({}).pipe(Layer.provide(client(ICalendar.Testing.fakeHttpClient(), m, r)), Layer.provide(ICalendar.Testing.fakeRegister()))
  ),
  platform(
    "Montferland",
    montferlandServing,
    (m, r) => Montferland.Montferland.layerWith({}).pipe(Layer.provide(client(Montferland.Testing.fakeHttpClient(), m, r)))
  ),
  platform(
    "Straatbeeld",
    Straatbeeld.collectors,
    (m, r) =>
      Straatbeeld.Straatbeeld.layerWith({}).pipe(
        Layer.provide(client(Straatbeeld.Testing.fakeHttpClient(), m, r)),
        Layer.provide(Straatbeeld.Testing.fakeRegister())
      )
  ),
  platform(
    "Kliko Groep",
    KlikoGroep.collectors,
    (m, r) =>
      KlikoGroep.KlikoGroep.layerWith({}).pipe(
        Layer.provide(client(KlikoGroep.Testing.fakeHttpClient(), m, r)),
        Layer.provide(KlikoGroep.Testing.fakeRegister())
      )
  )
]

interface Run {
  readonly recorder: Recorder
  /** Lookups that ended in a schedule. */
  readonly answered: number
  /** Every failure, as it would reach a log or the live check: tag, message and any detail or issue. */
  readonly failures: ReadonlyArray<string>
  readonly logs: ReadonlyArray<string>
}

/**
 * Each collector of `p`, asked for 0000ZZ 1 and for 0000ZZ 2, each found address then for a year of schedules,
 * with every failure and log line kept. `target` picks the answer `mode` changes: one by its index, or all.
 */
const run = (p: Platform, mode: Mode, target: number | "all" = "all"): Effect.Effect<Run> =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T09:00:00Z")))
    const recorder: Recorder = { target, seen: [], pulled: [], injected: 0 }
    const logs: Array<string> = []
    const logger = Logger.make((options) =>
      logs.push(JSON.stringify([options.message, options.fiber.getRef(References.CurrentLogAnnotations)]))
    )
    const queries = yield* Effect.orDie(Effect.all([
      Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }),
      Address.toQuery({ postCode: "0000ZZ", houseNumber: "2" })
    ]))
    const today = yield* PlainDate.today()
    const outcomes = yield* p.collectors(mode, recorder).pipe(
      Effect.flatMap((all) =>
        Effect.forEach(all, (collector) =>
          Effect.forEach(queries, (query) =>
            collector.findAddresses(query).pipe(
              Effect.flatMap((found) => collector.schedules({ addressId: found[0].id, from: today, to: PlainDate.addDays(today, 365) })),
              Effect.result
            )))
      ),
      Effect.map((perCollector) => perCollector.flat()),
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "All")
    )
    const failures = outcomes.flatMap((o) => o._tag === "Failure" ? [JSON.stringify([o.failure._tag, o.failure.message, o.failure])] : [])
    return { recorder, answered: outcomes.filter((o) => o._tag === "Success").length, failures, logs }
  })

/**
 * No log line holds the postcode, the fakes' street or town, or a URL with a path or query (which can name an
 * address). A bare host may appear: Opzet names the deployment whose calendar entries it skipped.
 */
const assertQuietLogs = (name: string, logs: ReadonlyArray<string>) => {
  for (const line of logs) {
    assert.notMatch(line, /0000\s?ZZ|Teststraat|Testdorp|:\/\/[^\s"\\]+[/?]/i, `${name}: a log line holds an address or a URL`)
  }
}

describe("every provider SDK, on every request", () => {
  it.effect.each(platforms.map((p) => [p.name, p] as const))("%s: HTTPS, no redirect followed, no client span", ([name, p]) =>
    Effect.gen(function*() {
      const { answered, logs, recorder } = yield* run(p, "observe")
      assert.isAbove(answered, 0, `${name}: no lookup reached a schedule, so the check saw too little`)
      assert.isAbove(recorder.seen.length, 0)
      for (const seen of recorder.seen) {
        assert.strictEqual(seen.url.protocol, "https:", `${name}: a request not over HTTPS`)
        assert.strictEqual(`${seen.url.username}${seen.url.password}`, "", `${name}: a request URL with user info, which can move its host`)
        assert.strictEqual(seen.redirect, "manual", `${name}: a request whose redirect the client would follow`)
        if (p.keepsSpan === undefined) assert.isTrue(seen.tracerDisabled, `${name}: a request with a client span`)
      }
      assertQuietLogs(name, logs)
    }))

  it.effect.each(platforms.map((p) => [p.name, p] as const))("%s: an endless body, at any request, is read only up to a cap", ([name, p]) =>
    Effect.gen(function*() {
      const requests = (yield* run(p, "observe")).recorder.seen.length
      for (const target of Arr.range(0, requests - 1)) {
        const { logs, recorder } = yield* run(p, "endless", target)
        const most = Math.max(0, ...recorder.pulled.map((pulled) => pulled()))
        assert.isAtMost(most, Upstream.DEFAULT_MAX_BYTES + 2 * CHUNK, `${name}: ${most} bytes pulled from response ${target}`)
        assertQuietLogs(name, logs)
      }
    }))

  it.effect.each(platforms.map((p) => [p.name, p] as const))("%s: a redirect to another host, at any request, is never followed", ([name, p]) =>
    Effect.gen(function*() {
      const all = yield* run(p, "redirect")
      assert.strictEqual(all.answered, 0, `${name}: a lookup answered through a redirect`)
      const requests = (yield* run(p, "observe")).recorder.seen.length
      for (const target of ["all" as const, ...Arr.range(0, requests - 1)]) {
        const { logs, recorder } = yield* run(p, "redirect", target)
        assert.isFalse(recorder.seen.some((seen) => seen.url.host === ELSEWHERE), `${name}: request ${target} followed the redirect`)
        assertQuietLogs(name, logs)
      }
    }))

  it.effect.each(platforms.map((p) => [p.name, p] as const))("%s: a failure never quotes the answer, at any request", ([name, p]) =>
    Effect.gen(function*() {
      const requests = (yield* run(p, "observe")).recorder.seen.length
      const injected = []
      for (const target of Arr.range(0, requests - 1)) {
        const { failures, logs, recorder } = yield* run(p, "marker", target)
        injected.push(recorder.injected)
        for (const failure of failures) assert.notInclude(failure, MARKER, `${name}: a failure quotes answer ${target}`)
        for (const line of logs) assert.notInclude(line, MARKER, `${name}: a log line quotes answer ${target}`)
        assertQuietLogs(name, logs)
      }
      assert.isAbove(Math.max(0, ...injected), 0, `${name}: no answer had a value to replace, so the check saw nothing`)
    }))
})
