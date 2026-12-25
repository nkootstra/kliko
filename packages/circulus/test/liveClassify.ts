/**
 * The Circulus live test's sampling, apart from `live.test.ts` so its stop is tested offline (`hostLatch.test.ts`):
 * the oracle (Circulus's calendar export), each home's outcome, and `sample`, which asks every home through the
 * host's latch (`hostLatch`). Fixed words and counts only.
 */
import { assert } from "@effect/vitest"
import { Address, Calendar, CollectorUnavailable, PickupType, PlainDate, Testing as CoreTesting } from "@kliko/core"
import { LiveOutcome, LiveRefusal, LiveSample } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import type * as Cookies from "effect/http/Cookies"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { Circulus } from "../src/index.ts"

type Outcome =
  | "nextYear" // resolved at Circulus; container pickups after January next year
  | "thisYearOnly" // resolved at Circulus; pickups, but none next calendar year
  | "noSchedule" // resolved at Circulus; no container pickups (shared containers)
  | "elsewhere" // resolved at another collector
  | "missedPlain" // not found, no letter or addition
  | "missedSuffix" // not found, with a letter or addition (Circulus often holds the bare number)
  | `failed:${string}`

/** The containers: only these prove a household calendar. */
const CONTAINERS: ReadonlyArray<string> = ["GREY", "GREEN", "PAPER", "PACKAGES"]

/** Streams no rule maps, seen and accepted as "check with Circulus" (see VERIFICATION.md). */
export const KNOWN_UNMAPPED: ReadonlyArray<string> = ["BEST-tas op afroep", "GFT op maat", "Restafval op maat"]

/** Circulus's name in the export for each type Kliko shows; an unmapped type is shown under that name already. */
const EXPORT_NAME: Readonly<Record<string, string>> = {
  GREY: "Restafval",
  GREEN: "GFT",
  PAPER: "Papier & karton",
  PACKAGES: "PMD",
  TREE: "Kerstboom"
}

const HOST = "https://mijn.circulus.nl"

/**
 * The oracle: `name|day` for every event in Circulus's calendar export for the
 * address, between two dates. Its own session, its own reading of the unit list,
 * nothing of the SDK's. Fails on anything it does not understand.
 */
const exportedDays = (id: string, from: string, to: string) =>
  Effect.gen(function*() {
    const [postCode = "", houseNumber = "", suffix = ""] = id.split(":")
    const jar = yield* Ref.make<ReadonlyArray<Cookies.Cookie>>([])
    // A 403 or 429 fails the request, so each request's failure is in the words the host's latch and the nightly
    // summary read (`LiveOutcome.oracle`: `refused: oracle: HTTP 403`, `timeout`, `network`), each within 30 s.
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.withCookiesRef(jar),
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })),
      HttpClient.filterStatus((status) => status !== 403 && status !== 429)
    )
    const registered = yield* LiveOutcome.oracle(HttpClientRequest.post(`${HOST}/register/zipcode.json`).pipe(
      HttpClientRequest.bodyJson({ zipCode: postCode, number: houseNumber }),
      Effect.flatMap(client.execute),
      Effect.flatMap((r) => r.json)
    ))
    const units = Schema.decodeUnknownOption(
      Schema.Struct({ customData: Schema.Struct({ addresses: Schema.Array(Schema.Struct({ address: Schema.String, authenticationUrl: Schema.String })) }) })
    )(registered)
    if (Option.isSome(units)) {
      const mine = Arr.filter(units.value.customData.addresses, (u) => {
        const [before = "", after = ""] = u.address.split(",")
        const tokens = before.trim().split(/\s+/)
        // The first such token after the street: an addition can repeat the number ("Teststraat 12 A 12").
        const at = tokens.indexOf(houseNumber, 1)
        return after.replace(/\s/g, "").toUpperCase().startsWith(postCode) && at > 0 &&
          tokens.slice(at + 1).join("").toUpperCase() === suffix
      })
      // On failure, how many matched and the labels' shapes (letters a, digits 9): never a label.
      const shape = (label: string) => label.replace(/[A-Za-z\u00C0-\u00FF]+/g, "a").replace(/[0-9]+/g, "9")
      assert.strictEqual(
        mine.length,
        1,
        `the oracle finds the unit once (${mine.length} of ${units.value.customData.addresses.length}: ${
          Arr.dedupe(Arr.map(units.value.customData.addresses, (u) => shape(u.address))).slice(0, 4).join(" / ")
        })`
      )
      yield* LiveOutcome.oracle(client.get(`${HOST}${mine[0]?.authenticationUrl ?? ""}`))
    }
    const years = Arr.range(Number(from.slice(0, 4)), Number(to.slice(0, 4)))
    const files = yield* Effect.forEach(years, (year) =>
      LiveOutcome.oracle(client.get(`${HOST}/afvalkalender.ics`, { urlParams: { year: String(year) } }).pipe(
        Effect.flatMap((r) => {
          assert.strictEqual(r.status, 200, "the export answers")
          assert.match(r.headers["content-type"] ?? "", /^text\/calendar/, "the export is a calendar")
          return r.text
        })
      )))
    const events = Arr.flatMap(files, (file) => {
      const lines = file.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)
      assert.isFalse(Arr.some(lines, (l) => /^(RRULE|EXDATE|RDATE)[:;]/.test(l)), "the export lists every day")
      return Arr.map(file.replace(/\r?\n[ \t]/g, "").split("BEGIN:VEVENT").slice(1), (event) => {
        const day = /\nDTSTART;VALUE=DATE:(\d{4})(\d{2})(\d{2})\r?\n/.exec(event)
        const summary = /\nSUMMARY:(.*) wordt opgehaald\r?\n/.exec(event)
        assert.isNotNull(day, "every event is a whole day")
        assert.isNotNull(summary, "every event says what is collected")
        return `${(summary?.[1] ?? "").replace(/\\,/g, ",")}|${day?.[1]}-${day?.[2]}-${day?.[3]}`
      })
    })
    return Arr.dedupe(Arr.sort(Arr.filter(events, (e) => (e.split("|")[1] ?? "") >= from && (e.split("|")[1] ?? "") <= to), Order.String))
  })

const classify = (sampled: LiveSample.Sampled, seen: Array<string>, fidelity: Array<string>, unmatched: Array<string>, stopped: Array<ReadonlyArray<string>>, api: Circulus["Service"]) =>
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const today = yield* PlainDate.today()
    const at = yield* calendar.resolve(sampled.input)
    if (at.collector.id !== "circulus") return "elsewhere" satisfies Outcome
    // Past the turn of next year, where Circulus's JSON lists days its files don't hold yet.
    const to = PlainDate.addDays(today, 400)
    const all = yield* calendar.pickups(at, { from: CoreTesting.lookBack(today), to })
    const pickups = Arr.filter(all, (p) => p.date >= today)
    const shown = Arr.dedupe(Arr.sort(
      Arr.map(pickups, (p) => `${EXPORT_NAME[PickupType.key(p.type)] ?? PickupType.key(p.type)}|${p.date}`),
      Order.String
    ))
    const exported = yield* exportedDays(at.address.id, today, to)
    fidelity.push(CoreTesting.compareDays(exported, shown))
    // Names only, never days: which export names Kliko showed under another name, and which it invented.
    const names = (pairs: ReadonlyArray<string>) => Arr.dedupe(Arr.map(pairs, (p) => p.split("|")[0] ?? ""))
    unmatched.push(
      ...Arr.map(Arr.difference(names(exported), names(shown)), (n) => `export:${n}`),
      ...Arr.map(Arr.difference(names(shown), names(exported)), (n) => `kliko:${n}`),
      // A day that differs, as its name and year only.
      ...Arr.map(Arr.difference(shown, exported), (p) => `extra:${p.slice(0, p.indexOf("|") + 5)}`),
      ...Arr.map(Arr.difference(exported, shown), (p) => `missing:${p.slice(0, p.indexOf("|") + 5)}`)
    )
    seen.push(...Arr.map(Arr.filter(pickups, (p) => PickupType.PickupType.guards.Unknown(p.type)), (p) => PickupType.key(p.type)))
    // The days just past count too: a home whose bins stopped then is "this year only", not a home without bins.
    const containers = Arr.filter(all, (p) => Arr.contains(CONTAINERS, PickupType.key(p.type)))
    // A dated switch moves the bar to this collector's own window in the municipality (see `reach`).
    stopped.push(CoreTesting.stoppedTypes(containers, today, CoreTesting.windowAt(calendar.collectors, at)))
    return CoreTesting.calendarOf(containers, today, CoreTesting.windowAt(calendar.collectors, at)) satisfies Outcome
  }).pipe(
    Effect.catch((error): Effect.Effect<Outcome> => {
      if (error._tag === "OracleFailure") return Effect.succeed(error.outcome satisfies Outcome)
      if (error._tag === "CollectorUnavailable") {
        // A refusal or a host Kliko could not reach is the home's outcome as it is: nothing more is asked of the host.
        const outcome = LiveOutcome.failed(error)
        if (LiveRefusal.isRefusal(outcome) || LiveRefusal.unreachableOf(outcome) !== undefined) return Effect.succeed(outcome satisfies Outcome)
        // The SDK's own wording of where the answer broke: fixed text, never response content.
        return Effect.flatMap(Effect.orDie(Address.toQuery(sampled.input)), api.findAddresses).pipe(
          Effect.map(() => LiveOutcome.failed(error)),
          Effect.catch((e) => Effect.succeed(`${LiveOutcome.failed(error)} (${"issue" in e ? e.issue : e._tag})`)),
          Effect.map((o): Outcome => `failed:${o.slice("failed:".length)}`)
        )
      }
      const missed: Outcome = sampled.hasSuffix ? "missedSuffix" : "missedPlain"
      return Effect.succeed<Outcome>(error._tag === "AddressNotFound" || error._tag === "AmbiguousAddress" ? missed : `failed:${error._tag}`)
    }),
    // An assertion in the oracle is a defect: counted by its own message, never the address.
    Effect.catchDefect((defect): Effect.Effect<Outcome> =>
      Effect.succeed<Outcome>(`failed:oracle ${defect instanceof Error ? defect.message.split(": expected")[0] ?? "" : "defect"}`))
  )

const count = (outcomes: ReadonlyArray<Outcome>, outcome: Outcome) => Arr.filter(outcomes, (o) => o === outcome).length

/**
 * One latch for the whole file (`LiveRefusal`): the SDK and the oracle ask one host, mijn.circulus.nl. Its first 403
 * or 429, or three homes in a row it could not be reached for (a timeout or a failed connection, the SDK's or the
 * oracle's), stops every municipality for the rest of the file. Any answer resets the count: a calendar, Circulus's
 * "unknown address", the export, and an export the oracle cannot read. VERIFICATION.md records no 403 or 429 for one
 * address, so either is read as a refusal of the whole host.
 */
export const hostLatch: LiveRefusal.Latch = LiveRefusal.makeLatch(`Circulus at ${new URL(HOST).hostname}`)

/**
 * Asks about `samples` random addresses in a municipality, two at a time, each through the host's latch; returns
 * counts only. `progress` gets the counts of the homes judged so far after each one (`LiveSample.judgeEach`), so a
 * first sample cut off still says how far it got. Once the host has stopped nothing is drawn or asked: each home
 * wanted is stopped, and fails.
 */
export const sample = (code: string, samples: number, progress: (sofar: Tally) => void = () => {}, latch: LiveRefusal.Latch = hostLatch) =>
  Effect.gen(function*() {
    const seen: Array<string> = []
    const fidelity: Array<string> = []
    const unmatched: Array<string> = []
    const stopped: Array<ReadonlyArray<string>> = []
    const api = yield* Circulus
    const unasked = latch.halted()
    const sampled = unasked ? [] : yield* LiveSample.randomAddresses({ code }, samples)
    const tallyOf = (retried: ReadonlyArray<CoreTesting.Retried<Outcome>>, judged: typeof sampled): Tally => {
      const outcomes = CoreTesting.outcomesOf(retried)
      return {
        tried: outcomes.length,
        withSuffix: Arr.filter(judged, (x) => x.hasSuffix).length,
        nextYear: count(outcomes, "nextYear"),
        thisYearOnly: count(outcomes, "thisYearOnly"),
        stoppedTypes: CoreTesting.countStopped(stopped),
        noSchedule: count(outcomes, "noSchedule"),
        elsewhere: count(outcomes, "elsewhere"),
        missedPlain: count(outcomes, "missedPlain"),
        missedSuffix: count(outcomes, "missedSuffix"),
        failed: Arr.filter(outcomes, (o) => o.startsWith("failed:")),
        flaky: CoreTesting.flakyOf(retried),
        unknownPairs: Arr.dedupe(seen),
        unmatchedNames: Arr.dedupe(unmatched),
        sameDaysAsPublished: Arr.filter(fidelity, (f) => f === "same").length,
        differentDays: Arr.filter(fidelity, (f) => f !== "same")
      }
    }
    if (unasked) return tallyOf(Arr.makeBy(samples, (): CoreTesting.Retried<Outcome> => ({ outcome: latch.stopped(), flaky: Option.none() })), [])
    return yield* LiveSample.judgeEach(sampled, (s) => latch.ask(classify(s, seen, fidelity, unmatched, stopped, api)), tallyOf, progress, 2)
  })

/** One sample's counts (`sample`): counts, lists of tags, counts by type; never an address. */
export interface Tally {
  readonly tried: number
  readonly withSuffix: number
  readonly nextYear: number
  readonly thisYearOnly: number
  readonly stoppedTypes: Readonly<Record<string, number>>
  readonly noSchedule: number
  readonly elsewhere: number
  readonly missedPlain: number
  readonly missedSuffix: number
  readonly failed: ReadonlyArray<string>
  readonly flaky: ReadonlyArray<string>
  readonly unknownPairs: ReadonlyArray<string>
  readonly unmatchedNames: ReadonlyArray<string>
  readonly sameDaysAsPublished: number
  readonly differentDays: ReadonlyArray<string>
}

/**
 * One lookup outside the samples (the live test's own answers), through the host's latch: the error's tag, the host's
 * failure as `LiveOutcome.failed` words it (so a refusal or an unreachable host counts there), or "found". Once the
 * host has stopped it asks nothing and answers stopped. Never the address.
 */
export const ownAnswer = <E extends { readonly _tag: string }, R>(lookup: Effect.Effect<unknown, E, R>, latch: LiveRefusal.Latch = hostLatch) =>
  latch.guard(lookup.pipe(
    Effect.map(() => "found"),
    Effect.catch((e) => Effect.succeed(e instanceof CollectorUnavailable ? LiveOutcome.failed(e) : e._tag))
  ))
