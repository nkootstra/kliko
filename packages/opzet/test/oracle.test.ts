/**
 * The live test's own reading of a deployment's calendar (`publishedDays`), offline: at Spaarnelanden, whose
 * replies leave days out at random, one short reply must not hide a published day, nor add one.
 */
import { assert, describe, it } from "@effect/vitest"
import { Address, type Calendar, Municipality } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import { Deployment, Testing } from "../src/index.ts"
import { publishedDays } from "./liveClassify.ts"

const days = ["2026-12-28", "2027-01-04", "2027-02-01"]
const full: Record<string, ReadonlyArray<string>> = { "2026": days.slice(0, 2), "2027": days }

/** The oracle over replies where the first read of `short` lists nothing; also how many calendars it read. */
const read = (id: string, short: string) =>
  Effect.gen(function*() {
    const deployment = Arr.findFirst(Deployment.deployments, (d) => d.id === id)
    if (deployment._tag === "None") return assert.fail(`no deployment ${id}`)
    const asked: Array<string> = []
    const client = HttpClient.make((request, url) => {
      const year = /\/kalender\/(\d{4})$/.exec(url.pathname)?.[1]
      if (year === undefined) return Effect.succeed(Testing.jsonResponse(request, 200, [{ id: 1, title: "Papier", icon: "papier" }]))
      const first = !asked.includes(year)
      asked.push(year)
      const listed = first && year === short ? [] : full[year] ?? []
      return Effect.succeed(Testing.jsonResponse(request, 200, listed.map((ophaaldatum) => ({ afvalstroom_id: 1, ophaaldatum }))))
    })
    const at = {
      address: { id: Address.AddressId.make("0000010000000001") },
      municipality: Municipality.make("0392", "Haarlem")
    } as unknown as Calendar.Located
    const found = yield* publishedDays(deployment.value, at, "2026-12-23", "2027-12-31").pipe(
      Effect.provideService(HttpClient.HttpClient, client)
    )
    return { found, asked: asked.length }
  })

describe("publishedDays", () => {
  it.effect("keeps every day Spaarnelanden lists when one reply is short", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* read("spaarnelanden", "2027"), { found: days, asked: 6 })
    }))

  it.effect("reads every other deployment's calendar once", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* read("hvc", "2027"), { found: days.slice(0, 2), asked: 2 })
    }))
})
