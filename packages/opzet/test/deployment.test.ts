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
