/** What the model reads when something goes wrong: one message per core error, no provider payloads. */
import { assert, describe, it } from "@effect/vitest"
import { AddressNotFound, AmbiguousAddress, Calendar, CollectorUnavailable, FailureReason, HouseNumber, InvalidParameters, LocatorUnavailable, Municipality, NotCovered, NotListed, PickupType, PlainDate, PostCode, Testing } from "@kliko/core"
import { Pdok } from "@kliko/pdok"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { Caller } from "../src/Caller.ts"
import { chooseAddress, collectorChange, gapFields, ISSUES_URL, nothingToSay, partialOf, toToolFailure, toToolUnresolved } from "../src/Handlers.ts"

const coverage = { served: [Testing.testMunicipality], excluded: [] }
const TODAY = PlainDate.PlainDate.make("2026-12-14")
const explainOn = toToolFailure([
  { id: "twentemilieu", name: "Twente Milieu", coverage },
  { id: "elsewhere", name: "Elsewhere Afval", coverage }
])
const explain = (error: Parameters<typeof explainOn>[0]) => explainOn(error, TODAY)
const askFor = (municipality: string) =>
  ` To ask Kliko to answer for ${municipality}, the user can open an issue at ${ISSUES_URL} (issues are public: name ` +
  "the municipality, never the postcode or house number)."

describe("toToolFailure", () => {
  it.effect("a unit whose calendar differs from its house number's: neither set, never not found or no pickups, ask the collector itself", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Gemeente Testdorp", transient: false, reason: "unitUnclear", detail: "address: reworded" }))
      assert.strictEqual(failure.reason, "unitUnclear")
      assert.strictEqual(
        failure.error,
        "Gemeente Testdorp's calendar gives this home (a house number with a letter or addition) other days than the same " +
          "house number without them, and Kliko cannot tell which days are right."
      )
      assert.include(failure.hint ?? "", "Tell the user to ask Gemeente Testdorp itself which days apply to their home.")
      assert.include(failure.hint ?? "", "never say nothing is collected there or that the address is unknown")
      for (const wrong of ["cannot read", "own calendar", "few minutes", "No address found"]) assert.notInclude(JSON.stringify(failure), wrong)
    }))

  it.effect("names the collector that is down, and says to try again", () =>
    Effect.sync(() => {
      const failure = explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: true, reason: "upstreamError", detail: "fetchAddress: HTTP 503 for 0000ZZ" }))
      assert.deepStrictEqual(failure, {
        error: "Elsewhere Afval's calendar service is not answering right now.",
        hint: "Try again in a few minutes.",
        reason: "upstreamError"
      })
    }))

  it.effect("a short outage says to try again, and sends no one to the issues page", () =>
    Effect.sync(() => {
      const failures = [
        explain(new CollectorUnavailable({ collector: "Elsewhere Afval", transient: true, reason: "upstreamError", detail: "HTTP 503" })),
        explain(new LocatorUnavailable({ locator: "PDOK", transient: true, reason: "upstreamError", detail: "HTTP 503" }))
      ]
      for (const failure of failures) {
        assert.include(failure.hint ?? "", "Try again in a few minutes.")
        assert.notInclude(JSON.stringify(failure), ISSUES_URL)
      }
    }))

  it.effect("a lasting failure says Kliko cannot read the calendar, points to the collector and the issues page, never to retry", () =>
    Effect.sync(() => {
      // As BurgerPortaal answers a home with no listed day (shared containers or not published yet: Kliko can't tell).
      const failure = explain(
        new CollectorUnavailable({ collector: "Elsewhere Afval", transient: false, reason: "noDays", detail: "calendar: no days are listed for this address" })
      )
      assert.deepStrictEqual(failure, {
        error: "Kliko cannot read Elsewhere Afval's calendar for this address.",
        hint: "Trying again will not help; point the user to Elsewhere Afval's own calendar. Never say nothing is collected " +
          `there. The user can report it at ${ISSUES_URL} (issues are public: name the municipality, never the postcode or house number).`,
        reason: "noDays"
      })
      const register = explain(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "unreadable", detail: "unreadable" }))
      assert.notInclude(register.hint ?? "", "few minutes")
      assert.include(register.hint ?? "", ISSUES_URL)
    }))

  it.effect("a refusal by the address register says it refused, never that Kliko misread it", () =>
    Effect.sync(() => {
      const refused = explain(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "refused", detail: "HTTP 403" }))
      assert.deepStrictEqual(refused, {
        error: "The Dutch address register (PDOK) refused Kliko's request.",
        hint: "Trying again will not help; point the user to the collector's own calendar. The user can report it at " +
          `${ISSUES_URL} (issues are public: name the municipality, never the postcode or house number).`,
        reason: "refused"
      })
      const unreadable = explain(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "unreadable", detail: "unreadable" }))
      assert.include(unreadable.error, "does not understand")
    }))

  it.effect("a partial calendar's register check over Kliko's limit is said as that limit", () =>
    Effect.sync(() => {
      // As Collector.confirmUnlisted passes PDOK's refusal on (Rotterdam on MijnAfvalwijzer).
      const failure = explain(
        new CollectorUnavailable({ collector: "Gemeente Rotterdam", transient: false, reason: "tooManyAddresses", detail: `address register: ${Pdok.TOO_MANY}` })
      )
      assert.include(failure.error, "lists more addresses under this postcode than Kliko reads")
      assert.include(failure.hint ?? "", "Trying again will not help")
      assert.include(failure.hint ?? "", ISSUES_URL)
      assert.notInclude(failure.error, "does not understand")
    }))

  it.effect("Kliko's limit is told by the failure's reason, never by its wording", () =>
    Effect.sync(() => {
      const limit = "lists more addresses under this postcode than Kliko reads"
      // The reason says it, whatever the detail says.
      assert.include(explain(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "tooManyAddresses", detail: "reworded" })).error, limit)
      assert.include(
        explain(new CollectorUnavailable({ collector: "Gemeente Rotterdam", transient: false, reason: "tooManyAddresses", detail: "reworded" })).error,
        limit
      )
      // Another lasting failure is not the limit, even with the limit's words in its detail.
      assert.notInclude(explain(new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "unreadable", detail: Pdok.TOO_MANY })).error, limit)
      assert.notInclude(
        explain(new CollectorUnavailable({ collector: "Gemeente Rotterdam", transient: false, reason: "unreadable", detail: Pdok.TOO_MANY })).error,
        limit
      )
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
      assert.strictEqual(pointed.hint, "Until then Remondis collects: point the user to its calendar at https://gennep.afvalinfolijn.nl." + askFor("Gennep"))
    }))

  it.effect("says only the calendar moves, never that the collector starts, when the previous names a calendar", () =>
    Effect.sync(() => {
      const starts = {
        firstDay: PlainDate.PlainDate.make("2027-01-01"),
        previous: { collector: "Gemeente Test", website: "https://example.nl", calendar: "Testdorp's 2026 calendar on Elders" }
      }
      const paused = explain(new NotCovered({ postCode: "0017ZZ", municipality: "Testdorp", collector: "Gemeente Test", reason: "paused", starts }))
      assert.strictEqual(paused.error, "Kliko does not answer for Testdorp: paused. Gemeente Test moves its calendar there on 2027-01-01.")
      assert.strictEqual(paused.hint, "Until then the days are in Testdorp's 2026 calendar on Elders: point the user to https://example.nl." + askFor("Testdorp"))
      const down = explain(new NotCovered({ postCode: "0017ZZ", municipality: "Testdorp", collector: "Gemeente Test", reason: "down", starts, transient: true }))
      assert.strictEqual(down.error, "Kliko cannot reach Gemeente Test's calendar right now. Gemeente Test moves its calendar in Testdorp on 2027-01-01.")
      assert.notInclude(JSON.stringify([paused, down]), "starts collecting")
      // A collector that starts later and is down for now: ask again, no issue to open.
      assert.notInclude(JSON.stringify(down), ISSUES_URL)
    }))

  it.effect("says which address was not found", () =>
    Effect.sync(() => {
      const failure = explain(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "9", houseLetter: "C" }))
      assert.strictEqual(failure.error, "No address found for 0000ZZ 9C.")
    }))

  it.effect("a home Kliko cannot answer for points to the issues page: not found, not listed, not covered", () =>
    Effect.sync(() => {
      const answers = {
        notFound: explain(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "9" })),
        notListed: explain(new NotListed({
          postCode: "0000ZZ",
          houseNumber: "3",
          municipality: "Testgemeente",
          collector: "Fake Collector",
          reason: "Testgemeente lists only homes with their own bins."
        })),
        nobody: explain(new NotCovered({ postCode: "0003ZZ", municipality: "Nergenshuizen" })),
        excluded: explain(new NotCovered({ postCode: "0002ZZ", municipality: "Haaksbergen", collector: "Twente Milieu", reason: "PDF only" }))
      }
      for (const [name, answer] of Object.entries(answers)) {
        assert.include(answer.hint ?? "", ISSUES_URL, name)
        assert.include(answer.hint ?? "", "never the postcode or house number", name)
        assert.notInclude(JSON.stringify(answer), "few minutes", name)
      }
      assert.include(answers.notFound.hint ?? "", "Check the postcode and house number.")
      assert.include(answers.nobody.hint ?? "", "https://github.com/nkootstra/kliko#coverage")
    }))

  it.effect("a real address the calendar does not list is neither not found nor without pickups", () =>
    Effect.sync(() => {
      const failure = explain(new NotListed({
        postCode: "0000ZZ",
        houseNumber: "3",
        municipality: "Testgemeente",
        collector: "Fake Collector",
        reason: "Testgemeente lists only homes with their own bins."
      }))
      assert.strictEqual(
        failure.error,
        "0000ZZ 3 is an address in Testgemeente, but Fake Collector's calendar does not list it. " +
          "Testgemeente lists only homes with their own bins."
      )
      assert.notInclude(failure.error, "No address found")
      assert.notInclude(failure.hint ?? "", "Check the postcode")
      assert.include(failure.hint ?? "", "never say nothing is collected")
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
      const failure = explain(new CollectorUnavailable({ collector: "Twente Milieu", transient: false, reason: "refused", detail: "rejected 0000ZZ 1" }))
      assert.notInclude(JSON.stringify(failure), "0000ZZ")
    }))
})

describe("transient or lasting, for any reason and detail", () => {
  it.effect.prop(
    "says to try again in a few minutes exactly when the failure is transient",
    { kind: Schema.Literals(["collector", "locator"]), transient: Schema.Boolean, reason: FailureReason, detail: Schema.String },
    ({ detail, kind, reason, transient }) =>
      Effect.sync(() => {
        const failure = explain(
          kind === "collector"
            ? new CollectorUnavailable({ collector: "Elsewhere Afval", transient, reason, detail })
            : new LocatorUnavailable({ locator: "PDOK", transient, reason, detail })
        )
        assert.strictEqual(JSON.stringify(failure).includes("few minutes"), transient, JSON.stringify(failure))
      })
  )
})

describe("chooseAddress", () => {
  const DEFAULT = { postCode: "0000ZZ", houseNumber: 2 }
  const either = <A>(value: A): ReadonlyArray<A | undefined> => [undefined, value]
  // Every combination (2^4 address parts x owner or guest x default or none): few enough to try them all.
  const cases = Arr.flatMap(either("0000ZZ"), (postcode) =>
    Arr.flatMap(either(1), (house_number) =>
      Arr.flatMap(either("A"), (house_letter) =>
        Arr.flatMap(either("1"), (addition) =>
          Arr.flatMap([true, false], (owner) =>
            Arr.map([true, false], (hasDefault) => ({ args: { postcode, house_number, house_letter, addition }, owner, hasDefault })))))))

  it.effect("answers for the default address only for the owner, with one set, when no address part was given", () =>
    Effect.gen(function*() {
      assert.strictEqual(cases.length, 64)
      for (const { args, hasDefault, owner } of cases) {
        const caller = owner ? Caller.Owner() : Caller.Guest({ clientKey: "guest" })
        const chosen = yield* Effect.result(chooseAddress(args, caller, hasDefault ? Option.some(DEFAULT) : Option.none()))
        const nothingGiven = Object.values(args).every((part) => part === undefined)
        const isDefault = Result.isSuccess(chosen) && chosen.success.isDefault
        assert.strictEqual(isDefault, owner && hasDefault && nothingGiven, JSON.stringify({ args, owner, hasDefault }))
        // Whatever it answers for that is not the default is exactly the address given.
        if (Result.isSuccess(chosen) && !isDefault) assert.strictEqual(chosen.success.input.houseNumber, 1)
      }
    }))
})

describe("gapFields", () => {
  const day = PlainDate.PlainDate.make("2027-01-04")
  const days = { from: day, to: day }
  it.effect("tells ask-elsewhere from ask-again, and says when the next collector did not find the address", () =>
    Effect.sync(() => {
      const fields = gapFields([
        Calendar.Gap.NotFoundAtNext({ days, lastDay: PlainDate.PlainDate.make("2027-01-03"), next: "Nieuw" }),
        Calendar.Gap.Unavailable({ days, collector: "Nieuw", error: new CollectorUnavailable({ collector: "Nieuw", transient: true, reason: "upstreamError", detail: "HTTP 503" }) })
      ])
      assert.deepStrictEqual([fields.not_covered?.length, fields.unavailable?.length], [1, 1])
      assert.include(fields.not_covered?.[0]?.message ?? "", "Kliko has no data for these days: Nieuw collects here after 2027-01-03, but Nieuw did not find this address.")
      assert.include(fields.unavailable?.[0]?.message ?? "", "Nieuw's calendar could not be reached")
      assert.include(fields.unavailable?.[0]?.message ?? "", "ask again in a few minutes")
      assert.notInclude(fields.unavailable?.[0]?.message ?? "", ISSUES_URL)
      assert.include(fields.not_covered?.[0]?.message ?? "", ISSUES_URL)
      assert.notInclude(JSON.stringify(fields), "HTTP 503")
      assert.deepStrictEqual(gapFields([]), {})
    }))

  it.effect("an address the next collector's partial calendar does not list: its reason and note, never \"did not find\"", () =>
    Effect.sync(() => {
      const fields = gapFields([
        Calendar.Gap.NotListedAtNext({
          days,
          lastDay: PlainDate.PlainDate.make("2027-01-03"),
          next: "Nieuw",
          reason: "Nieuw lists only homes with their own bins.",
          note: "Glass goes to neighbourhood containers."
        })
      ])
      const message = fields.not_covered?.[0]?.message ?? ""
      assert.include(message, "Nieuw collects here after 2027-01-03, and Nieuw's calendar does not list this address.")
      assert.include(message, "Nieuw lists only homes with their own bins. Glass goes to neighbourhood containers.")
      assert.notInclude(message, "did not find")
      assert.notInclude(message, "check the address")
      assert.include(message, ISSUES_URL)
      assert.isUndefined(fields.unavailable)
    }))

  it.effect("days of a unit whose calendar differs from its house number's: neither set, ask the collector itself", () =>
    Effect.sync(() => {
      const unclear = new CollectorUnavailable({ collector: "Gemeente Testdorp", transient: false, reason: "unitUnclear", detail: "calendar: reworded" })
      const fields = gapFields([Calendar.Gap.Unavailable({ days, collector: "Gemeente Testdorp", error: unclear })])
      const gap = fields.unavailable?.[0]
      assert.strictEqual(gap?.reason, "unitUnclear")
      const message = gap?.message ?? ""
      assert.include(message, "Kliko has no data for these days: Gemeente Testdorp's calendar gives this home")
      assert.include(message, "Kliko cannot tell which days are right")
      assert.include(message, "Tell the user to ask Gemeente Testdorp itself which days apply")
      assert.include(message, "Don't give the user either set of days")
      for (const wrong of ["cannot read", "own calendar", "few minutes", "reworded"]) assert.notInclude(message, wrong)
    }))

  it.effect("days a collector cannot answer for, for longer than an outage: cannot be read, the issues page, never ask again", () =>
    Effect.sync(() => {
      const lasting = new CollectorUnavailable({ collector: "Nieuw", transient: false, reason: "noDays", detail: "calendar: no days are listed for this address" })
      const fields = gapFields([Calendar.Gap.Unavailable({ days, collector: "Nieuw", error: lasting })])
      const message = fields.unavailable?.[0]?.message ?? ""
      assert.strictEqual(
        message,
        "Kliko has no data for these days: Kliko cannot read Nieuw's calendar for this address. Never say nothing is " +
          "collected. Trying again will not help; point the user to Nieuw's own calendar. The user can report it at " +
          `${ISSUES_URL} (issues are public: name the municipality, never the postcode or house number).`
      )
      assert.notInclude(message, "few minutes")
      assert.notInclude(message, "no days are listed", "the detail is for logs")
    }))
})

describe("partialOf", () => {
  const located = (partial?: { readonly listed: string; readonly note: string }): Calendar.Located => ({
    collector: { id: "old", name: "Oude Kalender" },
    address: Testing.testAddress("1", "1", null, null),
    municipality: Testing.testMunicipality,
    query: { postCode: PostCode.make("0000ZZ"), houseNumber: HouseNumber.make("1") },
    ...(partial === undefined ? {} : { partial })
  })
  const answer = (nextPartial: Option.Option<Calendar.NextPartial>): Calendar.Answer => ({
    range: { from: PlainDate.PlainDate.make("2027-01-01"), to: PlainDate.PlainDate.make("2027-01-10") },
    pickups: [],
    gaps: [],
    knownUntil: Option.none(),
    unresolved: [],
    nextPartial,
    uncarried: []
  })
  const after: Calendar.NextPartial = { collector: "Nieuw", from: PlainDate.PlainDate.make("2027-01-04"), note: "Glass goes to containers." }
  it("carries the next collector's note for the days after a switch, and each note once", () => {
    assert.deepStrictEqual(partialOf(located()), {})
    assert.deepStrictEqual(partialOf(located(), answer(Option.none())), {})
    assert.deepStrictEqual(partialOf(located(), answer(Option.some(after))), {
      partial_calendar: "From 2027-01-04 (Nieuw): Glass goes to containers."
    })
    assert.deepStrictEqual(partialOf(located({ listed: "own bins", note: "Glass goes to containers." }), answer(Option.some(after))), {
      partial_calendar: "Glass goes to containers."
    })
    assert.deepStrictEqual(partialOf(located({ listed: "own bins", note: "Paper too." }), answer(Option.some(after))), {
      partial_calendar: "Paper too. From 2027-01-04 (Nieuw): Glass goes to containers."
    })
  })
})

describe("collectorChange", () => {
  const at = (handover: Calendar.UpcomingHandover): Calendar.Located => ({
    collector: { id: "old", name: "Oude Kalender" },
    address: Testing.testAddress("1", "1", null, null),
    municipality: Testing.testMunicipality,
    query: { postCode: PostCode.make("0000ZZ"), houseNumber: HouseNumber.make("1") },
    handover
  })
  const lastDay = PlainDate.PlainDate.make("2026-12-31")

  it.effect("a handover where only the calendar moves never announces a new collector, in Kliko or not", () =>
    Effect.sync(() => {
      const ends = collectorChange(at(Calendar.UpcomingHandover.Ends({ lastDay, to: "Nieuwe Kalender", sameCollector: true })))
      assert.strictEqual(
        ends.collector_change,
        "The collector does not change on 2027-01-01, only its calendar: from then this address's days are in Nieuwe " +
          "Kalender's own calendar, which Kliko does not answer for yet, so no pickups after 2026-12-31 are shown: point " +
          "the user to Nieuwe Kalender for those."
      )
      const plain = collectorChange(at(Calendar.UpcomingHandover.Ends({ lastDay, to: "Nieuwe Kalender" })))
      assert.include(plain.collector_change ?? "", "From 2027-01-01 Nieuwe Kalender collects at this address.")
    }))
})

/**
 * `reason` is added to what the model reads, nothing else: every key before it, and their text, stay byte for byte
 * what they were (pinned from the output before `reason` existed), and `reason` comes last.
 */
describe("reason, added to tool errors and unavailable gaps", () => {
  const day = PlainDate.PlainDate.make("2027-01-04")
  const days = { from: day, to: day }
  const issues = `${ISSUES_URL} (issues are public: name the municipality, never the postcode or house number)`
  const withoutReason = (json: string, reason: string): string => {
    const tail = `,"reason":"${reason}"}`
    assert.isTrue(json.endsWith(tail), json)
    return `${json.slice(0, -tail.length)}}`
  }

  it.effect("a tool error keeps its error and hint byte for byte, with reason last", () =>
    Effect.sync(() => {
      const cases = [
        [
          new CollectorUnavailable({ collector: "Elsewhere Afval", transient: true, reason: "rateLimited", detail: "HTTP 429" }),
          "rateLimited",
          `{"error":"Elsewhere Afval's calendar service is not answering right now.","hint":"Try again in a few minutes."}`
        ],
        [
          new CollectorUnavailable({ collector: "Elsewhere Afval", transient: false, reason: "unreadable", detail: "x" }),
          "unreadable",
          `{"error":"Kliko cannot read Elsewhere Afval's calendar for this address.","hint":"Trying again will not help; point the user to Elsewhere Afval's own calendar. Never say nothing is collected there. The user can report it at ${issues}."}`
        ],
        [
          new LocatorUnavailable({ locator: "PDOK", transient: true, reason: "timeout", detail: "timeout" }),
          "timeout",
          `{"error":"The Dutch address register (PDOK) is not answering right now.","hint":"Try again in a few minutes."}`
        ],
        [
          new LocatorUnavailable({ locator: "PDOK", transient: false, reason: "tooManyAddresses", detail: Pdok.TOO_MANY }),
          "tooManyAddresses",
          `{"error":"Kliko cannot check this address: the Dutch address register (PDOK) lists more addresses under this postcode than Kliko reads.","hint":"Trying again will not help; point the user to the collector's own calendar. The user can report it at ${issues}."}`
        ]
      ] as const
      for (const [error, reason, before] of cases) {
        assert.strictEqual(withoutReason(JSON.stringify(explain(error)), reason), before)
      }
    }))

  it.effect("an answer, not a failure, has no reason", () =>
    Effect.sync(() => {
      assert.notProperty(explain(new InvalidParameters({ message: "bad" })), "reason")
      assert.notProperty(explain(new AddressNotFound({ postCode: "0000ZZ", houseNumber: "1" })), "reason")
    }))

  it.effect("an unavailable gap keeps from, to and message byte for byte, with reason last; other gaps have none", () =>
    Effect.sync(() => {
      const fields = gapFields([
        Calendar.Gap.NotFoundAtNext({ days, lastDay: PlainDate.PlainDate.make("2027-01-03"), next: "Nieuw" }),
        Calendar.Gap.Unavailable({ days, collector: "Nieuw", error: new CollectorUnavailable({ collector: "Nieuw", transient: true, reason: "network", detail: "network" }) })
      ])
      assert.strictEqual(
        withoutReason(JSON.stringify(fields.unavailable?.[0]), "network"),
        `{"from":"2027-01-04","to":"2027-01-04","message":"Kliko has no data for these days right now: Nieuw's calendar could not be reached. Never say nothing is collected; ask again in a few minutes."}`
      )
      assert.notProperty(fields.not_covered?.[0], "reason")
    }))

  it.effect("a question with no answered day carries the reason its collectors share, and none when they differ", () =>
    Effect.sync(() => {
      const second = PlainDate.PlainDate.make("2027-01-05")
      const down = (reason: "noDays" | "network", on: PlainDate.PlainDate) =>
        Calendar.Gap.Unavailable({
          days: { from: on, to: on },
          collector: "Nieuw",
          error: new CollectorUnavailable({ collector: "Nieuw", transient: reason === "network", reason, detail: reason })
        })
      const answer = (gaps: ReadonlyArray<Calendar.Gap>): Calendar.Answer => ({
        range: { from: day, to: second },
        pickups: [],
        gaps,
        knownUntil: Option.none(),
        unresolved: [],
        nextPartial: Option.none(),
        uncarried: []
      })
      const same = Option.getOrThrow(nothingToSay(answer([down("noDays", day), down("noDays", second)])))
      assert.strictEqual(same.reason, "noDays")
      const mixed = Option.getOrThrow(nothingToSay(answer([down("noDays", day), down("network", second)])))
      assert.notProperty(mixed, "reason")
      assert.deepStrictEqual(Object.keys(same), ["error", "hint", "reason"])
    }))
})

describe("a collection the calendar leaves out from some day on", () => {
  it("is named as itself, and said neither to go on nor to stop", () => {
    const paper = toToolUnresolved({ type: PickupType.Paper, reason: "no_further_days" })
    assert.strictEqual(paper.dutch_name, "papier")
    assert.include(paper.message, "never say it is no longer collected")
    assert.notInclude(paper.message, "It is collected")
    // The note comes with every answer, also one that ends before a paper day the calendar still lists.
    assert.include(paper.message, "also any outside this answer")
  })
})
