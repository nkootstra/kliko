/**
 * The live oracle's reading of Opzet's streams (test/streams.ts), offline: the bins on every published day, read
 * from each stream's title and icon without the SDK, compared with what Kliko shows. Through the live test's own
 * `classify`, over the real SDK and Calendar and the in-memory deployment, "now" from TestClock. Only 0000ZZ,
 * Teststraat, Testdorp.
 */
import { assert, describe, it } from "@effect/vitest"
import { Calendar, ResponseCache, Testing as CoreTesting } from "@kliko/core"
import type { LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as HttpClient from "effect/http/HttpClient"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { TestClock } from "effect/testing"
import { PickupType } from "@kliko/core"
import { collectorsFor, Deployment, Opzet, OpzetPickupType, Testing } from "../src/index.ts"
import { firstServed } from "./helpers.ts"
import { classify, emptyTyping } from "./liveClassify.ts"
import { windowOf } from "./liveStart.ts"
import { notTyped, type Published, readTitle, typesVerdict, verdictOf } from "./streams.ts"

const deploymentOf = (id: string) => Arr.findFirst(Deployment.deployments, (d) => d.id === id).pipe(Option.getOrThrow)
const at = (streamId: number, dates: ReadonlyArray<string>) => Arr.map(dates, (date) => ({ streamId, date }))

/** One home at 0000ZZ 1, Teststraat, Testdorp, on a deployment's host, with these streams and days. */
const home = (deployment: Deployment.Deployment, streams: ReadonlyArray<Testing.FakeStream>, calendar: ReadonlyArray<Testing.FakeEntry>) => {
  const municipality = firstServed(deployment)
  const data: Testing.FakeDeployment = {
    ...Testing.defaultData,
    host: deployment.host,
    addresses: Arr.map(Testing.defaultData.addresses, (a) => ({ ...a, gemeenteId: Number(municipality.code) })),
    streams: { "0000010000000001": streams },
    calendar: { "0000010000000001": calendar }
  }
  const layer = Calendar.layer(collectorsFor([deployment])).pipe(
    Layer.provide(Opzet.layerWith({}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data))))),
    Layer.provide(ResponseCache.layerNone),
    Layer.provide(CoreTesting.layerLocator({ "0000ZZ": [municipality] })),
    Layer.merge(Layer.succeed(HttpClient.HttpClient, Testing.fakeHttpClient(data)))
  )
  return Effect.gen(function*() {
    yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-25T09:00:00Z")))
    const sampled: LiveSample.Sampled = { input: { postCode: "0000ZZ", houseNumber: 1, houseLetter: "", addition: "" }, hasSuffix: false }
    const fidelity: Array<string> = []
    const typing = emptyTyping()
    yield* classify(deployment, windowOf(deployment, municipality), sampled, [], [], [], fidelity, Option.none(), [], [], typing)
    return { days: fidelity, types: typing.verdicts, notTyped: typing.notTyped, contradictions: typing.contradictions }
  }).pipe(Effect.provide(layer))
}

// HVC's host with streams under icons other deployments publish: Suez's paper and GAD's garden waste among them.
const hvc = deploymentOf("hvc")
const streams: ReadonlyArray<Testing.FakeStream> = [
  { id: 2, title: "Restafval", icon: "restafval" },
  { id: 3, title: "Papier en karton (inzameling overdag)", icon: "suez-papier-en-karton-dag" },
  { id: 5, title: "Groente, fruit en tuinafval", icon: "gad-appel-gft" },
  { id: 6, title: "Plastic, blik & drinkpakken", icon: "plastic-blik-drinkpak" },
  { id: 7, title: "Kerstbomen", icon: "kerstboom" },
  { id: 8, title: "Glas", icon: "glas" } // a stream the oracle cannot read
]
const calendar: ReadonlyArray<Testing.FakeEntry> = [
  ...at(2, ["2027-01-05", "2027-01-19", "2027-02-02"]),
  ...at(5, ["2027-01-05", "2027-01-26"]), // shares 5 January with the residual waste
  ...at(3, ["2027-01-07", "2027-02-04"]),
  ...at(6, ["2027-01-12", "2027-02-09"]),
  ...at(7, ["2027-01-12"]), // shares 12 January with the packaging
  ...at(8, ["2027-01-14"])
]

// ZRD's host: Noord-Beveland's "PMD+" is its residual bin with PMD in it, under the shared PMD icon; outside the
// towns a two-compartment bin is put out under ZRD's own name.
const zrd = deploymentOf("zrd")
const zrdStreams: ReadonlyArray<Testing.FakeStream> = [
  { id: 1, title: "PMD+", icon: "pet pak blik" },
  { id: 2, title: "Buitengebied Papier en GFT+E", icon: "kliko gft papier" },
  { id: 3, title: "Papier en karton", icon: "papier" }
]
const zrdCalendar: ReadonlyArray<Testing.FakeEntry> = [
  ...at(1, ["2027-01-06", "2027-01-20"]),
  ...at(2, ["2027-01-13"]),
  ...at(3, ["2027-01-13", "2027-02-10"])
]

describe("Opzet's live oracle: the published bins on each day", () => {
  it.effect("Kliko shows each published day under the bin its stream names", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* home(hvc, streams, calendar), {
        days: ["same"],
        types: ["same"],
        notTyped: ["hvc:Glas"],
        contradictions: []
      })
    }))

  it.effect("a deployment's own reading: ZRD's PMD+ is residual waste with packaging, its two-compartment bin its own name", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* home(zrd, zrdStreams, zrdCalendar), { days: ["same"], types: ["same"], notTyped: [], contradictions: [] })
    }))
})

describe("Opzet's live oracle: reading a stream", () => {
  const bin = (deployment: string, title: string, icon = "") => {
    const v = verdictOf(deployment, { id: 1, title, icon }).verdict
    return v === undefined ? "-" : typeof v === "string" ? v : "bin" in v ? v.bin : `check:${v.check.join(",")}`
  }

  it("reads published titles by their words, whatever the case and spacing", () => {
    assert.strictEqual(bin("hvc", "gft & etensresten"), "GREEN")
    assert.strictEqual(bin("waalre", "Groente-, fruit- en tuinafval en etensresten (GFT+E)"), "GREEN")
    assert.strictEqual(bin("prezero", "Papier en karton (avond inzameling)"), "PAPER")
    assert.strictEqual(bin("alphenaandenrijn", "PMD (plastic, metalen verpakkingen, drinkpakken)"), "PACKAGES")
    assert.strictEqual(bin("defryskemarren", "  Rest "), "GREY")
    assert.strictEqual(bin("offalkalinder", "Kerstbomeninzameling"), "TREE")
  })

  it("never types a label with a word that makes it something else: on request, brought, none, ended, bulky, chemical", () => {
    for (
      const title of [
        "Plastic op afroep",
        "Plastic afval brengen",
        "Geen inzameling groente, fruit en tuinafval",
        "Inzameling restafval vervalt",
        "Grof restafval",
        "Klein chemisch afval",
        "Kerstbomen zelf wegbrengen",
        "Papier inleveren"
      ]
    ) {
      assert.strictEqual(readTitle(title), "notARound", title)
      // Nor from its icon instead: "check with your collector", allowing no bin.
      assert.strictEqual(bin("hvc", title, "plastic-blik-drinkpak"), "check:", title)
    }
    // A sign after the whole label says it is more than its words.
    assert.strictEqual(bin("hvc", "PMD+"), "-")
    assert.strictEqual(bin("hvc", "Rest en pmd"), "-")
  })

  it("decides the streams whose words do not say it per deployment, and only there", () => {
    assert.strictEqual(bin("zrd", "PMD+", "pet pak blik"), "GREY_PACKAGES")
    assert.strictEqual(bin("peelenmaas", "KCA", "gpem-kca"), "MOBILE_DROP_OFF")
    assert.strictEqual(bin("peelenmaas", "Kerstbomen zelf wegbrengen", "gpem-kerstboom"), "MOBILE_DROP_OFF")
    assert.strictEqual(bin("hvc", "KCA", "gpem-kca"), "check:")
    assert.strictEqual(bin("peelenmaas", "Oud ijzer"), "check:")
    assert.strictEqual(bin("alphenaandenrijn", "Restafval", "container-ondergronds-rest"), "check:")
    assert.strictEqual(bin("sliedrecht", "Restafval", "container-ondergronds-rest"), "GREY")
    assert.strictEqual(bin("cranendonck", "Papier door Testclub om 18.00 uur"), "PAPER")
    assert.strictEqual(bin("cranendonck", "Papier door Testclub (Container) van vr 08.00 uur tot zaterdag 13.30 uur"), "MOBILE_DROP_OFF")
    assert.strictEqual(bin("geertruidenberg", "Repair Café", "geertruidenberg-repairshop"), "skip")
  })

  it("reads no bin into a lone 'container', which may be a communal one; a wheeled bin is the home's own", () => {
    assert.strictEqual(bin("hvc", "Papier container"), "-")
    assert.strictEqual(bin("hvc", "Restafval container"), "-")
    assert.strictEqual(bin("hvc", "Rolcontainer restafval"), "GREY")
    assert.deepStrictEqual(notTyped("hvc", [{ date: "2027-01-05", stream: { id: 1, title: "Papier container", icon: "papier" } }]), ["hvc:Papier container"])
    // Cranendonck's recorded "Container restafval": Kliko may show it as residual waste, nothing else.
    assert.strictEqual(bin("cranendonck", "Container restafval"), "check:GREY")
  })

  it("agrees with the SDK on Cranendonck's paper container and its door rounds", () => {
    const cranendonck = deploymentOf("cranendonck")
    const sdk = (title: string, icon: string) =>
      Option.match(OpzetPickupType.fromStream({ id: 1, title, icon }, cranendonck.icons, cranendonck.titles), { onNone: () => "skip", onSome: PickupType.key })
    for (
      const [title, icon] of [
        ["Papier door Ouderraad O.B.S. 't Lange (Container) van vr 08.00 uur tot zaterdag 13.30 uur", "doos-karton-papier"],
        ["Papier door Ouderraad O.B.S. 't Lange (Container) van vr 09.00 uur tot zaterdag 12.00 uur", "doos-karton-papier-0900"],
        ["Papier door Remondis", "doos-karton-papier"],
        ["Papier door Stichting Willie Zurrik om 18.00 uur", "doos-karton-papier-1800"],
        ["Papier door Carnavalsvereniging De Toeters om 18.30 uur", "doos-karton-papier-1830"]
      ] as const
    ) {
      assert.strictEqual(bin("cranendonck", title, icon), sdk(title, icon), title)
    }
    assert.strictEqual(bin("cranendonck", "Papier door Remondis", "doos-karton-papier"), "PAPER")
  })

  it("lets the title decide, and says so, when the icon names another bin", () => {
    const voorschoten = verdictOf("voorschoten", { id: 1, title: "Restafval", icon: "blik-metaal-melkpak-drankpak-zak-oranje-plastic" })
    assert.deepStrictEqual(voorschoten, { verdict: { bin: "GREY" }, contradiction: true })
    assert.deepStrictEqual(verdictOf("hvc", { id: 1, title: "Kerstbomen", icon: "kerstboom" }), { verdict: { bin: "TREE" }, contradiction: false })
    // An unreadable title is read from its icon.
    assert.deepStrictEqual(verdictOf("hvc", { id: 1, title: "Daar kun je wat mee!", icon: "gft" }), { verdict: { bin: "GREEN" }, contradiction: false })
  })
})

describe("Opzet's live oracle: each fault turns red", () => {
  const d = (date: string, id: number, title: string, icon = "") => ({ date, stream: { id, title, icon } })
  const published: ReadonlyArray<Published> = [
    d("2027-01-05", 2, "Restafval"),
    d("2027-01-05", 5, "Groente, fruit en tuinafval"),
    d("2027-01-07", 3, "Papier en karton"),
    d("2027-01-12", 6, "Plastic, blik & drinkpakken"),
    d("2027-01-14", 8, "Glas"),
    d("2027-01-19", 2, "Restafval"),
    d("2027-01-26", 5, "Groente, fruit en tuinafval")
  ]
  const good = ["2027-01-05|GREY", "2027-01-05|GREEN", "2027-01-07|PAPER", "2027-01-12|PACKAGES", "2027-01-19|GREY", "2027-01-26|GREEN"]
  const swap = (t: string) => t.endsWith("|GREY") ? t.replace("|GREY", "|GREEN") : t.endsWith("|GREEN") ? t.replace("|GREEN", "|GREY") : t

  it("Kliko's answer, written out, is green", () => assert.strictEqual(typesVerdict("hvc", published, good), "same"))
  it("paper read as residual waste", () =>
    assert.strictEqual(typesVerdict("hvc", published, Arr.map(good, (t) => t.replace("|PAPER", "|GREY"))), "differs:1 missing, 1 extra"))
  it("garden waste read as residual waste", () =>
    assert.strictEqual(typesVerdict("hvc", published, Arr.map(good, (t) => t.replace("|GREEN", "|GREY"))), "differs:2 missing, 1 extra"))
  it("a regular bin left out as no collection", () =>
    assert.strictEqual(typesVerdict("hvc", published, Arr.filter(good, (t) => !t.endsWith("|PACKAGES"))), "differs:1 missing, 0 extra"))
  it("two bins swapped", () => assert.strictEqual(typesVerdict("hvc", published, Arr.map(good, swap)), "differs:2 missing, 2 extra"))
  it("a bin dropped on a day it shares with another", () =>
    assert.strictEqual(typesVerdict("hvc", published, Arr.filter(good, (t) => t !== "2027-01-05|GREEN")), "differs:1 missing, 0 extra"))

  it("an on-request stream shown as a regular bin", () => {
    const onRequest = [...published, d("2027-01-21", 9, "Plastic op afroep", "plastic")]
    assert.strictEqual(typesVerdict("hvc", onRequest, good), "same")
    assert.strictEqual(typesVerdict("hvc", onRequest, [...good, "2027-01-21|PACKAGES"]), "differs:0 missing, 1 extra")
    assert.strictEqual(typesVerdict("hvc", [...published, d("2027-01-21", 9, "Grof restafval")], [...good, "2027-01-21|GREY"]), "differs:0 missing, 1 extra")
  })

  it("a 'check' stream allows only the bin Kliko may rightly show there; a stream it cannot read, any one", () => {
    const iron = [...published, d("2027-01-21", 9, "Oud ijzer")]
    assert.strictEqual(typesVerdict("peelenmaas", iron, good), "same")
    assert.strictEqual(typesVerdict("peelenmaas", iron, [...good, "2027-01-21|GREY"]), "differs:0 missing, 1 extra")
    assert.strictEqual(typesVerdict("hvc", published, [...good, "2027-01-14|GREY"]), "same")
    assert.strictEqual(typesVerdict("hvc", published, [...good, "2027-01-14|GREY", "2027-01-14|PAPER"]), "differs:0 missing, 1 extra")
  })
})
