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
import * as Headers from "effect/http/Headers"
import type * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as SynchronizedRef from "effect/SynchronizedRef"
import { type Options, SIGN_UP_HOST, TOKEN_HOST } from "../Config.ts"
import { type BurgerportaalError, isRetryable, NotConfigured, TransportError, type UpstreamError, UpstreamDecodeError } from "../errors.ts"
import type { Policy } from "../Retry.ts"
import { RefreshResponse, SignUpResponse } from "../schemas/Wire.ts"

/** The sign-up's body: ask for an ID and a refresh token. */
const SIGN_UP_BODY = Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ returnSecureToken: Schema.Boolean })))({ returnSecureToken: true })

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

/**
 * The most one sign-in (a refresh, and a new account if Google refuses it) may
 * take, retries included, under {@link WAIT}: a sign-in that runs out of it
 * fails as a timeout and starts the cooldown, like any other failed sign-in.
 */
export const SIGN_IN_BUDGET: Duration.Duration = Duration.seconds(20)

/** Headers never shown in a log or an error: Effect's defaults and the API key's. */
const redactKey = Effect.updateService(Headers.CurrentRedactedNames, (names) => [...names, "x-goog-api-key"])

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
  readonly failed: Option.Option<Failure>
  /** How many sign-ins have succeeded: tells an interrupted sign-in whether another lookup has signed in since. */
  readonly signIns: number
}

/** A sign-in failure and the end of its cooldown (epoch milliseconds). */
interface Failure {
  readonly error: UpstreamError
  readonly until: number
}

/** The failure whose cooldown lasts longer, while `held` lasts at all: a new cooldown never shortens one already running. */
const longer = (held: Option.Option<Failure>, next: Failure, now: number): Failure =>
  Option.match(Option.filter(held, (f) => now < f.until && f.until > next.until), { onNone: () => next, onSome: (f) => f })

/** What one turn of the keeper yields: the token or the failure, and the state after it. */
type Step = readonly [Exit.Exit<Redacted.Redacted<string>, UpstreamError>, State]
const step = (outcome: Exit.Exit<Redacted.Redacted<string>, UpstreamError>, next: State): Step => [outcome, next]

/**
 * Whether a refresh is asked again: network failures and 5xx, never a 429
 * (Google limiting us is met by stopping, not by asking again) and never a
 * refusal.
 */
const retryRefresh = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: (e) => isRetryable(e),
    UpstreamHttpError: (e) => e.status !== 429 && isRetryable(e),
    UpstreamDecodeError: () => false
  })

/**
 * Whether a sign-up is asked again: only when Google answered with a 5xx, so
 * no account was made. Never after a timeout or a broken connection: the
 * request may have made one, and asking again could make another.
 */
const retrySignUp = (error: UpstreamError): boolean =>
  Match.valueTags(error, {
    TransportError: () => false,
    UpstreamHttpError: (e) => e.status !== 429 && isRetryable(e),
    UpstreamDecodeError: () => false
  })

/** How long a failure holds off the next sign-in: {@link COOLDOWN}, or longer when Google says when to come back. */
const cooldownFor = (error: UpstreamError): number =>
  Match.valueTags(error, {
    TransportError: () => Duration.toMillis(COOLDOWN),
    UpstreamHttpError: (e) => Math.max(Duration.toMillis(COOLDOWN), (e.retryAfterSeconds ?? 0) * 1000),
    UpstreamDecodeError: () => Duration.toMillis(COOLDOWN)
  })

const signInTimeout = new TransportError({ operation: "signIn", reason: "timeout", detail: `no token within ${Duration.format(WAIT)}` })

export interface Tokens {
  /** An ID token that is good for at least {@link MARGIN}. */
  readonly current: Effect.Effect<Redacted.Redacted<string>, BurgerportaalError>
  /** Forgets this token, if it is still the current one (BurgerPortaal refused it), so the next one is renewed. */
  readonly invalidate: (token: Redacted.Redacted<string>) => Effect.Effect<void>
  /**
   * BurgerPortaal refused a renewed token too: every lookup fails at once with
   * this error for the cooldown, instead of renewing again per lookup.
   */
  readonly refused: (error: UpstreamError) => Effect.Effect<void>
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
    const state = yield* SynchronizedRef.make<State>({ session: Option.none(), failed: Option.none(), signIns: 0 })
    const headers = { "User-Agent": options.userAgent, Accept: "application/json" }
    const signUpApi = Upstream.guard(client, { host: SIGN_UP_HOST, headers })
    const tokenApi = Upstream.guard(client, { host: TOKEN_HOST, headers })
    const sendOptions = (operation: string, retryable: (error: UpstreamError) => boolean) => ({
      operation,
      timeout: options.requestTimeout,
      policy,
      retryable,
      log: "burgerportaal sign-in failed",
      span: `Burgerportaal.http.${operation}`
    })
    const expiry = (seconds: string) => Effect.map(Clock.currentTimeMillis, (now) => now + Number(seconds) * 1000)

    const signUp = (key: Redacted.Redacted<string>): Effect.Effect<Session, UpstreamError> =>
      Upstream.send(
        signUpApi.execute(
          HttpClientRequest.post("/v1/accounts:signUp").pipe(
            HttpClientRequest.setHeader("X-Goog-Api-Key", Redacted.value(key)),
            HttpClientRequest.bodyText(SIGN_UP_BODY, "application/json")
          )
        ),
        decode<SignUpResponse>("signUp", SignUpResponse),
        sendOptions("signUp", retrySignUp)
      ).pipe(
        redactKey,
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
        sendOptions("refresh", retryRefresh)
      ).pipe(
        redactKey,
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

    /** Holds off sign-ins after `error`, from now, unless a longer cooldown already runs, or `unless` holds. */
    const coolDown = (error: UpstreamError, unless: (held: State) => boolean = () => false) =>
      SynchronizedRef.updateEffect(state, (held) =>
        Effect.map(Clock.currentTimeMillis, (now) =>
          unless(held) ? held : { ...held, failed: Option.some(longer(held.failed, { error, until: now + cooldownFor(error) }, now)) }))

    /**
     * Holds off sign-ins after a sign-in that was interrupted, unless another
     * lookup has signed in since: the lock is free once the interrupted one
     * lets go, so a waiting lookup may sign in before this runs, and its fresh
     * token must not be shut out for the cooldown.
     */
    const coolDownUnlessRenewed = (began: number) => coolDown(signInTimeout, (held) => held.signIns !== began)

    const current: Effect.Effect<Redacted.Redacted<string>, BurgerportaalError> = Option.match(options.apiKey, {
      onNone: () => Effect.fail(new NotConfigured()),
      onSome: (key) =>
        Effect.gen(function*() {
          // Whether this lookup began a sign-in: if it is interrupted (its WAIT ran out, or its caller
          // went away) before the result is kept, the cooldown starts all the same.
          // It holds the count of sign-ins as this one found it, so a later sign-in by another lookup is told apart.
          const signingIn = yield* Ref.make<Option.Option<number>>(Option.none())
          return yield* SynchronizedRef.modifyEffect(state, (held) =>
            Effect.gen(function*() {
              const now = yield* Clock.currentTimeMillis
              // A cooldown holds even over a token that looks fresh: BurgerPortaal may have refused it.
              const cooling = Option.filter(held.failed, (f) => now < f.until)
              if (Option.isSome(cooling)) return step(Exit.fail(cooling.value.error), held)
              const fresh = Option.filter(held.session, (s) => s.expiresAt - now > Duration.toMillis(MARGIN))
              if (Option.isSome(fresh)) return step(Exit.succeed(fresh.value.idToken), held)
              yield* Ref.set(signingIn, Option.some(held.signIns))
              const next = yield* Effect.exit(
                Option.match(held.session, { onNone: () => signUp(key), onSome: (s) => renew(key, s) }).pipe(
                  Effect.timeoutOrElse({ duration: SIGN_IN_BUDGET, orElse: () => Effect.fail(signInTimeout) })
                )
              )
              yield* Ref.set(signingIn, Option.none())
              return Exit.match(next, {
                onSuccess: (session) =>
                  step(Exit.succeed(session.idToken), { session: Option.some(session), failed: Option.none(), signIns: held.signIns + 1 }),
                onFailure: (cause) =>
                  step(
                    Exit.failCause(cause),
                    {
                      ...held,
                      // `longer` changes nothing here today: a sign-in runs only when no cooldown does (checked above,
                      // under the same lock). Kept so this write follows the rule every other cooldown write follows.
                      failed: Option.map(Cause.findErrorOption(cause), (error) => longer(held.failed, { error, until: now + cooldownFor(error) }, now))
                    }
                  )
              })
            })).pipe(
              Effect.onInterrupt(() =>
                Effect.flatMap(Ref.get(signingIn), Option.match({ onNone: () => Effect.void, onSome: coolDownUnlessRenewed }))),
              Effect.flatMap((outcome) => outcome),
              Effect.timeoutOrElse({ duration: WAIT, orElse: () => Effect.fail(signInTimeout) })
            )
        })
    })

    const invalidate = (token: Redacted.Redacted<string>): Effect.Effect<void> =>
      SynchronizedRef.update(state, (held) => ({
        ...held,
        session: Option.map(held.session, (s) =>
          // Kept for its refresh token, but expired, so the next `current` renews it.
          Redacted.value(s.idToken) === Redacted.value(token) ? { ...s, expiresAt: 0 } : s)
      }))

    return { current, invalidate, refused: (error: UpstreamError) => coolDown(error) }
  })
