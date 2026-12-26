/**
 * Every failure the same way. Each provider SDK, and PDOK, runs for real over its in-memory upstream (the rows of
 * `sdkPlatforms.ts`, retries off), and one answer is replaced with a fault: no answer within the SDK's timeout, a
 * broken connection, a redirect to another host, 401, 403, 404, 429 (Retry-After 1), 503, an HTML page at 200, JSON
 * that does not decode, or an endless body. The fault replaces the first request of an address lookup, and, after a
 * clean lookup and once kept answers have expired, the first request of a schedule read.
 *
 * Each must fail with `CollectorUnavailable` (PDOK: `LocatorUnavailable`) of the reason and transience in
 * {@link DEFAULT}, never with an answer, "not found", "not listed" or no days. `transient` always agrees with
 * `transientOf(reason)`. A difference recorded today is a named override in {@link OVERRIDES}, with where it is
 * recorded; one that no longer differs fails too, so the table never goes stale.
 *
 * Rows are keyed by `Availability.Provider` and `pdok`: a provider without a row, or a row for no provider, fails.
 *
 * The second block runs every tool in `KlikoTools` over the MCP client, through the real `Calendar` layer, once
 * for each `ResolveError` and once for a defect. Each answers an `isError` result whose only text is JSON
 * `{ error, hint, reason? }`, the same on every tool. `reason` is there exactly for `CollectorUnavailable` and
 * `LocatorUnavailable`. Every answer but an outage, an ambiguous address and a bad input points to the issues
 * page. A collector Kliko cannot read, an address the calendar does not list and a defect say never to say nothing
 * is collected; PDOK's lasting failures do not (recorded in the case).
 *
 * Not checked here: the call log's per-attempt outcome (`CallEvents`), statuses other than these, a fault on a
 * later request than the first of each step, and each SDK's exact "unknown address" answers (their own tests).
 * `toolErrors.test.ts` holds the log lines of a defect and the guest limit.
 */
import { assert, describe, it } from "@effect/vitest"
import {
  Address,
  Calendar,
  CollectorUnavailable,
  type FailureReason,
  Locator,
  LocatorUnavailable,
  Municipality,
  PlainDate,
  type ResolveError,
  ResponseCache,
  Testing,
  transientOf
} from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as KeyValueStore from "effect/persistence/KeyValueStore"
import * as Record from "effect/Record"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import { TestClock } from "effect/testing"
import { Provider } from "../src/Availability.ts"
import { ISSUES_URL } from "../src/Handlers.ts"
import { KlikoTools } from "../src/Tools.ts"
import { connect, serve, settings } from "./harness.ts"
import { platforms } from "./sdkPlatforms.ts"

const FAULTS = ["timeout", "network", "redirect", "401", "403", "404", "429", "503", "html", "badJson", "endless"] as const
type Fault = typeof FAULTS[number]

/** Where the fault goes: the first request of an address lookup, or of a schedule read after a clean lookup. */
type Step = "find" | "schedules"

interface Expected {
  readonly reason: FailureReason
  readonly transient: boolean
}

/** The one rule (`Upstream.reasonOf`, `Upstream.isTransient`): what every fault fails with unless an override says otherwise. */
const DEFAULT: Readonly<Record<Fault, Expected>> = {
  timeout: { reason: "timeout", transient: true },
  network: { reason: "network", transient: true },
  redirect: { reason: "refused", transient: false },
  "401": { reason: "refused", transient: false },
  "403": { reason: "refused", transient: false },
  "404": { reason: "refused", transient: false },
  "429": { reason: "rateLimited", transient: true },
  "503": { reason: "upstreamError", transient: true },
  html: { reason: "unreadable", transient: false },
  badJson: { reason: "unreadable", transient: false },
  endless: { reason: "unreadable", transient: false }
}

/**
 * A recorded difference, at one step or both (default), and where it is recorded: another failure, or an answer
 * (only where the fault leaves the real answer readable, as an endless tail after a whole page).
 */
type Override =
  | { readonly kind: "fails"; readonly reason: FailureReason; readonly transient: boolean; readonly steps?: ReadonlyArray<Step>; readonly source: string }
  | { readonly kind: "answers"; readonly steps?: ReadonlyArray<Step>; readonly source: string }

type Row = Provider | "pdok"

/** Today's recorded differences from {@link DEFAULT}, by row and fault. Each later fix deletes one. */
const OVERRIDES: Partial<Record<Row, Partial<Record<Fault, Override>>>> = {
  burgerportaal: {
    "401": {
      kind: "answers",
      steps: ["schedules"],
      source: "packages/burgerportaal/src/operations/request.ts: a refused token is renewed and the call made once more"
    }
  },
  mijnafvalhulp: {
    redirect: {
      kind: "fails",
      reason: "unreadable",
      transient: false,
      source: "packages/mijnafvalhulp/src/operations/session.ts: a redirect means the session holds no address (audit F6)"
    }
  },
  mijnafvalwijzer: {
    endless: {
      kind: "answers",
      source: "packages/mijnafvalwijzer/README.md, \"Pages are large\": the read stops at the first waste-guide anchor"
    }
  },
  montferland: {
    redirect: {
      kind: "fails",
      reason: "unreadable",
      transient: false,
      source: "packages/montferland/src/operations/session.ts: a redirect means the session holds no address (audit F6)"
    }
  }
}

/** Steps that send no request, so there is nothing to fault, and where that is recorded. */
const WITHOUT_REQUEST: Partial<Record<Row, { readonly steps: ReadonlyArray<Step>; readonly source: string }>> = {
  deafvalapp: {
    steps: ["find"],
    source: "packages/deafvalapp/src/operations/findAddresses.ts: a bare house number is matched in the register alone"
  }
}

/** How one run ended: an answer (and how many items it held), or a failure's tag, reason and transience. */
type Outcome =
  | { readonly _tag: "Answered"; readonly items: number }
  | { readonly _tag: "Failed"; readonly tag: string; readonly reason?: FailureReason; readonly transient?: boolean }

const ELSEWHERE = "https://elsewhere.kliko.test/"
/** Where an endless body stops, so an SDK without a cap fails this test instead of running out of memory. */
const ENDLESS_LIMIT = 16 * 1024 * 1024
const CHUNK = 64 * 1024

const answer = (request: HttpClientRequest.HttpClientRequest, status: number, body: BodyInit | null, headers: HeadersInit = {}) =>
  HttpClientResponse.fromWeb(request, new Response(body, { status, headers }))

/** The faulty answer to `request`; `fake` gives the content type and head of the endless one. */
const faulty = (fault: Fault, request: HttpClientRequest.HttpClientRequest, fake: HttpClient.HttpClient) => {
  const text = { "content-type": "text/plain" }
  switch (fault) {
    case "timeout":
      return Effect.never
    case "network":
      return Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, description: "connection reset" }) }))
    case "redirect":
      return Effect.succeed(answer(request, 302, null, { location: ELSEWHERE }))
    case "401":
    case "403":
    case "404":
    case "503":
      return Effect.succeed(answer(request, Number(fault), "error", text))
    case "429":
      return Effect.succeed(answer(request, 429, "slow down", { ...text, "retry-after": "1" }))
    case "html":
      return Effect.succeed(answer(request, 200, "<!doctype html><html><body><h1>Onderhoud</h1></body></html>", { "content-type": "text/html; charset=utf-8" }))
    case "badJson":
      return Effect.succeed(answer(request, 200, "{\"unexpected\": [", { "content-type": "application/json" }))
    case "endless":
      return Effect.flatMap(fake.execute(request), (real) =>
        Effect.map(Effect.orDie(real.arrayBuffer), (head) => {
          const state = { pulled: 0, headSent: false }
          const pad = new Uint8Array(CHUNK).fill(0x20)
          const stream = new ReadableStream<Uint8Array>({
            pull: (controller) => {
              if (!state.headSent) {
                state.headSent = true
                controller.enqueue(new Uint8Array(head))
              } else if (state.pulled >= ENDLESS_LIMIT) {
                controller.close()
              } else {
                state.pulled += pad.length
                controller.enqueue(pad)
              }
            }
          }, { highWaterMark: 0 })
          return answer(request, 200, stream, { "content-type": real.headers["content-type"] ?? "application/octet-stream" })
        }))
  }
}

/** A client around `fake` that answers the next request with `fault` while armed, then disarms. */
interface Switch {
  armed: boolean
  served: boolean
  requests: number
}

const faultingClient = (fault: Option.Option<Fault>, state: Switch) => (fake: HttpClient.HttpClient): HttpClient.HttpClient =>
  HttpClient.make((request) => {
    state.requests++
    if (!state.armed || Option.isNone(fault)) return fake.execute(request)
    state.armed = false
    state.served = true
    return faulty(fault.value, request, fake)
  })

const outcomeOf = <A>(exit: Exit.Exit<ReadonlyArray<A>, { readonly _tag: string }>): Outcome =>
  Exit.isSuccess(exit)
    ? { _tag: "Answered", items: exit.value.length }
    : Option.match(Exit.findErrorOption(exit), {
      onNone: () => ({ _tag: "Failed", tag: "defect" }),
      onSome: (e) =>
        e instanceof CollectorUnavailable || e instanceof LocatorUnavailable
          ? { _tag: "Failed", tag: e._tag, reason: e.reason, transient: e.transient }
          : { _tag: "Failed", tag: e._tag }
    })

/** A turn of the real event loop: what an SDK decodes off the fiber (Montferland's PDF) gets on in it. */
const realTurn = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))

/**
 * Runs `effect`, and moves the clock past any timeout once `hanging` says a request will never answer. Never before:
 * real work under way, such as decoding a PDF on a slow machine, would then time out too.
 */
const pastTimeouts = <A, E>(effect: Effect.Effect<A, E>, hanging: () => boolean) =>
  Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(Effect.exit(effect))
    while (fiber.pollUnsafe() === undefined && !hanging()) yield* realTurn
    if (fiber.pollUnsafe() === undefined) yield* TestClock.adjust("2 minutes")
    return yield* Fiber.join(fiber)
  })

/** Whether the fault that never answers has been served. */
const hangs = (fault: Option.Option<Fault>, state: Switch) => () => state.served && Option.contains(fault, "timeout")

const queryOf = (houseNumber: string) => Effect.orDie(Address.toQuery({ postCode: "0000ZZ", houseNumber }))

/** Which collector of a row, and which house number under 0000ZZ, its fake answers with days. */
interface Pick {
  readonly collector: number
  readonly houseNumber: string
}

/** How one run went: its outcome, whether the fault was served, and how many requests the step made. */
interface Ran {
  readonly outcome: Outcome
  readonly served: boolean
  readonly requests: number
}

/** One SDK: a collector's lookup of an address, then its schedules, with `fault` at `step` (or none). */
const runSdk = (row: Provider, fault: Option.Option<Fault>, step: Step, pick: Pick): Effect.Effect<Ran> =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T09:00:00Z")))
    const p = platforms.find((p) => p.pkg === row)
    assert.isDefined(p, `${row}: no row in sdkPlatforms.ts`)
    const state: Switch = { armed: false, served: false, requests: 0 }
    const collectors = yield* p!.collectors(faultingClient(fault, state))
    const collector = collectors[pick.collector]!
    state.armed = Option.isSome(fault) && step === "find"
    const found = yield* pastTimeouts(collector.findAddresses(yield* queryOf(pick.houseNumber)), hangs(fault, state))
    if (step === "find" || Exit.isFailure(found)) return { outcome: outcomeOf(found), served: state.served, requests: state.requests }
    // Kept answers (30 seconds) have expired, so the schedule read asks again.
    yield* TestClock.adjust("1 minute")
    const today = yield* PlainDate.today()
    state.armed = Option.isSome(fault)
    state.requests = 0
    const read = yield* pastTimeouts(collector.schedules({ addressId: found.value[0].id, from: today, to: PlainDate.addDays(today, 365) }), hangs(fault, state))
    return { outcome: outcomeOf(read), served: state.served, requests: state.requests }
  })

/** The first collector and house number (1 or 2) a row's fake answers with days: where its faults go. */
const pickOf = (row: Provider) =>
  Effect.gen(function*() {
    const p = platforms.find((p) => p.pkg === row)
    assert.isDefined(p, `${row}: no row in sdkPlatforms.ts`)
    const count = (yield* p!.collectors((fake) => fake)).length
    for (let collector = 0; collector < count; collector++) {
      for (const houseNumber of ["1", "2"]) {
        const ran = yield* runSdk(row, Option.none(), "schedules", { collector, houseNumber })
        if (ran.outcome._tag === "Answered" && ran.outcome.items > 0) return { collector, houseNumber }
      }
    }
    return assert.fail(`${row}: no collector's fake answers 0000ZZ 1 or 2 with days, so the check sees nothing`)
  })

/** PDOK: the municipality of 0000ZZ (`find`) or the addresses under it (`schedules`, the register's listing). */
const runPdok = (fault: Option.Option<Fault>, step: Step): Effect.Effect<Ran> =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T09:00:00Z")))
    const state: Switch = { armed: Option.isSome(fault), served: false, requests: 0 }
    const body = step === "find"
      ? { response: { numFound: 1, docs: [{ gemeentecode: "9999", gemeentenaam: "Testgemeente" }] } }
      : { response: { numFound: 1, docs: [{ huisnummer: 1, straatnaam: "Teststraat", woonplaatsnaam: "Testdorp", gemeentecode: "9999" }] } }
    const fake = HttpClient.make((request) => Effect.succeed(answer(request, 200, JSON.stringify(body), { "content-type": "application/json" })))
    const options = { retry: Schedule.recurs(0) }
    const postCode = (yield* queryOf("1")).postCode
    const lookup: Effect.Effect<ReadonlyArray<unknown>, LocatorUnavailable, HttpClient.HttpClient> = step === "find"
      ? Effect.flatMap(Pdok.make(options), (locator) => locator.municipalities(postCode))
      : Effect.flatMap(Pdok.makeRegister(options), (register) => register.addresses(postCode))
    const exit = yield* pastTimeouts(Effect.provideService(lookup, HttpClient.HttpClient, faultingClient(fault, state)(fake)), hangs(fault, state))
    return { outcome: outcomeOf(exit), served: state.served, requests: state.requests }
  })

const ROWS: ReadonlyArray<Row> = [...Provider.literals, "pdok"]
const STEPS: ReadonlyArray<Step> = ["find", "schedules"]

/** What `fault` at `step` must give at `row`: its override where one applies, else the default. */
const expectedOf = (row: Row, fault: Fault, step: Step): { readonly want: string; readonly source?: string } => {
  const override = OVERRIDES[row]?.[fault]
  const tag = row === "pdok" ? "LocatorUnavailable" : "CollectorUnavailable"
  const failure = (e: Expected) => `${tag} ${e.reason} transient=${e.transient}`
  if (override === undefined || (override.steps !== undefined && !override.steps.includes(step))) return { want: failure(DEFAULT[fault]) }
  return { want: override.kind === "answers" ? "answered" : failure(override), source: override.source }
}

const describeOutcome = (outcome: Outcome): string =>
  outcome._tag === "Answered"
    ? outcome.items === 0 ? "answered with nothing" : "answered"
    : `${outcome.tag}${outcome.reason === undefined ? "" : ` ${outcome.reason} transient=${outcome.transient}`}`

describe("every SDK and PDOK fail the same way", () => {
  it("has a row for every provider and PDOK, and an override only for a known row and fault", () => {
    assert.deepStrictEqual(platforms.map((p) => p.pkg).sort(), [...Provider.literals].sort())
    for (const row of [...Object.keys(OVERRIDES), ...Object.keys(WITHOUT_REQUEST)]) assert.include(ROWS, row, `an override for ${row}, which is no provider`)
    for (const [row, faults] of Object.entries(OVERRIDES)) {
      for (const [fault, override] of Object.entries(faults ?? {})) {
        assert.include(FAULTS, fault, `${row}: an override for ${fault}, which is no fault`)
        assert.isNotEmpty(override.source, `${row} ${fault}: an override without its source`)
        const same = override.kind === "fails" && override.reason === DEFAULT[fault as Fault].reason &&
          override.transient === DEFAULT[fault as Fault].transient
        assert.isFalse(same, `${row} ${fault}: the override says what the default says; delete it`)
      }
    }
  })

  it.effect.each(ROWS.flatMap((row) => STEPS.map((step) => [row, step] as const)))("%s, at %s", ([row, step]) =>
    Effect.gen(function*() {
      const pick = row === "pdok" ? undefined : yield* pickOf(row)
      const run = (fault: Option.Option<Fault>) => row === "pdok" || pick === undefined ? runPdok(fault, step) : runSdk(row, fault, step, pick)
      const clean = yield* run(Option.none())
      assert.strictEqual(describeOutcome(clean.outcome), "answered", `${row} ${step}: the unchanged run did not answer, so the check sees nothing`)
      const without = WITHOUT_REQUEST[row]
      if (without !== undefined && without.steps.includes(step)) {
        // Nothing to fault: the step asks no one. It fails here once it does, so the override goes.
        assert.strictEqual(clean.requests, 0, `${row} ${step}: the step now sends a request; delete its WITHOUT_REQUEST entry`)
        return
      }
      const wrong: Array<string> = []
      for (const fault of FAULTS) {
        const { outcome, served } = yield* run(Option.some(fault))
        assert.isTrue(served, `${row} ${step} ${fault}: the fault was never served`)
        const { source, want } = expectedOf(row, fault, step)
        const actual = describeOutcome(outcome)
        if (actual !== want) wrong.push(`${fault}: ${actual}, expected ${want}${source === undefined ? "" : ` (${source})`}`)
        if (outcome._tag === "Failed" && outcome.reason !== undefined) {
          const transient = transientOf(outcome.reason)
          if (Option.isSome(transient)) {
            assert.strictEqual(outcome.transient, transient.value, `${row} ${step} ${fault}: transient disagrees with transientOf(${outcome.reason})`)
          }
        }
      }
      assert.deepStrictEqual(wrong, [], `${row} at ${step}:\n${wrong.join("\n")}`)
    }), 60_000)
})

/** How a tool case sets up the real `Calendar`: a fake collector and register, and what is wrong with them. */
interface ToolCase {
  readonly name: string
  /** The address arguments; 0000ZZ 1 unless given. */
  readonly args?: Readonly<Record<string, unknown>>
  readonly calendar: Effect.Effect<Layer.Layer<Calendar.Calendar>>
  /** Text only this cause's answer holds, so the case is known to reach it. */
  readonly says: string
  /** The `reason` the answer carries: only an outage or a failure to read has one. */
  readonly reason?: FailureReason
  /** Whether the hint points to the issues page: every answer but an outage, an ambiguous address and a bad input. */
  readonly issues: boolean
  /** Whether it says never to say nothing is collected: every lasting failure Kliko cannot answer. */
  readonly neverNothing: boolean
}

const calendarOver = (collector: Testing.FakeCollector, locator?: Testing.FakeLocator) =>
  Calendar.layerOf(collector).pipe(
    Layer.provide(ResponseCache.layer({ secret: settings().cacheSecret })),
    Layer.provide(KeyValueStore.layerMemory),
    Layer.provide(locator === undefined ? Testing.layerLocator() : Layer.succeed(Locator.Locator, locator))
  )

const fake = () => Testing.makeFake({ name: "Fake Afval" })

const collectorDown = (reason: FailureReason) =>
  Effect.gen(function*() {
    const collector = yield* fake()
    yield* collector.setDown(true, reason)
    return calendarOver(collector)
  })

const locatorDown = (reason: FailureReason) =>
  Effect.gen(function*() {
    const locator = yield* Testing.makeLocator()
    yield* locator.setDown(true, reason)
    return calendarOver(yield* fake(), locator)
  })

const plain = Effect.map(fake(), (collector) => calendarOver(collector))

/** One case per `ResolveError` (both kinds of an outage), and a defect: a new error fails to compile here. */
const TOOL_CASES: Readonly<Record<ResolveError["_tag"] | "defect", ReadonlyArray<ToolCase>>> = {
  InvalidParameters: [{ name: "a postcode Kliko refuses", args: { postcode: "12" }, calendar: plain, says: "postcode must be", issues: false, neverNothing: false }],
  AddressNotFound: [{ name: "an unknown address", args: { house_number: 999 }, calendar: plain, says: "No address found", issues: true, neverNothing: false }],
  AmbiguousAddress: [{ name: "several units", args: { house_number: 2 }, calendar: plain, says: "Several addresses match", issues: false, neverNothing: false }],
  NotListed: [{
    name: "an address the calendar does not list",
    args: { house_number: 3 },
    calendar: Effect.gen(function*() {
      const register = yield* Testing.makeRegister()
      const collector = yield* Testing.makeFake({
        name: "Fake Afval",
        register,
        coverage: {
          served: [Testing.testMunicipality],
          excluded: [],
          unlisted: [{ municipality: Testing.testMunicipality, listed: "homes with their own bins", reason: "Flats use a container.", note: "" }]
        }
      })
      return calendarOver(collector)
    }),
    says: "calendar does not list it",
    issues: true,
    neverNothing: true
  }],
  NotCovered: [{
    name: "a municipality Kliko does not cover",
    calendar: Effect.gen(function*() {
      const locator = yield* Testing.makeLocator({ "0000ZZ": [Municipality.make("9998", "Andergemeente")] })
      return calendarOver(yield* fake(), locator)
    }),
    says: "does not cover Andergemeente",
    issues: true,
    neverNothing: false
  }],
  CollectorUnavailable: [
    { name: "a collector outage", calendar: collectorDown("network"), says: "not answering right now", reason: "network", issues: false, neverNothing: false },
    { name: "a collector Kliko cannot read", calendar: collectorDown("unreadable"), says: "Kliko cannot read Fake Afval", reason: "unreadable", issues: true, neverNothing: true }
  ],
  LocatorUnavailable: [
    { name: "a PDOK outage", calendar: locatorDown("timeout"), says: "(PDOK) is not answering right now", reason: "timeout", issues: false, neverNothing: false },
    // Recorded: PDOK's lasting hints point to the collector's own calendar and the issues page, without "never say
    // nothing is collected" (apps/mcp/src/Handlers.ts, toToolFailure, LocatorUnavailable).
    { name: "a PDOK answer Kliko cannot read", calendar: locatorDown("unreadable"), says: "(PDOK) answered in a way", reason: "unreadable", issues: true, neverNothing: false },
    { name: "a PDOK refusal", calendar: locatorDown("refused"), says: "(PDOK) refused", reason: "refused", issues: true, neverNothing: false }
  ],
  defect: [{
    name: "a defect",
    calendar: Effect.map(fake(), (collector) => calendarOver({ ...collector, findAddresses: () => Effect.die(new TypeError("a bug")) })),
    says: "Kliko ran into a problem of its own",
    issues: true,
    neverNothing: true
  }]
}

const call = (client: Effect.Success<ReturnType<typeof connect>>, name: string, args: Readonly<Record<string, unknown>>) =>
  Effect.gen(function*() {
    const tool = (yield* client.listTools()).find((t) => t.name === name)
    assert.isDefined(tool, name)
    return yield* client.callTool({ tool: tool!, arguments: { ...args } })
  })

const ToolFailureJson = Schema.fromJsonString(Schema.Struct({ error: Schema.String, hint: Schema.String, reason: Schema.optionalKey(Schema.String) }))

/** The only text of an `isError` result, which must parse as `{ error, hint, reason? }` and nothing more. */
const failureText = (name: string, result: { readonly isError?: boolean | undefined; readonly content: ReadonlyArray<unknown> }) => {
  assert.isTrue(result.isError ?? false, `${name}: not a tool error: ${JSON.stringify(result.content)}`)
  const blocks = result.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>
  assert.strictEqual(blocks.length, 1, `${name}: ${blocks.length} content blocks`)
  assert.strictEqual(blocks[0]!.type, "text", name)
  const text = blocks[0]!.text ?? ""
  const parsed = Schema.decodeUnknownSync(ToolFailureJson)(text, { onExcessProperty: "error" })
  return { text, parsed }
}

const TOOL_ROWS = Object.values(TOOL_CASES).flat().map((c) => [c.name, c] as const)

describe("every tool answers every failure in one shape", () => {
  it.effect.each(TOOL_ROWS)("%s", ([, c]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T09:00:00Z")))
      const client = yield* connect(yield* serve({ calendar: yield* c.calendar }))
      const args = { postcode: "0000ZZ", house_number: 1, ...c.args }
      const answers = yield* Effect.forEach(Record.keys(KlikoTools.tools), (name) =>
        Effect.map(call(client, name, name === "get_pickups_on_date" ? { ...args, date: "2026-12-21" } : args), (result) => [name, failureText(name, result)] as const))
      const [, first] = answers[0]!
      for (const [name, { text }] of answers) assert.strictEqual(text, first.text, `${name} answers ${c.name} otherwise than ${answers[0]![0]}`)
      const { error, hint, reason } = first.parsed
      assert.include(error, c.says, `${c.name}: another cause answered`)
      assert.strictEqual(reason, c.reason, `${c.name}: reason`)
      assert.strictEqual(hint.includes(ISSUES_URL), c.issues, `${c.name}: the issues page in the hint`)
      assert.strictEqual(/never say nothing (is collected|goes out)/i.test(hint), c.neverNothing, `${c.name}: "never say nothing is collected" in the hint`)
    }).pipe(Effect.scoped), 30_000)
})
