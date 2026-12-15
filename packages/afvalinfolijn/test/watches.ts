/**
 * The judgements behind the live test's publication watches (Texel, Landsmeer),
 * pure so they are unit-tested apart from GSD (`watches.test.ts`). Counts in,
 * judgements out: never an address.
 */
import type { PublicationWatch } from "@kliko/pdok/testing"
import * as Option from "effect/Option"

/** What GSD lists for an address it knows exactly: how many days, and how many in December of the watched year. None: no exact row. */
export type Listed = Option.Option<{ readonly days: number; readonly december: number }>

/**
 * Landsmeer: published once GSD lists a December day of the missing year (published to its end, as the SDK
 * reads it). A home GSD knows exactly is judged even with no days left: GSD's window runs from today, so after
 * 31 December a home without next year's calendar lists none. A home GSD does not know has nothing to judge.
 */
export const landsmeer = (listed: Listed): PublicationWatch.Judgement =>
  Option.match(listed, { onNone: () => "unjudged", onSome: ({ december }) => (december > 0 ? "published" : "notYet") })

/** A control home in a municipality GSD serves: judged when GSD knows it exactly and lists days for it. */
export const servedControl = (listed: Listed): PublicationWatch.Judgement =>
  Option.match(listed, { onNone: () => "unjudged", onSome: ({ days }) => (days > 0 ? "notYet" : "unjudged") })

/** Texel: published once GSD knows a Texel address in any municipality; an empty answer is "not yet", judged only beside a control. */
export const texel = (municipalities: ReadonlyArray<number>): PublicationWatch.Judgement => (municipalities.length > 0 ? "published" : "notYet")

/** Texel's control: GSD knows a sampled Oosterhout address. */
export const knownControl = (municipalities: ReadonlyArray<number>): PublicationWatch.Judgement => (municipalities.length > 0 ? "notYet" : "unjudged")
