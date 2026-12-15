/**
 * One conversation with Omrin's calendar form, end to end. Internal to the SDK.
 *
 * Omrin's site shows a calendar the way its own form does: the address lookup
 * (`GET /api/postcodeapi/…`, which the form's script calls as the resident
 * types), the form page (`GET /zelf-regelen/afvalkalender`, which sets an
 * anti-forgery cookie and holds two hidden tokens), the form sent back
 * (`POST`, answered with a redirect to `?step=1` and a session cookie), and
 * the result page (`GET …?step=1`). The form's tokens are bound to the
 * cookies, and the result to the session, so every lookup opens a new
 * {@link Session} with its own cookie jar (a `Ref`, through
 * `HttpClient.withCookiesRef`) and drops it when done: two households asked
 * about at once never share one, and a calendar can never come from another
 * request's address. Cookies and tokens are never stored, logged or cached.
 *
 * Every request goes through `Upstream.guard` from `@kliko/core`, under the
 * session's cookie jar: to the fixed host with the SDK's headers. Redirects
 * are never followed (the form's redirect is checked, then the result page
 * asked for by its fixed path), and the client's own tracing is off: its spans
 * would record URLs and bodies, which hold the address. Bodies are read with
 * `Upstream`'s size cap.
 */
import { Upstream } from "@kliko/core"
import type * as Cookies from "effect/http/Cookies"
import * as Effect from "effect/Effect"
import type * as HttpBody from "effect/http/HttpBody"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { CALENDAR_PATH, HOST, type Options } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { readTokens, type Tokens } from "../schemas/Page.ts"
import { Lookup } from "../schemas/Wire.ts"

/** The redirect the form answers with once it accepted an address. */
export const RESULT_PATH = `${CALENDAR_PATH}?step=1`

/** What the form is sent: the address as Omrin's lookup wrote it. */
export interface Entry {
  readonly postCode: string
  readonly houseNumber: string
  /** Omrin's own form of the letter and addition (`A   1`), exactly as the lookup gave it. */
  readonly addition: string
}

/** One session: the four requests the calendar needs, sharing one cookie jar. */
export interface Session {
  /** The address lookup: Omrin's answer, or none for an address it does not know (`204`). */
  readonly lookup: (postCode: string, houseNumber: string, suffix: string) => Effect.Effect<Option.Option<Lookup>, UpstreamError>
  /** The form page's tokens, its cookie now in the jar. */
  readonly form: Effect.Effect<Tokens, UpstreamError>
  /** Sends the form; succeeds only when Omrin redirects to the result. */
  readonly submit: (tokens: Tokens, entry: Entry) => Effect.Effect<void, UpstreamError>
  /** The result page, as HTML. */
  readonly result: Effect.Effect<string, UpstreamError>
}

/** Opens a new session. Each call has its own cookie jar. */
export type Sessions = Effect.Effect<Session>

const contentType = (response: HttpClientResponse.HttpClientResponse): string => response.headers["content-type"] ?? ""

/** Fails with the HTTP error, its Retry-After read against Clock. */
const httpError = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** The HTML of a 200 response; anything else is an error that quotes nothing. */
const html = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<string, UpstreamError> =>
  response.status !== 200
    ? httpError(operation, response)
    : !contentType(response).startsWith("text/html")
    ? Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not HTML" }))
    : Upstream.readText(operation, response)

/** The lookup's answer: `204` is unknown, a `200` with its JSON is known, anything else fails. */
const lookupAnswer = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Option.Option<Lookup>, UpstreamError> =>
  response.status === 204
    ? Effect.succeedNone
    : response.status !== 200
    ? httpError("lookup", response)
    : !contentType(response).startsWith("application/json")
    ? Effect.fail(new UpstreamDecodeError({ operation: "lookup", issue: "the body is not JSON" }))
    : Upstream.readJson("lookup", response).pipe(
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(Lookup)(body).pipe(
          Effect.mapError((error) => new UpstreamDecodeError({ operation: "lookup", issue: Upstream.issueOf(error) }))
        )
      ),
      Effect.map(Option.some)
    )

/** Whether a redirect leads to the result page on the host. */
export const isResult = (location: string | undefined): boolean =>
  location === RESULT_PATH || location === `${HOST}${RESULT_PATH}`

/** Builds the session opener once per layer. */
export const makeSessions = (client: HttpClient.HttpClient, options: Options, policy: Policy): Sessions => {
  // Fixed host, no redirects followed, no client spans (they would record the address).
  // Each session adds its own cookie jar on top of this, below.
  const base = Upstream.guard(client, { host: HOST, headers: { "User-Agent": options.userAgent } })
  /** One request: transport failures typed, a timeout per attempt, transient failures retried. */
  const run = <A>(
    operation: string,
    send: Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError | HttpBody.HttpBodyError>,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, UpstreamError>
  ): Effect.Effect<A, UpstreamError> =>
    Upstream.send(
      send.pipe(
        // The SDK's own form body could not be encoded: never sent, nothing to retry.
        Effect.catchTag("HttpBodyError", () =>
          Effect.fail(new UpstreamDecodeError({ operation, issue: "the request body could not be encoded" })))
      ),
      read,
      {
        operation,
        timeout: options.requestTimeout,
        policy,
        retryable: isRetryable,
        log: "omrin request failed",
        span: `Omrin.http.${operation}`
      }
    )
  return Effect.map(Ref.make<ReadonlyArray<Cookies.Cookie>>([]), (jar): Session => {
    const http = base.pipe(HttpClient.withCookiesRef(jar))
    return {
      lookup: (postCode, houseNumber, suffix) =>
        run(
          "lookup",
          http.get(
            `/api/postcodeapi/${encodeURIComponent(postCode)}/${encodeURIComponent(houseNumber)}${
              suffix === "" ? "" : `/${encodeURIComponent(suffix)}`
            }`,
            { headers: { Accept: "application/json" } }
          ),
          lookupAnswer
        ),
      form: run("form", http.get(CALENDAR_PATH, { headers: { Accept: "text/html" } }), (response) =>
        Effect.flatMap(html("form")(response), (page) =>
          Option.match(readTokens(page), {
            onNone: () => Effect.fail(new UpstreamDecodeError({ operation: "form", issue: "the page holds no calendar form" })),
            onSome: Effect.succeed
          }))),
      submit: (tokens, entry) =>
        run(
          "submit",
          http.execute(
            HttpClientRequest.post(CALENDAR_PATH).pipe(
              HttpClientRequest.setHeader("Accept", "text/html"),
              HttpClientRequest.bodyUrlParams({
                ZipCode: entry.postCode,
                HouseNr: entry.houseNumber,
                HouseNrAddition: entry.addition,
                __RequestVerificationToken: tokens.verification,
                ufprt: tokens.ufprt
              })
            )
          ),
          (response) =>
            response.status === 302 || response.status === 303
              ? isResult(response.headers["location"])
                ? Effect.void
                : Effect.fail(new UpstreamDecodeError({ operation: "submit", issue: "a redirect elsewhere than the result" }))
              : response.status === 200
              // The form shown again: it did not accept what was sent (a token, say). Never "not found".
              ? Effect.fail(new UpstreamDecodeError({ operation: "submit", issue: "the form was not accepted" }))
              : httpError("submit", response)
        ),
      result: run("result", http.get(RESULT_PATH, { headers: { Accept: "text/html" } }), html("result"))
    }
  })
}
