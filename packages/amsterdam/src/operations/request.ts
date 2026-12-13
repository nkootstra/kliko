/**
 * Reading Amsterdam's Afvalwijzer table, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with its own combinators:
 * every request goes to the fixed host and table with the SDK's headers (and
 * `X-Api-Key` only when a key is configured), redirects are never followed,
 * and the client's own tracing is off (its spans would record the URL, whose
 * query is the address). The SDK's span records no address.
 *
 * A request asks only for what one address needs: filters on the address and
 * a field projection, never the whole table. The list is paged (HAL, a
 * `next` link while there are more); the SDK asks for the next page itself,
 * by number, and stops at {@link MAX_PAGES}: more rows than one building can
 * have is an unreadable answer, never a download of the table.
 *
 * A response is accepted only as JSON with status 200; a refused key is
 * {@link ApiKeyRefused}, anything else an upstream error. Transient failures
 * are retried by the policy, per page.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import type * as HttpClient from "effect/http/HttpClient"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { HOST, type Options, TABLE } from "../Config.ts"
import {
  ApiKeyRefused,
  isRetryable,
  issueOf as upstreamIssueOf,
  retryAfterSeconds,
  TransportError,
  type UpstreamError,
  UpstreamDecodeError,
  UpstreamHttpError
} from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { InvalidKeyBody, Page } from "../schemas/Wire.ts"

/** Rows per page: the table's largest. */
export const PAGE_SIZE = 1000

/** Pages per question: 5000 rows, over 800 homes at one number. More is not one address. */
export const MAX_PAGES = 5

/** The largest page body read: past it the download stops (see `Upstream.readJson`). */
export const MAX_PAGE_BYTES = Upstream.DEFAULT_MAX_BYTES

/** Where a decoded response broke the schema, without any value from it. */
export const issueOf = upstreamIssueOf

/** Every row matching the filters, as `row` decodes them. */
export type Rows = <S extends Schema.Decoder<unknown>>(
  operation: string,
  filters: ReadonlyArray<readonly [string, string]>,
  fields: string,
  row: S
) => Effect.Effect<ReadonlyArray<S["Type"]>, UpstreamError>

/** `application/json` or `application/hal+json`. */
const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  /^application\/([a-z]+\+)?json/.test(response.headers["content-type"] ?? "")

const notJson = (operation: string) => () => new UpstreamDecodeError({ operation, issue: "the body is not JSON" })

/** The JSON body of an accepted response; a refused key is its own error. */
const answer = (operation: string, keyConfigured: boolean) =>
(
  response: HttpClientResponse.HttpClientResponse
): Effect.Effect<unknown, UpstreamError> => {
  const httpError = new UpstreamHttpError({
    operation,
    status: response.status,
    retryAfterSeconds: retryAfterSeconds(response.headers["retry-after"])
  })
  const refused = new ApiKeyRefused({ operation, status: response.status, keyConfigured })
  if (response.status === 200) {
    return isJson(response)
      ? Upstream.readJson(operation, response, MAX_PAGE_BYTES)
      : Effect.fail<UpstreamError>(notJson(operation)())
  }
  if (response.status === 401 || response.status === 403) return Effect.fail(refused)
  if (response.status === 400 && isJson(response)) {
    // Only Amsterdam's own "invalid API key" answer means the key; any other 400 is an error.
    return Upstream.readJson(operation, response, MAX_PAGE_BYTES).pipe(
      Effect.flatMap((body) => Effect.fail<UpstreamError>(Schema.is(InvalidKeyBody)(body) ? refused : httpError))
    )
  }
  return Effect.fail(httpError)
}

/** Decodes a JSON body, naming where it broke but never quoting it. */
export const decode = <S extends Schema.Decoder<unknown>>(schema: S, operation: string) =>
(body: unknown): Effect.Effect<S["Type"], UpstreamDecodeError> =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.mapError((error) => new UpstreamDecodeError({ operation, issue: issueOf(error) }))
  )

/** Builds the row reader once per layer. */
export const makeRows = (client: HttpClient.HttpClient, options: Options, policy: Policy): Rows => {
  const keyConfigured = Option.isSome(options.apiKey)
  // Fixed host, no redirects followed, no client spans (they would record the URL, whose query is the address).
  const api = Upstream.guard(client, {
    host: HOST,
    headers: {
      "User-Agent": options.userAgent,
      Accept: "application/hal+json, application/json",
      ...Option.match(options.apiKey, { onNone: () => ({}), onSome: (key) => ({ "X-Api-Key": Redacted.value(key) }) })
    }
  })
  const page = (operation: string, params: ReadonlyArray<readonly [string, string]>, number: number) => {
    const timedOut = () =>
      new TransportError({ operation, reason: "timeout", detail: `no response within ${options.requestTimeout.toString()}` })
    return api.get(TABLE, { urlParams: [...params, ["page", String(number)]] }).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(new TransportError({ operation, reason: "network", detail: error.reason._tag }))),
      Effect.flatMap(answer(operation, keyConfigured)),
      Effect.timeoutOrElse({ duration: options.requestTimeout, orElse: () => Effect.fail(timedOut()) }),
      Effect.tapError((error) =>
        Effect.logDebug("amsterdam request failed").pipe(Effect.annotateLogs({ operation, error: error._tag }))
      ),
      Effect.retry({ schedule: policy, while: isRetryable })
    )
  }
  return <S extends Schema.Decoder<unknown>>(
    operation: string,
    filters: ReadonlyArray<readonly [string, string]>,
    fields: string,
    row: S
  ) => {
    const params: ReadonlyArray<readonly [string, string]> = [...filters, ["_fields", fields], ["_pageSize", String(PAGE_SIZE)]]
    const decodePage = decode(Page(row), operation)
    const from = (number: number, before: ReadonlyArray<S["Type"]>): Effect.Effect<ReadonlyArray<S["Type"]>, UpstreamError> =>
      page(operation, params, number).pipe(
        Effect.flatMap(decodePage),
        Effect.flatMap((got) => {
          const all: ReadonlyArray<S["Type"]> = [...before, ...got._embedded.afvalwijzer]
          if (got._links.next === undefined) return Effect.succeed(all)
          return number >= MAX_PAGES
            ? Effect.fail(new UpstreamDecodeError({ operation, issue: `more than ${MAX_PAGES} pages for one address` }))
            : from(number + 1, all)
        })
      )
    return from(1, []).pipe(Effect.withSpan(`Amsterdam.http.${operation}`))
  }
}
