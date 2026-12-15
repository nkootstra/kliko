/**
 * Calls to a Sitebox calendar site, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed per source with
 * `Upstream.guard`: every request goes to the registry's fixed host with the
 * SDK's user agent, redirects are never followed, and the client's own
 * tracing is off (both URLs hold the address). The SDK's spans record no
 * address.
 *
 * - The result page: a 200 is a known address, read for the years it links
 *   (`schemas/Page.ts`). The site's answer to an address it does not know is
 *   a redirect whose `Location` carries the source's `unknown` marker
 *   (Borsele: back to the page with `command=Default`; Goes: to its home
 *   page with `errorGarbageAddress=true`; December 2026); that, and only
 *   that, is "unknown". Any other status is an upstream error.
 * - A calendar file: only a 200 is an answer, read by `Ics.ts`, which fails
 *   closed. Borsele answers 200 with an empty calendar for an unknown
 *   address, letter or year alike (Goes redirects to its home page), so a
 *   file is only ever asked for a year the page links.
 *
 * Transient failures are retried by the policy, as a whole: request and body.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Url from "effect/http/Url"
import * as Result from "effect/Result"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import type { Options } from "../Config.ts"
import { isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import * as Ics from "../Ics.ts"
import type { Sitebox } from "../Registry.ts"
import type { Policy } from "../Retry.ts"
import { icsPath, type Key, MAX_PAGE_BYTES, pagePath, publishedYears } from "../schemas/Page.ts"

/** The most text the SDK reads of one calendar file; a year of Borsele's is about 14 kB. */
export const MAX_ICS_BYTES = 256 * 1024

/** What the result page says about an address. */
export type PageAnswer =
  | { readonly known: false }
  | { readonly known: true; readonly years: ReadonlyArray<number>; readonly noKerbside: boolean }

export interface Requester {
  /** The result page for an address. */
  readonly page: (operation: string, key: Key) => Effect.Effect<PageAnswer, UpstreamError>
  /** The calendar file for an address and year, as listed. */
  readonly ics: (operation: string, key: Key, year: number) => Effect.Effect<ReadonlyArray<Ics.Event>, UpstreamError>
}

/**
 * The site's redirect for an address it does not know, exactly as the registry records it: on the
 * same host, to the recorded pathname, with the recorded parameter. A redirect anywhere else (a
 * maintenance or login page whose URL happens to contain the same text) is not "unknown".
 */
const isUnknownRedirect = (source: Sitebox, key: Key, response: HttpClientResponse.HttpClientResponse): boolean =>
  response.status === 302 &&
  Result.match(Url.fromString(response.headers["location"] ?? "", source.host), {
    onFailure: () => false,
    onSuccess: (url) =>
      url.origin === source.host &&
      url.pathname === (source.unknown.pathname === "{page}" ? pagePath(source, key) : source.unknown.pathname) &&
      url.searchParams.get(source.unknown.param) === source.unknown.value
  })

/** Whether the page lists no next collections at all, at a site that has such a list (`datesList`). */
const saysNoKerbside = (source: Sitebox, html: string): boolean =>
  source.datesList !== null && !html.includes(source.datesList)

const failWith = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** Builds a requester for one source. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy, source: Sitebox): Requester => {
  // Fixed host, no redirects followed, no client spans (they would record the URL, which is the address).
  const site = Upstream.guard(client, { host: source.host, headers: { "User-Agent": options.userAgent } })
  const call = <A>(operation: string, path: string, answer: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, UpstreamError>) =>
    Upstream.send(site.get(path), answer, {
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "icalendar request failed",
      span: `ICalendar.http.${operation}`
    })
  return {
    page: (operation, key) =>
      call(operation, pagePath(source, key), (response): Effect.Effect<PageAnswer, UpstreamError> =>
        response.status === 200
          ? Upstream.readText(operation, response, MAX_PAGE_BYTES).pipe(
            Effect.flatMap((html) =>
              publishedYears(source, key, html).pipe(
                Effect.catchTag("PageProblem", ({ issue }) => Effect.fail(new UpstreamDecodeError({ operation, issue }))),
                Effect.map((years): PageAnswer => ({ known: true, years, noKerbside: saysNoKerbside(source, html) }))
              )
            )
          )
          : isUnknownRedirect(source, key, response)
          ? Effect.succeed({ known: false })
          : failWith(operation, response)),
    ics: (operation, key, year) =>
      call(operation, icsPath(source, key, year), (response) =>
        response.status === 200
          ? Upstream.readText(operation, response, MAX_ICS_BYTES).pipe(
            Effect.flatMap((text) =>
              Ics.parse(text).pipe(Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: error.message })))
            )
          )
          : failWith(operation, response))
  }
}
