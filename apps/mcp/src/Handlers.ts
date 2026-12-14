/**
 * Tool handlers: pick the address (given, or the owner's default), ask the
 * `Calendar`, shape the answer. Every failure becomes a `ToolFailure` the
 * model can act on; provider payloads and stack traces never leave the Worker.
 */
import {
  Address,
  Calendar,
  Collector,
  type Municipality,
  outTheEveningBefore,
  PickupType,
  PlainDate,
  type ResolveError,
  type UnresolvedSchedule,
  type UpcomingPickup
} from "@kliko/core"
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import { Caller, CurrentCaller } from "./Caller.ts"
import { Settings } from "./Settings.ts"
import { KlikoTools, type ResolvedAddress, type ToolFailure, type ToolPickup, type ToolUncovered, type ToolUnresolved } from "./Tools.ts"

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

/** What the model should tell the resident about a collection Kliko cannot date, by reason. */
export const UNRESOLVED_MESSAGE: Readonly<Record<UnresolvedSchedule["reason"], string>> = {
  start_date_unknown:
    "The collector lists this collection, but does not publish which week its schedule starts, so Kliko cannot " +
    "give its days. It is collected: check the collector's own calendar for the days.",
  rule_not_understood:
    "The collector lists this collection with a rule Kliko cannot read reliably, so Kliko gives no days for it. " +
    "It is collected: check the collector's own calendar for the days."
}

export const toToolUnresolved = (schedule: UnresolvedSchedule): ToolUnresolved => {
  const label = PickupType.label(schedule.type)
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
    Switches: ({ lastDay, to }) =>
      `${at.collector.name} collects at this address through ${lastDay}; from ${first} ${to} does, and Kliko shows ` +
      `${to}'s days from then.`,
    Ends: ({ lastDay, to }) =>
      `From ${first} ${to} collects at this address. Kliko does not answer for ${to} there yet, ` +
      `so no pickups after ${lastDay} are shown: point the user to ${to} for those.`
  })
}

/** What the model tells the resident about a collector that starts here later, with none before it in Kliko. */
const startNote = (at: Calendar.Located, start: Municipality.PendingStart): string =>
  `From ${start.firstDay} ${at.collector.name} collects at this address, and Kliko answers with its days from then. ` +
  `Kliko knows no collection before ${start.firstDay}: never say there is none.` +
  (start.previous === undefined
    ? ""
    : ` Until then ${start.previous.collector} collects: its calendar is at ${start.previous.website}.`)

/** Where the user finds the days before a start: the previous collector's calendar, when the registry names it. */
const untilThen = (previous: Municipality.PreviousCollector | undefined): string =>
  previous === undefined
    ? "Point the user to the municipality or their current collector's own calendar."
    : `Until then ${previous.collector} collects: point the user to its calendar at ${previous.website}.`

/** The collector changes on a known day: what the model should say about it. */
export const collectorChange = (at: Calendar.Located): { readonly collector_change?: string } => {
  const notes = [
    ...(at.start === undefined ? [] : [startNote(at, at.start)]),
    ...(at.handover === undefined ? [] : [handoverNote(at, at.handover)])
  ]
  return Arr.isReadonlyArrayNonEmpty(notes) ? { collector_change: Arr.join(notes, " ") } : {}
}

/** Days of a question no collector in Kliko answers for, as the model reads them. */
export const toToolUncovered = (gap: Calendar.Uncovered): ToolUncovered => ({
  from: gap.days.from,
  to: gap.days.to,
  message: Calendar.Uncovered.$match(gap, {
    BeforeStart: ({ collector, firstDay, previous }) =>
      `Kliko knows no collection on these days: ${collector} collects here from ${firstDay}, and Kliko does not answer ` +
      `for the days before. Never say nothing is collected. ${untilThen(previous)}`,
    AfterLastDay: ({ lastDay, next }) =>
      `${next} collects here after ${lastDay}, and Kliko does not answer for ${next} at this address. Never say ` +
      `nothing is collected; point the user to ${next}'s own calendar.`
  })
})

/** The collector's credit line, when its data's licence asks for one. */
const sourceOf = (at: Calendar.Located): { readonly source?: string } =>
  at.collector.attribution === undefined ? {} : { source: at.collector.attribution }

export const toResolvedAddress = (at: Calendar.Located): ResolvedAddress => ({
  formatted: Address.format(at.address),
  collector: at.collector.name,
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
  return Match.valueTags(error, {
      InvalidParameters: (e) => failure(e.message, "Check the postcode (4 digits, 2 letters) and house number."),
      AddressNotFound: (e) => failure(`No address found for ${e.query}.`, "Check the postcode and house number."),
      NotCovered: (e) =>
        e.collector === undefined
          ? failure(`Kliko does not cover ${e.municipality} (yet).`, `${coverage} Elsewhere, ask the municipality.`)
          : e.starts !== undefined && today < e.starts.firstDay
          // A collector switched off before its first day: never "collects in" before then.
          ? failure(
            `Kliko does not answer for ${e.municipality}: ${e.reason ?? "not verified"}. ${e.collector} starts ` +
              `collecting there on ${e.starts.firstDay}.`,
            untilThen(e.starts.previous)
          )
          : failure(
            `${e.collector} collects in ${e.municipality}, but Kliko does not answer for it: ${e.reason ?? "not verified"}`,
            "Point the user to the collector's own calendar."
          ),
      LocatorUnavailable: (e) =>
        e.transient
          ? failure("The Dutch address register (PDOK) is not answering right now.", "Try again in a few minutes.")
          : failure(
            "The Dutch address register (PDOK) answered in a way Kliko does not understand.",
            "Trying again will not help until Kliko is updated; point the user to the collector's own calendar."
          ),
    AmbiguousAddress: (e) =>
      failure(
        `Several addresses match: ${Arr.join(e.candidates, ", ")}.`,
        "Ask which one is meant and pass house_letter and/or addition (e.g. 12A-2 is house_letter A, addition 2)."
      ),
      CollectorUnavailable: (e) =>
        e.transient
          ? failure(`${e.collector}'s calendar service is not answering right now.`, "Try again in a few minutes.")
          : failure(
            `${e.collector}'s calendar could not be read: its service answered in a way Kliko does not understand.`,
            "Point the user to the collector's own calendar; trying again will not help until Kliko is updated."
          )
    })
}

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

const decodeDate = Schema.decodeUnknownEffect(PlainDate.PlainDate)

export const HandlersLive = KlikoTools.toLayer(
  Effect.gen(function*() {
    const calendar = yield* Calendar.Calendar
    const settings = yield* Settings
    const explain = toToolFailure(calendar.collectors)
    const failWith = (error: ResolveError) => Effect.flatMap(PlainDate.today(), (today) => Effect.fail(explain(error, today)))
    /**
     * Logs why a collector failed (its `detail` never holds an address) before
     * the model gets the short, actionable version.
     */
    const toFailure = (error: ResolveError) =>
      Match.valueTags(error, {
        CollectorUnavailable: (e) =>
          Effect.logWarning("collector unavailable", { collector: e.collector, transient: e.transient, detail: e.detail }),
        LocatorUnavailable: (e) =>
          Effect.logWarning("locator unavailable", { locator: e.locator, transient: e.transient, detail: e.detail }),
        AddressNotFound: () => Effect.void,
        AmbiguousAddress: () => Effect.void,
        InvalidParameters: () => Effect.void,
        NotCovered: () => Effect.void
      }).pipe(Effect.andThen(failWith(error)))

    const resolve = Effect.fn("Handlers.resolve")(function*(args: AddressArgs) {
      const caller = yield* CurrentCaller
      const chosen = yield* chooseAddress(args, caller, settings.defaultAddress)
      const at = yield* calendar.resolve(chosen.input).pipe(Effect.catch(toFailure))
      return { at, isDefault: chosen.isDefault, label: Address.format(at.address) }
    })

    /** As far as the calendar is known; across a switch, the next collector counts only when the question reached it. */
    const knownUntil = (at: Calendar.Located, asked: Calendar.DateRange) =>
      calendar.knownUntil(at, asked).pipe(Effect.map(Option.getOrNull), Effect.catch(toFailure))

    /** `unresolved_schedules`, only when there are any, so answers without them keep their shape. */
    const unresolvedOf = (at: Calendar.Located, asked: Calendar.DateRange) =>
      calendar.unresolved(at, asked).pipe(
        Effect.map((list) =>
          Arr.isReadonlyArrayNonEmpty(list) ? { unresolved_schedules: Arr.map(list, toToolUnresolved) } : {}
        ),
        Effect.catch(toFailure)
      )

    const upcomingTyped = (at: Calendar.Located, days: number, types?: ReadonlyArray<PickupType.KnownPickupTypeKey>) =>
      calendar.upcoming(at, { days, types: types === undefined ? undefined : Arr.map(types, PickupType.fromKey) }).pipe(
        Effect.catch(toFailure)
      )

    const upcoming = (at: Calendar.Located, days: number, types?: ReadonlyArray<PickupType.KnownPickupTypeKey>) =>
      Effect.map(upcomingTyped(at, days, types), Arr.map(toToolPickup))

    /**
     * `not_covered`, only when some days of the question are no collector's in Kliko, so other answers keep their
     * shape. A question whose days are all uncovered fails instead, as does one that needs today (the next
     * pickup) when today is: an answer then would read as "nothing is collected".
     */
    const coverageOf = Effect.fn("Handlers.coverageOf")(function*(
      at: Calendar.Located,
      range: Calendar.DateRange,
      needsToday: boolean
    ) {
      const gaps = yield* calendar.uncovered(at, range).pipe(Effect.catch(toFailure))
      const blocking = Arr.findFirst(gaps, (gap) =>
        (gap.days.from <= range.from && range.to <= gap.days.to) || (needsToday && gap.days.from <= range.from))
      if (Option.isSome(blocking)) {
        return yield* Effect.fail(failure(toToolUncovered(blocking.value).message, "Kliko has no days to give here."))
      }
      return Arr.isReadonlyArrayNonEmpty(gaps) ? { not_covered: Arr.map(gaps, toToolUncovered) } : {}
    })

    return {
      lookup_address: Effect.fn("Tools.lookup_address")(function*(args) {
        const { at, isDefault } = yield* resolve(args)
        return { address: toResolvedAddress(at), is_default: isDefault, ...collectorChange(at) }
      }),

      get_upcoming_pickups: Effect.fn("Tools.get_upcoming_pickups")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const asked = { from: today, to: PlainDate.addDays(today, args.days ?? 14) }
        const covered = yield* coverageOf(at, asked, false)
        const pickups = yield* upcoming(at, args.days ?? 14, args.types)
        return {
          address: label,
          today,
          pickups,
          ...covered,
          calendar_known_until: yield* knownUntil(at, asked),
          ...(yield* unresolvedOf(at, asked)),
          ...collectorChange(at),
          ...sourceOf(at)
        }
      }),

      get_pickups_on_date: Effect.fn("Tools.get_pickups_on_date")(function*(args) {
        const date = yield* decodeDate(args.date).pipe(
          Effect.mapError(() => failure(`"${args.date}" is not a date.`, "Use YYYY-MM-DD, e.g. 2027-01-02."))
        )
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        // A day no collector in Kliko holds fails: never "nothing is collected" that day.
        const asked = { from: date, to: date }
        yield* coverageOf(at, asked, false)
        const types = yield* calendar.on(at, date).pipe(Effect.catch(toFailure))
        const daysFromToday = PlainDate.daysBetween(today, date)
        return {
          address: label,
          date,
          pickups: Arr.map(types, (type) => toToolPickup({ date, type, daysFromToday })),
          calendar_known_until: yield* knownUntil(at, asked),
          ...(yield* unresolvedOf(at, asked)),
          ...collectorChange(at),
          ...sourceOf(at)
        }
      }),

      get_next_pickup: Effect.fn("Tools.get_next_pickup")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        // The next pickup needs today: if no collector in Kliko holds it, a later day is not "the next pickup".
        yield* coverageOf(at, { from: today, to: today }, true)
        const next = yield* calendar.next(at, args.type === undefined ? undefined : PickupType.fromKey(args.type)).pipe(
          Effect.catch(toFailure)
        )
        // The days up to the next pickup (or a year without one): the next collector is asked only if they reach it.
        const asked = {
          from: today,
          to: Option.getOrElse(Option.map(next, (p) => p.date), () => PlainDate.addDays(today, Calendar.MAX_RANGE_DAYS))
        }
        const covered = yield* coverageOf(at, asked, false)
        return {
          address: label,
          today,
          next: Option.getOrNull(Option.map(next, toToolPickup)),
          ...covered,
          calendar_known_until: yield* knownUntil(at, asked),
          ...(yield* unresolvedOf(at, asked)),
          ...collectorChange(at),
          ...sourceOf(at)
        }
      }),

      get_pickup_calendar: Effect.fn("Tools.get_pickup_calendar")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const days = Math.min((args.months ?? 3) * 31, Calendar.MAX_RANGE_DAYS)
        const asked = { from: today, to: PlainDate.addDays(today, days) }
        const covered = yield* coverageOf(at, asked, false)
        const pickups = yield* upcoming(at, days)
        // Pickups arrive sorted by date, so month groups come out in calendar order.
        const byMonth = Arr.groupBy(pickups, (pickup) => pickup.date.slice(0, 7))
        return {
          address: label,
          from: today,
          to: PlainDate.addDays(today, days),
          months: Arr.map(Record.toEntries(byMonth), ([month, list]) => ({ month, pickups: list })),
          ...covered,
          calendar_known_until: yield* knownUntil(at, asked),
          ...(yield* unresolvedOf(at, asked)),
          ...collectorChange(at),
          ...sourceOf(at)
        }
      }),

      get_bins_to_put_out: Effect.fn("Tools.get_bins_to_put_out")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        // Tonight and tomorrow: on a switch's last evening, tomorrow's collection is the next collector's.
        const asked = { from: today, to: PlainDate.addDays(today, 1) }
        const covered = yield* coverageOf(at, asked, false)
        const pickups = yield* upcomingTyped(at, 1)
        const where = (keep: (type: PickupType.PickupType) => boolean, day?: number) =>
          Arr.map(
            Arr.filter(pickups, (p) => keep(p.type) && (day === undefined || p.daysFromToday === day)),
            toToolPickup
          )
        const now = yield* PlainDate.nowLocalTime()
        const whereOut = (evening: boolean) =>
          Arr.map(
            Arr.filter(pickups, (p) =>
              PickupType.isKerbside(p.type) && p.daysFromToday === 1 && outTheEveningBefore(p) === evening),
            evening ? toTonight(now) : toToolPickup
          )
        return {
          address: label,
          today,
          ...sourceOf(at),
          ...covered,
          // Only what is known to go out at the door: never a drop-off truck, never an unmapped type,
          // and tonight only if the collector allows it out the evening before.
          put_out_tonight: whereOut(true),
          put_out_tomorrow: whereOut(false),
          collected_today: where(PickupType.isKerbside, 0),
          mobile_drop_off: where(PickupType.PickupType.guards.MobileDropOff),
          check_with_collector: where(PickupType.isUnverified),
          ...(yield* unresolvedOf(at, asked)),
          ...collectorChange(at)
        }
      })
    }
  })
)
