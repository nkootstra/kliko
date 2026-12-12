/**
 * Reading an address page, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off (its spans would record
 * the URL, which is the address). The SDK's span records no address.
 *
 * The body is streamed and read only until the calendar ends, then decoded
 * with `PageFromHtml`. Transient failures are retried by the policy.
 */
import * as Arr from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { HOST, type Options } from "../Config.ts"
import {
  isRetryable,
  PageNotFound,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { CALENDAR_END, CALENDAR_END_LENGTH, type Page, PageFromHtml } from "../schemas/Page.ts"

/** Where the site sends a postcode and number it does not know. */
const UNKNOWN_ADDRESS = [`${HOST}/error`, "/error"]

export type ReadError = PageNotFound | UpstreamError

/** Reads one page path and decodes it. */
export type Reader = (path: string) => Effect.Effect<Page, ReadError>

const retryAfterSeconds = (value: string | undefined): number | null =>
  value !== undefined && /^\d+$/.test(value.trim()) ? Number(value) : null

/**
 * The HTML up to the end of the calendar, or up to `maxBytes` characters:
 * linear in the body, and the rest of the body is never downloaded.
 */
export const calendarHtml = (
  operation: string,
  body: Stream.Stream<Uint8Array, unknown>,
  maxBytes: number
): Effect.Effect<string, TransportError> =>
  Stream.decodeText(body).pipe(
    // Carry the last few characters, so the marker is found across chunk boundaries.
    Stream.mapAccum(
      () => ({ size: 0, tail: "" }),
      (state, chunk: string) => {
        const window = state.tail + chunk
        const size = state.size + chunk.length
        return [{ size, tail: window.slice(-CALENDAR_END_LENGTH) }, [{ chunk, ended: CALENDAR_END.test(window), size }]]
      }
    ),
    Stream.takeUntil((part) => part.ended || part.size >= maxBytes),
    Stream.runCollect,
    Effect.map((parts) => Arr.map(parts, (part) => part.chunk).join("")),
    // The connection broke mid-page: asking again may help.
    Effect.mapError(() => new TransportError({ operation, reason: "network", detail: "the page body broke off" }))
  )

const decodePage = (operation: string) => (html: string) =>
  Schema.decodeEffect(PageFromHtml)(html).pipe(
    Effect.mapError((issue) => new UpstreamDecodeError({ operation, issue: issue.message }))
  )

const isUnknownAddress = (response: HttpClientResponse.HttpClientResponse): boolean =>
  response.status >= 300 && response.status < 400 && UNKNOWN_ADDRESS.includes(response.headers["location"] ?? "")

/** A response the SDK understands (a page, or the site's "unknown address"); anything else is an upstream error. */
const accept = (operation: string) =>
(
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<HttpClientResponse.HttpClientResponse, UpstreamHttpError> =>
  response.status === 200 || isUnknownAddress(response)
    ? Effect.succeed(response)
    : Effect.fail(
      new UpstreamHttpError({
        operation,
        status: response.status,
        retryAfterSeconds: retryAfterSeconds(response.headers["retry-after"])
      })
    )

/** What an attempt fetched: the page's HTML up to the end of its calendar, or the site's "unknown address". */
type Fetched = Data.TaggedEnum<{
  Html: { readonly html: string }
  Unknown: {}
}>
const Fetched = Data.taggedEnum<Fetched>()

/** The calendar part of an accepted response, read to the end of the calendar. */
const fetched = (operation: string, maxBytes: number) =>
(
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<Fetched, UpstreamError> =>
  Match.value(response).pipe(
    Match.when(isUnknownAddress, () => Effect.succeed(Fetched.Unknown())),
    Match.when(
      (r) => !(r.headers["content-type"] ?? "").startsWith("text/html"),
      () => Effect.fail(new UpstreamDecodeError({ operation, issue: "not an HTML page" }))
    ),
    Match.orElse((r) => Effect.map(calendarHtml(operation, r.stream, maxBytes), (html) => Fetched.Html({ html })))
  )

/** Builds the page reader once per layer. */
export const makeReader = (client: HttpClient.HttpClient, options: Options, policy: Policy): Reader => {
  const site = client.pipe(
    HttpClient.mapRequest(Function.flow(
      HttpClientRequest.prependUrl(HOST),
      HttpClientRequest.setHeaders({ "User-Agent": options.userAgent, Accept: "text/html" })
    )),
    // Never follow a redirect: the host is fixed, and only the site's own
    // "unknown address" page is understood.
    HttpClient.transformResponse(Function.flow(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
    ))
  )
  const operation = "page"
  const timedOut = () =>
    new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
  // Retried, as one attempt: getting an understood response and reading its
  // body. Not retried: decoding it, which gives the same answer twice.
  const attempt = (path: string): Effect.Effect<Fetched, UpstreamError> =>
    site.get(path).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(accept(operation)),
      Effect.flatMap(fetched(operation, options.maxBytes)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) =>
        Effect.logDebug("mijnafvalwijzer page request failed").pipe(Effect.annotateLogs({ error: error._tag }))
      ),
      Effect.retry({ schedule: policy, while: isRetryable })
    )
  return (path) =>
    attempt(path).pipe(
      Effect.flatMap(Fetched.$match({
        Html: ({ html }) => decodePage(operation)(html),
        Unknown: () => Effect.fail(new PageNotFound({ operation }))
      })),
      Effect.withSpan("MijnAfvalwijzer.http.page")
    )
}
