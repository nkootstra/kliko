/**
 * The ID token BurgerPortaal's data API asks for, from an anonymous Firebase
 * account in 21south's project: the way 21south's own apps sign in. Internal
 * to the SDK.
 *
 * Sign-ups are kept to a minimum (the owner's condition, see
 * `VERIFICATION.md`): one anonymous account per isolate, made on the first
 * lookup that needs one, never one per lookup. Its ID token lives for an hour;
 * it is kept in a `SynchronizedRef` and used until {@link MARGIN} before it
 * expires, then exchanged for a new one with the account's refresh token. Only
 * when Google refuses the refresh token (HTTP 400) is a new account made. One
 * fiber at a time renews it; the others wait for its result.
 *
 * The API key goes only to Google's sign-in hosts, in the `X-Goog-Api-Key`
 * header (never in a URL). The tokens and the account's uid are `Redacted` or
 * not kept, and never logged, traced or put in an error.
 */
import { Upstream } from "@kliko/core"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as SynchronizedRef from "effect/SynchronizedRef"
import { type Options, SIGN_UP_HOST, TOKEN_HOST } from "../Config.ts"
import { type BurgerportaalError, isRetryable, NotConfigured, TransportError, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { RefreshResponse, SignUpResponse } from "../schemas/Wire.ts"

/** A token is renewed this long before it expires, so none expires on the way. */
export const MARGIN: Duration.Duration = Duration.minutes(5)

/**
 * After a failed sign-in, how long every lookup fails at once with that
 * failure instead of asking Google again: a refused key or a rate limit is
 * never met with a sign-in attempt per lookup.
 */
export const COOLDOWN: Duration.Duration = Duration.minutes(1)

/** The longest a lookup waits for a token, its own sign-in included, before giving up as a timeout. */
export const WAIT: Duration.Duration = Duration.seconds(30)

/** The anonymous account's current tokens. */
interface Session {
  readonly idToken: Redacted.Redacted<string>
  readonly refreshToken: Redacted.Redacted<string>
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/** The account, if any, and the last sign-in failure while its cooldown lasts. */
interface State {
  readonly session: Option.Option<Session>
  readonly failed: Option.Option<{ readonly error: UpstreamError; readonly until: number }>
}

/** What one turn of the keeper yields: the token or the failure, and the state after it. */
type Step = readonly [Exit.Exit<Redacted.Redacted<string>, UpstreamError>, State]
const step = (outcome: Exit.Exit<Redacted.Redacted<string>, UpstreamError>, next: State): Step => [outcome, next]

/**
 * Whether a sign-in call is asked again: network failures and 5xx, never a
 * 429 (Google limiting anonymous sign-ups is met by stopping, not by asking
 * again) and never a refusal.
 */
const retrySignIn = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: (e) => isRetryable(e),
    UpstreamHttpError: (e) => e.status !== 429 && isRetryable(e),
    UpstreamDecodeError: () => false
  })

export interface Tokens {
  /** An ID token that is good for at least {@link MARGIN}. */
  readonly current: Effect.Effect<Redacted.Redacted<string>, BurgerportaalError>
  /** Forgets this token, if it is still the current one (BurgerPortaal refused it), so the next one is renewed. */
  readonly invalidate: (token: Redacted.Redacted<string>) => Effect.Effect<void>
}

const decode = <A>(operation: string, schema: Schema.Decoder<A>) =>
(response: HttpClientResponse.HttpClientResponse): Effect.Effect<A, UpstreamError> => {
  if (response.status !== 200) return Effect.flatMap(Upstream.httpError(operation, response), Effect.fail)
  return Upstream.readJson(operation, response).pipe(
    Effect.flatMap((body) => Schema.decodeUnknownEffect(schema)(body)),
    Effect.catchTag("SchemaError", (error) => Effect.fail(new UpstreamDecodeError({ operation, issue: Upstream.issueOf(error) })))
  )
}

/** Builds the token keeper once per layer (once per isolate in the Worker). */
export const makeTokens = (client: HttpClient.HttpClient, options: Options, policy: Policy): Effect.Effect<Tokens> =>
  Effect.gen(function*() {
    const state = yield* SynchronizedRef.make<State>({ session: Option.none(), failed: Option.none() })
    const headers = { "User-Agent": options.userAgent, Accept: "application/json" }
    const signUpApi = Upstream.guard(client, { host: SIGN_UP_HOST, headers })
    const tokenApi = Upstream.guard(client, { host: TOKEN_HOST, headers })
    const sendOptions = (operation: string) => ({
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable: retrySignIn,
      log: "burgerportaal sign-in failed",
      span: `Burgerportaal.http.${operation}`
    })
    const expiry = (seconds: string) => Effect.map(Clock.currentTimeMillis, (now) => now + Number(seconds) * 1000)

    const signUp = (key: Redacted.Redacted<string>): Effect.Effect<Session, UpstreamError> =>
      Upstream.send(
        signUpApi.execute(
          HttpClientRequest.post("/v1/accounts:signUp").pipe(
            HttpClientRequest.setHeader("X-Goog-Api-Key", Redacted.value(key)),
            HttpClientRequest.bodyText(JSON.stringify({ returnSecureToken: true }), "application/json")
          )
        ),
        decode<SignUpResponse>("signUp", SignUpResponse),
        sendOptions("signUp")
      ).pipe(
        Effect.flatMap((answer) =>
          Effect.map(expiry(answer.expiresIn), (expiresAt): Session => ({
            idToken: Redacted.make(answer.idToken),
            refreshToken: Redacted.make(answer.refreshToken),
            expiresAt
          }))
        )
      )

    const refresh = (key: Redacted.Redacted<string>, session: Session): Effect.Effect<Session, UpstreamError> =>
      Upstream.send(
        tokenApi.execute(
          HttpClientRequest.post("/v1/token").pipe(
            HttpClientRequest.setHeader("X-Goog-Api-Key", Redacted.value(key)),
            HttpClientRequest.bodyUrlParams({ grant_type: "refresh_token", refresh_token: Redacted.value(session.refreshToken) })
          )
        ),
        decode<RefreshResponse>("refresh", RefreshResponse),
        sendOptions("refresh")
      ).pipe(
        Effect.flatMap((answer) =>
          Effect.map(expiry(answer.expires_in), (expiresAt): Session => ({
            idToken: Redacted.make(answer.id_token),
            refreshToken: Redacted.make(answer.refresh_token),
            expiresAt
          }))
        )
      )

    /** A refused refresh token (400: revoked, expired, account gone) means a new account; anything else fails. */
    const renew = (key: Redacted.Redacted<string>, session: Session) =>
      refresh(key, session).pipe(
        Effect.catchTag("UpstreamHttpError", (error) => error.status === 400 ? signUp(key) : Effect.fail(error))
      )

    const current: Effect.Effect<Redacted.Redacted<string>, BurgerportaalError> = Option.match(options.apiKey, {
      onNone: () => Effect.fail(new NotConfigured()),
      onSome: (key) =>
        SynchronizedRef.modifyEffect(state, (held) =>
          Effect.gen(function*() {
            const now = yield* Clock.currentTimeMillis
            const fresh = Option.filter(held.session, (s) => s.expiresAt - now > Duration.toMillis(MARGIN))
            if (Option.isSome(fresh)) return step(Exit.succeed(fresh.value.idToken), held)
            const cooling = Option.filter(held.failed, (f) => now < f.until)
            if (Option.isSome(cooling)) return step(Exit.fail(cooling.value.error), held)
            const next = yield* Effect.exit(
              Option.match(held.session, { onNone: () => signUp(key), onSome: (s) => renew(key, s) })
            )
            return Exit.match(next, {
              onSuccess: (session) => step(Exit.succeed(session.idToken), { session: Option.some(session), failed: Option.none() }),
              onFailure: (cause) =>
                step(
                  Exit.failCause(cause),
                  {
                    session: held.session,
                    failed: Option.map(
                      Cause.findErrorOption(cause),
                      (error) => ({ error, until: now + Duration.toMillis(COOLDOWN) })
                    )
                  }
                )
            })
          })).pipe(
            Effect.flatMap((outcome) => outcome),
            Effect.timeoutOrElse({
              duration: WAIT,
              orElse: () => Effect.fail(new TransportError({ operation: "signIn", reason: "timeout", detail: `no token within ${WAIT.toString()}` }))
            })
          )
    })

    const invalidate = (token: Redacted.Redacted<string>): Effect.Effect<void> =>
      SynchronizedRef.update(state, (held) => ({
        ...held,
        session: Option.map(held.session, (s) =>
          // Kept for its refresh token, but expired, so the next `current` renews it.
          Redacted.value(s.idToken) === Redacted.value(token) ? { ...s, expiresAt: 0 } : s)
      }))

    return { current, invalidate }
  })
