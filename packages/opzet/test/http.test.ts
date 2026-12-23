/**
 * The SDK against scripted upstream replies: what it sends, what it decodes,
 * and how every way a deployment can fail reaches `@kliko/core` (as
 * `CollectorUnavailable`, never as "not found" or "no pickups").
 * Addresses are invented (`0000ZZ`).
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, PlainDate } from "@kliko/core"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import { TestClock } from "effect/testing"
import { Deployment, type DeploymentApi, Opzet, Retry, toCollector } from "../src/index.ts"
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

describe("Spaarnelanden's intermittent incomplete year", () => {
  const stream = { id: 1, title: "Papier", icon: "papier", ophaaldatum: "2026-12-28" }
  const day = (ophaaldatum: string) => ({ afvalstroom_id: 1, ophaaldatum })
  const schedulesOf = (deployment: Deployment.Deployment, sdk: Opzet["Service"]) =>
    toCollector(deployment, sdk.forDeployment(deployment)).schedules({
      addressId: Address.AddressId.make("0000010000000001"),
      from: PlainDate.PlainDate.make("2026-12-22"),
      to: PlainDate.PlainDate.make("2028-01-26")
    })
  const read = (years: ReadonlyArray<ReadonlyArray<ReturnType<typeof day>>>, streams = [stream]) =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-22T11:00:00Z")))
      const deployment = Deployment.deployments.find((d) => d.id === "spaarnelanden")
      assert.isDefined(deployment)
      const { layer, urls } = yield* scripted([{ json: streams }, ...years.map((json) => ({ json }))])
      const result = yield* Effect.gen(function*() {
        const sdk = yield* Opzet
        return yield* Effect.result(schedulesOf(deployment, sdk))
      }).pipe(Effect.provide(layer))
      return { result, urls: yield* urls }
    })

  it.effect("leaves other deployments' unpublished years alone", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-22T11:00:00Z")))
      const { urls } = yield* withReplies(
        [{ json: [stream] }, { json: [day("2026-12-28"), day("2027-01-04")] }, { json: [] }],
        schedulesFor("2026-12-22", "2027-12-31")
      )
      assert.lengthOf(urls, 3)
    }))

  it.effect("rechecks a nonempty year missing an advertised pickup and normalizes duplicate days", () =>
    Effect.gen(function*() {
      const first = day("2027-01-04")
      const next = day("2027-01-11")
      const { result, urls } = yield* read(
        [[day("2026-12-28"), first], [first], [], [first, next, next]],
        [{ ...stream, ophaaldatum: "2027-01-11T00:00:00" }]
      )
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-01-11"])
      assert.deepStrictEqual(urls.slice(4), [urls[2]])
    }))

  it.effect("refuses a persistent contradiction even when another stream has that day", () =>
    Effect.gen(function*() {
      const other = [{ ...day("2026-12-28"), afvalstroom_id: 2 }]
      const { result, urls } = yield* read([other, [day("2027-01-04")], [], other])
      assert.isTrue(result._tag === "Failure" && result.failure._tag === "CollectorUnavailable")
      assert.deepStrictEqual(urls.slice(4), [urls[1], urls[1]])
    }))

  it.effect("accepts a stream-day in a neighbouring calendar and ignores past and third-year hints", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read(
        [[day("2026-12-28T00:00:00"), day("2027-01-04")], [day("2027-01-11")], []],
        [stream, { ...stream, ophaaldatum: "2027-01-04" }, { ...stream, id: 2, ophaaldatum: "2026-12-21" },
          { ...stream, id: 3, ophaaldatum: "2028-01-01" }]
      )
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-01-11"])
      assert.lengthOf(urls, 4)
    }))

  it.effect("rechecks the empty year containing a stream's next day, never the unpublished third year", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[], [day("2027-01-04")], [], [day("2026-12-28")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04"])
      assert.lengthOf(urls, 5)
      assert.isTrue(urls[4]?.endsWith("/kalender/2026"))
    }))

  it.effect("rechecks an empty coming year when December's calendar spills into it", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[day("2026-12-28"), day("2027-01-04")], [], [], [day("2027-02-01")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-02-01"])
      assert.lengthOf(urls, 5)
      assert.isTrue(urls[4]?.endsWith("/kalender/2027"))
    }))

  // On 23 December 2026 replies lost the year's own days but kept its neighbours'. Every next day was still listed.
  it.effect("rechecks a coming year that holds only the previous year's last days", () =>
    Effect.gen(function*() {
      const december = [day("2026-12-28"), day("2027-01-04")]
      const { result, urls } = yield* read([december, [day("2026-12-28")], [], [day("2026-12-28"), day("2027-01-04"), day("2027-02-01")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-02-01"])
      assert.deepStrictEqual(urls.slice(4), [urls[2]])
    }))

  it.effect("rechecks a current year that holds only January's days", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read(
        [[day("2027-01-04")], [day("2027-01-04"), day("2027-02-01")], [], [day("2026-12-28"), day("2027-01-04")]],
        [{ ...stream, ophaaldatum: "2027-01-04" }]
      )
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-02-01"])
      assert.deepStrictEqual(urls.slice(4), [urls[1]])
    }))

  it.effect("rechecks an empty coming year when no other calendar reaches into it", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[day("2026-12-28")], [], [], [day("2027-01-11")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-11"])
      assert.deepStrictEqual(urls.slice(4), [urls[2]])
    }))

  it.effect("rechecks both years once when both are empty but a stream has a next day", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[], [], [], [day("2026-12-28"), day("2027-01-04")], [day("2027-01-04"), day("2027-02-01")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-02-01"])
      assert.deepStrictEqual(urls.slice(4), [urls[1], urls[2]])
    }))

  // On 23 December 2026 one home's year came back empty twice in a row.
  it.effect("rechecks a second time when the first recheck is empty too", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[day("2026-12-28")], [], [], [], [day("2027-01-11")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-11"])
      assert.deepStrictEqual(urls.slice(4), [urls[2], urls[2]])
    }))

  it.effect("rechecks a second time when the first recheck has the year's days but still misses the next one", () =>
    Effect.gen(function*() {
      const [first, next] = [day("2027-01-04"), day("2027-01-11")]
      const { result, urls } = yield* read([[day("2026-12-28")], [], [], [first], [first, next]], [{ ...stream, ophaaldatum: "2027-01-11" }])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04", "2027-01-11"])
      assert.deepStrictEqual(urls.slice(4), [urls[2], urls[2]])
    }))

  it.effect("rechecks only the year still empty the second time", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[], [], [], [day("2026-12-28")], [], [day("2027-01-11")]])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-11"])
      assert.deepStrictEqual(urls.slice(4), [urls[1], urls[2], urls[2]])
    }))

  it.effect("accepts a coming year that is still empty after two rechecks, adding no days", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[day("2026-12-28")], [], [], []])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28"])
      assert.deepStrictEqual(urls.slice(4), [urls[2], urls[2]])
    }))

  it.effect("refuses a calendar that still contradicts a stream's next day after two rechecks", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[], [day("2027-01-04")], [], []])
      assert.isTrue(result._tag === "Failure" && result.failure._tag === "CollectorUnavailable")
      assert.lengthOf(urls, 6)
    }))

  it.effect("rechecks both years at once, never one after the other", () =>
    Effect.gen(function*() {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-22T11:00:00Z")))
      const deployment = Deployment.deployments.find((d) => d.id === "spaarnelanden")
      assert.isDefined(deployment)
      // The rechecks never answer: the second is only seen if it does not wait for the first.
      const { layer, urls } = yield* scripted([{ json: [stream] }, { json: [] }, { json: [] }, { json: [] }, { hang: true }])
      yield* Effect.gen(function*() {
        const sdk = yield* Opzet
        const fiber = yield* Effect.forkChild(schedulesOf(deployment, sdk))
        yield* TestClock.adjust("1 millis")
        const seen = yield* urls
        assert.sameMembers(seen.slice(4), [seen[1], seen[2]])
        yield* Fiber.interrupt(fiber)
      }).pipe(Effect.provide(layer))
    }))

  it.effect("does not mistake another stream on the same day for confirmation", () =>
    Effect.gen(function*() {
      const other = { ...day("2026-12-28"), afvalstroom_id: 2 }
      const { result } = yield* read([[], [day("2027-01-04")], [], [other]])
      assert.isTrue(result._tag === "Failure" && result.failure._tag === "CollectorUnavailable")
    }))

  it.effect("keeps a confirmed overlap without extending the published dates", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[day("2026-12-28"), day("2027-01-04")], [], [], []])
      assert.deepStrictEqual(Result.getOrThrow(result).flatMap((s) => s.dates), ["2026-12-28", "2027-01-04"])
      assert.lengthOf(urls, 6)
    }))

  it.effect("does not recheck an address without any dated stream or calendar", () =>
    Effect.gen(function*() {
      const { result, urls } = yield* read([[], [], []], [])
      assert.deepStrictEqual(Result.getOrThrow(result), [])
      assert.lengthOf(urls, 4)
    }))
})
