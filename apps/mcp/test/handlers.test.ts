/** What the model reads when something goes wrong: one message per core error, no provider payloads. */
import { assert, describe, it } from "@effect/vitest"
import { AddressNotFound, AmbiguousAddress, Calendar, CollectorUnavailable, InvalidParameters, LocatorUnavailable, Municipality, NotCovered, PlainDate, Testing } from "@kliko/core"
import * as Effect from "effect/Effect"
import { gapFields, toToolFailure } from "../src/Handlers.ts"

const coverage = { served: [Testing.testMunicipality], excluded: [] }
const TODAY = PlainDate.PlainDate.make("2026-12-14")
const explainOn = toToolFailure([
  { id: "twentemilieu", name: "Twente Milieu", coverage },
  { id: "elsewhere", name: "Elsewhere Afval", coverage }
])
const explain = (error: Parameters<typeof explainOn>[0]) => explainOn(error, TODAY)

describe("toToolFailure", () => {
  it.effect("names the collector that is down, and says to try again", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: true, detail: "fetchAddress: HTTP 503 for 0000ZZ" }))
      assert.deepStrictEqual(failure, {
        error: "Elsewhere Afval's calendar service is not answering right now.",
        hint: "Try again in a few minutes."
      })
    }))

  it.effect("does not promise a retry helps when the failure is lasting", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: false, detail: "schedules: unreadable response" }))
      assert.deepStrictEqual(failure, {
        error: "Elsewhere Afval's calendar could not be read: its service answered in a way Kliko does not understand.",
        hint: "Point the user to the collector's own calendar; trying again will not help until Kliko is updated."
      })
      const register = explain(new LocatorUnavailable({ locator: "PDOK", transient: false, detail: "unreadable" }))
      assert.notInclude(register.hint ?? "", "few minutes")
    }))

  it.effect("counts a municipality two collectors serve on a dated switch once", () =>
    Effect.sync(() => {
      // Both fakes serve Testgemeente, as the old and new collector do around a switch.
      const failure = explain(new NotCovered({ postCode: "0003ZZ", municipality: "Nergenshuizen" }))
      assert.include(failure.hint ?? "", "Kliko covers 1 municipalities")
    }))

  it.effect("does not count a municipality before its first day, and counts it from then", () =>
    Effect.sync(() => {
      const later = Municipality.make("9997", "Later")
      const starting = toToolFailure([{
        id: "new",
        name: "New",
        coverage: { served: [later], excluded: [], starts: [{ municipality: later, firstDay: PlainDate.PlainDate.make("2027-01-01") }] }
      }])
      const unknown = new NotCovered({ postCode: "0003ZZ", municipality: "Nergenshuizen" })
      assert.include(starting(unknown, TODAY).hint ?? "", "Kliko covers 0 municipalities")
      assert.include(starting(unknown, PlainDate.PlainDate.make("2027-01-01")).hint ?? "", "Kliko covers 1 municipalities")
    }))

  it.effect("never says a switched-off collector collects somewhere before its first day", () =>
    Effect.sync(() => {
      const failure = explain(new NotCovered({
        postCode: "0015ZZ",
        municipality: "Gennep",
        collector: "Dar",
        reason: "paused",
        starts: { firstDay: PlainDate.PlainDate.make("2027-01-01") }
      }))
      assert.strictEqual(failure.error, "Kliko does not answer for Gennep: paused. Dar starts collecting there on 2027-01-01.")
      // Once the first day has passed, it collects there: the plain switched-off wording.
      const after = explainOn(new NotCovered({
        postCode: "0015ZZ",
        municipality: "Gennep",
        collector: "Dar",
        reason: "paused",
        starts: { firstDay: PlainDate.PlainDate.make("2027-01-01") }
      }), PlainDate.PlainDate.make("2027-02-01"))
      assert.strictEqual(after.error, "Dar collects in Gennep, but Kliko does not answer for it: paused")
      const pointed = explain(new NotCovered({
        postCode: "0015ZZ",
        municipality: "Gennep",
        collector: "Dar",
        reason: "paused",
        starts: { firstDay: PlainDate.PlainDate.make("2027-01-01"), previous: { collector: "Remondis", website: "https://gennep.afvalinfolijn.nl" } }
      }))
      assert.strictEqual(pointed.hint, "Until then Remondis collects: point the user to its calendar at https://gennep.afvalinfolijn.nl.")
    }))

  it.effect("says which address was not found", () =>
    Effect.sync(() => {
      const failure = explain(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "9", houseLetter: "C" }))
      assert.strictEqual(failure.error, "No address found for 0000ZZ 9C.")
    }))

  it.effect("lists the candidates of an ambiguous address", () =>
    Effect.sync(() => {
      const failure = explain(new AmbiguousAddress({ postCode: "0000ZZ", houseNumber: "2", candidates: ["2A-1", "2A-2"] }))
      assert.strictEqual(failure.error, "Several addresses match: 2A-1, 2A-2.")
    }))

  it.effect("passes input problems through with a hint", () =>
    Effect.sync(() => {
      const failure = explain(new InvalidParameters({ message: "postCode must look like 1234AB" }))
      assert.strictEqual(failure.error, "postCode must look like 1234AB")
      assert.isDefined(failure.hint)
    }))

  it.effect("never repeats the collector's detail, which may hold an address", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Twente Milieu", transient: false, detail: "rejected 0000ZZ 1" }))
      assert.notInclude(JSON.stringify(failure), "0000ZZ")
    }))
})

describe("gapFields", () => {
  const day = PlainDate.PlainDate.make("2027-01-04")
  const days = { from: day, to: day }
  it.effect("tells ask-elsewhere from ask-again, and says when the next collector did not find the address", () =>
    Effect.sync(() => {
      const fields = gapFields([
        Calendar.Gap.NotFoundAtNext({ days, lastDay: PlainDate.PlainDate.make("2027-01-03"), next: "Nieuw" }),
        Calendar.Gap.Unavailable({ days, collector: "Nieuw", error: new CollectorUnavailable({ collector: "Nieuw", transient: true, detail: "HTTP 503" }) })
      ])
      assert.deepStrictEqual([fields.not_covered?.length, fields.unavailable?.length], [1, 1])
      assert.include(fields.not_covered?.[0]?.message ?? "", "Kliko has no data for these days: Nieuw collects here after 2027-01-03, but Nieuw did not find this address.")
      assert.include(fields.unavailable?.[0]?.message ?? "", "Nieuw's calendar could not be reached")
      assert.notInclude(JSON.stringify(fields), "HTTP 503")
      assert.deepStrictEqual(gapFields([]), {})
    }))
})
