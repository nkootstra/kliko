/**
 * Which provider platforms Kliko answers from. All are on unless named in
 * `KLIKO_DISABLED_PROVIDERS` (comma-separated, e.g. `deafvalapp,rd4`), read
 * once when the Worker is built. A switched-off platform's municipalities are
 * answered as "not covered" with {@link PAUSED}: no request reaches it and
 * no cached answer is served for it. An unknown name fails the deploy rather
 * than silently leaving a platform on.
 */
import * as Arr from "effect/Array"
import * as Config from "effect/Config"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { optionalString } from "./Settings.ts"

/** The provider platforms, by the package name each SDK lives in. */
export const Provider = Schema.Literals([
  "ximmio",
  "opzet",
  "mijnafvalwijzer",
  "rova",
  "circulus",
  "amsterdam",
  "rd4",
  "deafvalapp",
  "afvalinfolijn",
  "irado",
  "reinis",
  "burgerportaal",
  "omrin",
  "mijnafvalhulp",
  "icalendar",
  "montferland",
  "straatbeeld",
  "klikogroep"
])
export type Provider = typeof Provider.Type

/** One name in the list: spaces around it are ignored, the spelling is not. */
const ProviderName = Schema.Trim.pipe(Schema.decodeTo(Provider))

/**
 * Why a municipality whose platform is switched off is not covered. The tool
 * answer reads "Blink collects in Helmond, but Kliko does not answer for it: …"
 * and points to the collector's own calendar.
 */
export const PAUSED = "Kliko has paused answers from this collector for now."

/**
 * `KLIKO_DISABLED_PROVIDERS`: blank or unset is none (CI passes an unset variable as an
 * empty string); otherwise every comma-separated name must be a {@link Provider}.
 */
export const disabled: Config.Config<ReadonlyArray<Provider>> = optionalString("KLIKO_DISABLED_PROVIDERS").pipe(
  Config.flatMap(Option.match({
    onNone: () => Config.succeed<ReadonlyArray<Provider>>([]),
    onSome: () => Config.Array(ProviderName, "KLIKO_DISABLED_PROVIDERS").pipe(Config.map(Arr.dedupe))
  }))
)

/**
 * `KLIKO_COALESCE_LOADS`: whether concurrent questions about the same thing share one in-flight load
 * (`ResponseCache`'s `coalesce`). On unless set to a false value (`false`, `off`, `no`, `0`); blank or unset is on.
 * The owner's kill switch: a repository variable, read when the Worker is built, so it takes effect on the next
 * deploy without a code change.
 */
export const coalesceLoads: Config.Config<boolean> = optionalString("KLIKO_COALESCE_LOADS").pipe(
  Config.flatMap(Option.match({
    onNone: () => Config.succeed(true),
    onSome: () => Config.Boolean("KLIKO_COALESCE_LOADS")
  }))
)

/** The values that switch {@link precache} on. Any other value, `off` included, leaves it off. */
const PRECACHE_ON: ReadonlyArray<string> = ["on", "true", "yes", "1"]

/**
 * `KLIKO_PRECACHE`: whether a calendar answered from the cache while getting old is read again after the answer
 * (`Precache.ts`). On only for `on`, `true`, `yes` or `1` (any case). Unset, blank, `off` and any other value are
 * off and never fail the deploy: a typo leaves the Worker as it was. Read when the Worker is built.
 */
export const precache: Config.Config<boolean> = optionalString("KLIKO_PRECACHE").pipe(
  Config.map(Option.match({
    onNone: () => false,
    onSome: (value) => Arr.contains(PRECACHE_ON, value.toLowerCase())
  }))
)
