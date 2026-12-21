/**
 * The upstreams for the workerd check: every outbound request of the harness
 * Worker lands here (workerd's `globalOutbound`), whatever its host.
 *
 * Provider hosts are answered by each SDK's own in-memory upstream
 * (`Testing.respond` with the default data, all at the fake postcode 0000ZZ),
 * so the real SDKs run unchanged inside workerd without touching the network.
 * `fault.kliko.test` serves the misbehaving bodies the shared upstream
 * safeguards must survive.
 */
import { Testing as AfvalinfolijnTesting } from "@kliko/afvalinfolijn"
import { Testing as AmsterdamTesting } from "@kliko/amsterdam"
import { Testing as BurgerportaalTesting } from "@kliko/burgerportaal"
import { Testing as CirculusTesting } from "@kliko/circulus"
import { Testing as CoreTesting } from "@kliko/core"
import { Testing as DeAfvalAppTesting } from "@kliko/deafvalapp"
import { Testing as IradoTesting } from "@kliko/irado"
import { Testing as ICalendarTesting } from "@kliko/icalendar"
import { Testing as OmrinTesting } from "@kliko/omrin"
import { Testing as MijnAfvalhulpTesting } from "@kliko/mijnafvalhulp"
import { Testing as MontferlandTesting } from "@kliko/montferland"
import { Testing as MijnAfvalwijzerTesting } from "@kliko/mijnafvalwijzer"
import { Testing as OpzetTesting } from "@kliko/opzet"
import { Testing as Rd4Testing } from "@kliko/rd4"
import { Testing as ReinisTesting } from "@kliko/reinis"
import { Testing as RovaTesting } from "@kliko/rova"
import { Testing as StraatbeeldTesting } from "@kliko/straatbeeld"
import { Testing as KlikoGroepTesting } from "@kliko/klikogroep"
import { Tenant, Testing as XimmioTesting } from "@kliko/ximmio"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"

const FAULT_HOST = "fault.kliko.test"
const PDOK_HOST = "api.pdok.nl"

type Respond = (request: HttpClientRequest.HttpClientRequest, url: URL) => Effect.Effect<HttpClientResponse.HttpClientResponse>

const ximmioHosts = new Set(Tenant.tenants.map((tenant) => new URL(tenant.host).host))
// Every registered tenant holds the fake's addresses: an unknown company code (164) is an outage for a registered
// tenant and retried, so a tenant the fake did not hold would only spend the check's time on backoff.
const ximmio: Respond = XimmioTesting.respond(
  Tenant.tenants.map((tenant) => ({ ...XimmioTesting.defaultData, host: tenant.host, companyCode: tenant.companyCode }))
)
const others: ReadonlyArray<Respond> = [
  OpzetTesting.respond([OpzetTesting.defaultData]),
  MijnAfvalwijzerTesting.respond(MijnAfvalwijzerTesting.defaultSite),
  RovaTesting.respond(RovaTesting.defaultRova),
  CirculusTesting.respond(CirculusTesting.defaultHomes),
  AmsterdamTesting.respond(AmsterdamTesting.defaultTable),
  Rd4Testing.respond(Rd4Testing.defaultRd4),
  DeAfvalAppTesting.respond(DeAfvalAppTesting.defaultDeAfvalApp),
  AfvalinfolijnTesting.respond(AfvalinfolijnTesting.defaultAfvalinfolijn),
  IradoTesting.respond(IradoTesting.defaultIrado),
  ReinisTesting.respond(ReinisTesting.defaultReinis),
  BurgerportaalTesting.respond(BurgerportaalTesting.defaultBurgerportaal),
  OmrinTesting.respond(OmrinTesting.defaultHomes),
  MijnAfvalhulpTesting.respond(MijnAfvalhulpTesting.defaultHomes),
  ICalendarTesting.respond(ICalendarTesting.defaultSite),
  MontferlandTesting.respond(MontferlandTesting.defaultMontferland),
  StraatbeeldTesting.respond(StraatbeeldTesting.defaultStraatbeeld),
  KlikoGroepTesting.respond(KlikoGroepTesting.defaultKlikoGroep)
]

/** PDOK's Locatieserver for 0000ZZ: the municipality, or the addresses under it, as the live service shapes them. */
const pdok = (url: URL): Response => {
  const filters = url.searchParams.getAll("fq")
  const known = filters.includes("postcode:0000ZZ")
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  if (filters.includes("type:postcode")) {
    const docs = known ? [{ gemeentecode: CoreTesting.testMunicipality.code, gemeentenaam: CoreTesting.testMunicipality.name }] : []
    return json({ response: { numFound: docs.length, start: 0, docs } })
  }
  const docs = known
    ? CoreTesting.testAddresses.map((a) => ({
      huisnummer: Number(a.houseNumber),
      ...(a.houseLetter === "" ? {} : { huisletter: a.houseLetter }),
      ...(a.addition === "" ? {} : { huisnummertoevoeging: a.addition }),
      straatnaam: a.street,
      woonplaatsnaam: a.city,
      gemeentecode: a.municipality
    }))
    : []
  return json({ response: { numFound: docs.length, start: 0, docs } })
}

const encoder = new TextEncoder()

/** How many bytes the last `/endless` body handed out before its reader stopped. */
let pulled = 0

/** The misbehaving bodies: each path is one way an upstream can go wrong mid-response. */
const fault = (url: URL): Response | Promise<Response> => {
  const chunk = encoder.encode("x".repeat(16 * 1024))
  switch (url.pathname) {
    case "/ok":
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } })
    case "/endless": {
      pulled = 0
      // Never ends: only a reader that stops at its cap lets this request finish.
      return new Response(new ReadableStream({
        pull(controller) {
          pulled += chunk.length
          controller.enqueue(chunk)
        }
      }))
    }
    case "/pulled":
      return new Response(String(pulled))
    case "/broken": {
      // Half a body, then the connection breaks.
      let sent = false
      return new Response(new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new Error("connection reset"))
          sent = true
          controller.enqueue(chunk)
        }
      }))
    }
    case "/utf8": {
      // "€" (3 bytes) and "ü" (2 bytes) split across chunk boundaries.
      const bytes = encoder.encode("prijs €5, müll")
      const parts = [bytes.slice(0, 7), bytes.slice(7, 9), bytes.slice(9, 13), bytes.slice(13)]
      return new Response(new ReadableStream({
        pull(controller) {
          const next = parts.shift()
          return next === undefined ? controller.close() : controller.enqueue(next)
        }
      }), { headers: { "content-type": "text/plain; charset=utf-8" } })
    }
    case "/redirect":
      return new Response(null, { status: 302, headers: { location: `https://${FAULT_HOST}/ok` } })
    case "/stall":
      // Headers at once, then a body that never sends a byte.
      return new Response(new ReadableStream({ pull: () => new Promise((resolve) => setTimeout(resolve, 30_000)) }))
    case "/slow":
      // Answers after `ms`: a shared lookup that is still in flight when other requests arrive.
      return new Promise<Response>((resolve) =>
        setTimeout(() => resolve(new Response("slow-ok")), Number(url.searchParams.get("ms") ?? "500")))
    case "/retry-after":
      return new Response("busy", { status: 503, headers: { "retry-after": "1" } })
    default:
      return new Response("not found", { status: 404 })
  }
}

const toRequest = (request: Request, body: Uint8Array): HttpClientRequest.HttpClientRequest => {
  const base = HttpClientRequest.make(request.method === "POST" ? "POST" : "GET")(request.url).pipe(
    HttpClientRequest.setHeaders(Object.fromEntries(request.headers.entries()))
  )
  return body.length === 0 ? base : HttpClientRequest.bodyUint8Array(base, body, request.headers.get("content-type") ?? undefined)
}

const provider = (request: Request): Promise<Response> =>
  request.arrayBuffer().then((buffer) => {
    const url = new URL(request.url)
    const req = toRequest(request, new Uint8Array(buffer))
    const candidates = ximmioHosts.has(url.host) ? [ximmio] : others
    const answer = Effect.gen(function*() {
      // The first upstream that knows this host and path answers; the rest say 404.
      for (const respond of candidates) {
        const response = yield* respond(req, url)
        if (response.status !== 404) return response
      }
      return undefined
    })
    return Effect.runPromise(answer).then((response) =>
      response === undefined
        ? new Response("not found", { status: 404 })
        : Option.getOrElse(HttpClientResponse.toWeb(response), () => new Response("unreadable fixture", { status: 500 }))
    )
  })

export default {
  fetch(request: Request): Response | Promise<Response> {
    const url = new URL(request.url)
    if (url.host === FAULT_HOST) return fault(url)
    if (url.host === PDOK_HOST) return pdok(url)
    return provider(request)
  }
}
