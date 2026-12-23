/**
 * When the live test's Amsterdam reminders are due, pure so they are
 * unit-tested apart from Amsterdam (`reminders.test.ts`). The key is read for
 * its expiry only and never returned or printed.
 */
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Arr from "effect/Array"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const DAY = 86_400_000

/** The dataset's tables on 23 December 2026: the one Kliko reads, and its acceptance copy. */
const KNOWN_TABLES: ReadonlyArray<string> = ["/afvalwijzer", "/acc_afvalwijzer"]

/** Tables the dataset describes beyond the known ones, from its OpenAPI paths: one may hold planned runs, real dates to compare with. */
export const newTables = (paths: ReadonlyArray<string>): ReadonlyArray<string> =>
  Arr.filter(paths, (path) => !path.endsWith("/{id}") && !Arr.contains(KNOWN_TABLES, path))

/**
 * Whether planned runs may be published: `due` when the dataset describes a new table or the withdrawn
 * `v2/planningen` answers again, `unjudged` when the description lacks the table Kliko reads or the old
 * table answers neither 200 nor 404.
 */
export const plannedRuns = (paths: ReadonlyArray<string>, oldTableStatus: number): PublicationWatch.Verdict =>
  oldTableStatus === 200 || newTables(paths).length > 0
    ? "due"
    : Arr.contains(paths, "/afvalwijzer") && oldTableStatus === 404
    ? "notYet"
    : "unjudged"

/** Even/odd weeks are known for five more days or fewer (or not at all: `daysLeft` below 0). */
export const parityDue = (daysLeft: number): boolean => daysLeft <= 5

/** The key's expiry, as the reminder reads it: `skip` (no key, outside CI: the table is open without one), or a verdict. */
export interface KeyReading {
  readonly verdict: PublicationWatch.Verdict | "skip"
  readonly daysLeft: Option.Option<number>
  /** Fixed wording for "could not judge"; never the key. */
  readonly reason: string
}

const Payload = Schema.fromJsonString(Schema.Struct({ exp: Schema.Number }))

/**
 * - no key outside CI: skip;
 * - no key in CI (`inCi`): could not judge, since the nightly check is meant to run with it;
 * - a key whose `exp` claim cannot be read: could not judge, since it could expire unseen;
 * - otherwise due within 30 days of its expiry.
 */
export const keyExpiry = (key: string, inCi: boolean, nowMillis: number): KeyReading => {
  if (key === "") {
    return inCi
      ? { verdict: "unjudged", daysLeft: Option.none(), reason: "AMSTERDAM_API_KEY is empty in CI" }
      : { verdict: "skip", daysLeft: Option.none(), reason: "" }
  }
  const payload = Schema.decodeUnknownOption(Payload)(Buffer.from(key.split(".")[1] ?? "", "base64url").toString("utf8"))
  return Option.match(payload, {
    onNone: () => ({ verdict: "unjudged", daysLeft: Option.none(), reason: "AMSTERDAM_API_KEY is set but its expiry (the JWT's exp claim) cannot be read" }),
    onSome: ({ exp }) => {
      const daysLeft = Math.floor((exp * 1000 - nowMillis) / DAY)
      return { verdict: daysLeft <= 30 ? "due" : "notYet", daysLeft: Option.some(daysLeft), reason: "" }
    }
  })
}
