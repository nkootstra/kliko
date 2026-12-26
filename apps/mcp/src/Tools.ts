/**
 * The MCP tool surface: names, parameters (each with a description, since a
 * model reads them), results and annotations. Handlers live in Handlers.ts.
 */
import { FailureReason, PickupType, UnresolvedReason } from "@kliko/core"
import { Tool, Toolkit } from "effect/ai"
import * as Schema from "effect/Schema"
import { Admission, CurrentCaller } from "./Caller.ts"

const described = <S extends Schema.Top>(schema: S, description: string) => schema.annotate({ description })

/** Address parameters shared by every tool. All optional: the owner has a default. */
export const AddressParams = {
  postcode: Schema.optionalKey(
    described(
      Schema.String,
      "Dutch postcode, e.g. \"1234AB\" (a space is fine). Required unless this connection has a default address."
    )
  ),
  house_number: Schema.optionalKey(
    described(
      // A whole number or a string of digits, as @kliko/core's HouseNumber takes them: never 1.5, NaN or Infinity.
      Schema.Union([
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99999 })),
        Schema.String.check(
          Schema.isPattern(/^\s*[1-9]\d{0,4}\s*$/u, { expected: "a house number made of digits, like 12 (a letter goes in house_letter)" })
        )
      ]),
      "House number, digits only, e.g. 12. Required with postcode."
    )
  ),
  house_letter: Schema.optionalKey(
    described(Schema.String, "House letter if the address has one, e.g. \"A\" for 12A. Leave out otherwise.")
  ),
  addition: Schema.optionalKey(
    described(Schema.String, "Unit addition after a dash, e.g. \"2\" for 12A-2. Only needed when asked to choose a unit.")
  )
}

const PickupTypeKey = PickupType.KnownPickupTypeKey

const ToolPickup = Schema.Struct({
  date: described(Schema.String, "Collection day, YYYY-MM-DD, Europe/Amsterdam"),
  weekday: Schema.String,
  type: described(
    Schema.String,
    "GREY, GREEN, PAPER, TREE, PACKAGES, GREY_PACKAGES, BRANCHES, TEXTILE, MOBILE_DROP_OFF, or the collector's own name " +
      "for another type (a kerbside collection when dutch_name is set, otherwise one Kliko can't classify)"
  ),
  label: described(Schema.String, "What goes in that collection, in English"),
  dutch_name: described(
    Schema.NullOr(Schema.String),
    "The Dutch term for this collection, e.g. restafval or gft. Quote it exactly; never translate or respell it. " +
      "null for a type Kliko does not know"
  ),
  days_from_today: Schema.Int,
  put_out: Schema.optionalKey(described(
    Schema.String,
    "The collector's own instruction for putting this collection out (Dutch), e.g. when and where. Quote it as is. " +
      "Absent when the collector gives none: then it goes out the evening before, as usual. In put_out_tonight, a " +
      "collection without the collector's own instruction carries a note in English saying so"
  )),
  put_out_from: Schema.optionalKey(described(
    Schema.String,
    "The earliest time (HH:MM, Dutch time) the collector allows this out, when it states one time for everyone"
  )),
  not_before_now: Schema.optionalKey(described(
    Schema.Boolean,
    "true when it is now earlier than put_out_from: tell the resident to put it out from that time, not now"
  ))
})
export type ToolPickup = typeof ToolPickup.Type

const KnownUntil = described(
  Schema.NullOr(Schema.String),
  "The last pickup date (YYYY-MM-DD) Kliko knows for this address, from two months back through a year ahead. When " +
    "the collector hands over (see collector_change), the next collector's last listed pickup if this question " +
    "reached its days and Kliko answers for it, else the handover's last day. When a collector that starts later " +
    "cannot be reached, the day before its first day (see unavailable). Kliko knows no pickup after it, and the " +
    "collector may not have published its calendar further yet, so a later day is not known to have no pickup. " +
    "It can be before today: the last listed pickup has passed and the next calendar may not be published yet " +
    "(often around the turn of the year). " +
    "null: no kerbside pickups are listed for this address in the past two months or the coming year: often flats that use shared " +
    "containers, but early in the year also a home whose collector no longer lists last year and has not published this year yet. " +
    "In January, where the collector keeps no history across New Year, such a home has an unresolved schedule " +
    "empty_in_january instead: Kliko does not know, so never say nothing is collected"
)

const ToolUnresolved = Schema.Struct({
  type: Schema.String,
  label: Schema.String,
  dutch_name: Schema.NullOr(Schema.String),
  reason: described(
    UnresolvedReason,
    "start_date_unknown: a recurring schedule whose start week the collector does not publish; " +
      "rule_not_understood: a rule Kliko cannot read reliably; " +
      "not_published: the collector lists the collection but has not published its days yet; " +
      "no_days_published: the collector's own calendar knows the address but publishes no collection days for it, " +
      "so Kliko does not know whether or how it is collected (never say nothing is collected); " +
      "empty_in_january: in January the collector lists no day at all for this address, and Kliko does not know " +
      "whether its days are not published yet or the home has no kerbside collection (never say nothing is collected); " +
      "no_bin_day_confirmed: Kliko can confirm no regular bin day ahead for this address (other listed days are in pickups), " +
      "and does not know whether its bin days are not published yet or the home has no kerbside bins (never say nothing goes out); " +
      "no_further_days: the collector's calendar runs on past the last day it lists for this collection, if it lists any " +
      "(a day that may fall outside this answer), and Kliko does not know whether it goes on after it (never say it is no longer collected)"
  ),
  message: Schema.String
})
export type ToolUnresolved = typeof ToolUnresolved.Type

/** Present only when the collector lists a collection here that Kliko cannot date. */
const UnresolvedSchedules = Schema.optionalKey(described(
  Schema.Array(ToolUnresolved),
  "Collections the collector lists for this address whose days Kliko cannot work out. They exist, so never say " +
    "there is no such collection, and never guess a day for them: name each (dutch_name) and tell the resident to " +
    "check the collector's own calendar for it. The pickups shown are complete for every other type"
))

/** Present for collectors with a source line: Amsterdam's open data (its licence asks for credit), Rd4's platform, DeAfvalApp, Afvalinfolijn, Irado, Reinis, Omrin and Avri (its terms). */
const Source = Schema.optionalKey(
  described(Schema.String, "Where the data comes from, as the collector is credited. Mention it when you show the dates")
)

/**
 * What kind of failure left Kliko without an answer (`FailureReason` in `@kliko/core`): present only where a
 * collector or the address register could not answer, or Kliko's guest limit refused the call (`rateLimited`). For
 * programs reading the output (Kliko's own smoke test); `message` and `error` stay what to tell the resident.
 */
const Reason = Schema.optionalKey(described(
  FailureReason,
  "What kind of failure this is, for programs: timeout, network, rateLimited, upstreamError, refused, unreadable, " +
    "noDays, notPublished, tooManyAddresses, switchedOff, outOfArea, addressGone, unitUnclear or waitedTooLong. reason may gain " +
    "values over time; clients should treat an unknown value as a general failure. Tell the resident what message " +
    "or error says, not this"
))

const ToolGap = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  message: Schema.String,
  /** Only on an `unavailable` gap. */
  reason: Reason
})
export type ToolGap = typeof ToolGap.Type

/** Present only when some days of the question are no collector's in Kliko. */
const NotCoveredDays = Schema.optionalKey(described(
  Schema.Array(ToolGap),
  "Days of this question Kliko has no data for: before a collector starts here, or after one stops (another " +
    "collector, one that did not find the address, or one whose calendar does not list it). Never say nothing is collected on them; tell the resident as " +
    "message says"
))

/** Present only when a collector that holds some days of the question could not answer for them. */
const UnavailableDays = Schema.optionalKey(described(
  Schema.Array(ToolGap),
  "Days of this question Kliko has no data for: the collector that holds them could not be reached, or Kliko cannot " +
    "read its calendar for this address. The other days are answered. Never say nothing is collected on them; ask " +
    "again in a few minutes only when message says so, otherwise do as message says"
))

/** Present only where the collector's calendar lists some addresses or collections only (Rotterdam: homes with their own bins). */
const PartialCalendar = Schema.optionalKey(described(
  Schema.String,
  "The collector's calendar here leaves some collections out (they go to neighbourhood containers, or local clubs " +
    "collect them, say): what it leaves out and where to look instead. A type not in pickups is not \"not collected\": " +
    "tell the resident as this says whenever they ask about a type, a day or a week, also when nothing is coming up"
))

/** Present only when the collector hands this address's municipality over on a known day. */
const CollectorChange = Schema.optionalKey(described(
  Schema.String,
  "The collector changes on a known day: who collects from then, and whether Kliko answers for them from that day; " +
    "or this collector starts here on a known day, and Kliko has no data before it. Tell the resident when it " +
    "matters to the question (pickups near that day). Days Kliko has no data for are listed in not_covered"
))

const ResolvedAddress = Schema.Struct({
  formatted: Schema.String,
  collector: described(
    Schema.NullOr(Schema.String),
    "Who collects waste at this address today, e.g. Twente Milieu. Before a collector starts here (see " +
      "collector_change), the one collecting until then; null when Kliko does not know who that is"
  ),
  source: Source,
  street: Schema.String,
  house_number: Schema.String,
  house_letter: Schema.NullOr(Schema.String),
  addition: Schema.NullOr(Schema.String),
  postcode: Schema.String,
  city: Schema.String
})
export type ResolvedAddress = typeof ResolvedAddress.Type

/** A tool failure the model can act on. Never contains upstream payloads. */
export const ToolFailure = Schema.Struct({
  error: Schema.String,
  hint: Schema.optionalKey(Schema.String),
  /** Only when a collector or the address register could not answer (one kind, if several did), or the guest limit refused the call. */
  reason: Reason
})
export type ToolFailure = typeof ToolFailure.Type

/**
 * A tool's parameters. Tools are strict (Tool.Strict): a misnamed parameter, say `types` for get_next_pickup's
 * `type`, is refused with the allowed names, never dropped to answer for another bin.
 */
const parameters = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({
    messageUnexpectedKey: `Unknown parameter. This tool takes only ${Object.keys(fields).join(", ")}`
  })

const common = {
  failure: ToolFailure,
  failureMode: "error" as const,
  dependencies: [CurrentCaller, Admission]
}

export const LookupAddress = Tool.make("lookup_address", {
  description:
    "Check that a supported waste collector serves an address, and return the address as that collector knows it. Use it to confirm an address before asking about pickups.",
  parameters: parameters(AddressParams),
  success: Schema.Struct({
    address: ResolvedAddress,
    is_default: Schema.Boolean,
    collector_change: CollectorChange,
    partial_calendar: PartialCalendar
  }),
  ...common
}).annotate(Tool.Title, "Look up address")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Strict, true)

export const GetUpcomingPickups = Tool.make("get_upcoming_pickups", {
  description:
    "List waste collections from today through the next N days, soonest first. Use for \"when is the next pickup\" or \"what is collected this week\". " +
      "After calendar_known_until Kliko knows no pickup and the next calendar may not be published yet, so a day " +
      "there is not known to be free of pickups: never say nothing is collected then.",
  parameters: parameters({
    ...AddressParams,
    days: Schema.optionalKey(
      described(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 366 }))), "How many days ahead, 0-366. Default 14.")
    ),
    types: Schema.optionalKey(described(Schema.Array(PickupTypeKey), "Only these types. Default: all."))
  }),
  success: Schema.Struct({
    address: Schema.String,
    today: Schema.String,
    pickups: Schema.Array(ToolPickup),
    calendar_known_until: KnownUntil,
    unresolved_schedules: UnresolvedSchedules,
    not_covered: NotCoveredDays,
    unavailable: UnavailableDays,
    collector_change: CollectorChange,
    partial_calendar: PartialCalendar,
    source: Source
  }),
  ...common
}).annotate(Tool.Title, "Upcoming pickups")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Strict, true)

export const GetPickupsOnDate = Tool.make("get_pickups_on_date", {
  description:
    "What is collected on one specific day. After calendar_known_until Kliko knows no pickup and the next calendar " +
    "may not be published yet, so an empty day there is not known to be free of pickups: say Kliko knows no " +
    "collection that day and to check with the collector, never that nothing is collected.",
  parameters: parameters({
    ...AddressParams,
    date: described(Schema.String, "The day, YYYY-MM-DD (Europe/Amsterdam).")
  }),
  success: Schema.Struct({
    address: Schema.String,
    date: Schema.String,
    pickups: Schema.Array(ToolPickup),
    calendar_known_until: KnownUntil,
    unresolved_schedules: UnresolvedSchedules,
    not_covered: NotCoveredDays,
    unavailable: UnavailableDays,
    collector_change: CollectorChange,
    partial_calendar: PartialCalendar,
    source: Source
  }),
  ...common
}).annotate(Tool.Title, "Pickups on a date")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Strict, true)

export const GetNextPickup = Tool.make("get_next_pickup", {
  description:
    "The next collection of one type (e.g. when does the grey bin go next), or of any type. After " +
    "calendar_known_until Kliko knows no pickup and the next calendar may not be published yet, so the time after " +
    "it is not known to be free of pickups: if next is null, say Kliko knows no later one and to check with the " +
    "collector, never that nothing is collected.",
  parameters: parameters({
    ...AddressParams,
    type: Schema.optionalKey(described(PickupTypeKey, "GREY (residual), GREEN (garden/food), PAPER, TREE (Christmas trees), PACKAGES (plastic/metal/cartons), " +
          "GREY_PACKAGES (residual and packaging in one bin), BRANCHES, TEXTILE, MOBILE_DROP_OFF (a truck to bring waste to). Default: any."))
  }),
  success: Schema.Struct({
    address: Schema.String,
    today: Schema.String,
    next: described(
      Schema.NullOr(ToolPickup),
      "The next pickup. null: none in the days answered; see unresolved_schedules (collections Kliko cannot date: " +
        "never say nothing is collected), not_covered and unavailable"
    ),
    calendar_known_until: KnownUntil,
    unresolved_schedules: UnresolvedSchedules,
    not_covered: NotCoveredDays,
    unavailable: UnavailableDays,
    collector_change: CollectorChange,
    partial_calendar: PartialCalendar,
    source: Source
  }),
  ...common
}).annotate(Tool.Title, "Next pickup")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Strict, true)

export const GetPickupCalendar = Tool.make("get_pickup_calendar", {
  description:
    "The full collection calendar for the coming months, grouped by month. After calendar_known_until Kliko knows " +
    "no pickup and the next calendar may not be published yet, so an empty month there is not known to be free of " +
    "pickups: never say nothing is collected then.",
  parameters: parameters({
    ...AddressParams,
    months: Schema.optionalKey(
      described(Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 12 }))), "How many months ahead, 1-12. Default 3.")
    )
  }),
  success: Schema.Struct({
    address: Schema.String,
    from: Schema.String,
    to: Schema.String,
    months: Schema.Array(Schema.Struct({ month: Schema.String, pickups: Schema.Array(ToolPickup) })),
    calendar_known_until: KnownUntil,
    unresolved_schedules: UnresolvedSchedules,
    not_covered: NotCoveredDays,
    unavailable: UnavailableDays,
    collector_change: CollectorChange,
    partial_calendar: PartialCalendar,
    source: Source
  }),
  ...common
}).annotate(Tool.Title, "Pickup calendar")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Strict, true)

export const GetBinsToPutOut = Tool.make("get_bins_to_put_out", {
  description:
    "Which bins to put at the curb tonight for tomorrow's collection, plus anything collected today. Use for \"which bin goes out tonight?\". " +
      "If tomorrow is in not_covered or unavailable, say what its message says. Otherwise, if calendar_known_until is " +
      "not null and before tomorrow, no collection is listed for tomorrow and the last one Kliko knows is on " +
      "calendar_known_until: the next calendar may not be published yet, so tell the resident to check with the " +
      "collector, and never say flatly that nothing is collected tomorrow.",
  parameters: parameters(AddressParams),
  success: Schema.Struct({
    address: Schema.String,
    today: Schema.String,
    source: Source,
    put_out_tonight: Schema.Array(ToolPickup),
    put_out_tomorrow: described(
      Schema.Array(ToolPickup),
      "Collected tomorrow, but the collector allows it out only on the day itself (bags in the morning, say): not " +
        "tonight. Tell the resident to put it out tomorrow as put_out says"
    ),
    collected_today: Schema.Array(ToolPickup),
    calendar_known_until: KnownUntil,
    mobile_drop_off: described(
      Schema.Array(ToolPickup),
      "Today or tomorrow, a truck parks nearby where the resident can bring waste. Not a bin to put out"
    ),
    check_with_collector: described(
      Schema.Array(ToolPickup),
      "Today or tomorrow, something the collector lists under its own name that Kliko can't classify: it may be a " +
        "bin to put out or something to bring in. Name it as the collector does and tell the resident to check with the collector"
    ),
    unresolved_schedules: UnresolvedSchedules,
    not_covered: NotCoveredDays,
    unavailable: UnavailableDays,
    collector_change: CollectorChange,
    partial_calendar: PartialCalendar
  }),
  ...common
}).annotate(Tool.Title, "Bins to put out")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Strict, true)

export const KlikoTools = Toolkit.make(
  LookupAddress,
  GetUpcomingPickups,
  GetPickupsOnDate,
  GetNextPickup,
  GetPickupCalendar,
  GetBinsToPutOut
)
