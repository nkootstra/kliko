/** The live test's label tables, offline: an unmapped RMN stream compares equal, and stays unmapped in the SDK. */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import { Registry } from "../src/index.ts"
import * as BurgerportaalPickupType from "../src/schemas/PickupType.ts"
import { KNOWN_UNMAPPED, ORACLE_LABELS } from "./labels.ts"

const rmn = Registry.entries.find((e) => e.id === "rmn")
const kliko = (code: string) =>
  rmn === undefined ? "no rmn entry" : Option.match(BurgerportaalPickupType.fromCode(rmn.codes, code), { onNone: () => "skipped", onSome: PickupType.key })

describe("RMN's Restafval HoogBouw (RESTHB)", () => {
  it("stays unmapped in the SDK: Kliko shows it as 'check with your collector' under its code", () => {
    assert.strictEqual(kliko("RESTHB"), "RESTHB")
  })

  it("is accepted as unmapped, and the portal's name for it compares equal to what Kliko shows", () => {
    assert.include(KNOWN_UNMAPPED, "RESTHB")
    assert.strictEqual(ORACLE_LABELS["rmn"]?.["Restafval HoogBouw"], kliko("RESTHB"))
  })

  it("every RMN portal name the oracle knows compares equal to a code Kliko shows that way", () => {
    const shown = new Set(["REST", "GFT", "PAPIER", "PMD", "Grof Groen", "RESTHB"].map(kliko))
    for (const [name, key] of Object.entries(ORACLE_LABELS["rmn"] ?? {})) assert.isTrue(shown.has(key), name)
  })
})
