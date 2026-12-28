/**
 * The shared upstream safeguards, held by every provider SDK on the requests
 * its in-memory upstream leads it to, not only the ones its own tests pick.
 * Each SDK (one row per package under `packages/`, checked below) runs for
 * real: 0000ZZ 1 and 0000ZZ 2, each asked on its own, each address found then
 * asked for a year of schedules; and the same again two hours later, when
 * kept answers have expired and BurgerPortaal renews its token. A client
 * wrapped around the SDK's fake upstream records every request and can change
 * one answer, picked by its place in the run, or all of them:
 *
 * - every request (both rounds): HTTPS, no user info in the URL, redirects
 *   left to the SDK (`redirect: "manual"`), and no client span (its
 *   attributes would hold the URL). Ximmio keeps its span: its URLs hold no
 *   address, which goes in the POST body;
 * - an endless tail on an answer (same headers; its own status and each
 *   error status an SDK reads a body from): the SDK pulls no more than its
 *   own cap for that kind of body and two chunks;
 * - a redirect to another host, on every answer or on one: no request
 *   reaches that host, and with every answer redirected nothing is answered;
 * - marked answers: in JSON every string and every key holding a digit (a
 *   record's key); in a page or ICS file every date, the fake street, town
 *   and postcode; then, as a second variant, every text node of a page (or
 *   every word of other text); and, as a third, the postcode moved to 9999ZZ
 *   (an answer about another address); and, leaving the address alone so the
 *   SDK gets past its address check to its calendar parser, every other
 *   string and text node, every key holding a digit, every number, the
 *   strings of the JSON in a page's attributes (a Livewire snapshot) alone,
 *   or every JSON array wrapped in an object, attribute JSON included. No failure and no
 *   log line holds the marker or 9999ZZ, and the first answer of each kind
 *   that has text to mark was marked in some variant.
 *
 * In every run, no log line (message, annotations or cause) and no failure
 * holds 0000ZZ, the fake street or town, or a URL with a path or query; the
 * caller's own "not found"/"not listed"/"several" may name its postcode,
 * street and town, never a URL. A bare
 * host may be logged: Opzet names the deployment whose entries it skipped.
 *
 * To keep the run short, only the first answer of each distinct kind
 * (method, path, query parameter names, status, content type and length)
 * is changed, each in its own run: the same request answered the same way,
 * at another tenant or deployment, takes the same code. The variants that
 * leave the address alone change the first three of each kind, as one page
 * may be read by the lookup first and by the calendar after it, and only a
 * later read gets past the address check. Retries are off: a retry repeats a
 * request the test already changed.
 *
 * Not covered here:
 * - the text of a PDF (Montferland's calendar) is never marked; its size cap
 *   and inflate cap are (here, and in the workerd check);
 * - statuses other than those listed in `ERROR_STATUSES`, and headers other
 *   than a redirect's `location` (`Retry-After` is the core tests' and the
 *   workerd check's);
 * - a body that breaks off or stalls mid-way (the workerd check);
 * - paths the fakes never lead to: registry entries they do not serve,
 *   requests made only after a failure the fakes cannot produce, and answers
 *   more than two hours apart;
 * - log lines that carry an opaque address id without a postcode: the check
 *   looks for the postcode, the fake street and town and URLs, not ids;
 * - what a whole waste label is (Amsterdam's `reasons`, Afvalinfolijn's
 *   `streams`): any one upstream string in a label's place passes as a label;
 * - a second reader of a kind of request already seen: endless answers,
 *   redirects and most marked ones replace only the first of each kind;
 * - Opzet's Spaarnelanden recheck of an incomplete year, which the default
 *   fake does not lead to;
 * - record keys inside a failure's path: no fake answer fails under one;
 *   `packages/core/test/upstream.test.ts` (`issueOf`) holds their redaction.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Afvalinfolijn from "@kliko/afvalinfolijn"
import * as Amsterdam from "@kliko/amsterdam"
import * as Burgerportaal from "@kliko/burgerportaal"
import * as Circulus from "@kliko/circulus"
import { Address, type Collector, PlainDate, Testing as CoreTesting, Upstream } from "@kliko/core"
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
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Cookies from "effect/http/Cookies"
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
import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { MAX_ICS_BYTES } from "../../../packages/icalendar/src/operations/request.ts"
import { MAX_BODY_BYTES as KLIKOGROEP_MAX_BYTES } from "../../../packages/klikogroep/src/operations/request.ts"
import { MAX_PAGE_BYTES as AFVALHULP_MAX_BYTES } from "../../../packages/mijnafvalhulp/src/operations/session.ts"
import { MAX_PAGE_BYTES as MONTFERLAND_PAGE_BYTES, MAX_PDF_BYTES } from "../../../packages/montferland/src/operations/session.ts"
import { MAX_BODY_BYTES as STRAATBEELD_MAX_BYTES } from "../../../packages/straatbeeld/src/operations/request.ts"
import { montferlandServing, servingUtrecht } from "./workerd/serving.ts"

/**
 * How a marked answer is marked: its data (`values`), every text node or word (`markup`), the postcode moved
 * (`moved`), or, leaving the address alone so the SDK gets past its address check, every other string and text node
 * (`aroundStrings`), every key holding a digit (`aroundKeys`), every number (`aroundNumbers`), every string of the JSON
 * in a page's attributes only (`aroundAttributes`), or every JSON array wrapped in an object (`aroundShape`); JSON
 * inside a page's attributes (a Livewire snapshot) included.
 */
type Variant = "values" | "markup" | "moved" | "aroundStrings" | "aroundKeys" | "aroundNumbers" | "aroundAttributes" | "aroundShape"

/** How the wrapping client changes the answer it targets. */
type Change =
  | { readonly kind: "observe" }
  | { readonly kind: "endless"; readonly status?: number }
  | { readonly kind: "redirect" }
  | { readonly kind: "mark"; readonly variant: Variant; readonly status?: number }

/** One request, and the fake's own answer to it (before any change). */
interface Seen {
  readonly url: URL
  readonly method: string
  readonly redirect: string
  readonly tracerDisabled: boolean
  readonly status: number
  readonly contentType: string
  readonly body: Uint8Array<ArrayBuffer>
}

interface Recorder {
  readonly change: Change
  /** Which answer to change: its index among the run's requests, or every one. */
  readonly target: number | "all"
  readonly seen: Array<Seen>
  /** For each changed endless answer: its content type and the bytes it handed out, read when the run is over. */
  readonly pulled: Array<{ readonly contentType: string; readonly bytes: () => number }>
  /** Values, keys and words the marking replaced. */
  injected: number
}

const CHUNK = 64 * 1024
/** Where an endless tail stops, so an SDK without a cap fails this test instead of running out of memory. */
const ENDLESS_LIMIT = 16 * 1024 * 1024
const ELSEWHERE = "elsewhere.kliko.test"
const MARKER = "KLIKO-CONFORMANCE-MARKER"
/** Error statuses some SDK reads a body from (Amsterdam 400, ROVA and Opzet 404, Kliko Groep 412, Rd4 and Straatbeeld 422, …). */
const ERROR_STATUSES = [400, 404, 409, 410, 412, 422, 500]
/** Statuses a web `Response` may not give a body. */
const NULL_BODY = [101, 103, 204, 205, 304]
/** Per test: a row runs its SDK a few hundred times, in seconds even on a busy machine; a hang fails within a minute. */
const TIMEOUT = 60_000

const decoder = new TextDecoder()
const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const isPdf = (contentType: string) => contentType.startsWith("application/pdf")
const isHtml = (text: string) => /<[a-z!/]/i.test(text)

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

/** `text` with each match of `pattern` replaced by what `by` makes of it, counted. */
const replacing = (text: string, pattern: RegExp, by: (match: string) => string, recorder: Recorder) =>
  text.replace(pattern, (match) => {
    recorder.injected++
    return by(match)
  })

/** In a page or calendar file: every date, the fakes' street and town, and the postcode. */
const DATA_IN_TEXT = /\d{4}-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{8}|Teststraat|Testdorp|0000 ?ZZ/g
/** Every text node of a page. */
const TEXT_NODE = />([^<]*\S[^<]*)</g
/** Every word of text that is not a page. */
const WORD = /[A-Za-z]{3,}/g

/** The address as the fakes write it: its street, town and postcode, and a house number, letter or addition. */
const ADDRESS = /Teststraat|Testdorp|0000 ?ZZ/i
const isAddressPart = (text: string) => ADDRESS.test(text) || /^\s*[0-9A-Za-z-]{0,4}\s*$/.test(text)

/** JSON with everything but the address marked, as the `around…` variant says. */
const markAround = (value: unknown, variant: Variant, recorder: Recorder): unknown => {
  if (typeof value === "string") {
    if ((variant !== "aroundStrings" && variant !== "aroundAttributes") || isAddressPart(value)) return value
    recorder.injected++
    return MARKER
  }
  if (typeof value === "number") {
    if (variant !== "aroundNumbers") return value
    recorder.injected++
    return MARKER
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => markAround(v, variant, recorder))
    if (variant !== "aroundShape") return items
    recorder.injected++
    return { [MARKER]: items }
  }
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([k, v], i) => {
    const key = variant === "aroundKeys" && /\d/.test(k) ? `${MARKER}${i}` : k
    if (key !== k) recorder.injected++
    return [key, markAround(v, variant, recorder)]
  }))
}

const unescapeHtml = (text: string) =>
  text.replace(/&quot;/g, "\"").replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#039;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** A page with everything but the address marked: JSON in its attributes, and its other text nodes (`aroundStrings`) or their numbers (`aroundNumbers`). */
const markPageAround = (html: string, variant: Variant, recorder: Recorder): string => {
  const attributes = html.replace(/="([^"]*)"/g, (whole, value: string) =>
    Option.match(parseJson(unescapeHtml(value)), {
      onSome: (json) => typeof json === "object" && json !== null ? `="${escapeHtml(JSON.stringify(markAround(json, variant, recorder)))}"` : whole,
      onNone: () => whole
    }))
  return variant !== "aroundStrings" && variant !== "aroundNumbers" ? attributes : attributes.replace(TEXT_NODE, (whole, text: string) => {
    if (isAddressPart(text)) return whole
    if (variant === "aroundStrings") {
      recorder.injected++
      return `>${MARKER}<`
    }
    // Numbers outside the address (a year tab, a day): the text around them stays.
    return `>${replacing(text, /\d+/g, () => MARKER, recorder)}<`
  })
}

/** The answer's body, marked as `variant` says; a PDF as it is. */
const marked = (body: Uint8Array<ArrayBuffer>, contentType: string, variant: Variant, recorder: Recorder) => {
  if (isPdf(contentType)) return body
  const text = decoder.decode(body)
  if (variant.startsWith("around")) {
    return Option.match(parseJson(text), {
      onSome: (json) => JSON.stringify(markAround(json, variant, recorder)),
      onNone: () =>
        isHtml(text)
          ? markPageAround(text, variant, recorder)
          : variant === "aroundStrings"
          ? replacing(text, WORD, (word) => ADDRESS.test(word) ? word : MARKER, recorder)
          : variant === "aroundNumbers"
          ? replacing(text, /\d+/g, () => MARKER, recorder)
          : text
    })
  }
  if (variant === "moved") return replacing(text, /0000( ?)ZZ/g, (match) => match.replace("0000", "9999"), recorder)
  return Option.match(parseJson(text), {
    onSome: (json) => variant === "values" ? JSON.stringify(markJson(json, recorder)) : text,
    onNone: () =>
      variant === "values"
        ? replacing(text, DATA_IN_TEXT, () => MARKER, recorder)
        : isHtml(text)
        ? replacing(text, TEXT_NODE, () => `>${MARKER}<`, recorder)
        : replacing(text, WORD, () => MARKER, recorder)
  })
}

/** Whether an answer has something to mark: not a PDF, and some text (in JSON: a string or a key holding a digit). */
const markable = (seen: Seen): boolean => {
  if (isPdf(seen.contentType) || NULL_BODY.includes(seen.status)) return false
  const text = decoder.decode(seen.body)
  const count: Recorder = { change: { kind: "observe" }, target: "all", seen: [], pulled: [], injected: 0 }
  return Option.match(parseJson(text), {
    onSome: (json) => {
      markJson(json, count)
      return count.injected > 0
    },
    onNone: () => /[A-Za-z]{3,}|\d{4}-\d{2}-\d{2}/.test(text)
  })
}

const response = (request: HttpClientRequest.HttpClientRequest, status: number, body: BodyInit | null, headers: HeadersInit) =>
  HttpClientResponse.fromWeb(request, new Response(NULL_BODY.includes(status) ? null : body, { status, headers }))

const changed = (request: HttpClientRequest.HttpClientRequest, seen: Seen, headers: Headers, recorder: Recorder) => {
  const change = recorder.change
  if (change.kind === "observe") return response(request, seen.status, seen.body, headers)
  if (change.kind === "redirect") return response(request, 302, null, { location: `https://${ELSEWHERE}/` })
  if (change.kind === "mark") return response(request, change.status ?? seen.status, marked(seen.body, seen.contentType, change.variant, recorder), headers)
  const status = change.status ?? seen.status
  if (NULL_BODY.includes(status)) return response(request, status, null, headers)
  const pad = new Uint8Array(CHUNK).fill(0x20)
  const state = { pulled: 0, headSent: false }
  recorder.pulled.push({ contentType: seen.contentType, bytes: () => state.pulled })
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (!state.headSent) {
        state.headSent = true
        state.pulled += seen.body.length
        controller.enqueue(seen.body)
      } else if (state.pulled >= ENDLESS_LIMIT) {
        controller.close()
      } else {
        state.pulled += pad.length
        controller.enqueue(pad)
      }
    }
  }, { highWaterMark: 0 })
  return response(request, status, stream, headers)
}

/** The SDK's in-memory upstream behind a client that records each request and changes the targeted answer. */
const wrap = (fake: HttpClient.HttpClient, recorder: Recorder): HttpClient.HttpClient =>
  HttpClient.make((request, url, _signal, fiber) => {
    const redirect = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect ?? "follow"
    const tracerDisabled = fiber.getRef(HttpClient.TracerDisabledWhen)(request)
    if (url.host === ELSEWHERE) {
      recorder.seen.push({ url, method: request.method, redirect, tracerDisabled, status: 200, contentType: "", body: new Uint8Array() })
      return Effect.succeed(response(request, 200, "{}", {}))
    }
    return Effect.flatMap(fake.execute(request), (answer) =>
      Effect.map(Effect.orDie(answer.arrayBuffer), (buffer) => {
        const index = recorder.seen.length
        const seen: Seen = {
          url,
          method: request.method,
          redirect,
          tracerDisabled,
          status: answer.status,
          contentType: answer.headers["content-type"] ?? "",
          body: new Uint8Array(buffer)
        }
        recorder.seen.push(seen)
        // The fake's headers as sent, each cookie on its own line (a session SDK keeps them), the length dropped.
        const headers = new Headers(Object.entries(answer.headers).filter(([k]) => k !== "content-length" && k !== "set-cookie"))
        for (const cookie of Cookies.toSetCookieHeaders(answer.cookies)) headers.append("set-cookie", cookie)
        const target = recorder.target === "all" || recorder.target === index
        return target ? changed(request, seen, headers, recorder) : response(request, seen.status, seen.body, headers)
      }))
  })

const client = (fake: HttpClient.HttpClient, recorder: Recorder) => Layer.succeed(HttpClient.HttpClient, wrap(fake, recorder))

interface Platform {
  /** The package's directory under `packages/`. */
  readonly pkg: string
  readonly name: string
  /** Whether the SDK's client keeps its own span (its URLs hold no address). */
  readonly keepsSpan?: true
  /** The most the SDK may read of a body of this content type. */
  readonly cap: (contentType: string) => number
  /**
   * The debug annotations, by key, that list upstream waste-type labels the SDK could not map, logged on purpose
   * so they can be mapped, with the fixed reasons a label may carry. A marker is allowed there only as a whole
   * label; the line is still checked for an address or a URL.
   */
  readonly wasteLabels?: Readonly<Record<string, ReadonlyArray<string>>>
  readonly collectors: (recorder: Recorder) => Effect.Effect<ReadonlyArray<Collector.WasteCollector>>
}

const defaultCap = () => Upstream.DEFAULT_MAX_BYTES

/** A row: the SDK's own layer over the wrapped fake, its retries off, and the register it reads where it reads one. */
const platform = <S>(
  pkg: string,
  name: string,
  collectors: Effect.Effect<ReadonlyArray<Collector.WasteCollector>, never, S>,
  layer: (recorder: Recorder) => Layer.Layer<S>,
  options: {
    readonly keepsSpan?: true
    readonly cap?: (contentType: string) => number
    readonly wasteLabels?: Readonly<Record<string, ReadonlyArray<string>>>
  } = {}
): Platform => ({
  pkg,
  name,
  ...(options.keepsSpan === undefined ? {} : { keepsSpan: options.keepsSpan }),
  ...(options.wasteLabels === undefined ? {} : { wasteLabels: options.wasteLabels }),
  cap: options.cap ?? defaultCap,
  collectors: (recorder) => Effect.provide(collectors, layer(recorder))
})

const platforms: ReadonlyArray<Platform> = [
  platform(
    "ximmio",
    "Ximmio",
    Ximmio.collectors,
    (r) =>
      Ximmio.Ximmio.layerWith({}).pipe(
        Layer.provide(client(Ximmio.Testing.fakeHttpClient(), r)),
        Layer.provide(CoreTesting.layerRegister({})),
        Layer.provide(Ximmio.Retry.layer(Ximmio.Retry.noRetries))
      ),
    { keepsSpan: true }
  ),
  platform(
    "opzet",
    "Opzet",
    Opzet.collectors,
    (r) => Opzet.Opzet.layerWith({}).pipe(Layer.provide(client(Opzet.Testing.fakeHttpClient(), r)), Layer.provide(Opzet.Retry.layer(Opzet.Retry.noRetries))),
    // The key of each stream with an unmapped icon (`Client.ts`).
    { wasteLabels: { streams: [] } }
  ),
  platform(
    "mijnafvalwijzer",
    "MijnAfvalwijzer",
    MijnAfvalwijzer.collectors,
    (r) =>
      MijnAfvalwijzer.MijnAfvalwijzer.layerWith({}).pipe(
        Layer.provide(client(MijnAfvalwijzer.Testing.fakeHttpClient(), r)),
        Layer.provide(CoreTesting.layerRegister({})),
        Layer.provide(MijnAfvalwijzer.Retry.layer(MijnAfvalwijzer.Retry.noRetries))
      ),
    { cap: () => MijnAfvalwijzer.MijnAfvalwijzerConfig.DEFAULT_MAX_BYTES }
  ),
  platform("rova", "ROVA", Rova.collectors, (r) =>
    Rova.Rova.layerWith({}).pipe(Layer.provide(client(Rova.Testing.fakeHttpClient(), r)), Layer.provide(Rova.Retry.layer(Rova.Retry.noRetries)))),
  platform("circulus", "Circulus", Circulus.collectors, (r) =>
    Circulus.Circulus.layerWith({}).pipe(
      Layer.provide(client(Circulus.Testing.fakeHttpClient(), r)),
      Layer.provide(Circulus.Retry.layer(Circulus.Retry.noRetries))
    )),
  platform(
    "amsterdam",
    "Amsterdam",
    Amsterdam.collectors,
    (r) =>
      Amsterdam.Amsterdam.layerWith({}).pipe(
        Layer.provide(client(Amsterdam.Testing.fakeHttpClient(), r)),
        Layer.provide(Amsterdam.Retry.layer(Amsterdam.Retry.noRetries))
      ),
    // `fraction: reason` for each unresolved row (`schemas/Rule.ts`, `RowReason`).
    {
      wasteLabels: {
        reasons: [
          "fraction and route type",
          "dated notice",
          "notice",
          "weekday",
          "put-out time",
          "nth weekday with several days",
          "4-weekly without a start date",
          "4-weekly start date on another weekday",
          "date list for no current year",
          "date list for next year",
          "interval",
          "frequency"
        ]
      }
    }
  ),
  platform("rd4", "Rd4", Rd4.collectors, (r) =>
    Rd4.Rd4.layerWith({}).pipe(Layer.provide(client(Rd4.Testing.fakeHttpClient(), r)), Layer.provide(Rd4.Retry.layer(Rd4.Retry.noRetries)))),
  platform(
    "deafvalapp",
    "DeAfvalApp",
    DeAfvalApp.collectors,
    (r) =>
      DeAfvalApp.DeAfvalApp.layerWith({}).pipe(
        Layer.provide(client(DeAfvalApp.Testing.fakeHttpClient(), r)),
        Layer.provide(DeAfvalApp.Testing.fakeRegister()),
        Layer.provide(DeAfvalApp.Retry.layer(DeAfvalApp.Retry.noRetries))
      ),
    { cap: () => DeAfvalApp.Wire.MAX_BODY_LENGTH }
  ),
  platform(
    "afvalinfolijn",
    "Afvalinfolijn",
    Afvalinfolijn.collectors,
    (r) =>
      Afvalinfolijn.Afvalinfolijn.layerWith({}).pipe(
        Layer.provide(client(Afvalinfolijn.Testing.fakeHttpClient(), r)),
        Layer.provide(Afvalinfolijn.Retry.layer(Afvalinfolijn.Retry.noRetries))
      ),
    // The key of each stream with an unmapped name (`Client.ts`).
    { wasteLabels: { streams: [] } }
  ),
  platform("irado", "Irado", Irado.collectors, (r) =>
    Irado.Irado.layerWith({}).pipe(Layer.provide(client(Irado.Testing.fakeHttpClient(), r)), Layer.provide(Irado.Retry.layer(Irado.Retry.noRetries)))),
  platform("reinis", "Reinis", Reinis.collectors, (r) =>
    Reinis.Reinis.layerWith({}).pipe(Layer.provide(client(Reinis.Testing.fakeHttpClient(), r)), Layer.provide(Reinis.Retry.layer(Reinis.Retry.noRetries)))),
  platform("burgerportaal", "BurgerPortaal", Burgerportaal.collectorsOf(servingUtrecht), (r) =>
    Burgerportaal.Burgerportaal.layerWith({ apiKey: Option.some(Redacted.make(Burgerportaal.Testing.FAKE_API_KEY)) }).pipe(
      Layer.provide(client(Burgerportaal.Testing.fakeHttpClient(), r)),
      Layer.provide(Burgerportaal.Retry.layer(Burgerportaal.Retry.noRetries))
    )),
  platform("omrin", "Omrin", Omrin.collectors, (r) =>
    Omrin.Omrin.layerWith({}).pipe(Layer.provide(client(Omrin.Testing.fakeHttpClient(), r)), Layer.provide(Omrin.Retry.layer(Omrin.Retry.noRetries)))),
  platform(
    "mijnafvalhulp",
    "Afvalhulp",
    MijnAfvalhulp.collectors,
    (r) =>
      MijnAfvalhulp.MijnAfvalhulp.layerWith({}).pipe(
        Layer.provide(client(MijnAfvalhulp.Testing.fakeHttpClient(), r)),
        Layer.provide(MijnAfvalhulp.Testing.fakeRegister()),
        Layer.provide(MijnAfvalhulp.Retry.layer(MijnAfvalhulp.Retry.noRetries))
      ),
    { cap: () => AFVALHULP_MAX_BYTES }
  ),
  platform(
    "icalendar",
    "iCalendar",
    ICalendar.collectors,
    (r) =>
      ICalendar.ICalendar.layerWith({}).pipe(
        Layer.provide(client(ICalendar.Testing.fakeHttpClient(), r)),
        Layer.provide(ICalendar.Testing.fakeRegister()),
        Layer.provide(ICalendar.Retry.layer(ICalendar.Retry.noRetries))
      ),
    { cap: (contentType) => contentType.startsWith("text/calendar") ? MAX_ICS_BYTES : ICalendar.Page.MAX_PAGE_BYTES }
  ),
  platform(
    "montferland",
    "Montferland",
    montferlandServing,
    (r) =>
      Montferland.Montferland.layerWith({}).pipe(
        Layer.provide(client(Montferland.Testing.fakeHttpClient(), r)),
        Layer.provide(Montferland.Retry.layer(Montferland.Retry.noRetries))
      ),
    { cap: (contentType) => isPdf(contentType) ? MAX_PDF_BYTES : MONTFERLAND_PAGE_BYTES }
  ),
  platform(
    "straatbeeld",
    "Straatbeeld",
    Straatbeeld.collectors,
    (r) =>
      Straatbeeld.Straatbeeld.layerWith({}).pipe(
        Layer.provide(client(Straatbeeld.Testing.fakeHttpClient(), r)),
        Layer.provide(Straatbeeld.Testing.fakeRegister()),
        Layer.provide(Straatbeeld.Retry.layer(Straatbeeld.Retry.noRetries))
      ),
    { cap: () => STRAATBEELD_MAX_BYTES }
  ),
  platform(
    "klikogroep",
    "Kliko Groep",
    KlikoGroep.collectors,
    (r) =>
      KlikoGroep.KlikoGroep.layerWith({}).pipe(
        Layer.provide(client(KlikoGroep.Testing.fakeHttpClient(), r)),
        Layer.provide(KlikoGroep.Testing.fakeRegister()),
        Layer.provide(KlikoGroep.Retry.layer(KlikoGroep.Retry.noRetries))
      ),
    { cap: () => KLIKOGROEP_MAX_BYTES }
  )
]

interface Run {
  readonly recorder: Recorder
  /** Lookups that ended in a schedule. */
  readonly answered: number
  /** Every failure as it would reach a log, the live check or a caller: its tag and its JSON (message, detail, issue). */
  readonly failures: ReadonlyArray<{ readonly tag: string; readonly text: string }>
  /** Every log line, at any level: message, annotations and cause. */
  readonly logs: ReadonlyArray<string>
}

/**
 * Each collector of `p`, asked for 0000ZZ 1 and 0000ZZ 2, each found address then for a year of schedules; the same
 * again two hours later. `change` is made to the answer `target` names: one by its index, or all.
 */
const run = (p: Platform, change: Change, target: number | "all" = "all"): Effect.Effect<Run> =>
  Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-20T09:00:00Z")))
    const recorder: Recorder = { change, target, seen: [], pulled: [], injected: 0 }
    const logs: Array<string> = []
    const logger = Logger.make((options) =>
      logs.push(JSON.stringify([
        options.message,
        options.fiber.getRef(References.CurrentLogAnnotations),
        options.cause.reasons.length === 0 ? "" : Cause.pretty(options.cause)
      ]))
    )
    const queries = yield* Effect.orDie(Effect.all([
      Address.toQuery({ postCode: "0000ZZ", houseNumber: "1" }),
      Address.toQuery({ postCode: "0000ZZ", houseNumber: "2" })
    ]))
    const round = (all: ReadonlyArray<Collector.WasteCollector>) =>
      Effect.flatMap(PlainDate.today(), (today) =>
        Effect.forEach(all, (collector) =>
          Effect.forEach(queries, (query) =>
            collector.findAddresses(query).pipe(
              Effect.flatMap((found) => collector.schedules({ addressId: found[0].id, from: today, to: PlainDate.addDays(today, 365) })),
              Effect.result
            ))))
    const outcomes = yield* p.collectors(recorder).pipe(
      Effect.flatMap((all) =>
        Effect.gen(function*() {
          const first = yield* round(all)
          // Kept answers have expired, and BurgerPortaal's token (an hour) is renewed.
          yield* TestClock.adjust("2 hours")
          const second = yield* round(all)
          return [...first.flat(), ...second.flat()]
        })
      ),
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "All")
    )
    const failures = outcomes.flatMap((o) => o._tag === "Failure" ? [{ tag: o.failure._tag, text: JSON.stringify([o.failure.message, o.failure]) }] : [])
    return { recorder, answered: outcomes.filter((o) => o._tag === "Success").length, failures, logs }
  })

/** The postcode, the fakes' street or town, or a URL with a path or query (which can name an address). */
const PRIVATE = /0000\s?ZZ|Teststraat|Testdorp|:\/\/[^\s"\\]+[/?]/i
/** A URL with a path or query, which no failure may hold, not even the caller's own "not found". */
const URL_WITH_PATH = /:\/\/[^\s"\\]+[/?]/i
/** Failures that say the caller's own query back to them: they may name its postcode, street and town, nothing more. */
const OWN_QUERY = ["AddressNotFound", "NotListed", "AmbiguousAddress"]

/** The JSON of a log line: message, annotations, cause. */
const LogLine = Schema.fromJsonString(Schema.Tuple([Schema.Unknown, Schema.Record(Schema.String, Schema.Unknown), Schema.Unknown]))

/**
 * A log line without the whole waste-type labels its row declares (see {@link Platform.wasteLabels}): an item of a
 * declared annotation, split on ", ", is dropped only when it is exactly the marker, or the marker followed by ": "
 * and one of the row's fixed reasons. Any other item stays, so a label with more upstream content still fails.
 */
const withoutWasteLabels = (line: string, labels: Platform["wasteLabels"]): string => {
  if (labels === undefined) return line
  const [message, annotations, cause] = Schema.decodeUnknownSync(LogLine)(line)
  const whole = (reasons: ReadonlyArray<string>) => (item: string) => item === MARKER || reasons.some((reason) => item === `${MARKER}: ${reason}`)
  return JSON.stringify([
    message,
    Object.fromEntries(Object.entries(annotations).map(([k, v]) => {
      const reasons = labels[k]
      return reasons === undefined || typeof v !== "string" ? [k, v] : [k, v.split(", ").filter((item) => !whole(reasons)(item)).join(", ")]
    })),
    cause
  ])
}

/** Nothing logged, and no failure but the caller's own "not found", names the address or a URL; nothing quotes a mark. */
const assertQuiet = (name: string, p: Platform, { failures, logs }: Run, at: string) => {
  for (const line of logs) {
    assert.notMatch(line, PRIVATE, `${name} (${at}): a log line holds an address or a URL`)
    assert.notInclude(withoutWasteLabels(line, p.wasteLabels), MARKER, `${name} (${at}): a log line quotes the answer`)
    assert.notMatch(line, /9999 ?ZZ/, `${name} (${at}): a log line quotes the answer's address`)
  }
  for (const failure of failures) {
    assert.notMatch(failure.text, OWN_QUERY.includes(failure.tag) ? URL_WITH_PATH : PRIVATE, `${name} (${at}): a failure holds an address or a URL`)
    assert.notInclude(failure.text, MARKER, `${name} (${at}): a failure quotes the answer`)
    assert.notMatch(failure.text, /9999 ?ZZ/, `${name} (${at}): a failure quotes the answer's address`)
  }
}

/** How many answers of one kind the variants that leave the address alone change, each in its own run. */
const PER_KIND = 3

/** The first `perKind` requests of each distinct kind of answer in an unchanged run, by index: those whose change can take new code. */
const targetsOf = (seen: ReadonlyArray<Seen>, perKind = 1): ReadonlyArray<number> => {
  const kindOf = (s: Seen) =>
    [s.method, s.url.pathname, [...s.url.searchParams.keys()].sort().join(","), s.status, s.contentType, s.body.length].join(" ")
  const kinds = seen.map(kindOf)
  // The first few of each kind: one page can be read by the lookup first and by the calendar after it.
  const earlier = (i: number) => kinds.slice(0, i).filter((kind) => kind === kinds[i]).length
  return Arr.filter(Arr.range(0, seen.length - 1), (i) => earlier(i) < perKind && seen[i]!.url.host !== ELSEWHERE)
}

const rows = platforms.map((p) => [p.name, p] as const)

describe("every provider SDK, on the requests its fake leads to", () => {
  it("has a row for every SDK package", () => {
    const root = join(import.meta.dirname, "../../..")
    const sdks = readdirSync(join(root, "packages"))
      .filter((name) => !["core", "pdok"].includes(name) && statSync(join(root, "packages", name, "src")).isDirectory())
      .sort()
    assert.deepStrictEqual(platforms.map((p) => p.pkg).sort(), sdks)
  })

  it.effect.each(rows)("%s: every request over HTTPS, no redirect followed, no client span", ([name, p]) =>
    Effect.gen(function*() {
      const observed = yield* run(p, { kind: "observe" })
      assert.isAbove(observed.answered, 0, `${name}: no lookup reached a schedule, so the check saw too little`)
      for (const seen of observed.recorder.seen) {
        assert.strictEqual(seen.url.protocol, "https:", `${name}: a request not over HTTPS`)
        assert.strictEqual(`${seen.url.username}${seen.url.password}`, "", `${name}: a request URL with user info, which can move its host`)
        assert.strictEqual(seen.redirect, "manual", `${name}: a request whose redirect the client would follow`)
        if (p.keepsSpan === undefined) assert.isTrue(seen.tracerDisabled, `${name}: a request with a client span`)
      }
      assertQuiet(name, p, observed, "unchanged")
    }), TIMEOUT)

  it.effect.each(rows)("%s: an endless body is read only up to the SDK's cap, at any answer and error status", ([name, p]) =>
    Effect.gen(function*() {
      const targets = targetsOf((yield* run(p, { kind: "observe" })).recorder.seen)
      for (const target of targets) {
        for (const status of [undefined, ...ERROR_STATUSES]) {
          const at = `answer ${target}${status === undefined ? "" : ` as ${status}`}`
          const result = yield* run(p, status === undefined ? { kind: "endless" } : { kind: "endless", status }, target)
          for (const { bytes, contentType } of result.recorder.pulled) {
            assert.isAtMost(bytes(), p.cap(contentType) + 2 * CHUNK, `${name}: ${bytes()} bytes pulled from ${at} (${contentType})`)
          }
          assertQuiet(name, p, result, at)
        }
      }
    }), TIMEOUT)

  it.effect.each(rows)("%s: a redirect to another host, at any answer, is never followed", ([name, p]) =>
    Effect.gen(function*() {
      const all = yield* run(p, { kind: "redirect" })
      assert.strictEqual(all.answered, 0, `${name}: a lookup answered through a redirect`)
      const targets = targetsOf((yield* run(p, { kind: "observe" })).recorder.seen)
      for (const target of ["all" as const, ...targets]) {
        const result = yield* run(p, { kind: "redirect" }, target)
        assert.isFalse(result.recorder.seen.some((seen) => seen.url.host === ELSEWHERE), `${name}: answer ${target} redirected and followed`)
        assertQuiet(name, p, result, `answer ${target} redirected`)
      }
    }), TIMEOUT)

  it.effect.each(rows)("%s: a failure never quotes a marked answer", ([name, p]) =>
    Effect.gen(function*() {
      const observed = (yield* run(p, { kind: "observe" })).recorder.seen
      const firsts = targetsOf(observed)
      for (const target of targetsOf(observed, PER_KIND)) {
        const first = firsts.includes(target)
        const changes: ReadonlyArray<Extract<Change, { kind: "mark" }>> = [
          ...(first
            ? [
              { kind: "mark" as const, variant: "values" as const },
              ...ERROR_STATUSES.map((status) => ({ kind: "mark" as const, variant: "values" as const, status })),
              { kind: "mark" as const, variant: "markup" as const },
              { kind: "mark" as const, variant: "moved" as const }
            ]
            : []),
          { kind: "mark", variant: "aroundStrings" },
          { kind: "mark", variant: "aroundKeys" },
          { kind: "mark", variant: "aroundNumbers" },
          { kind: "mark", variant: "aroundAttributes" },
          { kind: "mark", variant: "aroundShape" }
        ]
        const injected = []
        for (const change of changes) {
          const result = yield* run(p, change, target)
          injected.push(result.recorder.injected)
          assertQuiet(name, p, result, `answer ${target} marked (${change.variant}${change.status === undefined ? "" : ` ${change.status}`})`)
        }
        const answer = observed[target]
        if (first && answer !== undefined && markable(answer)) {
          assert.isAbove(Math.max(...injected), 0, `${name}: answer ${target} (${answer.contentType}) has text, and none was marked`)
        }
      }
    }), TIMEOUT)
})
