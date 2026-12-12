/**
 * One conversation with Circulus's calendar site, end to end. Internal to the SDK.
 *
 * Circulus keeps the chosen address in a session cookie (`CB_SESSION`), as
 * its own site does: the address is registered, then the calendar is read in
 * the same session. Every operation opens a new {@link Session} with its own
 * cookie jar (a `Ref`, through `HttpClient.withCookiesRef`) and drops it when
 * done, so two households asked about at once never share one: a calendar can
 * never come from another request's address. Cookies are never stored, logged
 * or cached.
 *
 * Every request goes to the fixed host with the SDK's headers. Redirects are
 * never followed (choosing a unit answers with a redirect to another host,
 * which is not needed), and the client's own tracing is off: its spans would
 * record URLs and bodies, which hold the address.
 */
import { PlainDate } from "@kliko/core"
import * as Arr from "effect/Array"
import type * as Cookies from "effect/http/Cookies"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import type * as HttpBody from "effect/http/HttpBody"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import { HOST, type Options } from "../Config.ts"
import { isRetryable, TransportError, type UpstreamError, UpstreamDecodeError, UpstreamHttpError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { CalendarResponse, RegisterResponse } from "../schemas/Wire.ts"

/**
 * Where a decoded response broke the schema, without any value from it: the
 * schema's own messages quote the input, which can be an address.
 */
const describeIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "failed a check"
})
export const issueOf = (error: Schema.SchemaError): string =>
  Arr.map(describeIssue(error.issue).issues, (i) => `${(i.path ?? []).map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ")

/** One session: the four requests the calendar needs, sharing one cookie jar. */
export interface Session {
  /** `POST /register/zipcode.json`: puts the number in the session, or lists its units. */
  readonly register: (postCode: string, houseNumber: string) => Effect.Effect<RegisterResponse, UpstreamError>
  /** Follows a unit's own link (a path on the host) to put that unit in the session. */
  readonly select: (path: string) => Effect.Effect<void, UpstreamError>
  /** `GET /afvalkalender/`: the calendar page, which names the address in the session. */
  readonly page: Effect.Effect<string, UpstreamError>
  /** `GET /afvalkalender.json`: the session's address's days in the range. */
  readonly calendar: (from: PlainDate.PlainDate, till: PlainDate.PlainDate) => Effect.Effect<CalendarResponse, UpstreamError>
  /**
   * `GET /afvalkalender.ics?year=`: whether Circulus has published that year for
   * the session's address, as its calendar file for residents to import: whether
   * the file holds a whole day in that year. For a year it has not published,
   * Circulus answers with the rest of the current year instead, so any event is
   * not enough. Nothing else in the file is read.
   */
  readonly published: (year: number) => Effect.Effect<boolean, UpstreamError>
}

/** Opens a new session. Each call has its own cookie jar. */
export type Sessions = Effect.Effect<Session>

const retryAfterSeconds = (value: string | undefined): number | null =>
  value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : null

const contentType = (response: HttpClientResponse.HttpClientResponse): string => response.headers["content-type"] ?? ""

const httpError = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  new UpstreamHttpError({
    operation,
    status: response.status,
    retryAfterSeconds: retryAfterSeconds(response.headers["retry-after"])
  })

/** The JSON of a 200 response, decoded; anything else is an error that quotes nothing. */
const json = <A>(schema: Schema.Decoder<A>, operation: string) =>
(
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<A, UpstreamError> =>
  response.status !== 200
    ? Effect.fail(httpError(operation, response))
    : !contentType(response).startsWith("application/json")
    ? Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
    : response.json.pipe(
      Effect.mapError(() => new UpstreamDecodeError({ operation, issue: "the body is not JSON" })),
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(schema)(body).pipe(
          Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: issueOf(error) }))
        )
      )
    )

/**
 * A unit's link as a path on the host. Circulus writes it relative; an
 * absolute link is accepted only on the host itself. Anything else (another
 * host, `//`, a scheme) is refused, so no request ever leaves the host.
 */
export const pathOf = (link: string): Effect.Effect<string, UpstreamDecodeError> => {
  const path = link.startsWith(`${HOST}/`) ? link.slice(HOST.length) : link
  return /^\/(?!\/)[A-Za-z0-9._~%/-]*(\?[A-Za-z0-9._~%=&+-]*)?$/.test(path)
    ? Effect.succeed(path)
    : Effect.fail(new UpstreamDecodeError({ operation: "select", issue: "a unit link that is not a path on the host" }))
}

/** Builds the session opener once per layer. */
export const makeSessions = (client: HttpClient.HttpClient, options: Options, policy: Policy): Sessions => {
  const base = client.pipe(
    HttpClient.mapRequest(Function.flow(
      HttpClientRequest.prependUrl(HOST),
      HttpClientRequest.setHeaders({ "User-Agent": options.userAgent })
    )),
    // Never follow a redirect: the host is fixed. And no client spans: they would record the address.
    HttpClient.transformResponse(Function.flow(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
    ))
  )
  /** One request: transport failures typed, a timeout per attempt, transient failures retried. */
  const run = <A>(
    operation: string,
    send: Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError | HttpBody.HttpBodyError>,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, UpstreamError>
  ): Effect.Effect<A, UpstreamError> => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return send.pipe(
      Effect.catchTags({
        HttpClientError: (error) => Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag })),
        // The SDK's own body (postcode and number) could not be encoded: never sent, nothing to retry.
        HttpBodyError: () => Effect.fail(new UpstreamDecodeError({ operation, issue: "the request body could not be encoded" }))
      }),
      Effect.flatMap(read),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) =>
        Effect.logDebug("circulus request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))
      ),
      Effect.retry({ schedule: policy, while: isRetryable }),
      Effect.withSpan(`Circulus.http.${operation}`)
    )
  }
  return Effect.map(Ref.make<ReadonlyArray<Cookies.Cookie>>([]), (jar): Session => {
    const http = base.pipe(HttpClient.withCookiesRef(jar))
    return {
      register: (postCode, houseNumber) =>
        run(
          "register",
          HttpClientRequest.post("/register/zipcode.json").pipe(
            HttpClientRequest.setHeader("Accept", "application/json"),
            HttpClientRequest.bodyJson({ zipCode: postCode, number: houseNumber }),
            Effect.flatMap(http.execute)
          ),
          json(RegisterResponse, "register")
        ),
      select: (link) =>
        Effect.flatMap(pathOf(link), (path) =>
          run("select", http.get(path), (response) =>
            // Circulus answers a chosen unit with a redirect (to a page on another host, not followed).
            response.status === 302 || response.status === 303 || response.status === 200
              ? Effect.void
              : Effect.fail(httpError("select", response)))),
      page: run("page", http.get("/afvalkalender/", { headers: { Accept: "text/html" } }), (response) =>
        response.status === 302
          ? Effect.fail(new UpstreamDecodeError({ operation: "page", issue: "the session holds no address" }))
          : response.status !== 200
          ? Effect.fail(httpError("page", response))
          : !contentType(response).startsWith("text/html")
          ? Effect.fail(new UpstreamDecodeError({ operation: "page", issue: "the body is not HTML" }))
          : Effect.mapError(response.text, () => new UpstreamDecodeError({ operation: "page", issue: "the body could not be read" }))),
      calendar: (from, till) =>
        run(
          "calendar",
          http.get("/afvalkalender.json", { urlParams: { from, till }, headers: { Accept: "application/json" } }),
          json(CalendarResponse, "calendar")
        ),
      published: (year) =>
        run("published", http.get("/afvalkalender.ics", { urlParams: { year: String(year) }, headers: { Accept: "text/calendar" } }), (response) =>
          response.status === 302
            ? Effect.fail(new UpstreamDecodeError({ operation: "published", issue: "the session holds no address" }))
            : response.status !== 200
            ? Effect.fail(httpError("published", response))
            : !contentType(response).startsWith("text/calendar")
            ? Effect.fail(new UpstreamDecodeError({ operation: "published", issue: "the body is not a calendar" }))
            : response.text.pipe(
              Effect.mapError(() => new UpstreamDecodeError({ operation: "published", issue: "the body could not be read" })),
              Effect.flatMap((text) =>
                text.startsWith("BEGIN:VCALENDAR")
                  ? Effect.succeed(text.includes(`\nDTSTART;VALUE=DATE:${year}`))
                  : Effect.fail(new UpstreamDecodeError({ operation: "published", issue: "the body is not a calendar" }))
              )
            ))
    }
  })
}
