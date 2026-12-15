/**
 * The two calls to BurgerPortaal's data API, end to end. Internal to the SDK.
 *
 * The client is the injected `HttpClient`, narrowed with `Upstream.guard`:
 * every request goes to the fixed host with the SDK's headers, redirects are
 * never followed, and the client's own tracing is off (its spans would record
 * the URL, which holds the address or BurgerPortaal's id for it). The ID token
 * goes in `authorization` as BurgerPortaal's own apps send it: the bare token,
 * no `Bearer` (BurgerPortaal answers 401 to that).
 *
 * A token BurgerPortaal refuses (401) is dropped and the call made once more
 * with a renewed one; a second 401 is an upstream error. Anything other than
 * a 200 with JSON in the expected shape, or a 204 for an empty calendar, is
 * an upstream error, so a block page, an outage or a changed API is never
 * read as "not found" or "no pickups". Transient failures are retried by the
 * policy, as a whole: request and body.
 */
import { Upstream } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { API_HOST, type Options } from "../Config.ts"
import { type BurgerportaalError, isRetryable, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { type AddressRow, AddressRows, type Entry, entriesOf, RawPickups } from "../schemas/Wire.ts"
import type { Tokens } from "./token.ts"

export interface Requester {
  /** Every unit BurgerPortaal lists under a postcode and house number, for one organisation. */
  readonly units: (
    organisation: string,
    postCode: string,
    houseNumber: string
  ) => Effect.Effect<ReadonlyArray<AddressRow>, BurgerportaalError>
  /** Every pickup BurgerPortaal lists for one of those units. A 204 lists none. */
  readonly pickups: (organisation: string, addressId: string) => Effect.Effect<ReadonlyArray<Entry>, BurgerportaalError>
}

const isJson = (response: HttpClientResponse.HttpClientResponse): boolean =>
  (response.headers["content-type"] ?? "").startsWith("application/json")

const decodeWith = <A>(operation: string, schema: Schema.Decoder<A>, response: HttpClientResponse.HttpClientResponse) => {
  if (!isJson(response)) return Effect.fail(new UpstreamDecodeError({ operation, issue: "the body is not JSON" }))
  return Upstream.readJson(operation, response).pipe(
    Effect.flatMap((body) => Schema.decodeUnknownEffect(schema)(body)),
    Effect.catchTag("SchemaError", (error) => Effect.fail(new UpstreamDecodeError({ operation, issue: Upstream.issueOf(error) })))
  )
}

/** The rows of a 200; anything else fails. */
const readUnits = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<ReadonlyArray<AddressRow>, UpstreamError> =>
  response.status === 200
    ? decodeWith(operation, AddressRows, response)
    : Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)

/** The pickups of a 200, none for a 204; anything else fails. */
const readPickups = (operation: string) => (response: HttpClientResponse.HttpClientResponse): Effect.Effect<ReadonlyArray<Entry>, UpstreamError> => {
  if (response.status === 204) return Effect.succeed([])
  if (response.status !== 200) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  return decodeWith(operation, RawPickups, response).pipe(
    Effect.flatMap((raw) =>
      Effect.mapError(entriesOf(raw), (problem) => new UpstreamDecodeError({ operation, issue: problem.issue }))
    )
  )
}

/** Builds the requester once per layer. */
export const makeRequester = (client: HttpClient.HttpClient, options: Options, policy: Policy, tokens: Tokens): Requester => {
  // Fixed host, no redirects followed, no client spans (they would record the URL, which is the address).
  const api = Upstream.guard(client, {
    host: API_HOST,
    headers: { "User-Agent": options.userAgent, Accept: "application/json" }
  })

  const once = <A>(
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, UpstreamError>,
    token: Redacted.Redacted<string>
  ) =>
    Upstream.send(api.execute(HttpClientRequest.setHeader(request, "authorization", Redacted.value(token))), read, {
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: isRetryable,
      log: "burgerportaal request failed",
      span: `Burgerportaal.http.${operation}`
    })

  /** The call with the current token; after a 401, once more with a renewed one. */
  const authed = <A>(
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, UpstreamError>
  ): Effect.Effect<A, BurgerportaalError> =>
    Effect.flatMap(tokens.current, (token) =>
      once(operation, request, read, token).pipe(
        Effect.catchTag("UpstreamHttpError", (error) =>
          error.status === 401
            ? Effect.andThen(
              tokens.invalidate(token),
              Effect.flatMap(tokens.current, (renewed) =>
                once(operation, request, read, renewed).pipe(
                  // Refused again: a lasting refusal. Hold off for the cooldown rather than renew per lookup.
                  Effect.tapError((again) =>
                    Match.valueTags(again, {
                      UpstreamHttpError: (e) => (e.status === 401 ? tokens.refused(e) : Effect.void),
                      TransportError: () => Effect.void,
                      UpstreamDecodeError: () => Effect.void
                    })
                  )
                ))
            )
            : Effect.fail(error))
      ))

  return {
    units: (organisation, postCode, houseNumber) =>
      authed(
        "address",
        HttpClientRequest.get(`/exposed/organisations/${organisation}/address`, {
          urlParams: { zipcode: postCode, housenumber: houseNumber }
        }),
        readUnits("address")
      ),
    pickups: (organisation, addressId) =>
      authed(
        "calendar",
        HttpClientRequest.get(`/exposed/organisations/${organisation}/address/${encodeURIComponent(addressId)}/calendar`),
        readPickups("calendar")
      )
  }
}
