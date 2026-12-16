/**
 * One conversation with Afvalhulp's site, end to end. Internal to the SDK.
 *
 * Afvalhulp keeps the chosen address in its session cookie
 * (`afvalhulp_session`), as its own site does: the address form is opened,
 * the address is submitted with the form's CSRF token, and the calendar page
 * is read in the same session. Every operation opens a new {@link Session}
 * with its own cookie jar (a `Ref`, through `HttpClient.withCookiesRef`) and
 * drops it when done, so two households asked about at once never share one:
 * a calendar can never come from another request's address. Cookies and the
 * token are never stored, logged or cached.
 *
 * Every request goes through `Upstream.guard` from `@kliko/core`, under the
 * session's cookie jar: to the fixed host with the SDK's headers. Redirects
 * are never followed: the answer to the form is a redirect, and its
 * `Location` is only compared with the two the SDK knows (the host's root
 * when the address was accepted, `/postcode` when it was refused). The
 * client's own tracing is off: its spans would record URLs and bodies, which
 * hold the address. Bodies are read with a size cap.
 *
 * The calendar page also links the address's calendar file, at a URL that
 * opens it without the session. That URL is a capability: the SDK never
 * reads, keeps or logs it.
 */
import { Upstream } from "@kliko/core"
import type * as Cookies from "effect/http/Cookies"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { readRefusal, readToken, type Refusal } from "../schemas/Page.ts"

/** The calendar page is about 100 KB; far more is not a calendar page. */
export const MAX_PAGE_BYTES = 1024 * 1024

/** What the form said to an address. */
export type Submitted = "Accepted" | "Refused"

/** One session: the requests a lookup needs, sharing one cookie jar. */
export interface Session {
  /** `GET /postcode`: opens the session and gives the form's CSRF token. */
  readonly form: Effect.Effect<string, UpstreamError>
  /** `POST /postcode`: submits the address; Afvalhulp answers with a redirect. */
  readonly submit: (
    token: string,
    address: { readonly postCode: string; readonly houseNumber: string; readonly addition: string }
  ) => Effect.Effect<Submitted, UpstreamError>
  /** `GET /postcode` after a refusal: which of Afvalhulp's two refusals it was. */
  readonly refusal: Effect.Effect<Refusal, UpstreamError>
  /** `GET /pickup-schedule`: the calendar page of the address in the session. */
  readonly page: Effect.Effect<string, UpstreamError>
}

/** Opens a new session. Each call has its own cookie jar. */
export type Sessions = Effect.Effect<Session>

const contentType = (response: HttpClientResponse.HttpClientResponse): string => response.headers["content-type"] ?? ""

/** Fails with the HTTP error, its Retry-After read against Clock. */
const httpError = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** The HTML of a 200 response; a redirect means the session holds no address. */
const html = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<string, UpstreamError> =>
  response.status === 302
    ? Effect.fail(new UpstreamDecodeError({ operation, issue: "the session holds no address" }))
    : response.status !== 200
    ? httpError(operation, response)
    : !contentType(response).startsWith("text/html")
    ? Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not HTML" }))
    : Upstream.readText(operation, response, MAX_PAGE_BYTES)

/** Where the form's redirect points: only the two places the SDK knows. */
export const submittedOf = (location: string | undefined): Option.Option<Submitted> =>
  location === HOST || location === `${HOST}/`
    ? Option.some("Accepted")
    : location === `${HOST}/postcode`
    ? Option.some("Refused")
    : Option.none()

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
      log: "mijnafvalhulp request failed",
      span: `MijnAfvalhulp.http.${operation}`
    })
  return Effect.map(Ref.make<ReadonlyArray<Cookies.Cookie>>([]), (jar): Session => {
    const http = base.pipe(HttpClient.withCookiesRef(jar))
    const formPage = (operation: string) =>
      run(operation, http.get("/postcode", { headers: { Accept: "text/html" } }), html(operation))
    return {
      form: Effect.flatMap(formPage("form"), (page) =>
        Option.match(readToken(page), {
          onNone: () => Effect.fail(new UpstreamDecodeError({ operation: "form", issue: "the form has no token" })),
          onSome: Effect.succeed
        })),
      // Retried like any request: submitting only puts the address in this session.
      submit: (token, address) =>
        run(
          "submit",
          http.execute(HttpClientRequest.post("/postcode").pipe(
            HttpClientRequest.setHeader("Accept", "text/html"),
            HttpClientRequest.bodyUrlParams({
              _token: token,
              postcode: address.postCode,
              housenumber: address.houseNumber,
              addition: address.addition
            })
          )),
          (response) =>
            response.status !== 302
              ? response.status === 200
                ? Effect.fail(new UpstreamDecodeError({ operation: "submit", issue: "the form answered without a redirect" }))
                : httpError("submit", response)
              : Option.match(submittedOf(response.headers["location"]), {
                onNone: () => Effect.fail(new UpstreamDecodeError({ operation: "submit", issue: "a redirect the SDK does not know" })),
                onSome: Effect.succeed
              })
        ),
      refusal: Effect.flatMap(formPage("refusal"), (page) =>
        Option.match(readRefusal(page), {
          onNone: () => Effect.fail(new UpstreamDecodeError({ operation: "refusal", issue: "an unexpected refusal" })),
          onSome: Effect.succeed
        })),
      page: run("page", http.get("/pickup-schedule", { headers: { Accept: "text/html" } }), html("page"))
    }
  })
}
