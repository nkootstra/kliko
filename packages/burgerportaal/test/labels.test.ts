/** The live test's label tables, offline: an unmapped RMN stream compares equal, and stays unmapped in the SDK. */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Option from "effect/Option"
import { Registry } from "../src/index.ts"
import * as BurgerportaalPickupType from "../src/schemas/PickupType.ts"
import { KNOWN_UNMAPPED, knownUnmapped, ORACLE_LABELS, oracleLabel } from "./labels.ts"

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

describe("Assen's, Groningen's, BAT's, Breda's and BAR-Afvalbeheer's portal names", () => {
  // Each organisation's portal names against the types Kliko shows for its codes (and its accepted unmapped codes,
  // which Kliko shows under the code): every name compares equal to exactly one of them, and each is named once.
  const cases = [
    {
      id: "gemeente-breda",
      unmapped: [],
      names: [
        "Groente, fruit, tuinafval en etensresten",
        "Kerstbomen",
        "Papier en karton",
        "Plastic verpakkingen, blik en drinkpakken",
        "Restafval"
      ]
    },
    {
      id: "bar-afvalbeheer",
      unmapped: [],
      names: ["GFT", "Mobiel afvalaanbiedstation (zie afvalwijzer)", "PMD + restafval", "Papier en karton"]
    },
    { id: "gemeente-assen", unmapped: [], names: ["Groente, Fruit en Tuinafval", "PMD", "Papier en karton", "Restafval"] },
    {
      id: "gemeente-groningen",
      unmapped: ["KCA", "KERSTBOMEN"],
      names: ["Groente-, fruit- en tuinafval", "Kerstbomen", "Klein chemisch afval", "Papier en karton", "Restafval & Plastic"]
    },
    {
      id: "bat",
      unmapped: [],
      names: [
        "GFT Oisterwijk",
        "GFTe",
        "Kerstbomen",
        "PMD Oisterwijk",
        "Papier Oisterwijk",
        "Papier/PMD",
        "Rest/GFTe",
        "Restafval",
        "Restafval Oisterwijk"
      ]
    }
  ]
  it.each(cases)("$id: every portal name is one type Kliko shows, each once", ({ id, unmapped, names }) => {
    const entry = Registry.entries.find((e) => e.id === id)
    assert.isDefined(entry)
    const codes = [...Object.keys(entry?.codes ?? {}), ...unmapped]
    const shown = codes.map((code) =>
      entry === undefined ? "" : Option.match(BurgerportaalPickupType.fromCode(entry.codes, code), { onNone: () => "skipped", onSome: PickupType.key }))
    for (const code of unmapped) assert.include(KNOWN_UNMAPPED, code)
    const labels = ORACLE_LABELS[id] ?? {}
    assert.deepStrictEqual(Object.keys(labels).sort(), names)
    assert.deepStrictEqual(Object.values(labels).sort(), shown.filter((k) => k !== "skipped").sort())
  })
})

describe("BAT's Kerstbomen", () => {
  it("is 'check with your collector' under the portal's name, accepted as unmapped by the live test", () => {
    const bat = Registry.entries.find((e) => e.id === "bat")
    const shown = bat === undefined ? "no bat entry" : Option.match(BurgerportaalPickupType.fromCode(bat.codes, "KERSTBO"), { onNone: () => "skipped", onSome: PickupType.key })
    assert.strictEqual(shown, "Kerstbomen")
    assert.include(KNOWN_UNMAPPED, "Kerstbomen")
    assert.strictEqual(ORACLE_LABELS["bat"]?.["Kerstbomen"], shown)
  })
})

describe("Assen's residual waste from 2027", () => {
  it("the oracle names the portal's Restafval as the SDK shows REST: the grey bin in 2026, with PMD from 2027", () => {
    const assen = Registry.entries.find((e) => e.id === "gemeente-assen")
    assert.isDefined(assen)
    assert.strictEqual(oracleLabel("gemeente-assen", "Restafval", "2026-12-31"), "GREY")
    assert.strictEqual(oracleLabel("gemeente-assen", "Restafval", "2027-01-01"), "GREY_PACKAGES")
    assert.strictEqual(oracleLabel("gemeente-assen", "PMD", "2027-01-01"), "PACKAGES")
    assert.strictEqual(assen?.codesFrom?.from, "2027-01-01")
    assert.strictEqual(assen?.codesFrom?.codes["REST"], "GREY_PACKAGES")
  })
})

describe("codes that change meaning on a day", () => {
  it("are all in the entry's own table too, which decides whether a calendar is empty", () => {
    for (const entry of Registry.entries) {
      for (const code of Object.keys(entry.codesFrom?.codes ?? {})) assert.property(entry.codes, code, entry.id)
    }
  })
})

describe("the unmapped codes each organisation's run accepts", () => {
  it("are the shared list for every organisation but Leiden, as before", () => {
    for (const entry of Registry.entries.filter((e) => e.id !== "gemeente-leiden")) {
      assert.deepStrictEqual(knownUnmapped(entry.id), KNOWN_UNMAPPED, entry.id)
    }
  })

  it("are none for Leiden: every code Leiden dates is mapped, or its run fails", () => {
    assert.deepStrictEqual(knownUnmapped("gemeente-leiden"), [])
    // Another organisation's accepted tree code does not pass Leiden's.
    assert.include(KNOWN_UNMAPPED, "Kerstboom")
    assert.notInclude(knownUnmapped("gemeente-leiden"), "Kerstboom")
  })
})
