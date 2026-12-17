/**
 * The failures every collector shares. A provider keeps its own detailed
 * errors internally and maps them onto these at its boundary, so consumers
 * (the MCP server, the cache) handle one closed set whatever the provider.
 */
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
  reason: Schema.String
}) {
  /** `0000ZZ 1A-2`: the query as a person would write it. */
  get query(): string {
    const letter = this.houseLetter ?? ""
    const addition = this.addition === undefined ? "" : `-${this.addition}`
    return `${this.postCode} ${this.houseNumber}${letter}${addition}`
  }

  override get message(): string {
    return `${this.query} is an address in ${this.municipality}, but ${this.collector}'s calendar does not list it: ${this.reason}`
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

/** Input failed validation before any provider was asked. */
export class InvalidParameters extends Schema.TaggedError<InvalidParameters>()("InvalidParameters", {
  message: Schema.String
}) {}

/**
 * A collector could not answer. `transient` says whether asking again later
 * may succeed (an outage or a timeout), which is when the cache may serve a
 * stale answer instead. `detail` is for logs: it never contains an address.
 */
export class CollectorUnavailable extends Schema.TaggedError<CollectorUnavailable>()("CollectorUnavailable", {
  /** The collector's display name, e.g. `Twente Milieu`. */
  collector: Schema.String,
  transient: Schema.Boolean,
  detail: Schema.String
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
