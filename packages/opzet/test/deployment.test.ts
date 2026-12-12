/**
 * The deployment registry and the icon table: the rules that keep routing
 * unambiguous and stream names honest.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { Deployment, OpzetPickupType } from "../src/index.ts"

const all = Deployment.deployments

describe("the deployment registry", () => {
  it.effect("gives every deployment its own id and its own host", () =>
    Effect.sync(() => {
      assert.strictEqual(Arr.dedupe(Arr.map(all, (d) => d.id)).length, all.length)
      assert.strictEqual(Arr.dedupe(Arr.map(all, (d) => d.host)).length, all.length)
    }))

  it.effect("never lists a municipality as both served and excluded by one deployment", () =>
    Effect.sync(() => {
      Arr.forEach(all, (d) => {
        const served = Arr.map(d.served, (m) => m.code)
        const both = Arr.filter(d.excluded, (e) => Arr.contains(served, e.municipality.code))
        assert.deepStrictEqual(both, [], d.id)
      })
    }))

  it.effect("rejects a host that is not a bare https origin", () =>
    Effect.sync(() => {
      const isHost = Schema.is(Deployment.Host)
      assert.isTrue(isHost("https://inzamelkalender.hvcgroep.nl"))
      assert.isFalse(isHost("http://inzamelkalender.hvcgroep.nl"), "plain http")
      assert.isFalse(isHost("https://inzamelkalender.hvcgroep.nl/"), "trailing slash")
      assert.isFalse(isHost("https://evil.example/@inzamelkalender.hvcgroep.nl"), "a path")
    }))
})

describe("stream icons", () => {
  const stream = (icon: string, title = "title") => ({ id: 1, title, icon })

  it.effect("are looked up case-insensitively, so every table key is lower-case", () =>
    Effect.sync(() => {
      const keys = [...Record.keys(OpzetPickupType.sharedIcons), ...Arr.flatMap(all, (d) => Record.keys(d.icons))]
      assert.deepStrictEqual(Arr.filter(keys, (k) => k !== k.toLowerCase()), [])
      assert.strictEqual(PickupType.key(OpzetPickupType.fromStream(stream("GFT"), {})), "GREEN")
    }))

  it.effect("keep the collector's own title when unknown, and never become a bin", () =>
    Effect.sync(() => {
      // Seen live and left unknown on purpose: not one household bin, or bring-it-yourself.
      const unknown = ["container-ondergronds-rest", "duocontainer-line", "kliko gft rest", "gpem-kerstboom", "kca"]
      Arr.forEach(unknown, (icon) => {
        const type = OpzetPickupType.fromStream(stream(icon, "Zelf wegbrengen"), {})
        assert.strictEqual(PickupType.key(type), "Zelf wegbrengen", icon)
      })
    }))
})

describe("PreZero", () => {
  const prezero = Arr.findFirst(all, (d) => d.id === "prezero").pipe((o) => o._tag === "Some" ? o.value : assert.fail("no prezero"))
  const type = (icon: string, title: string, icons = prezero.icons) =>
    PickupType.key(OpzetPickupType.fromStream({ id: 1, title, icon }, icons))

  it.effect("maps its bins, and its drop-offs never as a bin to put out", () =>
    Effect.sync(() => {
      assert.strictEqual(type("suez-container", "Restafval Teylingen"), "GREY")
      assert.strictEqual(type("suez-gft", "Groente-, fruit en tuinafval"), "GREEN")
      assert.strictEqual(type("suez-pbd", "Plastic, blik & drinkpakken Arnhem"), "PACKAGES")
      assert.strictEqual(type("suez-papier-en-karton-avond", "Papier en karton (avond inzameling)"), "PAPER")
      assert.strictEqual(type("suez-kerstbomen", "Kerstbomen"), "TREE")
      // Arnhem's Milieubak: a vehicle residents bring waste to.
      assert.strictEqual(type("suez-transport", "De Milieubak"), "MOBILE_DROP_OFF")
      // The old citybin goes out at the road to be taken away: shown under PreZero's name, as something to put out.
      assert.strictEqual(type("kca-logo", "Inleveren citybin"), "Inleveren citybin")
      assert.isTrue(PickupType.isKerbside(OpzetPickupType.fromStream({ id: 1, title: "Inleveren citybin", icon: "kca-logo" }, prezero.icons)))
      assert.isFalse(PickupType.isKerbside(PickupType.fromKey("MOBILE_DROP_OFF")))
    }))

  it.effect("keeps the Milieubak icon PreZero's own: elsewhere it stays under the collector's name", () =>
    Effect.sync(() => {
      assert.strictEqual(type("suez-transport", "De Milieubak", {}), "De Milieubak")
    }))

  it.effect("hands Arnhem over to ROVA after 30 June 2027 and serves Teylingen", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(Arr.map(prezero.served, (m) => m.code), ["0202", "1525"])
      assert.deepStrictEqual(
        Arr.map(prezero.handovers, (h) => `${h.municipality.code} ${h.lastDay} ${h.to}`),
        ["0202 2027-06-30 ROVA"]
      )
    }))
})
