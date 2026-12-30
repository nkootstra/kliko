/**
 * The deployment registry and the icon table: the rules that keep routing
 * unambiguous and stream names honest.
 */
import { assert, describe, it } from "@effect/vitest"
import { PickupType } from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { Deployment, OpzetPickupType } from "../src/index.ts"

const all = Deployment.deployments

/** The type a stream gets; a test fails if the stream is skipped instead. */
const typeOf = (
  stream: { readonly id: number; readonly title: string; readonly icon: string },
  icons: OpzetPickupType.IconMapping,
  titles: ReadonlyArray<OpzetPickupType.TitleRule> = []
): PickupType.PickupType =>
  Option.getOrElse(OpzetPickupType.fromStream(stream, icons, titles), () => assert.fail(`${stream.title} was skipped`))

const deploymentOf = (id: string) =>
  Option.getOrElse(Arr.findFirst(all, (d) => d.id === id), () => assert.fail(`no ${id}`))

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
      assert.strictEqual(PickupType.key(typeOf(stream("GFT"), {})), "GREEN")
    }))

  it.effect("keep the collector's own title when unknown, and never become a bin", () =>
    Effect.sync(() => {
      // Mapped only by the deployments that use them (each from its own stream text), never shared.
      const unknown = ["container-ondergronds-rest", "duocontainer-line", "kliko gft rest", "gpem-kerstboom", "kca"]
      Arr.forEach(unknown, (icon) => {
        const type = typeOf(stream(icon, "Zelf wegbrengen"), {})
        assert.strictEqual(PickupType.key(type), "Zelf wegbrengen", icon)
        assert.isFalse(PickupType.isKerbside(type), icon)
        assert.isTrue(PickupType.isUnverified(type), icon)
      })
    }))

  it.effect("KERBSIDE puts a stream out under its own title, SKIP leaves it out", () =>
    Effect.sync(() => {
      const icons: OpzetPickupType.IconMapping = { duo: "KERBSIDE", repair: "SKIP" }
      const duo = typeOf(stream("duo", "Plastic, blik, drinkpakken & papier (duobak)"), icons)
      assert.strictEqual(PickupType.key(duo), "Plastic, blik, drinkpakken & papier (duobak)")
      assert.isTrue(PickupType.isKerbside(duo))
      assert.isTrue(Option.isNone(OpzetPickupType.fromStream(stream("repair", "Repair Café"), icons)))
    }))

  it.effect("fall back to title rules, case ignored, after every icon", () =>
    Effect.sync(() => {
      const titles: ReadonlyArray<OpzetPickupType.TitleRule> = [
        { startsWith: "Oud papier huis aan huis", rule: "PAPER" },
        { startsWith: "Oud papier brengcontainer", rule: "MOBILE_DROP_OFF" }
      ]
      const key = (icon: string, title: string) => PickupType.key(typeOf(stream(icon, title), {}, titles))
      assert.strictEqual(key("club-a", "Oud papier Huis aan Huis inzameling muziekkorpsen"), "PAPER")
      assert.strictEqual(key("club-b", "Oud papier brengcontainer OBS"), "MOBILE_DROP_OFF")
      assert.strictEqual(key("gft", "Oud papier huis aan huis"), "GREEN")
      assert.strictEqual(key("club-c", "Inzameling oud papier"), "Inzameling oud papier")
    }))

  it.effect("an overIcons rule wins over every icon, for its whole title only", () =>
    Effect.sync(() => {
      const titles: ReadonlyArray<OpzetPickupType.TitleRule> = [
        { equals: "PMD+", rule: "GREY_PACKAGES", overIcons: true },
        { startsWith: "PMD", rule: "TEXTILE" }
      ]
      const key = (icon: string, title: string, icons: OpzetPickupType.IconMapping = {}) =>
        PickupType.key(typeOf(stream(icon, title), icons, titles))
      assert.strictEqual(key("pet pak blik", "pmd+"), "GREY_PACKAGES")
      assert.strictEqual(key("own-pmd", "PMD+", { "own-pmd": "PACKAGES" }), "GREY_PACKAGES")
      assert.strictEqual(key("pet pak blik", "PMD"), "PACKAGES")
      assert.strictEqual(key("pet pak blik", "Plastic, blik en drankpakken"), "PACKAGES")
      // The whole title only: a longer title that starts the same keeps its icon's rule.
      assert.strictEqual(key("gft", "PMD+ en GFT+E"), "GREEN")
      assert.strictEqual(key("kliko gft plastic", "PMD+ en GFT+E", { "kliko gft plastic": "KERBSIDE" }), "PMD+ en GFT+E")
      assert.strictEqual(key("pet pak blik", " pmd+ "), "GREY_PACKAGES")
      // A prefix rule still comes after the icons.
      assert.strictEqual(key("unmapped-icon", "PMD bakken"), "TEXTILE")
    }))
})

describe("PreZero", () => {
  const prezero = deploymentOf("prezero")
  const type = (icon: string, title: string, icons = prezero.icons) =>
    PickupType.key(typeOf({ id: 1, title, icon }, icons))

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
      assert.isTrue(PickupType.isKerbside(typeOf({ id: 1, title: "Inleveren citybin", icon: "kca-logo" }, prezero.icons)))
      assert.isFalse(PickupType.isUnverified(typeOf({ id: 1, title: "Inleveren citybin", icon: "kca-logo" }, prezero.icons)))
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

describe("streams mapped from their own texts", () => {
  const key = (id: string, icon: string, title: string) => {
    const d = deploymentOf(id)
    return Option.match(OpzetPickupType.fromStream({ id: 1, title, icon }, d.icons, d.titles), {
      onNone: () => "SKIP",
      onSome: (type) => PickupType.isKerbside(type) ? `out:${PickupType.key(type)}` : PickupType.key(type)
    })
  }

  it.effect("bins go out, bring-in services are drop-offs, a repair café is no collection", () =>
    Effect.sync(() => {
      assert.strictEqual(key("cranendonck", "doos-karton-papier-1800", "Papier door Stichting om 18.00 uur"), "out:PAPER")
      assert.strictEqual(key("peelenmaas", "gpem-kca", "KCA"), "MOBILE_DROP_OFF")
      assert.strictEqual(key("peelenmaas", "gpem-kerstboom", "Kerstbomen zelf wegbrengen"), "MOBILE_DROP_OFF")
      assert.strictEqual(key("waalre", "grip", "Grondstoffen Inleverpunt (GRIP)"), "MOBILE_DROP_OFF")
      assert.strictEqual(key("waalre", "kca", "Klein Chemisch Afval (KCA)"), "MOBILE_DROP_OFF")
      assert.strictEqual(key("peelenmaas", "gpem-ijzer", "Oud ijzer"), "Oud ijzer")
      // Saver's residual bin: a new icon since 23 December 2026, the earlier one kept.
      assert.strictEqual(key("saver", "saver-restafval-afvalcontainer", "Restafval"), "out:GREY")
      assert.strictEqual(key("saver", "saver-rest-kliko", "Restafval"), "out:GREY")
      assert.strictEqual(key("spaarnelanden", "duocontainer-line", "Plastic, blik, drinkpakken & papier (duobak)"), "out:Plastic, blik, drinkpakken & papier (duobak)")
      assert.strictEqual(key("zrd", "kliko gft rest", "Buitengebied Rest en GFT+E"), "out:Buitengebied Rest en GFT+E")
      // ZRD's residual bin since 18 December 2026; the drop-off icon one word shorter stays the collector's own.
      assert.strictEqual(key("zrd", "zak rest rest", "Restafval"), "out:GREY")
      assert.strictEqual(key("zrd", "zak rest", "Brandbaar afval (milieustraat)"), "Brandbaar afval (milieustraat)")
      // Noord-Beveland's "PMD+" is residual waste with PMD in it, though its icon is the PMD one; "PMD" stays packaging.
      assert.strictEqual(key("zrd", "pet pak blik", "PMD+"), "out:GREY_PACKAGES")
      assert.strictEqual(key("zrd", "pet pak blik", "PMD"), "out:PACKAGES")
      assert.strictEqual(key("zrd", "kliko gft plastic", "Buitengebied PMD+ en GFT+E"), "out:Buitengebied PMD+ en GFT+E")
      assert.strictEqual(key("zrd", "kliko gft plastic", "PMD+ en GFT+E"), "out:PMD+ en GFT+E")
      assert.strictEqual(key("geertruidenberg", "geertruidenberg-repairshop", "Repair Café"), "SKIP")
      assert.strictEqual(key("geertruidenberg", "Geertruidenberg-Rest", "Restafval"), "out:GREY")
      // Sliedrecht dates residual waste only for the minicontainers on business parks and in the rural area.
      assert.strictEqual(key("sliedrecht", "container-ondergronds-rest", "Restafval"), "out:GREY")
      // Elsewhere the same icon stays unmapped: Alphen aan den Rijn's text covers both a container and a bin.
      assert.strictEqual(key("alphenaandenrijn", "container-ondergronds-rest", "Restafval"), "Restafval")
      assert.strictEqual(key("offalkalinder", "verenigingen iconen zonder rondje_x", "Oud papier huis aan huis inzameling X"), "out:PAPER")
      assert.strictEqual(key("offalkalinder", "verenigingen iconen zonder rondje_y", "Oud papier brengcontainer Y"), "MOBILE_DROP_OFF")
    }))
})

describe("Cranendonck's paper: collected at the door, or brought to Gastel's container", () => {
  const key = (icon: string, title: string) => {
    const d = deploymentOf("cranendonck")
    return Option.match(OpzetPickupType.fromStream({ id: 1, title, icon }, d.icons, d.titles), {
      onNone: () => "SKIP",
      onSome: (type) => PickupType.isKerbside(type) ? `out:${PickupType.key(type)}` : PickupType.key(type)
    })
  }
  const container = "Papier door Ouderraad O.B.S. 't Lange (Container) van vr 08.00 uur tot zaterdag 13.30 uur"

  it.effect("the container is brought to, under whatever icon, case or spacing", () =>
    Effect.sync(() => {
      assert.strictEqual(key("doos-karton-papier-0800", container), "MOBILE_DROP_OFF")
      // The whole title wins over a paper icon of the shared table.
      assert.strictEqual(key("doos-karton-papier", container), "MOBILE_DROP_OFF")
      assert.strictEqual(key("papier", `  ${container.toUpperCase()} `), "MOBILE_DROP_OFF")
    }))

  it.effect("still brought to when its hours change, or its apostrophe is a curly one", () =>
    Effect.sync(() => {
      assert.strictEqual(key("doos-karton-papier-0900", "Papier door Ouderraad O.B.S. 't Lange (Container) van vr 09.00 uur tot zaterdag 12.00 uur"), "MOBILE_DROP_OFF")
      assert.strictEqual(key("doos-karton-papier-0800", container.replace("'", "\u2019")), "MOBILE_DROP_OFF")
    }))

  it.effect("the door rounds stay paper put out at the door", () =>
    Effect.sync(() => {
      assert.strictEqual(key("doos-karton-papier", "Papier door Remondis"), "out:PAPER")
      assert.strictEqual(key("doos-karton-papier-1800", "Papier door Stichting Willie Zurrik om 18.00 uur"), "out:PAPER")
      assert.strictEqual(key("doos-karton-papier-1830", "Papier door Carnavalsvereniging De Toeters om 18.30 uur"), "out:PAPER")
      // A round at the door by this school's parents, or another school's, is not the container.
      assert.strictEqual(key("doos-karton-papier-1800", "Papier door Ouderraad O.B.S. 't Lange om 18.00 uur"), "out:PAPER")
      assert.strictEqual(key("doos-karton-papier-1800", "Papier door Ouderraad O.B.S. Teststraat om 18.00 uur"), "out:PAPER")
    }))
})
