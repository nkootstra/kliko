/**
 * Tool handlers: pick the address (given, or the owner's default), ask the
 * `Calendar`, shape the answer. Every failure becomes a `ToolFailure` the
 * model can act on; provider payloads and stack traces never leave the Worker.
 */
import {
  Address,
  Calendar,
  PickupType,
  PlainDate,
  type ResolveError,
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
import { KlikoTools, type ResolvedAddress, type ToolFailure, type ToolPickup } from "./Tools.ts"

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
    days_from_today: pickup.daysFromToday
  }
}

export const toResolvedAddress = (at: Calendar.Located): ResolvedAddress => ({
  formatted: Address.format(at.address),
  collector: at.collector.name,
  street: at.address.street,
  house_number: at.address.houseNumber,
  house_letter: at.address.houseLetter,
  addition: at.address.addition,
  postcode: at.address.postCode,
  city: at.address.city
})

const failure = (error: string, hint?: string): ToolFailure => (hint === undefined ? { error } : { error, hint })

/**
 * Maps a calendar error to what the model sees. Exhaustive: a new error in
 * `@kliko/core` fails to compile here until it has a message.
 */
export const toToolFailure = (collectors: ReadonlyArray<{ readonly name: string }>) => (error: ResolveError): ToolFailure =>
  Match.valueTags(error, {
    InvalidParameters: (e) => failure(e.message, "Check the postcode (4 digits, 2 letters) and house number."),
    AddressNotFound: (e) =>
      failure(
        `No supported waste collector has an address for ${e.query}.`,
        `Check the postcode and house number. Supported collectors: ${Arr.join(Arr.map(collectors, (c) => c.name), ", ")}.`
      ),
    AmbiguousAddress: (e) =>
      failure(
        `Several addresses match: ${Arr.join(e.candidates, ", ")}.`,
        "Ask which one is meant and pass house_letter and/or addition (e.g. 12A-2 is house_letter A, addition 2)."
      ),
    CollectorUnavailable: (e) => failure(`${e.collector}'s calendar service is not answering right now.`, "Try again in a few minutes.")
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
    /**
     * Logs why a collector failed (its `detail` never holds an address) before
     * the model gets the short, actionable version.
     */
    const toFailure = (error: ResolveError) =>
      Match.valueTags(error, {
        CollectorUnavailable: (e) =>
          Effect.logWarning("collector unavailable", { collector: e.collector, transient: e.transient, detail: e.detail }),
        AddressNotFound: () => Effect.void,
        AmbiguousAddress: () => Effect.void,
        InvalidParameters: () => Effect.void
      }).pipe(Effect.andThen(Effect.fail(explain(error))))

    const resolve = Effect.fn("Handlers.resolve")(function*(args: AddressArgs) {
      const caller = yield* CurrentCaller
      const chosen = yield* chooseAddress(args, caller, settings.defaultAddress)
      const at = yield* calendar.resolve(chosen.input).pipe(Effect.catch(toFailure))
      return { at, isDefault: chosen.isDefault, label: Address.format(at.address) }
    })

    const upcoming = (at: Calendar.Located, days: number, types?: ReadonlyArray<PickupType.KnownPickupTypeKey>) =>
      calendar.upcoming(at, { days, types: types === undefined ? undefined : Arr.map(types, PickupType.fromKey) }).pipe(
        Effect.map(Arr.map(toToolPickup)),
        Effect.catch(toFailure)
      )

    return {
      lookup_address: Effect.fn("Tools.lookup_address")(function*(args) {
        const { at, isDefault } = yield* resolve(args)
        return { address: toResolvedAddress(at), is_default: isDefault }
      }),

      get_upcoming_pickups: Effect.fn("Tools.get_upcoming_pickups")(function*(args) {
        const { at, label } = yield* resolve(args)
        const pickups = yield* upcoming(at, args.days ?? 14, args.types)
        return { address: label, today: yield* PlainDate.today(), pickups }
      }),

      get_pickups_on_date: Effect.fn("Tools.get_pickups_on_date")(function*(args) {
        const date = yield* decodeDate(args.date).pipe(
          Effect.mapError(() => failure(`"${args.date}" is not a date.`, "Use YYYY-MM-DD, e.g. 2027-01-02."))
        )
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const types = yield* calendar.on(at, date).pipe(Effect.catch(toFailure))
        const daysFromToday = PlainDate.daysBetween(today, date)
        return { address: label, date, pickups: Arr.map(types, (type) => toToolPickup({ date, type, daysFromToday })) }
      }),

      get_next_pickup: Effect.fn("Tools.get_next_pickup")(function*(args) {
        const { at, label } = yield* resolve(args)
        const next = yield* calendar.next(at, args.type === undefined ? undefined : PickupType.fromKey(args.type)).pipe(
          Effect.catch(toFailure)
        )
        return { address: label, today: yield* PlainDate.today(), next: Option.getOrNull(Option.map(next, toToolPickup)) }
      }),

      get_pickup_calendar: Effect.fn("Tools.get_pickup_calendar")(function*(args) {
        const { at, label } = yield* resolve(args)
        const today = yield* PlainDate.today()
        const days = Math.min((args.months ?? 3) * 31, Calendar.MAX_RANGE_DAYS)
        const pickups = yield* upcoming(at, days)
        // Pickups arrive sorted by date, so month groups come out in calendar order.
        const byMonth = Arr.groupBy(pickups, (pickup) => pickup.date.slice(0, 7))
        return {
          address: label,
          from: today,
          to: PlainDate.addDays(today, days),
          months: Arr.map(Record.toEntries(byMonth), ([month, list]) => ({ month, pickups: list }))
        }
      }),

      get_bins_to_put_out: Effect.fn("Tools.get_bins_to_put_out")(function*(args) {
        const { at, label } = yield* resolve(args)
        const pickups = yield* upcoming(at, 1)
        return {
          address: label,
          today: yield* PlainDate.today(),
          put_out_tonight: Arr.filter(pickups, (p) => p.days_from_today === 1),
          collected_today: Arr.filter(pickups, (p) => p.days_from_today === 0)
        }
      })
    }
  })
)
