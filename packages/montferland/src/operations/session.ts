/**
 * One conversation with Montferland's afvalwijzer, end to end. Internal to
 * the SDK.
 *
 * The site keeps the chosen address and year in its session cookie
 * (`ASP.NET_SessionId`), as its own pages do: the sign-in form is opened
 * (its first answer only sets the cookie and sends the browser back to the
 * form), the address is posted with the form's state, the calendar page is
 * read, and a year tab is selected before its printable calendar is read.
 * Every operation opens a new {@link Session} with its own cookie jar (a
 * `Ref`, through `HttpClient.withCookiesRef`) and drops it when done, so two
 * households asked about at once never share one: a calendar can never come
 * from another request's address. Cookies and form state are never stored,
 * logged or cached.
 *
 * Every request goes through `Upstream.guard` from `@kliko/core`, under the
 * session's cookie jar: to the fixed host with the SDK's headers. Redirects
 * are never followed: each one the site gives is compared with the one the
 * SDK expects there (the form to itself, a known address to
 * `/introductie.aspx`, a year tab to `/kalender.aspx`), and anything else is
 * an upstream error. The client's own tracing is off: its spans would record
 * bodies, which hold the address. Bodies are read with a size cap.
 */
import { Upstream } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { FIELDS, formState, isRefusal, SUBMIT_LABEL, type Unit } from "../schemas/Page.ts"

/** The pages are about 16 KB; far more is not a page of the afvalwijzer. */
export const MAX_PAGE_BYTES = 512 * 1024

/** The printable calendar is about 420 KB (its pictures); far more is not one. */
export const MAX_PDF_BYTES = 2 * 1024 * 1024

/** What the form said to an address. */
export type SignedIn = "Known" | "Unknown"

/** One session: the requests a lookup needs, sharing one cookie jar. */
export interface Session {
  /** `GET /aanmelden.aspx` twice (the first only sets the cookie): the form's state. */
  readonly form: Effect.Effect<Readonly<Record<string, string>>, UpstreamError>
  /** `POST /aanmelden.aspx`: signs the address in, or the site refuses it in its own words. */
  readonly signIn: (state: Readonly<Record<string, string>>, unit: Unit) => Effect.Effect<SignedIn, UpstreamError>
  /** `GET /kalender.aspx`: the calendar page of the address in the session. */
  readonly calendarPage: Effect.Effect<string, UpstreamError>
  /** `POST /kalender.aspx`: selects a year tab on the calendar page (its postback target). */
  readonly selectYear: (page: string, target: string) => Effect.Effect<void, UpstreamError>
  /** `GET /rpt_afvalkalender.aspx`: the printable calendar of the selected year. */
  readonly printable: Effect.Effect<Uint8Array, UpstreamError>
}

/** Opens a new session. Each call has its own cookie jar. */
export type Sessions = Effect.Effect<Session>

const contentType = (response: HttpClientResponse.HttpClientResponse): string => response.headers["content-type"] ?? ""

/** Fails with the HTTP error, its Retry-After read against Clock. */
const httpError = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

const decode = (operation: string, issue: string) => Effect.fail(new UpstreamDecodeError({ operation, issue }))

/** The HTML of a 200 response. A redirect from a page that needs an address means the session holds none. */
const html = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<string, UpstreamError> =>
  response.status === 302
    ? decode(operation, "the site sent the session elsewhere")
    : response.status !== 200
    ? httpError(operation, response)
    : !contentType(response).startsWith("text/html")
    ? decode(operation, "the body is not HTML")
    : Upstream.readText(operation, response, MAX_PAGE_BYTES)

/** A redirect to exactly `location`, and nothing else. */
const redirectTo = (operation: string, location: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<void, UpstreamError> =>
  response.status === 302 && response.headers["location"] === location
    ? Effect.void
    : response.status === 302 || response.status === 200
    ? decode(operation, "an answer the SDK does not know")
    : httpError(operation, response)

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(Arr.reduce(chunks, 0, (size, chunk) => size + chunk.length))
  Arr.reduce(chunks, 0, (offset, chunk) => {
    out.set(chunk, offset)
    return offset + chunk.length
  })
  return out
}

/** A body's bytes, read only up to `maxBytes`: past it the download stops and the read fails. */
const readBytes = (operation: string, response: HttpClientResponse.HttpClientResponse, maxBytes: number) =>
  response.stream.pipe(
    Stream.mapError(() => new TransportError({ operation, reason: "network", detail: "the body broke off" })),
    Stream.mapAccum(
      () => 0,
      (size, chunk: Uint8Array) => [size + chunk.length, [{ chunk, over: size + chunk.length > maxBytes }]]
    ),
    Stream.mapEffect((part) =>
      part.over
        ? Effect.fail(new UpstreamDecodeError({ operation, issue: `the body is larger than ${maxBytes} bytes` }))
        : Effect.succeed(part.chunk)
    ),
    Stream.runCollect,
    Effect.map((chunks) => concat(Arr.fromIterable(chunks)))
  )

const pdf = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Uint8Array, UpstreamError> =>
  response.status === 302
    ? decode("printable", "the site sent the session elsewhere")
    : response.status !== 200
    ? httpError("printable", response)
    : !contentType(response).startsWith("application/pdf")
    ? decode("printable", "the body is not a PDF")
    : readBytes("printable", response, MAX_PDF_BYTES)

/** Builds the session opener once per layer. */
export const makeSessions = (client: HttpClient.HttpClient, options: Options, policy: Policy): Sessions => {
  // Fixed host, no redirects followed, no client spans (they would record the address).
  // Each session adds its own cookie jar on top of this, below.
  const base = Upstream.guard(client, { host: HOST, headers: { "User-Agent": options.userAgent } })
  /** One request: transport failures typed, a timeout per attempt, transient failures retried. */
  const run = <A>(
    operation: string,
    send: Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, UpstreamError>
  ): Effect.Effect<A, UpstreamError> =>
    Upstream.send(send, read, {
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "montferland request failed",
      span: `Montferland.http.${operation}`
    })
  return Effect.map(Ref.make<ReadonlyArray<Cookies.Cookie>>([]), (jar): Session => {
    const http = base.pipe(HttpClient.withCookiesRef(jar))
    const get = (path: string, accept: string) => http.get(path, { headers: { Accept: accept } })
    const post = (path: string, fields: Readonly<Record<string, string>>) =>
      http.execute(HttpClientRequest.post(path).pipe(
        HttpClientRequest.setHeader("Accept", "text/html"),
        HttpClientRequest.bodyUrlParams(fields)
      ))
    return {
      form: Effect.gen(function*() {
        // The first visit only sets the session cookie and sends the browser back to the form.
        yield* run("cookie", get("/aanmelden.aspx", "text/html"), redirectTo("cookie", "/aanmelden.aspx"))
        const page = yield* run("form", get("/aanmelden.aspx", "text/html"), html("form"))
        return yield* Option.match(formState(page), {
          onNone: () => decode("form", "the form has no state"),
          onSome: Effect.succeed
        })
      }),
      // Retried like any request: signing in only puts the address in this session.
      signIn: (state, unit) =>
        run(
          "signIn",
          post("/aanmelden.aspx", {
            ...state,
            [FIELDS.postCode]: unit.postCode,
            [FIELDS.houseNumber]: unit.houseNumber,
            [FIELDS.suffix]: `${unit.houseLetter}${unit.addition}`,
            [FIELDS.submit]: SUBMIT_LABEL
          }),
          (response) =>
            response.status === 200
              ? Effect.flatMap(html("signIn")(response), (page) =>
                isRefusal(page) ? Effect.succeed<SignedIn>("Unknown") : decode("signIn", "the form answered without a refusal"))
              : Effect.as(redirectTo("signIn", "/introductie.aspx")(response), "Known" satisfies SignedIn)
        ),
      calendarPage: run("calendarPage", get("/kalender.aspx", "text/html"), html("calendarPage")),
      selectYear: (page, target) =>
        Option.match(formState(page), {
          onNone: () => decode("selectYear", "the calendar page has no state"),
          onSome: (state) =>
            run(
              "selectYear",
              post("/kalender.aspx", { ...state, __EVENTTARGET: target, __EVENTARGUMENT: "" }),
              redirectTo("selectYear", "/kalender.aspx")
            )
        }),
      printable: run("printable", get("/rpt_afvalkalender.aspx", "application/pdf"), pdf)
    }
  })
}
