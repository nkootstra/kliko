/**
 * The registry: one entry per organisation, distinct ids, nothing served or
 * claimed as proven before a live test, and every code table well formed.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Arr from "effect/Array"
import { Registry } from "../src/index.ts"

describe("registry", () => {
  it("lists each organisation once, by collector id and by BurgerPortaal's id", () => {
    const ids = Arr.map(Registry.entries, (e) => e.id)
    const organisations = Arr.map(Registry.entries, (e) => e.organisationId)
    assert.strictEqual(Arr.dedupe(ids).length, ids.length)
    assert.strictEqual(Arr.dedupe(organisations).length, organisations.length)
  })

  it("serves nothing before its live test (only RMN has passed one), and calls no empty calendar 'no kerbside pickups' until proven", () => {
    for (const entry of Registry.entries) {
      assert.strictEqual(entry.emptyCalendar, "Unproven", entry.id)
      if (entry.id === "rmn") continue // see rmn.test.ts
      assert.deepStrictEqual(entry.served, [], entry.id)
      assert.deepStrictEqual(entry.starts, [], entry.id)
    }
  })

  it("points every organisation at its own page on 21south's portal", () => {
    for (const entry of Registry.entries) {
      assert.match(entry.website, /^https:\/\/21burgerportaal\.mendixcloud\.com\/p\/[a-z]+\/landing\/$/, entry.id)
    }
  })
})
