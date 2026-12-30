/**
 * The missed-units diagnostic (`rows.ts`) asks 21south's data API through its own client, outside the SDK's
 * collectors, so its stop at a 403 or 429 is its own code: the response is turned into a defect before the SDK's
 * retry policy sees it, and the live test reads that defect as a refusal (`diagnosticRefusal`), which sets the run's
 * latch. Here the stop is held to its requests: a refused request is never asked again, and nothing follows it,
 * whether the data API or the sign-in host refuses. Offline: a fake client, the fake register, 0000ZZ.
 */
import { assert, describe, it } from "@effect/vitest"
import { Testing as CoreTesting } from "@kliko/core"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import { BurgerportaalConfig, defaults } from "../src/Config.ts"
import * as RetryModule from "../src/Retry.ts"
import { FAKE_API_KEY } from "../src/Testing.ts"
import { diagnosticRefusal, diagnosticRefused } from "./refusal.ts"
import * as Rows from "./rows.ts"

const unit: Rows.Unit = { postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "A" }

/** A sign-in host and a data API that answer `status` to the request of kind `refuses`; every request is counted. */
const refusing = (refuses: "signUp" | "address", status: 403 | 429) => {
  const asked: Array<string> = []
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const kind = url.pathname.endsWith("accounts:signUp") ? "signUp" : url.pathname.endsWith("/address") ? "address" : "other"
      asked.push(kind)
      const answer = kind === refuses
        ? new Response("refused", { status })
        : kind === "signUp"
        ? new Response(`{"idToken":"id","refreshToken":"refresh","expiresIn":"3600","localId":"u"}`, {
          status: 200,
          headers: { "content-type": "application/json" }
        })
        : new Response("[]", { status: 200, headers: { "content-type": "application/json" } })
      return HttpClientResponse.fromWeb(request, answer)
    })
  )
  const layer = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, client),
    Layer.succeed(BurgerportaalConfig, BurgerportaalConfig.of({ ...defaults, apiKey: Option.some(Redacted.make(FAKE_API_KEY)) })),
    // The SDK's own policy, as the live test runs it: a 429 would be retried by it, unless the diagnostic stops first.
    RetryModule.layer(RetryModule.defaultPolicy),
    CoreTesting.layerRegister()
  )
  return { asked, layer }
}

describe("the missed-units diagnostic stops at 21south's first 403 or 429", () => {
  it.effect.each([
    { refuses: "address", status: 429, asked: ["signUp", "address"] },
    { refuses: "address", status: 403, asked: ["signUp", "address"] },
    { refuses: "signUp", status: 429, asked: ["signUp"] },
    { refuses: "signUp", status: 403, asked: ["signUp"] }
  ] as const)("$refuses answering $status: read as a refusal, asked once, nothing after", ({ refuses, status, asked }) =>
    Effect.gen(function*() {
      const api = refusing(refuses, status)
      const outcome = yield* Effect.flatMap(Rows.make, (ask) => diagnosticRefusal(ask("testorganisation", unit))).pipe(
        Effect.provide(api.layer)
      )
      assert.strictEqual(outcome, diagnosticRefused(status))
      assert.deepStrictEqual(api.asked, [...asked], "the refused request is not asked again, and nothing follows it")
    }))

  it.effect.each([429, 403] as const)("the opt-in shapes pass stops at a %s from the data API too, asked once", (status) =>
    Effect.gen(function*() {
      const api = refusing("address", status)
      const exit = yield* Effect.flatMap(Rows.makeConvention, (count) => count("testorganisation", unit)).pipe(
        Effect.provide(api.layer),
        Effect.exit
      )
      // The defect the live test reads as a refusal (`refusedStatusOf`), not an answer counted as "lookup failed".
      const defect = exit._tag === "Failure" ? Result.getOrUndefined(Cause.findDefect(exit.cause)) : undefined
      assert.strictEqual(Rows.refusedStatusOf(defect), status)
      assert.deepStrictEqual(api.asked, ["signUp", "address"])
    }))
})
