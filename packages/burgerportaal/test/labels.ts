/**
 * The live test's own tables (never the SDK's): which unmapped codes it accepts as "check with your collector",
 * and the portal's stream names as Kliko names them. `labels.test.ts` checks them offline.
 */

/** Codes no rule maps, seen and accepted as "check with your collector". */
export const KNOWN_UNMAPPED: ReadonlyArray<string> = [
  // RMN: shown as "Kerstboom" on its portal; no RMN page describes the code (see VERIFICATION.md, "RMN").
  "Kerstboom",
  // RMN, Houten from 2027: the portal names this code's days "Restafval HoogBouw" (live run of 17 December 2026,
  // 52 of 52 days). High-rise residual waste: Houten's Afvalstoffenverordening 2024 has households with
  // underground collection put their biowaste in with residual waste
  // (https://zoek.officielebekendmakingen.nl/gmb-2024-127288.pdf), so it is a container or a combined stream, not
  // a grey bin. It stays unmapped until RMN describes it (see VERIFICATION.md, "RMN").
  "RESTHB",
  // Groningen: small chemical waste, handed in at listed addresses (CVDR731221 art. 6.4), and Christmas
  // trees; no source says either is collected at the door (see VERIFICATION.md, "Gemeente Groningen").
  "KCA",
  "KERSTBOMEN",
  // BAT and Breda: the portal's "Kerstbomen"; no Tilburg, Breda, Altena or Moerdijk rule says the trees are collected
  // at the door (see VERIFICATION.md, "BAT" and "Gemeente Breda"), so Kliko shows it under that name as "check with
  // your collector".
  "Kerstbomen",
  // BAR-Afvalbeheer: the portal's "Mobiel afvalaanbiedstation (zie afvalwijzer)"; no rule of Barendrecht, Albrandswaard
  // or Ridderkerk says where or when it stands (see VERIFICATION.md, "BAR-Afvalbeheer").
  "Mobiel afvalaanbiedstation"
]

/**
 * The codes an organisation's run accepts unmapped, where it has its own list: an organisation here must have each of
 * its dated codes looked at, never passed because another organisation's code of the same name is accepted. Leiden
 * accepts none: every code it dates is mapped, or the run fails.
 */
export const KNOWN_UNMAPPED_BY: Readonly<Record<string, ReadonlyArray<string>>> = {
  "gemeente-leiden": []
}

/** The codes `collector`'s run accepts unmapped: its own list, else {@link KNOWN_UNMAPPED}, unchanged for the others. */
export const knownUnmapped = (collector: string): ReadonlyArray<string> => KNOWN_UNMAPPED_BY[collector] ?? KNOWN_UNMAPPED

/**
 * The portal's stream names as Kliko names them, per collector: the oracle's own table, not the
 * SDK's. Each admission adds its organisation's row from the portal's own names.
 */
export const ORACLE_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // Breda's portal (for Breda, Altena and Moerdijk): its Christmas trees under the portal's name, as "check with your
  // collector".
  "gemeente-breda": {
    Restafval: "GREY",
    "Groente, fruit, tuinafval en etensresten": "GREEN",
    "Papier en karton": "PAPER",
    "Plastic verpakkingen, blik en drinkpakken": "PACKAGES",
    Kerstbomen: "Kerstbomen"
  },
  // BAR-Afvalbeheer's portal: its residual-and-PMD bin, and its mobile drop-off station as "check with your collector".
  "bar-afvalbeheer": {
    GFT: "GREEN",
    "Papier en karton": "PAPER",
    "PMD + restafval": "GREY_PACKAGES",
    "Mobiel afvalaanbiedstation (zie afvalwijzer)": "Mobiel afvalaanbiedstation"
  },
  // RMN's portal shows its `Grof Groen` code as "Kerstboom" (one day a year), and Houten's `RESTHB` as
  // "Restafval HoogBouw"; Kliko shows each as "check with your collector", under "Kerstboom" and "RESTHB".
  rmn: {
    Restafval: "GREY",
    GFT: "GREEN",
    "Papier & Karton": "PAPER",
    PMD: "PACKAGES",
    Kerstboom: "Kerstboom",
    "Restafval HoogBouw": "RESTHB"
  },
  // Leiden's portal names, each paired with one code on every shared day in the pairing survey of 27 December 2026.
  // Residual waste takes packaging too, one bin for both (see VERIFICATION.md, "Gemeente Leiden").
  "gemeente-leiden": {
    Restafval: "GREY_PACKAGES",
    "Groente, fruit en tuinafval": "GREEN",
    Papier: "PAPER",
    Kerstboom: "TREE"
  },
  // The portal's Afvalwijzer template for Utrecht (Fractie_V3 names).
  "gemeente-utrecht": {
    "Groente-, fruit- etensresten en tuinafval": "GREEN",
    "Papier en Karton": "PAPER",
    "Restafval": "GREY",
    "Kerstbomen": "TREE"
  },
  "gemeente-assen": { "Restafval": "GREY", "Groente, Fruit en Tuinafval": "GREEN", "Papier en karton": "PAPER", "PMD": "PACKAGES" },
  // Groningen's portal names; its residual-and-plastic bin is shown under that name, and chemical waste and
  // Christmas trees under their codes, as "check with your collector" (see VERIFICATION.md, "Gemeente Groningen").
  "gemeente-groningen": {
    "Restafval & Plastic": "Restafval & Plastic",
    "Groente-, fruit- en tuinafval": "GREEN",
    "Papier en karton": "PAPER",
    "Klein chemisch afval": "KCA",
    "Kerstbomen": "KERSTBOMEN"
  },
  // BAT's portal: Tilburg's two-compartment bins under their own names, its Christmas trees under the portal's name
  // as "check with your collector", and Oisterwijk's one bin per stream.
  bat: {
    "Rest/GFTe": "Rest/GFTe",
    "Papier/PMD": "Papier/PMD",
    Kerstbomen: "Kerstbomen",
    "Restafval Oisterwijk": "GREY",
    "GFT Oisterwijk": "GREEN",
    "Papier Oisterwijk": "PAPER",
    "PMD Oisterwijk": "PACKAGES",
    // Goirle's own streams: residual waste and GFT each in its own bin.
    Restafval: "GREY",
    GFTe: "GREEN"
  }
}

/**
 * Portal names that mean something else from a day on, as Kliko shows them from then: the oracle's own table, as
 * `ORACLE_LABELS`. Assen's "Restafval" takes PMD from 1 January 2027 (see VERIFICATION.md, "PMD in the grey bin
 * from 2027").
 */
export const ORACLE_LABELS_FROM: Readonly<Record<string, { readonly from: string; readonly labels: Readonly<Record<string, string>> }>> = {
  "gemeente-assen": { from: "2027-01-01", labels: { Restafval: "GREY_PACKAGES" } }
}

/** A portal name on a day (`YYYY-MM-DD`) as Kliko names it for the collector, or the name itself when no row has it. */
export const oracleLabel = (collector: string, label: string, date: string): string => {
  const later = ORACLE_LABELS_FROM[collector]
  const fromThen = later !== undefined && date.slice(0, 10) >= later.from ? later.labels[label] : undefined
  return fromThen ?? ORACLE_LABELS[collector]?.[label] ?? label
}
