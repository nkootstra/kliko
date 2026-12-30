/**
 * The failures every collector shares. A provider keeps its own detailed
 * errors internally and maps them onto these at its boundary, so consumers
 * (the MCP server, the cache) handle one closed set whatever the provider.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { PendingStart } from "./Municipality.ts"

/** No collector knows an address for this query. */
export class AddressNotFound extends Schema.TaggedError<AddressNotFound>()("AddressNotFound", {
  postCode: Schema.String,
  houseNumber: Schema.String,
  houseLetter: Schema.optionalKey(Schema.String),
  addition: Schema.optionalKey(Schema.String)
}) {
  /** `0000ZZ 1A-2`: the query as a person would write it. */
  get query(): string {
    const letter = this.houseLetter ?? ""
    const addition = this.addition === undefined ? "" : `-${this.addition}`
    return `${this.postCode} ${this.houseNumber}${letter}${addition}`
  }

  override get message(): string {
    return `No address found for ${this.query}`
  }
}

/**
 * A real address (an exact match in the national address register) that the
 * collector's calendar does not list, in a municipality where the collector
 * lists only some addresses (`Coverage.unlisted`). `reason` is the collector's
 * own explanation (neighbourhood containers with no fixed days, a business),
 * and Kliko does not know which applies. Never "not found" (the address
 * exists) and never "no pickups" (Kliko does not know how it is collected).
 * With `unit`, the address is a unit Kliko never asks the collector for
 * (`Unlisted.unitReason`): the calendar may well list it, so the message never
 * says it does not.
 */
export class NotListed extends Schema.TaggedError<NotListed>()("NotListed", {
  postCode: Schema.String,
  houseNumber: Schema.String,
  houseLetter: Schema.optionalKey(Schema.String),
  addition: Schema.optionalKey(Schema.String),
  /** The municipality's name, e.g. `Rotterdam`. */
  municipality: Schema.String,
  /** The collector's display name. */
  collector: Schema.String,
  reason: Schema.String,
  /** A unit Kliko does not ask the collector for, with the collector's `unitReason`. */
  unit: Schema.optionalKey(Schema.Boolean)
}) {
  /** `0000ZZ 1A-2`: the query as a person would write it. */
  get query(): string {
    const letter = this.houseLetter ?? ""
    const addition = this.addition === undefined ? "" : `-${this.addition}`
    return `${this.postCode} ${this.houseNumber}${letter}${addition}`
  }

  private get clause(): string {
    return this.unit === true
      ? `${this.query} is an address in ${this.municipality}, but Kliko does not answer for this unit from ${this.collector}'s calendar`
      : `${this.query} is an address in ${this.municipality}, but ${this.collector}'s calendar does not list it`
  }

  /** The first sentence a person reads: the calendar does not list it, or, for a unit, that Kliko does not answer for it. */
  get lead(): string {
    return `${this.clause}.`
  }

  override get message(): string {
    return `${this.clause}: ${this.reason}`
  }
}

/**
 * The query matches several units (`12A-1`, `12A-2`, …) and none exactly.
 * `candidates` lists them as `12A-1` style suffixes so a caller can ask which.
 */
export class AmbiguousAddress extends Schema.TaggedError<AmbiguousAddress>()("AmbiguousAddress", {
  postCode: Schema.String,
  houseNumber: Schema.String,
  candidates: Schema.Array(Schema.String)
}) {
  override get message(): string {
    return `${this.postCode} ${this.houseNumber} matches several addresses: ${this.candidates.join(", ")}`
  }
}

/** A part of an address a person types (`Address.AddressInput`). */
export const AddressField = Schema.Literals(["postCode", "houseNumber", "houseLetter", "addition"])
export type AddressField = typeof AddressField.Type

/** Input failed validation before any provider was asked. */
export class InvalidParameters extends Schema.TaggedError<InvalidParameters>()("InvalidParameters", {
  message: Schema.String,
  /** The part of an address that is wrong, when an address was checked (`Address.toQuery`), so callers can name it in their own terms. */
  field: Schema.optionalKey(AddressField)
}) {}

/**
 * Why a collector or the address register could not answer, as one closed
 * set, so consumers (the MCP wording, logs, the smoke and live tests) branch
 * on it instead of on `detail` text. Only kinds a consumer acts on:
 *
 * - `timeout`, `network`: no (whole) response. Always transient.
 * - `rateLimited`: HTTP 429. Always transient.
 * - `upstreamError`: HTTP 5xx or 408. Always transient.
 * - `refused`: any other HTTP status, or the upstream's own "no" (a rejected
 *   request, an API key refused or required). Never transient.
 * - `unreadable`: an answer the SDK could not read (a contract change). Never
 *   transient.
 * - `noDays`: an address the upstream knows, with no day and no way to tell
 *   "no pickups" from "not published". Transient as the SDK says.
 * - `notPublished`: the upstream says no day is published for the address
 *   yet. Never transient.
 * - `tooManyAddresses`: more addresses under the postcode than the register
 *   is read for. Never transient.
 * - `switchedOff`: Kliko does not ask this collector here (its configuration).
 *   Never transient.
 * - `outOfArea`: the upstream places the address in a municipality the
 *   collector does not serve. Never transient.
 * - `addressGone`: the upstream no longer knows an address it found before
 *   (its lookup knew it, the calendar does not). Never transient.
 * - `waitedTooLong`: a lookup shared with another request did not finish in
 *   time. Always transient.
 * - `unitUnclear`: the upstream gives a unit (a letter or an addition) other
 *   days than its bare house number, and Kliko cannot tell which apply. Never
 *   transient. Never "not found" and never "no pickups": the resident asks the
 *   municipality or collector itself.
 */
export const FailureReason = Schema.Literals([
  "timeout",
  "network",
  "rateLimited",
  "upstreamError",
  "refused",
  "unreadable",
  "noDays",
  "notPublished",
  "tooManyAddresses",
  "switchedOff",
  "outOfArea",
  "waitedTooLong",
  "addressGone",
  "unitUnclear"
])
export type FailureReason = typeof FailureReason.Type

/**
 * Whether a failure of this kind is transient, as {@link FailureReason} documents it: always (an outage, a rate limit,
 * a shared lookup that ran late) or never; none for `noDays`, which the SDK decides (BurgerPortaal's empty calendar is
 * lasting, Reinis's missing data is not). Every `CollectorUnavailable` and `LocatorUnavailable` agrees with it.
 */
export const transientOf = (reason: FailureReason): Option.Option<boolean> =>
  reason === "noDays"
    ? Option.none()
    : Option.some(reason === "timeout" || reason === "network" || reason === "rateLimited" || reason === "upstreamError" || reason === "waitedTooLong")

/**
 * A collector could not answer. `transient` says whether asking again later
 * may succeed (an outage or a timeout), which is when the cache may serve a
 * stale answer instead. `reason` says what kind of failure it was;
 * `detail` is for people reading logs: it never contains an address.
 */
export class CollectorUnavailable extends Schema.TaggedError<CollectorUnavailable>()("CollectorUnavailable", {
  /** The collector's display name, e.g. `Twente Milieu`. */
  collector: Schema.String,
  transient: Schema.Boolean,
  /** What kind of failure: consumers branch on this, never on `detail`. */
  reason: FailureReason,
  detail: Schema.String,
  /**
   * What the SDK found wrong with an answer it could not read (`UpstreamDecodeError.issue`): its own fixed wording,
   * or a schema path of declared fields, never a value. Only the live check prints it, to tell such failures
   * apart; it is not in `detail`, `message`, a tool's answer, a log line or the cache.
   */
  issue: Schema.optionalKey(Schema.String)
}) {
  override get message(): string {
    return `${this.collector} could not answer: ${this.detail}`
  }
}

/**
 * The address exists, but no registered collector answers for its
 * municipality. `reason` is set when Kliko knows the municipality and left it
 * out on purpose (for example: the schedule is only published as a PDF).
 */
export class NotCovered extends Schema.TaggedError<NotCovered>()("NotCovered", {
  postCode: Schema.String,
  /** The municipality's name, e.g. `Haaksbergen`. */
  municipality: Schema.String,
  /** Who collects there, when known. */
  collector: Schema.optionalKey(Schema.String),
  /**
   * `collector` was to start there on a known day but is switched off: the
   * day is kept so the answer never says it collects there before then.
   */
  starts: Schema.optionalKey(PendingStart),
  reason: Schema.optionalKey(Schema.String),
  /**
   * `collector` starts there later and could not answer when the address was
   * looked up: `true` for a short outage (the days from its first day are
   * worth asking for again shortly), `false` for a lasting one (an answer Kliko
   * cannot read). Absent when Kliko does not answer for it at all (switched
   * off, not proven).
   */
  transient: Schema.optionalKey(Schema.Boolean)
}) {
  override get message(): string {
    return `Kliko does not cover ${this.municipality} (${this.postCode})${this.reason === undefined ? "" : `: ${this.reason}`}`
  }
}

/**
 * The address register that tells which municipality a postcode is in could
 * not answer. Without it Kliko does not know which collector to ask, and it
 * never guesses by asking them all. `detail` never contains an address.
 */
export class LocatorUnavailable extends Schema.TaggedError<LocatorUnavailable>()("LocatorUnavailable", {
  /** The register's display name, e.g. `PDOK`. */
  locator: Schema.String,
  transient: Schema.Boolean,
  /** What kind of failure: consumers branch on this, never on `detail`. */
  reason: FailureReason,
  detail: Schema.String
}) {
  override get message(): string {
    return `${this.locator} could not answer: ${this.detail}`
  }
}

/** Why an address could not be resolved. */
export type ResolveError =
  | InvalidParameters
  | AddressNotFound
  | NotListed
  | AmbiguousAddress
  | NotCovered
  | CollectorUnavailable
  | LocatorUnavailable

/** Why a calendar question could not be answered. */
export type CalendarError = InvalidParameters | CollectorUnavailable
