/**
 * The SDK against scripted upstream replies: what it sends, what it decodes,
 * and how every way a deployment can fail reaches `@kliko/core` (as
 * `CollectorUnavailable`, never as "not found" or "no pickups").
 * Addresses are invented (`0000ZZ`).
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import { TestClock } from "effect/testing"
import { type DeploymentApi, Retry, toCollector } from "../src/index.ts"
import { hvc, hvcApi, type Reply, scripted } from "./helpers.ts"

const withReplies = <A, E>(
  replies: ReadonlyArray<Reply>,
  body: (api: DeploymentApi) => Effect.Effect<A, E>,
  policy?: Retry.Policy
) =>
  Effect.gen(function*() {
    const { layer, urls, redirects, traced } = yield* scripted(replies)
    const sdk = policy === undefined ? layer : layer.pipe(Layer.provide(Retry.layer(policy)))
    const result = yield* Effect.flatMap(hvcApi, body).pipe(Effect.provide(sdk))
    return { result, urls: yield* urls, redirects: yield* redirects, traced: yield* traced }
  })

const query = (input: Address.AddressInput) => Effect.orDie(Address.toQuery(input))

/** HVC as a collector over the given API: failures as `@kliko/core` sees them. */
const asCollector = (api: DeploymentApi) => toCollector(hvc, api)

const find = (input: Address.AddressInput) => (api: DeploymentApi) =>
  Effect.flatMap(query(input), asCollector(api).findAddresses)

const schedulesFor = (from: string, to: string) => (api: DeploymentApi) =>
  asCollector(api).schedules({
    addressId: Address.AddressId.make("0000010000000001"),
    from: PlainDate.PlainDate.make(from),
    to: PlainDate.PlainDate.make(to)
  })

const address = {
  bagid: "0000010000000001",
  postcode: "0000ZZ",
  huisnummer: 1,
  huisletter: "",
  toevoeging: "",
  description: "",
  straat: "Teststraat",
  woonplaats: "Testdorp",
  woonplaatsId: 1,
  gemeenteId: Number(hvc.served[0]?.code),
  latitude: 52.6,
  longitude: 5.0
}

describe("findAddresses", () => {
  it.effect("asks the deployment's own host and keeps the BAG id as an opaque string", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* withReplies([{ json: [address] }], find({ postCode: "0000 zz", houseNumber: 1 }))
      assert.deepStrictEqual(urls, [`${hvc.host}/adressen/0000ZZ:1`])
      assert.deepStrictEqual({ ...result[0] }, {
        id: "0000010000000001",
        street: "Teststraat",
        houseNumber: "1",
        houseLetter: null,
        addition: null,
        postCode: "0000ZZ",
        city: "Testdorp"
      })
    }))

  it.effect("reads null and missing letters and additions as none", () =>
    Effect.gen(function*() {
      const { huisletter: _l, toevoeging: _t, ...bare } = address
      const { result } = yield* withReplies(
        [{ json: [{ ...address, huisletter: null, toevoeging: null }, { ...bare, bagid: "0000010000000009" }] }],
        find({ postCode: "0000ZZ", houseNumber: 1 })
      )
      assert.deepStrictEqual(result.map((a) => [a.houseLetter, a.addition]), [[null, null], [null, null]])
    }))

  it.effect("is AddressNotFound, not an outage, when upstream answers []", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies([{ json: [] }], (api) => Effect.flip(find({ postCode: "0000ZZ", houseNumber: 1 })(api)))
      assert.strictEqual(result._tag, "AddressNotFound")
    }))

  it.effect("drops what upstream returns for another address instead of trusting it", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: [{ ...address, postcode: "0001ZZ" }, { ...address, huisnummer: 10 }] }],
        (api) => Effect.flip(find({ postCode: "0000ZZ", houseNumber: 1 })(api))
      )
      assert.strictEqual(result._tag, "AddressNotFound")
    }))

  it.effect("drops an address without a BAG id: it could not be scheduled", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: [{ ...address, bagid: " " }] }],
        (api) => Effect.flip(find({ postCode: "0000ZZ", houseNumber: 1 })(api))
      )
      assert.strictEqual(result._tag, "AddressNotFound")
    }))

  it.effect("drops an address upstream places in a municipality this deployment is not verified for", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: [{ ...address, gemeenteId: 9999 }] }],
        (api) => Effect.flip(find({ postCode: "0000ZZ", houseNumber: 1 })(api))
      )
      assert.strictEqual(result._tag, "AddressNotFound")
    }))
})

describe("upstream failures", () => {
  const failure = (replies: ReadonlyArray<Reply>, policy: Retry.Policy = Retry.noRetries) =>
    Effect.gen(function*() {
      const { result, urls } = yield* withReplies(
        replies,
        (api) => Effect.flip(find({ postCode: "0000ZZ", houseNumber: 1 })(api)),
        policy
      )
      assert.strictEqual(result._tag, "CollectorUnavailable", "an outage is never 'not found'")
      return { error: result, requests: urls.length }
    })

  it.effect("an HTML page instead of JSON is unreadable, not retried", () =>
    Effect.gen(function*() {
      const { error, requests } = yield* failure([{ text: "<!DOCTYPE html><html></html>" }], Retry.defaultPolicy)
      assert.include(error.message, "findAddresses: unreadable response")
      assert.isFalse(error._tag === "CollectorUnavailable" && error.transient)
      assert.strictEqual(requests, 1)
    }))

  it.effect("malformed JSON and an unexpected shape are unreadable", () =>
    Effect.gen(function*() {
      const truncated = yield* failure([{ text: "[{\"bagid\":", headers: { "content-type": "application/json" } }])
      const object = yield* failure([{ json: { error: "nope" } }])
      const wrongType = yield* failure([{ json: [{ ...address, bagid: 1234 }] }])
      assert.include(truncated.error.message, "unreadable response")
      assert.include(object.error.message, "unreadable response")
      assert.include(wrongType.error.message, "unreadable response")
    }))

  it.effect("never follows a redirect: the host is re-verified, not trusted", () =>
    Effect.gen(function*() {
      const { redirects, traced } = yield* withReplies([{ json: [address] }], find({ postCode: "0000ZZ", houseNumber: 1 }))
      assert.deepStrictEqual(redirects, ["manual"], "fetch is told not to follow")
      // The URL carries the postcode and number: the client's spans must not record it.
      assert.deepStrictEqual(traced, [false], "the HTTP client does not trace the request")
      const { error, requests } = yield* failure(
        [{ text: "", status: 301, headers: { location: "https://elsewhere.example/adressen/0000ZZ:1" } }],
        Retry.defaultPolicy
      )
      assert.include(error.message, "HTTP 301")
      assert.strictEqual(requests, 1)
    }))

  it.effect("retries a 5xx and succeeds", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* withReplies(
        [{ text: "busy", status: 503 }, { json: [address] }],
        find({ postCode: "0000ZZ", houseNumber: 1 }),
        Retry.defaultPolicy
      ).pipe(Effect.forkChild, Effect.tap(() => TestClock.adjust("2 seconds")), Effect.flatMap(Fiber.join))
      assert.strictEqual(result.length, 1)
      assert.strictEqual(urls.length, 2)
    }))

  it.effect("waits as long as Retry-After asks on a 429, then succeeds", () =>
    Effect.gen(function*() {
      const fiber = yield* withReplies(
        [{ text: "slow down", status: 429, headers: { "retry-after": "2" } }, { json: [address] }],
        find({ postCode: "0000ZZ", houseNumber: 1 }),
        Retry.defaultPolicy
      ).pipe(Effect.forkChild)
      yield* TestClock.adjust("1 second")
      assert.isUndefined(fiber.pollUnsafe(), "still waiting after one of the two seconds")
      yield* TestClock.adjust("2 seconds")
      const { result, urls } = yield* Fiber.join(fiber)
      assert.strictEqual(result.length, 1)
      assert.strictEqual(urls.length, 2)
    }))

  it.effect("does not wait for a long Retry-After: a transient outage right away", () =>
    Effect.gen(function*() {
      const { error, requests } = yield* failure(
        [{ text: "slow down", status: 429, headers: { "retry-after": "120" } }],
        Retry.defaultPolicy
      )
      assert.isTrue(error._tag === "CollectorUnavailable" && error.transient)
      assert.include(error.message, "HTTP 429")
      assert.strictEqual(requests, 1)
    }))

  it.effect("gives up after three retries of a network error", () =>
    Effect.gen(function*() {
      const fiber = yield* failure([{ transportError: true }], Retry.defaultPolicy).pipe(Effect.forkChild)
      yield* TestClock.adjust("10 seconds")
      const { error, requests } = yield* Fiber.join(fiber)
      assert.include(error.message, "findAddresses: network")
      assert.strictEqual(requests, 4)
    }))

  it.effect("times out a hanging request", () =>
    Effect.gen(function*() {
      const fiber = yield* failure([{ hang: true }]).pipe(Effect.forkChild)
      yield* TestClock.adjust("10 seconds")
      const { error } = yield* Fiber.join(fiber)
      assert.include(error.message, "findAddresses: timeout")
      assert.isTrue(error._tag === "CollectorUnavailable" && error.transient)
    }))

  it.effect("a calendar outage is an outage, never an empty schedule", () =>
    Effect.gen(function*() {
      const { result } = yield* withReplies(
        [{ json: [] }, { text: "<html>error</html>", status: 500 }],
        (api) => Effect.flip(schedulesFor("2026-12-01", "2026-12-31")(api)),
        Retry.noRetries
      )
      assert.strictEqual(result._tag, "CollectorUnavailable")
    }))
})

describe("schedules", () => {
  it.effect("asks for the streams and every calendar year the range touches", () =>
    Effect.gen(function*() {
      const { urls } = yield* withReplies([{ json: [] }], schedulesFor("2026-12-01", "2027-01-31"))
      const base = `${hvc.host}/rest/adressen/0000010000000001`
      assert.sameMembers([...urls], [`${base}/afvalstromen`, `${base}/kalender/2026`, `${base}/kalender/2027`])
    }))

  it.effect("asks one year for a range inside it", () =>
    Effect.gen(function*() {
      const { urls } = yield* withReplies([{ json: [] }], schedulesFor("2027-03-01", "2027-03-31"))
      assert.strictEqual(urls.length, 2)
    }))
})

describe("errors carry no address", () => {
  const raw = (input: Address.AddressInput) => (api: DeploymentApi) =>
    Effect.flatMap(query(input), (q) => Effect.flip(api.findAddresses(q)))

  it.effect.each([
    ["a network failure", { transportError: true }],
    ["an HTTP error", { text: "Teststraat 1, 0000ZZ not allowed", status: 403 }],
    ["an unreadable body", { json: [{ bagid: 1, postcode: "0000ZZ" }] }]
  ] as const)("%s keeps neither the URL nor the body", ([, reply]) =>
    Effect.gen(function*() {
      const { result } = yield* withReplies([reply], raw({ postCode: "0000ZZ", houseNumber: 1 }), Retry.noRetries)
      const seen = JSON.stringify(result) + result.message
      assert.notInclude(seen, "0000ZZ")
      assert.notInclude(seen, "Teststraat")
    }))
})
