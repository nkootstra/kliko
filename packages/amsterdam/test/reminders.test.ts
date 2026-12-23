/**
 * The Amsterdam reminders' predicates. Keys here are made-up JWTs built in
 * the test (header and signature are placeholders), never a real key.
 */
import { assert, describe, it } from "@effect/vitest"
import * as Option from "effect/Option"
import * as Reminders from "./reminders.ts"

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 15)
const jwt = (payload: string) => `eyJhbGciOiJub25lIn0.${Buffer.from(payload, "utf8").toString("base64url")}.c2ln`
const expiringIn = (days: number) => jwt(JSON.stringify({ exp: (NOW + days * DAY) / 1000 }))

describe("Amsterdam's reminders", () => {
  it("a table beyond the known ones is new, a row's own path is not", () => {
    const known = ["/acc_afvalwijzer", "/acc_afvalwijzer/{id}", "/afvalwijzer", "/afvalwijzer/{id}"]
    assert.deepStrictEqual(Reminders.newTables(known), [])
    assert.deepStrictEqual(Reminders.newTables([...known, "/v2/planningen", "/v2/planningen/{id}"]), ["/v2/planningen"])
  })

  it("planned runs are due from either the description or the withdrawn table, and never 'not yet' without both answers", () => {
    const known = ["/acc_afvalwijzer", "/afvalwijzer"]
    assert.strictEqual(Reminders.plannedRuns(known, 404), "notYet")
    assert.strictEqual(Reminders.plannedRuns(known, 200), "due")
    assert.strictEqual(Reminders.plannedRuns([...known, "/planningen"], 404), "due")
    assert.strictEqual(Reminders.plannedRuns([], 404), "unjudged")
    assert.strictEqual(Reminders.plannedRuns(known, 503), "unjudged")
  })

  it("even/odd weeks are due five days before the last known one ends, or when none is known", () => {
    assert.isFalse(Reminders.parityDue(6))
    assert.isTrue(Reminders.parityDue(5))
    assert.isTrue(Reminders.parityDue(-1))
  })

  it("the key is due within 30 days of its expiry", () => {
    assert.strictEqual(Reminders.keyExpiry(expiringIn(31), false, NOW).verdict, "notYet")
    assert.strictEqual(Reminders.keyExpiry(expiringIn(30), false, NOW).verdict, "due")
    assert.deepStrictEqual(Reminders.keyExpiry(expiringIn(31), true, NOW).daysLeft, Option.some(31))
  })

  it("a key that cannot be read, or no key in CI, cannot be judged; no key elsewhere is skipped", () => {
    assert.strictEqual(Reminders.keyExpiry("not-a-jwt", false, NOW).verdict, "unjudged")
    assert.strictEqual(Reminders.keyExpiry(jwt(JSON.stringify({ sub: "x" })), false, NOW).verdict, "unjudged", "no exp claim")
    assert.strictEqual(Reminders.keyExpiry("", true, NOW).verdict, "unjudged")
    assert.strictEqual(Reminders.keyExpiry("", false, NOW).verdict, "skip")
  })

  it("never puts the key in its reason", () => {
    const key = jwt("{not json")
    assert.notInclude(Reminders.keyExpiry(key, true, NOW).reason, key)
  })
})
