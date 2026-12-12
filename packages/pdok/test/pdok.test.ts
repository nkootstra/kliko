/**
 * The PDOK locator over an in-memory HttpClient that answers like the live
 * Locatieserver (December 2026). Uses the fake postcode 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import { Municipality, PostCode } from "@kliko/core"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import { Pdok } from "../src/index.ts"

const postCode = Schema.decodeUnknownSync(PostCode)("0000ZZ")

/** What the live service returns for a postcode in Enschede, with the fake postcode. */
const found = {
  response: { numFound: 1, start: 0, docs: [{ gemeentecode: "0153", gemeentenaam: "Enschede" }] }
}

interface Seen {
  readonly url: string
  readonly inspected: string
  readonly redirect: string
}

/** A locator whose HTTP answers come from `answer`, recording what was sent. */
const locatorAnswering = (answer: (attempt: number) => { readonly status: number; readonly body: string }) =>
  Effect.gen(function*() {
    const seen = yield* Ref.make<ReadonlyArray<Seen>>([])
    const client = HttpClient.make((request, url, _signal, fiber) =>
      Effect.gen(function*() {
        const before = yield* Ref.getAndUpdate(seen, (all) => [...all, {
          url: url.href,
          inspected: JSON.stringify(request.toJSON()),
          redirect: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect ?? "follow"
        }])
        const { status, body } = answer(before.length + 1)
        return HttpClientResponse.fromWeb(request, new Response(body, { status, headers: { "content-type": "application/json" } }))
      })
    )
    const locator = yield* Pdok.make({ retry: Schedule.recurs(2) }).pipe(Effect.provideService(HttpClient.HttpClient, client))
    return { locator, seen: Ref.get(seen) }
  })

describe("Pdok", () => {
  it.effect("looks up the postcode alone and returns its municipality", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering(() => ({ status: 200, body: JSON.stringify(found) }))
      const result = yield* locator.municipalities(postCode)
      assert.deepStrictEqual(result, [Municipality.make("0153", "Enschede")])
      const [request] = yield* seen
      const params = new URL(request?.url ?? "http://x").searchParams
      assert.deepStrictEqual(params.getAll("fq"), ["type:postcode", "postcode:0000ZZ"])
    }))

  it.effect("keeps the postcode out of everything that can be logged or traced", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering(() => ({ status: 200, body: JSON.stringify(found) }))
      yield* locator.municipalities(postCode)
      const [request] = yield* seen
      assert.include(request?.url ?? "", "0000ZZ", "the postcode is sent")
      assert.notInclude(request?.inspected ?? "0000ZZ", "0000ZZ", "but the request's inspectable form redacts it")
      assert.strictEqual(request?.redirect, "manual", "and a redirect cannot carry it to another host")
    }))

  it.effect("an unknown postcode has no municipality", () =>
    Effect.gen(function*() {
      const { locator } = yield* locatorAnswering(() => ({
        status: 200,
        body: JSON.stringify({ response: { numFound: 0, start: 0, docs: [] } })
      }))
      assert.deepStrictEqual(yield* locator.municipalities(postCode), [])
    }))

  it.effect("retries an outage, then reports it as transient", () =>
    Effect.gen(function*() {
      const { locator, seen } = yield* locatorAnswering((n) =>
        n < 3 ? { status: 503, body: "busy" } : { status: 200, body: JSON.stringify(found) }
      )
      assert.deepStrictEqual(yield* locator.municipalities(postCode), [Municipality.make("0153", "Enschede")])
      assert.strictEqual((yield* seen).length, 3)

      const down = yield* locatorAnswering(() => ({ status: 503, body: "busy" }))
      const error = yield* Effect.flip(down.locator.municipalities(postCode))
      assert.deepStrictEqual([error._tag, error.transient, error.detail], ["LocatorUnavailable", true, "HTTP 503"])
    }))
})
