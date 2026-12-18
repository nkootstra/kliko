import { assert, describe, it } from "@effect/vitest"
import { AddressNotFound, CollectorUnavailable } from "@kliko/core"
import { missingNeighbours, neighbourVerdict, NOT_SERVED } from "./neighbours.ts"

describe("live test neighbours", () => {
  it("an organisation that serves something must name neighbours", () => {
    assert.deepStrictEqual(missingNeighbours(["gemeente-utrecht", "gemeente-utrecht"], {}), ["gemeente-utrecht"])
    assert.deepStrictEqual(missingNeighbours(["gemeente-utrecht"], { "gemeente-utrecht": [] }), ["gemeente-utrecht"])
    assert.deepStrictEqual(missingNeighbours(["gemeente-utrecht"], { "gemeente-utrecht": [{ code: "0310", name: "De Bilt" }] }), [])
    assert.deepStrictEqual(missingNeighbours([], {}), [])
  })

  it("a neighbour's address passes when not found or placed in a municipality not served, and fails otherwise", () => {
    assert.strictEqual(neighbourVerdict(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "1" })), "refused")
    assert.strictEqual(
      neighbourVerdict(new CollectorUnavailable({ collector: "Gemeente Utrecht", transient: false, reason: "outOfArea", detail: `address: ${NOT_SERVED}` })),
      "refused"
    )
    assert.strictEqual(
      neighbourVerdict(new CollectorUnavailable({ collector: "Gemeente Utrecht", transient: true, reason: "upstreamError", detail: "address: HTTP 503" })),
      "CollectorUnavailable (address: HTTP 503)"
    )
    assert.strictEqual(
      neighbourVerdict(new CollectorUnavailable({ collector: "Gemeente Utrecht", transient: true, reason: "timeout", detail: "address: timeout" })),
      "CollectorUnavailable (address: timeout)"
    )
    // Told by the reason, never the wording: the words without it are an ordinary failure, the reason with other words is not.
    assert.strictEqual(
      neighbourVerdict(new CollectorUnavailable({ collector: "Gemeente Utrecht", transient: false, reason: "unreadable", detail: `address: ${NOT_SERVED}` })),
      `CollectorUnavailable (address: ${NOT_SERVED})`
    )
    assert.strictEqual(
      neighbourVerdict(new CollectorUnavailable({ collector: "Gemeente Utrecht", transient: false, reason: "outOfArea", detail: "address: reworded" })),
      "refused"
    )
    assert.strictEqual(neighbourVerdict("boom"), "error")
  })
})
