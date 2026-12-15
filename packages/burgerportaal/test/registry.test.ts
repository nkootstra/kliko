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

  it("serves only what a live test proved, and calls no empty calendar 'no kerbside pickups' yet", () => {
    const served = Arr.flatMap(Registry.entries, (e) => Arr.map(e.served, (m) => `${e.id}:${m.code}`))
    assert.deepStrictEqual(served, ["gemeente-utrecht:0344"])
    for (const entry of Registry.entries) {
      assert.deepStrictEqual(entry.starts, [], entry.id)
      assert.strictEqual(entry.emptyCalendar, "Unproven", entry.id)
    }
  })

  it("maps a code only for an organisation that serves a municipality", () => {
    for (const entry of Registry.entries) {
      if (entry.served.length === 0) assert.deepStrictEqual(entry.codes, {}, entry.id)
    }
  })

  it("points every organisation at its own page on 21south's portal", () => {
    for (const entry of Registry.entries) {
      assert.match(entry.website, /^https:\/\/21burgerportaal\.mendixcloud\.com\/p\/[a-z]+\/landing\/$/, entry.id)
    }
  })
})
