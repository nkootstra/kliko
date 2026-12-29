/**
 * Tool handlers: pick the address (given, or the owner's default), ask the
 * `Calendar`, shape the answer. Every failure becomes a `ToolFailure` the
 * model can act on, a defect too (`guarded`); provider payloads and stack
 * traces never leave the Worker.
 */
import {
  Address,
  Calendar,
  Collector,
  type CollectorUnavailable,
  type FailureReason,
  type InvalidParameters,
  type Municipality,
  outTheEveningBefore,
  type Pickup,
  PickupType,
  PlainDate,
  type ResolveError,
  type UnresolvedSchedule,
  type UpcomingPickup
} from "@kliko/core"
import * as Arr from "effect/Array"
import * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { Admission, Caller, CurrentCaller } from "./Caller.ts"
import { markDefect } from "./CallLog.ts"
import { Settings } from "./Settings.ts"
import { KlikoTools, type ResolvedAddress, type ToolFailure, type ToolPickup, type ToolGap, type ToolUnresolved } from "./Tools.ts"

interface AddressArgs {
  readonly postcode?: string | undefined
  readonly house_number?: string | number | undefined
  readonly house_letter?: string | undefined
  readonly addition?: string | undefined
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const

export const toToolPickup = (pickup: UpcomingPickup): ToolPickup => {
  const label = PickupType.label(pickup.type)
  return {
    date: pickup.date,
    weekday: WEEKDAYS[PlainDate.isoWeekday(pickup.date) - 1] ?? "",
    type: PickupType.key(pickup.type),
    label: label.en,
    dutch_name: label.nl,
    days_from_today: pickup.daysFromToday,
    ...(pickup.putOut === undefined ? {} : { put_out: pickup.putOut.instruction }),
    ...(pickup.putOut?.earliest === undefined ? {} : { put_out_from: pickup.putOut.earliest })
  }
}

export const ISSUES_URL = "https://github.com/nkootstra/kliko/issues"
const atIssues = `${ISSUES_URL} (issues are public: name the municipality, never the postcode or house number)`

/** What the model should tell the resident about a collection Kliko cannot date, by reason. */
export const UNRESOLVED_MESSAGE: Readonly<Record<UnresolvedSchedule["reason"], string>> = {
  start_date_unknown:
    "The collector lists this collection, but does not publish which week its schedule starts, so Kliko cannot " +
    "give its days. It is collected: check the collector's own calendar for the days.",
  rule_not_understood:
    "The collector lists this collection with a rule Kliko cannot read reliably, so Kliko gives no days for it. " +
    "It is collected: check the collector's own calendar for the days.",
  not_published:
    "The collector lists this collection, but has not published its days yet, so Kliko cannot give them. " +
    "It is collected: tell the resident its days are not published yet and to check with the municipality.",
  no_days_published:
    "The collector's own calendar has a page for this address but publishes no collection days for it, so Kliko " +
    "does not know whether or how it is collected: never say nothing is collected. Tell the resident to check with " +
    `the collector, and that they can share what the collector told them, without their address, at ${atIssues}.`,
  empty_in_january:
    "Kliko does not know whether this home has kerbside pickups. Early in the year this collector may not list " +
    "the year's collection days yet, and the home may also have no kerbside collection at all (shared containers, " +
    "for example). Tell the resident to check with the collector. Never say nothing is collected.",
  no_bin_day_confirmed:
    "Kliko can confirm no regular bin day ahead for this address. Other days the collector lists, such as a " +
    "Christmas-tree day, are in pickups; one of a type Kliko does not know may be a bin. The bin days may not be " +
    "published yet, or the home may have no kerbside bins. Never say nothing goes out and never guess a day: tell " +
    "the resident to check with the collector.",
  no_further_days:
    "The collector's calendar for this address runs on past the last day it lists for this collection, if it lists any. " +
    "The days it does list hold, also any outside this answer. After the last one Kliko does not know whether the collection goes on, " +
    "moves to another day or stops: never say it is no longer collected. Tell the resident to check with the collector " +
    "or the municipality."
}

/** How an `empty_in_january` schedule is named: every collection at the address, not a type of its own. */
const EMPTY_IN_JANUARY_LABEL = { en: "collection days for this address", nl: "ophaaldagen" }

/** How a `no_bin_day_confirmed` schedule is named: the address's bins, not a type of its own. */
const NO_BIN_DAY_LABEL = { en: "bin collection days for this address", nl: "ophaaldagen van de containers" }

export const toToolUnresolved = (schedule: UnresolvedSchedule): ToolUnresolved => {
  const label = schedule.reason === "empty_in_january"
    ? EMPTY_IN_JANUARY_LABEL
    : schedule.reason === "no_bin_day_confirmed"
    ? NO_BIN_DAY_LABEL
    : PickupType.label(schedule.type)
  return {
    type: PickupType.key(schedule.type),
    label: label.en,
    dutch_name: label.nl,
    reason: schedule.reason,
    message: UNRESOLVED_MESSAGE[schedule.reason]
  }
}

/** Said of a collection going out tonight when the collector gives no instruction of its own. */
export const NO_PUT_OUT_RULE = "The collector states no time; usually the evening before."

/**
 * A collection going out tonight, as the model reads it: the collector's
 * earliest time, and whether that is still to come (`now` is `HH:MM`,
 * Amsterdam), or a note that the collector states no rule.
 */
const toTonight = (now: string) => (pickup: UpcomingPickup): ToolPickup => {
  const tool = toToolPickup(pickup)
  const earliest = pickup.putOut?.earliest
  return pickup.putOut === undefined
    ? { ...tool, put_out: NO_PUT_OUT_RULE }
    : earliest !== undefined && now < earliest
    ? { ...tool, not_before_now: true }
    : tool
}

/** What the model tells the resident about a handover ahead: who collects from the switch day. */
const handoverNote = (at: Calendar.Located, handover: Calendar.UpcomingHandover): string => {
  const first = PlainDate.addDays(handover.lastDay, 1)
  return Calendar.UpcomingHandover.$match(handover, {
    Switches: ({ lastDay, sameCollector, to }) =>
      sameCollector === true
        ? `The collector does not change on ${first}, only its calendar: Kliko shows this address's days from ` +
          `${at.collector.name}'s calendar through ${lastDay}, and from ${to}'s own calendar from ${first}.`
        : `${at.collector.name} collects at this address through ${lastDay}; from ${first} ${to} does, and Kliko shows ` +
          `${to}'s days from then.`,
    Ends: ({ lastDay, sameCollector, to }) =>
      sameCollector === true
        ? `The collector does not change on ${first}, only its calendar: from then this address's days are in ` +
          `${to}'s own calendar, which Kliko does not answer for yet, so no pickups after ${lastDay} are shown: ` +
          `point the user to ${to} for those.`
        : `From ${first} ${to} collects at this address. Kliko does not answer for ${to} there yet, ` +
          `so no pickups after ${lastDay} are shown: point the user to ${to} for those.`
  })
}

/** What the model tells the resident about a collector that starts here later, with none before it in Kliko. */
const startNote = (at: Calendar.Located, start: Municipality.PendingStart): string =>
  (start.previous?.calendar === undefined
    ? `From ${start.firstDay} ${at.collector.name} collects at this address, and Kliko answers with its days from then. `
    : `${at.collector.name} moves its calendar on ${start.firstDay}, and Kliko answers with the new calendar's days ` +
      `from then. `) +
  `Kliko has no data for the days before ${start.firstDay}: never say nothing is collected then.` +
  (start.previous === undefined
    ? ""
    : start.previous.calendar === undefined
    ? ` Until then ${start.previous.collector} collects: its calendar is at ${start.previous.website}.`
    : ` Until then the days are in ${start.previous.calendar}, at ${start.previous.website}.`)

/**
 * Where the user finds the days before a start: the previous collector's calendar when the registry names it,
 * else the calendar of the collector in Kliko that handed the municipality over (a past switch).
 */
const untilThen = (previous: Municipality.PreviousCollector | undefined, handedOverBy?: Calendar.HandedOverBy): string =>
  previous !== undefined
    ? previous.calendar === undefined
      ? `Until then ${previous.collector} collects: point the user to its calendar at ${previous.website}.`
      : `Until then the days are in ${previous.calendar}: point the user to ${previous.website}.`
    : handedOverBy === undefined
    ? "Point the user to the municipality or their current collector's own calendar."
    : handedOverBy.sameCollector === true
    ? `Before then the days were in ${handedOverBy.collector}'s calendar: point the user there, or to the municipality.`
    : `Until then ${handedOverBy.collector} collected: point the user to its calendar.`

/** "<collector> starts collecting <where> on <day>", or, when only its calendar moves, that it moves then. */
const startsIn = (collector: string, where: string, start: Municipality.PendingStart): string =>
  start.previous?.calendar === undefined
    ? `${collector} starts collecting ${where} on ${start.firstDay}`
    : `${collector} moves its calendar ${where} on ${start.firstDay}`

/** "<collector> collects here from <day>", or, when only its calendar moves, that the new calendar starts then. */
const startsHere = (
  collector: string,
  firstDay: string,
  previous: Municipality.PreviousCollector | undefined,
  handedOverBy: Calendar.HandedOverBy | undefined
): string =>
  previous?.calendar === undefined && handedOverBy?.sameCollector !== true
    ? `${collector} collects here from ${firstDay}`
    : `${collector} moves its calendar on ${firstDay}, and Kliko reads the new one from then`

/** The collector changes on a known day: what the model should say about it. */
export const collectorChange = (at: Calendar.Located): { readonly collector_change?: string } => {
  const notes = [
    ...(at.start === undefined ? [] : [startNote(at, at.start)]),
    ...(at.handover === undefined ? [] : [handoverNote(at, at.handover)])
  ]
  return Arr.isReadonlyArrayNonEmpty(notes) ? { collector_change: Arr.join(notes, " ") } : {}
}

const noData = "Kliko has no data for these days"

/**
 * Where users report a home Kliko cannot answer for, or ask for a municipality. One place, for every message that
 * points there; the issues are public, so the model is told never to post the address.
 */

/** A collector that cannot answer for this address for longer than a short outage: retrying will not help. */
const unreadable = (collector: string) => `Kliko cannot read ${collector}'s calendar for this address`
const toItsOwn = (collector: string) => `Trying again will not help; point the user to ${collector}'s own calendar.`

/**
 * A unit the collector gives other days than its bare house number (`unitUnclear`): Kliko cannot tell which apply,
 * so it shows neither, and sends the resident to the collector itself, not to its online calendar, which shows one of
 * the two. Never "not found", never "no pickups".
 */
const unitUnclear = (collector: string) =>
  `${collector}'s calendar gives this home (a house number with a letter or addition) other days than the same ` +
  "house number without them, and Kliko cannot tell which days are right"
const askUnit = (collector: string) =>
  `Trying again will not help. Don't give the user either set of days, and never say nothing is collected there or ` +
  `that the address is unknown. Tell the user to ask ${collector} itself which days apply to their home. The user ` +
  `can report it at ${atIssues}.`

/** A gap as the model reads it: never "nothing is collected" on its days. */
const gapMessage = (gap: Calendar.Gap): string =>
  Calendar.Gap.$match(gap, {
    BeforeStart: ({ collector, firstDay, handedOverBy, previous }) =>
      `${noData}: ${startsHere(collector, firstDay, previous, handedOverBy)}, and Kliko does not answer for the days ` +
      `before. Never say nothing is collected. ${untilThen(previous, handedOverBy)}`,
    AfterLastDay: ({ lastDay, next }) =>
      `${noData}: ${next} collects here after ${lastDay}, and Kliko does not answer for ${next} at this address. ` +
      `Never say nothing is collected; point the user to ${next}'s own calendar. To ask Kliko to answer for ${next}, ` +
      `the user can open an issue at ${atIssues}.`,
    NotFoundAtNext: ({ lastDay, next }) =>
      `${noData}: ${next} collects here after ${lastDay}, but ${next} did not find this address. Never say nothing ` +
      `is collected; point the user to ${next}'s own calendar, and to check the address with ${next}. If it is ` +
      `right, the user can report it at ${atIssues}.`,
    NotListedAtNext: ({ lastDay, next, note, reason }) =>
      `${noData}: ${next} collects here after ${lastDay}, and ${next}'s calendar does not list this address. ` +
      `${reason} ${note} The address exists, so don't ask the user to check it, and never say nothing is collected. ` +
      `If the user thinks Kliko should answer for this home, they can report it at ${atIssues}.`,
    Unavailable: ({ collector, error }) =>
      error.transient
        ? `${noData} right now: ${collector}'s calendar could not be reached. Never say nothing is collected; ask again ` +
          "in a few minutes."
        : error.reason === "unitUnclear"
        ? `${noData}: ${unitUnclear(collector)}. ${askUnit(collector)}`
        // Lasting (BurgerPortaal's empty calendar: shared containers or not published yet, Kliko can't tell; an
        // answer Kliko cannot read): asking again will not help.
        : `${noData}: ${unreadable(collector)}. Never say nothing is collected. ${toItsOwn(collector)} The user can ` +
          `report it at ${atIssues}.`
  })

/** The kind of failure behind a gap: only an `Unavailable` one has one. */
const gapReason = (gap: Calendar.Gap): Option.Option<FailureReason> =>
  Option.map(Option.liftPredicate(gap, Calendar.Gap.$is("Unavailable")), ({ error }) => error.reason)

export const toToolGap = (gap: Calendar.Gap): ToolGap => {
  const base = { from: gap.days.from, to: gap.days.to, message: gapMessage(gap) }
  return Option.match(gapReason(gap), { onNone: () => base, onSome: (reason) => ({ ...base, reason }) })
}

/**
 * The gaps of an answer, in two fields so the model can tell "ask elsewhere" (`not_covered`) from "the collector could
 * not answer" (`unavailable`: ask again later for a short outage, the collector's own calendar for a lasting one, as
 * each message says); each only when there are any, so other answers keep their shape.
 */
export const gapFields = (gaps: ReadonlyArray<Calendar.Gap>): {
  readonly not_covered?: ReadonlyArray<ToolGap>
  readonly unavailable?: ReadonlyArray<ToolGap>
} => {
  const down = Arr.filter(gaps, Calendar.Gap.$is("Unavailable"))
  const elsewhere = Arr.filter(gaps, (gap) => !Calendar.Gap.$is("Unavailable")(gap))
  return {
    ...(Arr.isReadonlyArrayNonEmpty(elsewhere) ? { not_covered: Arr.map(elsewhere, toToolGap) } : {}),
    ...(Arr.isReadonlyArrayNonEmpty(down) ? { unavailable: Arr.map(down, toToolGap) } : {})
  }
}

/** The days of a range the gaps hold. Gaps never overlap. */
const gapDays = (gaps: ReadonlyArray<Calendar.Gap>) =>
  Arr.reduce(gaps, 0, (sum, gap) => sum + PlainDate.daysBetween(gap.days.from, gap.days.to) + 1)

/**
 * A question Kliko can answer nothing of: every day is a gap. It fails with what each gap says, so the model never
 * reads an empty answer as "nothing is collected".
 */
export const nothingToSay = (answer: Calendar.Answer): Option.Option<ToolFailure> =>
  gapDays(answer.gaps) > PlainDate.daysBetween(answer.range.from, answer.range.to)
    ? Option.some(withGapsReason(answer.gaps)(
      failure(Arr.join(Arr.map(answer.gaps, gapMessage), " "), Arr.join(Arr.dedupe(Arr.map(answer.gaps, gapHint)), " "))
    ))
    : Option.none()

/**
 * No next pickup in the days answered, but a collector that holds later days was down: "none within a year" would
 * be wrong, so it fails as an outage.
 */
export const noNextWhileDown = (next: Option.Option<unknown>, answer: Calendar.Answer): Option.Option<ToolFailure> => {
  const down = Arr.filter(answer.gaps, Calendar.Gap.$is("Unavailable"))
  return Option.isNone(next) && Arr.isReadonlyArrayNonEmpty(down)
    ? Option.some(withGapsReason(down)(failure(Arr.join(Arr.map(down, gapMessage), " "), Arr.join(Arr.dedupe(Arr.map(down, gapHint)), " "))))
    : Option.none()
}

/** What to do about days whose collector could not answer: the issues link is in the gap's message already. */
const unavailableHint = ({ error }: { readonly error: CollectorUnavailable }) =>
  error.transient
    ? "Ask again in a few minutes."
    : error.reason === "unitUnclear"
    ? `Trying again will not help; tell the user as the message says, and ask ${error.collector} itself which days apply.`
    : "Trying again will not help; tell the user as the message says."

/** What to do about a gap in a range question. */
const gapHint = (gap: Calendar.Gap): string =>
  Calendar.Gap.$match(gap, {
    BeforeStart: ({ collector, firstDay, handedOverBy, previous }) =>
      `${untilThen(previous, handedOverBy)} ${collector}'s days start on ${firstDay}: ask for days from then.`,
    AfterLastDay: ({ next }) => `Point the user to ${next}'s own calendar.`,
    NotFoundAtNext: ({ next }) => `Point the user to ${next}'s own calendar.`,
    NotListedAtNext: ({ next }) => `Tell the user why ${next}'s calendar leaves this address out, as the message says.`,
    Unavailable: unavailableHint
  })

/** What to do instead of asking for the next pickup on a day Kliko has no data for. */
const nextHint = (gap: Calendar.Gap): string =>
  Calendar.Gap.$match(gap, {
    BeforeStart: ({ collector, firstDay }) =>
      `For ${collector}'s first pickups, call get_upcoming_pickups with enough days to reach ${firstDay}.`,
    AfterLastDay: ({ next }) => `Point the user to ${next}'s own calendar.`,
    NotFoundAtNext: ({ next }) => `Point the user to ${next}'s own calendar.`,
    NotListedAtNext: ({ next }) => `Tell the user why ${next}'s calendar leaves this address out, as the message says.`,
    Unavailable: unavailableHint
  })

/** Who collects at this address today, as residents know them: never a collector before its first day there. */
export const collectsToday = (at: Calendar.Located): string | null =>
  at.start === undefined ? at.collector.name : at.start.previous?.collector ?? null

/**
 * What a calendar that lists some collections only leaves out, for every answer about an address there: the located
 * collector's note, the next collector's for the days after a switch, when the answer reaches them, and the notes of
 * collections the calendar does not carry for this home (`Calendar.uncarried`, the answer's own when there is one).
 */
export const partialOf = (
  at: Calendar.Located,
  answer?: Calendar.Answer,
  uncarried: ReadonlyArray<string> = answer?.uncarried ?? []
): { readonly partial_calendar?: string } => {
  const after = Option.flatMap(Option.fromNullishOr(answer), (a) => a.nextPartial)
  const notes = Arr.dedupe([
    ...(at.partial === undefined ? [] : [at.partial.note]),
    ...Option.match(after, {
      onNone: () => [],
      onSome: ({ collector, from, note }) => [at.partial?.note === note ? note : `From ${from} (${collector}): ${note}`]
    }),
    ...uncarried
  ])
  return Arr.isReadonlyArrayNonEmpty(notes) ? { partial_calendar: Arr.join(notes, " ") } : {}
}

/** The collector's credit line, when its data's licence asks for one. */
const sourceOf = (at: Calendar.Located): { readonly source?: string } =>
  at.collector.attribution === undefined ? {} : { source: at.collector.attribution }

export const toResolvedAddress = (at: Calendar.Located): ResolvedAddress => ({
  formatted: Address.format(at.address),
  collector: collectsToday(at),
  ...sourceOf(at),
  street: at.address.street,
  house_number: at.address.houseNumber,
  house_letter: at.address.houseLetter,
  addition: at.address.addition,
  postcode: at.address.postCode,
  city: at.address.city
})

const COVERAGE_URL = "https://github.com/nkootstra/kliko#coverage"

const failure = (error: string, hint?: string): ToolFailure => (hint === undefined ? { error } : { error, hint })

/** `failure` with the kind of failure it reports, after `error` and `hint`, so those keep their place. */
const withReason = (reason: FailureReason) => (f: ToolFailure): ToolFailure => ({ ...f, reason })

/**
 * The one kind of failure behind some gaps: their `unavailable` gaps' reason when they all share it. None when no
 * collector was down, or when collectors were down for different reasons (one would hide the other).
 */
const reasonOfGaps = (gaps: ReadonlyArray<Calendar.Gap>): Option.Option<FailureReason> => {
  const reasons = Arr.dedupe(Arr.getSomes(Arr.map(gaps, gapReason)))
  return reasons.length === 1 ? Arr.head(reasons) : Option.none()
}

/** `failure` with the reason of the gaps it reports, when they have one. */
const withGapsReason = (gaps: ReadonlyArray<Calendar.Gap>) => (f: ToolFailure): ToolFailure =>
  Option.match(reasonOfGaps(gaps), { onNone: () => f, onSome: (reason) => withReason(reason)(f) })

/**
 * A postcode with more addresses than PDOK's register is read for (`tooManyAddresses`, with `Pdok.TOO_MANY` as its
 * detail): a limit of Kliko's, never the collector's fault, never "not found", and asking again will not help.
 */
const tooManyAddresses = (reason: FailureReason): boolean => reason === "tooManyAddresses"
const tooMany = failure(
  "Kliko cannot check this address: the Dutch address register (PDOK) lists more addresses under this postcode than Kliko reads.",
  `Trying again will not help; point the user to the collector's own calendar. The user can report it at ${atIssues}.`
)

const UNIT_PARTS = "12A-2 is house_number 12, house_letter A, addition 2; leave out a part the address does not have."

/** An address part that failed Kliko's check, named as the tool's own parameter, never by the schema's internal name. */
const invalidAddress: { readonly [K in NonNullable<InvalidParameters["field"]>]: ToolFailure } = {
  postCode: failure(
    "postcode must be a Dutch postcode: 4 digits and 2 letters, like 1234AB.",
    "Check the postcode with the user and pass it as postcode."
  ),
  houseNumber: failure("house_number must be the number alone, in digits, like 12.", `Pass any letter or addition apart: ${UNIT_PARTS}`),
  houseLetter: failure("house_letter must be a single letter, like A.", UNIT_PARTS),
  addition: failure("addition must be up to four letters or digits, like 2.", UNIT_PARTS)
}

/**
 * Maps a calendar error to what the model sees. Exhaustive: a new error in
 * `@kliko/core` fails to compile here until it has a message.
 */
export const toToolFailure = (collectors: ReadonlyArray<Calendar.CollectorInfo>) =>
(error: ResolveError, today: PlainDate.PlainDate): ToolFailure => {
  // Distinct municipalities served today: on a dated switch two collectors serve one, and none counts before its first day.
  const municipalities = Arr.dedupe(Arr.flatMap(collectors, (c) =>
    Arr.map(
      Arr.filter(c.coverage.served, (m) => Collector.isWithin(Collector.windowOf(c.coverage, m), today)),
      (m) => m.code
    ))).length
  const coverage = `Kliko covers ${municipalities} municipalities, listed at ${COVERAGE_URL}.`
  const askToCover = (municipality: string) =>
    `To ask Kliko to answer for ${municipality}, the user can open an issue at ${atIssues}.`
  return Match.valueTags(error, {
      InvalidParameters: (e) =>
        e.field === undefined
          ? failure(e.message, "Check the postcode (4 digits, 2 letters) and house number.")
          : invalidAddress[e.field],
      AddressNotFound: (e) =>
        failure(
          `No address found for ${e.query}.`,
          `Check the postcode and house number. If they are right, the user can report it at ${atIssues}.`
        ),
      // A real address: never "not found" (no typo to fix) and never "no pickups" (Kliko does not know how it is collected).
      NotListed: (e) =>
        failure(
          `${e.lead} ${e.reason}`,
          "The address exists, so don't ask the user to check it, and never say nothing is collected there: Kliko does " +
            "not know how its waste is collected. Tell the user as the message says. If the user thinks Kliko should " +
            `answer for this home, they can report it at ${atIssues}.`
        ),
      NotCovered: (e) =>
        e.collector === undefined
          ? failure(
            `Kliko does not cover ${e.municipality} (yet).`,
            `${coverage} Elsewhere, ask the municipality. ${askToCover(e.municipality)}`
          )
          : e.starts !== undefined && today < e.starts.firstDay && e.transient === true
          // A collector that starts later is down: the days from its first day are worth asking for again.
          ? failure(
            `Kliko cannot reach ${e.collector}'s calendar right now. ` +
              `${startsIn(e.collector, `in ${e.municipality}`, e.starts)}.`,
            `${untilThen(e.starts.previous)} Ask again in a few minutes for days from ${e.starts.firstDay}.`
          )
          : e.starts !== undefined && today < e.starts.firstDay && e.transient === false
          // A collector that starts later cannot be read for this address: asking again will not help.
          ? failure(
            `${unreadable(e.collector)}. ${startsIn(e.collector, `in ${e.municipality}`, e.starts)}.`,
            `${untilThen(e.starts.previous)} Trying again will not help. Never say nothing is collected there. The ` +
              `user can report it at ${atIssues}.`
          )
          : e.starts !== undefined && today < e.starts.firstDay
          // A collector switched off before its first day: never "collects in" before then.
          ? failure(
            `Kliko does not answer for ${e.municipality}: ${e.reason ?? "not verified"}. ` +
              `${startsIn(e.collector, "there", e.starts)}.`,
            `${untilThen(e.starts.previous)} ${askToCover(e.municipality)}`
          )
          : failure(
            `${e.collector} collects in ${e.municipality}, but Kliko does not answer for it: ${e.reason ?? "not verified"}`,
            `Point the user to the collector's own calendar. ${askToCover(e.municipality)}`
          ),
      LocatorUnavailable: (e) =>
        withReason(e.reason)(
          e.transient
          ? failure("The Dutch address register (PDOK) is not answering right now.", "Try again in a few minutes.")
          : tooManyAddresses(e.reason)
          ? tooMany
          // A 403 or 404, say: PDOK said no, which is not an answer Kliko misread.
          : e.reason === "refused"
          ? failure(
            "The Dutch address register (PDOK) refused Kliko's request.",
            "Trying again will not help; point the user to the collector's own calendar. " +
              `The user can report it at ${atIssues}.`
          )
          : failure(
            "The Dutch address register (PDOK) answered in a way Kliko does not understand.",
            "Trying again will not help until Kliko is updated; point the user to the collector's own calendar. " +
              `The user can report it at ${atIssues}.`
          )
        ),
    AmbiguousAddress: (e) =>
      failure(
        `Several addresses match: ${Arr.join(e.candidates, ", ")}.`,
        "Ask which one is meant and pass house_letter and/or addition (e.g. 12A-2 is house_letter A, addition 2)."
      ),
      CollectorUnavailable: (e) =>
        withReason(e.reason)(
          e.transient
          ? failure(`${e.collector}'s calendar service is not answering right now.`, "Try again in a few minutes.")
          : tooManyAddresses(e.reason)
          ? tooMany
          : e.reason === "unitUnclear"
          ? failure(`${unitUnclear(e.collector)}.`, askUnit(e.collector))
          // Lasting: an answer Kliko cannot read, or one it cannot tell from "no pickups" (BurgerPortaal's empty calendar).
          : failure(
            `${unreadable(e.collector)}.`,
            `${toItsOwn(e.collector)} Never say nothing is collected there. The user can report it at ${atIssues}.`
          )
        )
    })
}

/**
 * Logs why a collector or the address register could not answer (`detail` never holds an address); other errors are
 * answers, not faults, and log nothing.
 */
export const logUnavailable = (error: ResolveError): Effect.Effect<void> =>
  Match.valueTags(error, {
    CollectorUnavailable: (e) =>
      Effect.logWarning("collector unavailable", { collector: e.collector, transient: e.transient, reason: e.reason, detail: e.detail }),
    LocatorUnavailable: (e) =>
      Effect.logWarning("locator unavailable", { locator: e.locator, transient: e.transient, reason: e.reason, detail: e.detail }),
    AddressNotFound: () => Effect.void,
    NotListed: () => Effect.void,
    AmbiguousAddress: () => Effect.void,
    InvalidParameters: () => Effect.void,
    NotCovered: () => Effect.void
  })

const addressInputOf = (args: AddressArgs): Option.Option<Address.AddressInput> =>
  args.postcode === undefined || args.house_number === undefined
    ? Option.none()
    : Option.some({
      postCode: args.postcode,
      houseNumber: args.house_number,
      ...(args.house_letter === undefined ? {} : { houseLetter: args.house_letter }),
      ...(args.addition === undefined ? {} : { addition: args.addition })
    })

const NEEDS_ADDRESS = failure(
  "Which address? Give a postcode and house number.",
  "Pass postcode and house_number (and house_letter if the address has one)."
)

/** The address a call is about: the one given, else the owner's default. Guests never get the default. */
export const chooseAddress = (
  args: AddressArgs,
  caller: Caller,
  defaultAddress: Option.Option<Address.AddressInput>
): Effect.Effect<{ readonly input: Address.AddressInput; readonly isDefault: boolean }, ToolFailure> =>
  args.postcode !== undefined && args.house_number === undefined
    ? Effect.fail(failure("A postcode needs a house number too.", "Pass house_number with postcode."))
    : args.postcode === undefined &&
        (args.house_number !== undefined || args.house_letter !== undefined || args.addition !== undefined)
    // Never fill in the rest from the default address: that would answer for another address.
    ? Effect.fail(failure("A house number needs a postcode too.", "Pass postcode with house_number."))
    : Option.match(addressInputOf(args), {
      onSome: (input) => Effect.succeed({ input, isDefault: false }),
      onNone: () =>
        Caller.$match(caller, {
          Owner: () =>
            Option.match(defaultAddress, {
              onNone: () => Effect.fail(NEEDS_ADDRESS),
              onSome: (input) => Effect.succeed({ input, isDefault: true })
            }),
          Guest: () => Effect.fail(NEEDS_ADDRESS)
        })
    })

/** A defect: Kliko's own bug, not the address's or the collector's. Never "no pickups", and asking again will not help. */
const DEFECT = failure(
  "Kliko ran into a problem of its own and could not answer this.",
  "This is a fault in Kliko, not in the address. Never say nothing is collected there; point the user to the " +
    `collector's own calendar. The user can report it at ${atIssues}.`
)

/** A defect's class, for the log: its tag or constructor name, never its message, which may hold the address. */
export const defectClass = (defect: unknown): string =>
  Predicate.hasProperty(defect, "_tag") && Predicate.isString(defect._tag)
    ? defect._tag
    : defect instanceof Error
    ? defect.constructor.name
    : typeof defect

/** A guest over the limit: Kliko's own limit, not the collector's, so it carries the reason of a rate limit. */
const RATE_LIMITED = withReason("rateLimited")(failure("Too many requests from this connection.", "Try again in a minute."))

/**
 * Runs a tool's handler, unless the guest limit refused the call (`Admission`): then it answers {@link RATE_LIMITED}
 * and does no work. A defect answers like any other failure: a `ToolFailure` the model can act on, one Error line
 * with the defect's class alone, and the call's line marked `defect`. Interruption stays interruption, and a
 * declared failure stays that failure.
 */
export const guarded = <Args extends ReadonlyArray<unknown>, A, R>(
  handler: (...args: Args) => Effect.Effect<A, ToolFailure, R>
) =>
(...args: Args): Effect.Effect<A, ToolFailure, R | Admission> =>
  Effect.gen(function*() {
    if ((yield* Admission) === "limited") return yield* Effect.fail(RATE_LIMITED)
    return yield* handler(...args).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause) || !Cause.hasDies(cause)
          ? Effect.failCause(cause)
          : Effect.logError("tool defect", { defect: defectClass(Result.getOrUndefined(Cause.findDefect(cause))) }).pipe(
            Effect.andThen(markDefect),
            Effect.andThen(Effect.fail(DEFECT))
          )
      )
    )
  })

const decodeDate = Schema.decodeUnknownEffect(PlainDate.PlainDate)

export const HandlersLive = KlikoTools.toLayer(
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const settings = yield* Settings
    const explain = toToolFailure(calendar.collectors)
    const failWith = (error: ResolveError) => Effect.flatMap(PlainDate.today(), (today) => Effect.fail(explain(error, today)))
    /** Logs why a collector failed before the model gets the short, actionable version. */
    const toFailure = (error: ResolveError) => logUnavailable(error).pipe(Effect.andThen(failWith(error)))

    const resolve = Effect.fn("Handlers.resolve")(function*(args: AddressArgs) {
      const caller = yield* CurrentCaller
      const chosen = yield* chooseAddress(args, caller, settings.defaultAddress)
      const at = yield* calendar.resolve(chosen.input).pipe(Effect.catch(toFailure))
      return { at, isDefault: chosen.isDefault, label: Address.format(at.address) }
    })

    /** `unresolved_schedules`, only when there are any, so answers without them keep their shape. */
    const unresolvedOf = (answer: Calendar.Answer) =>
      Arr.isReadonlyArrayNonEmpty(answer.unresolved) ? { unresolved_schedules: Arr.map(answer.unresolved, toToolUnresolved) } : {}

    /** What every range answer carries besides its pickups. */
    const extrasOf = (at: Calendar.Located, answer: Calendar.Answer) => ({
      ...gapFields(answer.gaps),
      calendar_known_until: Option.getOrNull(answer.knownUntil),
      ...unresolvedOf(answer),
      ...collectorChange(at),
      ...partialOf(at, answer),
      ...sourceOf(at)
    })

    /**
     * One question about a range: answered as far as Kliko can (a collector that is down leaves an `unavailable`
     * gap), failing only when nothing of it can be answered.
     */
    const answerOf = Effect.fn("Handlers.answerOf")(function*(at: Calendar.Located, range: Calendar.DateRange) {
      const answer = yield* calendar.answer(at, range).pipe(Effect.catch(toFailure))
      const nothing = nothingToSay(answer)
      return Option.isSome(nothing) ? yield* Effect.fail(nothing.value) : answer
    })

    const typesOf = (types?: ReadonlyArray<PickupType.KnownPickupTypeKey>) =>
      (pickup: Pickup) =>
        types === undefined || Arr.some(types, (key) => PickupType.answers(pickup.type, PickupType.fromKey(key)))

    const upcomingOf = (answer: Calendar.Answer, today: PlainDate.PlainDate, types?: ReadonlyArray<PickupType.KnownPickupTypeKey>) =>
      Arr.map(
        Arr.filter(answer.pickups, typesOf(types)),
        (pickup): UpcomingPickup => ({ ...pickup, daysFromToday: PlainDate.daysBetween(today, pickup.date) })
      )

    return {
      lookup_address: guarded(Effect.fn("Tools.lookup_address")(function*(args) {
        const { at, isDefault } = yield* resolve(args)
        const uncarried = yield* calendar.uncarried(at)
        return { address: toResolvedAddress(at), is_default: isDefault, ...collectorChange(at), ...partialOf(at, undefined, uncarried) }
      })),

      get_upcoming_pickups: guarded(Effect.fn("Tools.get_upcoming_pickups")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const days = args.days ?? 14
        const answer = yield* answerOf(at, { from: today, to: PlainDate.addDays(today, days) })
        return {
          address: label,
          today,
          pickups: Arr.map(upcomingOf(answer, today, args.types), toToolPickup),
          ...extrasOf(at, answer)
        }
      })),

      get_pickups_on_date: guarded(Effect.fn("Tools.get_pickups_on_date")(function*(args) {
        const date = yield* decodeDate(args.date).pipe(
          Effect.mapError(() => failure(`"${args.date}" is not a date.`, "Use YYYY-MM-DD, e.g. 2027-01-02."))
        )
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        // A day Kliko has no data for fails: never "nothing is collected" that day.
        const answer = yield* answerOf(at, { from: date, to: date })
        return {
          address: label,
          date,
          pickups: Arr.map(upcomingOf(answer, today), toToolPickup),
          ...extrasOf(at, answer)
        }
      })),

      get_next_pickup: guarded(Effect.fn("Tools.get_next_pickup")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const { answer, next } = yield* calendar.answerNext(at, args.type === undefined ? undefined : PickupType.fromKey(args.type)).pipe(
          Effect.catch(toFailure)
        )
        // The next pickup needs today: if Kliko has no data for it, a later day is not "the next pickup".
        const today_ = Arr.findFirst(answer.gaps, (gap) => gap.days.from <= today && today <= gap.days.to)
        if (Option.isSome(today_)) {
          return yield* Effect.fail(withGapsReason([today_.value])(failure(gapMessage(today_.value), nextHint(today_.value))))
        }
        const down = noNextWhileDown(next, answer)
        if (Option.isSome(down)) return yield* Effect.fail(down.value)
        return {
          address: label,
          today,
          next: Option.getOrNull(Option.map(next, toToolPickup)),
          ...extrasOf(at, answer)
        }
      })),

      get_pickup_calendar: guarded(Effect.fn("Tools.get_pickup_calendar")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const days = Math.min((args.months ?? 3) * 31, Calendar.MAX_RANGE_DAYS)
        const answer = yield* answerOf(at, { from: today, to: PlainDate.addDays(today, days) })
        const pickups = Arr.map(upcomingOf(answer, today), toToolPickup)
        // Pickups arrive sorted by date, so month groups come out in calendar order.
        const byMonth = Arr.groupBy(pickups, (pickup) => pickup.date.slice(0, 7))
        return {
          address: label,
          from: today,
          to: PlainDate.addDays(today, days),
          months: Arr.map(Record.toEntries(byMonth), ([month, list]) => ({ month, pickups: list })),
          ...extrasOf(at, answer)
        }
      })),

      get_bins_to_put_out: guarded(Effect.fn("Tools.get_bins_to_put_out")(function*(args) {
        const { at, label } = yield* resolve(args)
        // Today and the time from one reading of the clock, taken before the calendar is read: a read that ends
        // after midnight must not judge tonight's bins against the new day's time.
        const instant = yield* DateTime.now
        const today = PlainDate.fromDateTime(instant, PlainDate.amsterdam())
        const now = PlainDate.localTimeOf(instant, PlainDate.amsterdam())
        // Tonight and tomorrow: on a switch's last evening, tomorrow's collection is the next collector's.
        const answer = yield* answerOf(at, { from: today, to: PlainDate.addDays(today, 1) })
        const pickups = upcomingOf(answer, today)
        const where = (keep: (type: PickupType.PickupType) => boolean, day?: number) =>
          Arr.map(
            Arr.filter(pickups, (p) => keep(p.type) && (day === undefined || p.daysFromToday === day)),
            toToolPickup
          )
        const whereOut = (evening: boolean) =>
          Arr.map(
            Arr.filter(pickups, (p) =>
              PickupType.isKerbside(p.type) && p.daysFromToday === 1 && outTheEveningBefore(p) === evening),
            evening ? toTonight(now) : toToolPickup
          )
        return {
          address: label,
          today,
          // Only what is known to go out at the door: never a drop-off truck, never an unmapped type,
          // and tonight only if the collector allows it out the evening before.
          put_out_tonight: whereOut(true),
          put_out_tomorrow: whereOut(false),
          collected_today: where(PickupType.isKerbside, 0),
          mobile_drop_off: where(PickupType.PickupType.guards.MobileDropOff),
          check_with_collector: where(PickupType.isUnverified),
          ...extrasOf(at, answer)
        }
      }))
    }
  })
)
