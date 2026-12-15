/**
 * One conversation with Reinis's calendar site, end to end. Internal to the SDK.
 *
 * Reinis's own calendar page works in an anonymous session: its address form
 * (a server action, `POST /postcode` with the `Next-Action` header) looks the
 * address up and opens the session in cookies; the calendar is then read in
 * that session. The SDK does the same. Every operation opens a new
 * {@link Session} with its own cookie jar (a `Ref`, through
 * `HttpClient.withCookiesRef`) and drops it when done, so two households asked
 * about at once never share one: a calendar can never come from another
 * request's address. Cookies and Reinis's address id are never stored, logged
 * or cached.
 *
 * Every request goes through `Upstream.guard` from `@kliko/core`, under the
 * session's cookie jar: to the fixed host with the SDK's headers. Redirects are
 * never followed, and the client's own tracing is off: its spans would record
 * URLs and bodies, which hold the address. Bodies are read with `Upstream`'s
 * size cap.
 */
import { type PlainDate, Upstream } from "@kliko/core"
import * as Cookies from "effect/http/Cookies"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { ACTION_ID, HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError, UpstreamHttpError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type ActionResult, actionResultOf, CalendarAnswer, type Chunk, chunkOf, type Echo, echoOf, type WireProblem } from "../schemas/Wire.ts"

/** The address as Reinis's form takes it: postcode, number and one addition (letter and addition together). */
export interface Key {
  readonly postCode: string
  readonly houseNumber: string
  readonly suffix: string
}

/** What the address form said: Reinis's result, and the address it chose (only with a result that chose one). */
export interface Answer {
  readonly result: ActionResult
  readonly echo: Option.Option<Echo>
}

/** At most this many days per calendar request, both ends counted: Reinis refuses more (`RANGE_TOO_LARGE`). */
export const MAX_DAYS = 366

/** One session: the requests the calendar needs, sharing one cookie jar. */
export interface Session {
  /** `POST /postcode` (the form's server action): looks the address up and opens the session. */
  readonly choose: (key: Key) => Effect.Effect<Answer, UpstreamError>
  /** `GET /api/proxy/pickups/calendar`: the chosen address's pickups in a range of at most {@link MAX_DAYS} days. */
  readonly calendar: (
    addressId: string,
    range: { readonly from: PlainDate.PlainDate; readonly to: PlainDate.PlainDate }
  ) => Effect.Effect<Chunk, UpstreamError>
}

/** Opens a new session. Each call has its own cookie jar. */
export type Sessions = Effect.Effect<Session>

/** The cookie that holds the address Reinis chose. */
export const ECHO_COOKIE = "scoop_address"

/** What Next.js answers for an action id the site no longer has: `x-nextjs-action-not-found: 1`. */
export const ACTION_NOT_FOUND_HEADER = "x-nextjs-action-not-found"

const contentType = (response: HttpClientResponse.HttpClientResponse): string => response.headers["content-type"] ?? ""

const problem = (operation: string) => (e: WireProblem) => new UpstreamDecodeError({ operation, issue: e.issue })

/** Fails with the HTTP error, its Retry-After read against Clock. */
const httpError = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** The form's body, as Reinis's own page sends it: one argument, the addition only when there is one. */
export const bodyOf = (key: Key): string =>
  JSON.stringify([{ postcode: key.postCode, huisnummer: key.houseNumber, ...(key.suffix === "" ? {} : { toev: key.suffix }) }])

/**
 * Reinis's refusals that are an outage, as the HTTP status they stand for, so they are retried and
 * reported like one. Any other refusal than these and "not found" is read in `findAddresses.ts`.
 */
export const OUTAGE_CODES: Readonly<Record<string, number>> = { RATE_LIMITED: 429, BACKEND_UNREACHABLE: 503 }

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
  ): Effect.Effect<A, UpstreamError> => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return send.pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(read),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) => Effect.logDebug("reinis request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Reinis.http.${operation}`)
    )
  }

  const readChoice = (response: HttpClientResponse.HttpClientResponse): Effect.Effect<Answer, UpstreamError> =>
    Effect.gen(function*() {
      if (response.status !== 200) return yield* httpError("choose", response)
      if (!contentType(response).startsWith("text/x-component")) {
        return yield* new UpstreamDecodeError({ operation: "choose", issue: "the body is not the form's answer" })
      }
      const result = yield* Effect.flatMap(Upstream.readText("choose", response), (text) =>
        Effect.mapError(actionResultOf(text), problem("choose")))
      if (!result.ok) {
        const status = OUTAGE_CODES[result.error]
        if (status !== undefined) {
          return yield* new UpstreamHttpError({ operation: "choose", status, retryAfterSeconds: null })
        }
        return { result, echo: Option.none() }
      }
      const cookie = Cookies.getValue(response.cookies, ECHO_COOKIE)
      if (Option.isNone(cookie)) {
        return yield* new UpstreamDecodeError({ operation: "choose", issue: "no chosen address in the answer" })
      }
      const echo = yield* Effect.mapError(echoOf(cookie.value), problem("choose"))
      return { result, echo: Option.some(echo) }
    })

  return Effect.map(Ref.make<ReadonlyArray<Cookies.Cookie>>([]), (jar): Session => {
    const http = base.pipe(HttpClient.withCookiesRef(jar))
    return {
      choose: (key) =>
        run(
          "choose",
          http.execute(
            HttpClientRequest.post("/postcode").pipe(
              HttpClientRequest.setHeaders({ "Next-Action": ACTION_ID, Accept: "text/x-component" }),
              HttpClientRequest.bodyText(bodyOf(key), "text/plain;charset=UTF-8")
            )
          ),
          (response) =>
            // A changed form: the site no longer has the action. Never "not found".
            response.status === 409 && response.headers[ACTION_NOT_FOUND_HEADER] !== undefined
              ? Effect.fail(new UpstreamDecodeError({ operation: "choose", issue: "the site no longer has the address form's action" }))
              : readChoice(response)
        ),
      calendar: (addressId, range) =>
        run(
          "calendar",
          http.get("/api/proxy/pickups/calendar", {
            urlParams: { addressId, from: range.from, to: range.to },
            headers: { Accept: "application/json" }
          }),
          (response) =>
            response.status !== 200
              ? httpError("calendar", response)
              : !contentType(response).startsWith("application/json")
              ? Effect.fail(new UpstreamDecodeError({ operation: "calendar", issue: "the body is not JSON" }))
              : Upstream.readJson("calendar", response).pipe(
                Effect.flatMap((body) =>
                  Schema.decodeUnknownEffect(CalendarAnswer)(body).pipe(
                    Effect.mapError((error) => new UpstreamDecodeError({ operation: "calendar", issue: Upstream.issueOf(error) }))
                  )
                ),
                Effect.flatMap((answer) => Effect.mapError(chunkOf(answer, range), problem("calendar")))
              )
        )
    }
  })
}
