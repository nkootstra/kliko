/**
 * The HTTP application: MCP at `/mcp` (Streamable HTTP, request-scoped, so it
 * suits Workers) and `GET /healthz`. Runtime-agnostic: the Worker and the
 * tests serve the same `HttpEffect`.
 */
import { Address, Calendar, ResponseCache } from "@kliko/core"
import * as Arr from "effect/Array"
import { McpProtocol, McpSchema, McpServer } from "effect/ai"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { authenticate, Caller, CurrentCaller } from "./Caller.ts"
import { logged, toolName } from "./CallLog.ts"
import { collectsToday, HandlersLive } from "./Handlers.ts"
import { Settings } from "./Settings.ts"
import { KlikoTools } from "./Tools.ts"

export const SERVER_NAME = "kliko"
export const SERVER_VERSION = "0.1.0"
export const MCP_PATH = "/mcp"

/** Guests: 30 tool calls per minute per IP. The owner is not limited. */
export const GUEST_CALLS_PER_MINUTE = 30

/**
 * The guest limit's rate-limit binding on `stage`: production counts in namespace 1101, every other stage (PR
 * previews, dev) shares 1102. Cloudflare shares a namespace's counters between every Worker of the account that binds
 * it, so a preview on 1101 would spend production's guests' calls.
 */
export const guestLimitBinding = (stage: string) => ({
  namespaceId: stage === "prod" ? 1101 : 1102,
  simple: { limit: GUEST_CALLS_PER_MINUTE, period: 60 as const }
})

/** Limits guests' tool calls, keyed by client IP. The Worker backs it with a Cloudflare rate limit binding. */
export class GuestLimiter extends Context.Service<GuestLimiter, {
  readonly allow: (clientKey: string) => Effect.Effect<boolean>
}>()("@kliko/mcp/GuestLimiter") {
  static readonly unlimited: Layer.Layer<GuestLimiter> = Layer.succeed(GuestLimiter, { allow: () => Effect.succeed(true) })
}

class Unauthorized extends Schema.Error<Unauthorized>("Unauthorized")({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("Unauthorized"),
  code: Schema.tag(-32001)
}) {}

class RateLimited extends Schema.Error<RateLimited>("RateLimited")({
  ...McpSchema.McpErrorBase.fields,
  _tag: Schema.tag("RateLimited"),
  code: Schema.tag(-32002)
}) {}

/** Resolves the caller per MCP request, rate limits guests' tool calls, and scopes the cache's reads to the request. */
const CallerMiddleware = McpServer.middleware<{ provides: CurrentCaller }>()(
  Effect.gen(function*() {
    const settings = yield* Settings
    const limiter = yield* GuestLimiter
    const tools = Record.keys(KlikoTools.tools)
    return (effect, { headers, method, target }) =>
      authenticate(headers, settings.authToken).pipe(
        Effect.mapError(() => new Unauthorized({ message: "Invalid bearer token" })),
        Effect.flatMap((caller) => {
          // The guest limit: a refused call is still a tool call, so it is logged below.
          const limit = Caller.$match(caller, {
            Owner: () => Effect.void,
            Guest: ({ clientKey }) =>
              limiter.allow(clientKey).pipe(
                Effect.filterOrFail(
                  (allowed) => allowed,
                  () => new RateLimited({ message: "Too many requests; try again in a minute" })
                ),
                Effect.asVoid
              )
          })
          // One tool call is one request to the cache: each schedule window is read once per call, never kept longer.
          const call = ResponseCache.perRequest(Effect.provideService(effect, CurrentCaller, caller))
          // One log line per tool call, refused or answered: tool, owner or guest, ending, time and cache outcomes, never the address.
          return method === "tools/call"
            ? logged(Effect.andThen(limit, call), {
              tool: toolName(target, tools),
              caller: Caller.$match(caller, { Owner: () => "owner" as const, Guest: () => "guest" as const })
            })
            : call
        })
      )
  })
)

const DefaultAddressResource = Layer.unwrap(Effect.gen(function*() {
  const calendar = yield* Calendar.Calendar
  const settings = yield* Settings
  return McpServer.resource({
    uri: "kliko://address/default",
    name: "Default address",
    description: "The address tools use when none is given. Only the server owner has one.",
    mimeType: "text/plain",
    content: Effect.gen(function*() {
      const caller = yield* CurrentCaller
      const input = Caller.$match(caller, { Owner: () => settings.defaultAddress, Guest: () => Option.none() })
      return yield* Option.match(input, {
        onNone: () => Effect.succeed("No default address for this connection. Pass postcode and house_number to the tools."),
        onSome: (address) =>
          calendar.resolve(address).pipe(
            // Who collects there today: never a collector before its first day.
            Effect.map((at) => `${Address.format(at.address)} (${collectsToday(at) ?? "collector not known to Kliko"})`),
            Effect.orElseSucceed(() => "The configured default address could not be resolved right now.")
          )
      })
    })
  })
}))

const BinsTonightPrompt = McpServer.prompt({
  name: "bins_tonight",
  title: "Which bins go out tonight?",
  description: "Ask which bins to put at the curb tonight, in plain language.",
  content: () =>
    Effect.succeed(
      "Which bins should I put out tonight for tomorrow's waste collection? Call get_bins_to_put_out " +
        "(with my postcode and house number if you know them), then answer in one or two short sentences. " +
        "Anything under put_out_tomorrow goes out tomorrow, not tonight: say when, quoting put_out. " +
        "If a pickup has not_before_now, say it may go out from put_out_from tonight, not now. " +
        "If tomorrow is in not_covered or unavailable, say what its message says. Otherwise, if calendar_known_until " +
        "is not null and before tomorrow, say that no collection is listed for tomorrow, that the last one Kliko " +
        "knows is on calendar_known_until, and that the next calendar may not be published yet, so to check with " +
        "the collector; never say flatly that nothing is collected tomorrow. " +
        "Otherwise, if nothing is collected tomorrow and there are no unresolved_schedules, " +
        "say so and mention the next pickup from get_next_pickup. If there are unresolved_schedules, never say nothing " +
        "is collected: pass on each one's message. " +
        "Anything under check_with_collector is not a bin to put out as far as Kliko knows: name it as the " +
        "collector does and suggest checking with the collector."
    )
})

const Registrations = Layer.mergeAll(
  McpServer.toolkit(KlikoTools).pipe(Layer.provide(HandlersLive)),
  DefaultAddressResource,
  BinsTonightPrompt
)

const Health = HttpRouter.add("GET", "/healthz", HttpServerResponse.text("ok"))

export const AppLayer = Layer.mergeAll(
  Registrations.pipe(
    Layer.provide(CallerMiddleware.layerGlobal),
    Layer.provideMerge(
      // Stateless for every protocol revision: no Mcp-Session-Id is issued, so any
      // request can land on any isolate, before or after a deploy. Legacy revisions
      // need effect's stateless mode (patches/effect@4.2.1.patch, upstream #11748;
      // drop the patch once effect 4.3 ships).
      Layer.unwrap(Effect.gen(function*() {
        const calendar = yield* Calendar.Calendar
        // Only collectors that answer somewhere; one whose every municipality is left out is not a source.
        const serving = Arr.filter(calendar.collectors, (c) => Arr.isReadonlyArrayNonEmpty(c.coverage.served))
        const collectors = Arr.join(Arr.map(serving, (c) => c.name), ", ")
        return McpServer.layerHttpRequestScoped({
          name: SERVER_NAME,
          version: SERVER_VERSION,
          path: MCP_PATH,
          protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
          instructions: `Dutch household waste collection calendars, from ${collectors}. Tools take a Dutch postcode and ` +
            "house number. Dates are Europe/Amsterdam calendar days. Bins go to the curb the evening before collection. " +
            "Answer in the user's language, English by default. Dutch names (dutch_name, street, city) are proper " +
            "names: copy them exactly, and never translate, respell or invent them; add the Dutch term after the " +
            "English one when it helps, e.g. \"garden and food waste (gft)\"."
        })
      }))
    )
  ),
  Health
)

const unauthorized = HttpServerResponse.text("Invalid bearer token", {
  status: 401,
  headers: { "www-authenticate": `Bearer realm="${SERVER_NAME}", error="invalid_token"` }
})

/**
 * The served handler. A wrong token is refused at the HTTP layer with 401 and
 * `WWW-Authenticate`, as MCP clients expect; no token means guest access.
 */
export const makeHttpEffect = Effect.gen(function*() {
  const settings = yield* Settings
  const app = yield* HttpRouter.toHttpEffect(AppLayer)
  return Effect.gen(function*() {
    const request = yield* HttpServerRequest.HttpServerRequest
    return yield* request.url.startsWith(MCP_PATH)
      ? authenticate(request.headers, settings.authToken).pipe(
        Effect.andThen(app),
        Effect.catchTag("InvalidToken", () => Effect.succeed(unauthorized))
      )
      : app
  })
})
