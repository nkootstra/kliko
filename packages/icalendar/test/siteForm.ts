/**
 * The live test's own check that a site does not know an address, offline-tested (`siteForm.test.ts`).
 *
 * Kliko's "not found" must agree with the site, but asking the result page at the path the SDK builds
 * (`/{postcode}-{house}.html`, `/afval/afvalkalender/{postcode}/{house}`) would agree with the SDK even
 * if both spelled the unit wrong. So the oracle asks what a resident would: the site's own address form
 * (`POST /`, postcode and house number typed with a space before an addition, `12A 3`), and reads the
 * site's own answer:
 * - a redirect on the site's host to a page that answers 200: known;
 * - a redirect carrying the site's "unknown" marker, or a 200 page with the form's own error
 *   ("Dit adres kan niet gevonden worden"): unknown;
 * - anything else: the oracle cannot tell, and the live test fails.
 * Each request is limited to 30 s, its body included, and a transport failure or timeout fails in the words the
 * live test's latch per host reads (`LiveOutcome.oracle`). So does a 403 or 429 (`refused: oracle: HTTP 403`), which
 * the latch and the nightly summary read as a refusal of the whole host; any other status is the form's own answer.
 * Both Sitebox sites (Borsele, Goes) answer the form alike (probed 18 December 2026, counts only: every
 * known unit and address redirected to its page, every unknown one got the error; Borsele's form refuses
 * every addition with the error too).
 */
import { LiveOutcome } from "@kliko/pdok/testing"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Schema from "effect/Schema"

export class FormError extends Schema.TaggedError<FormError>()("FormError", { reason: Schema.String }) {}

export interface FormSite {
  /** The site's origin, `https://…`: the form is posted to its root, and only its own host is followed. */
  readonly host: string
  /** The redirect that means "unknown" (Goes: `?errorGarbageAddress=true`; Borsele: `command=Default`). */
  readonly unknown: (location: URL) => boolean
}

export interface FormAddress {
  readonly postCode: string
  readonly houseNumber: number | string
  readonly houseLetter?: string | undefined
  readonly addition?: string | undefined
}

/** Each served site's form, by collector id: written out here, never taken from the SDK's registry. */
export const FORMS: Readonly<Record<string, FormSite>> = {
  borsele: { host: "https://afvalkalender.borsele.nl", unknown: (location) => location.searchParams.get("command") === "Default" },
  goes: { host: "https://afvalkalender.goes.nl", unknown: (location) => location.searchParams.get("errorGarbageAddress") === "true" }
}

/** The form's error for an address the site does not know. */
export const NOT_FOUND_TEXT = "Dit adres kan niet gevonden worden"

const USER_AGENT = "kliko-live-test (+https://github.com/nkootstra/kliko)"

/** The house number as a resident types it in the form: number, letter, then a space and the addition. */
export const typedHouse = (address: FormAddress): string => {
  const addition = (address.addition ?? "").toUpperCase()
  return `${address.houseNumber}${(address.houseLetter ?? "").toUpperCase()}${addition === "" ? "" : ` ${addition}`}`
}

/**
 * A 403 or 429 from a site fails the oracle's request, so `LiveOutcome.oracle` words it as a refusal
 * (`refused: oracle: HTTP 403`) rather than the oracle reading it as the site's answer.
 */
export const refusalFails = HttpClientResponse.filterStatus((status) => status !== 403 && status !== 429)

const manual = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, FetchHttpClient.RequestInit, { redirect: "manual" })

/** The form's own answer: "unknown", or the page (path) it sends the resident to, not yet followed. */
export type FormAnswer = { readonly unknown: true } | { readonly unknown: false; readonly page: URL }

/** The form's failure: a request that failed keeps `LiveOutcome.oracle`'s words; anything else unreadable is a FormError. */
const failed = (error: unknown) =>
  Effect.fail(error instanceof FormError || error instanceof LiveOutcome.OracleFailure ? error : new FormError({ reason: "form request failed" }))

/** What the site's own form answers for the address (see above), without following it. Never the SDK's page path. */
export const formAnswer = (site: FormSite, address: FormAddress): Effect.Effect<FormAnswer, FormError | LiveOutcome.OracleFailure, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${site.host}/`).pipe(
      HttpClientRequest.setHeader("User-Agent", USER_AGENT),
      HttpClientRequest.bodyUrlParams({
        garbage_submitted: "1",
        postal_code: address.postCode.replace(/\s/g, "").toUpperCase(),
        house_number: typedHouse(address),
        "garbage-submit": "Kalender opvragen"
      })
    )
    const { response, body } = yield* LiveOutcome.oracle(manual(Effect.flatMap(Effect.flatMap(client.execute(request), refusalFails), (response) => Effect.map(response.text, (body) => ({ response, body })))))
    if (response.status === 200) {
      if (body.includes(NOT_FOUND_TEXT)) return { unknown: true } as const
      return yield* new FormError({ reason: "form 200 without its not-found error" })
    }
    const location = response.headers["location"]
    if (response.status < 300 || response.status > 303 || location === undefined) {
      return yield* new FormError({ reason: `form HTTP ${response.status}` })
    }
    const target = new URL(location, site.host)
    if (target.origin !== new URL(site.host).origin) return yield* new FormError({ reason: "form redirects off the site" })
    if (site.unknown(target)) return { unknown: true } as const
    return { unknown: false, page: target } as const
  }).pipe(Effect.catch(failed))

/** Whether the site's own form knows the address: its answer, and for a page, that page answers 200. */
export const formKnows = (site: FormSite, address: FormAddress): Effect.Effect<boolean, FormError | LiveOutcome.OracleFailure, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const answer = yield* formAnswer(site, address)
    if (answer.unknown) return false
    const client = yield* HttpClient.HttpClient
    const page = yield* LiveOutcome.oracle(manual(Effect.tap(Effect.flatMap(client.get(answer.page.href, { headers: { "User-Agent": USER_AGENT } }), refusalFails), (page) => page.arrayBuffer)))
    if (page.status === 200) return true
    return yield* new FormError({ reason: `form's page HTTP ${page.status}` })
  }).pipe(Effect.catch(failed))

/**
 * The run's control (once per sample): the form must know one home the SDK found, so a form that changed (a renamed
 * field, say) and now refuses everything cannot confirm every "not found". `none found`: no home to ask.
 */
export type Control = "known" | "unknown" | "none found" | `error: ${string}`

/** What breaks the control, as fixed wording (empty: none). */
export const controlProblems = (control: string): ReadonlyArray<string> =>
  control === "known" || control === "none found" ? [] : [`the site's own form does not know a home Kliko found (${control})`]

/**
 * For a unit Kliko found: the form must send the resident to exactly the page the oracle reads the unit's days
 * from (`expected`, a path), so the days compared are that unit's, as the site itself means it.
 */
export const samePage = (answer: FormAnswer, expected: string): boolean =>
  !answer.unknown && answer.page.pathname === expected
