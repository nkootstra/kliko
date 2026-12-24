/**
 * The Ximmio tenants Kliko answers for, and the municipalities each one serves.
 *
 * Ximmio runs one API for many Dutch waste collectors. A tenant is a
 * collector's `companyCode` on one of Ximmio's hosts; the API is otherwise
 * the same. This registry is an allowlist: a municipality is listed under
 * `served` only after random addresses there resolved at that tenant and had
 * pickups in the next calendar year (see `VERIFICATION.md`). Municipalities a
 * tenant works in but that failed that check are under `excluded`, with the
 * reason shown to people.
 *
 * Every entry is decoded with {@link Tenant} when this module loads, so a typo
 * in a code, host or date fails at startup and in the tests, never per request.
 */
import { Municipality, PickupType, PlainDate, PutOut } from "@kliko/core"
import type * as Arr from "effect/Array"
import * as Schema from "effect/Schema"

/**
 * Ximmio's hosts that answer for live tenants. `twentemilieuapi.ximmio.com`
 * and `wasteapi2.ximmio.com` are aliases of these two (same servers).
 */
export const Host = Schema.Literals(["https://wasteapi.ximmio.com", "https://wasteprod2api.ximmio.com"])
export type Host = typeof Host.Type

export const CompanyCode = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, { expected: "a lower-case UUID" })
).pipe(Schema.brand("CompanyCode"))
export type CompanyCode = typeof CompanyCode.Type

/** The collector id: part of every cache key, so never change one. */
export const TenantId = Schema.String.check(Schema.isPattern(/^[a-z]+$/, { expected: "lower-case letters" }))

const HttpsUrl = Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/, { expected: "an https URL" }))

/**
 * Put-out rules by Kliko's known type keys only (every type Ximmio's codes map to), so a typo such as
 * `GRAY` is refused when the registry loads instead of silently matching nothing.
 */
export const PutOutRules = Schema.Record(PickupType.KnownPickupTypeKey, Schema.optionalKey(PutOut))

/** The first day a tenant collects in a municipality it also lists under `served`, and who collects until then. */
export const Start = Schema.Struct({
  municipality: Municipality.Municipality,
  firstDay: PlainDate.PlainDate,
  previous: Schema.optionalKey(Schema.Struct({
    collector: Schema.NonEmptyString,
    website: HttpsUrl
  }))
})
export interface Start extends Schema.Schema.Type<typeof Start> {}

/**
 * Types a tenant's calendar for `year` leaves out for some homes in one municipality it serves, though the
 * municipality does not say their collection ends. When a home's calendar has days of a household bin in that year
 * and none of a listed type (nor of a combined bin that holds it), the home gets that type as a collection without
 * further days (`no_further_days`): "check with your collector", never silence. By municipality, as the `Calendar`
 * routed the address: the tenant's own lookup names only a town.
 */
export const LeftOut = Schema.Struct({
  municipality: Municipality.Municipality,
  types: Schema.NonEmptyArray(Schema.Literals(["GREY", "GREEN", "PACKAGES"])),
  year: Schema.Int
})
export interface LeftOut extends Schema.Schema.Type<typeof LeftOut> {}

/**
 * What a tenant answers 164 to when it does not know the address: `address`, the address lookup only (a calendar
 * for an id that does not exist is empty, as at every other tenant); `addressAndCalendar`, both.
 */
export const RefusesUnknown = Schema.Literals(["address", "addressAndCalendar"])
export type RefusesUnknown = typeof RefusesUnknown.Type

export const Tenant = Schema.Struct({
  id: TenantId,
  /** The collector's name as residents know it. */
  name: Schema.NonEmptyString,
  companyCode: CompanyCode,
  host: Host,
  /** Where residents find the collector's own calendar. */
  website: HttpsUrl,
  /** The day the served list was last proven against the live API. */
  verifiedAt: PlainDate.PlainDate,
  served: Schema.NonEmptyArray(Municipality.Municipality),
  excluded: Schema.Array(Municipality.Exclusion),
  /** Served municipalities the tenant starts collecting in on a known day. */
  starts: Schema.optionalKey(Schema.NonEmptyArray(Start)),
  /** Served municipalities where its calendar for a year leaves some types out for some homes (see {@link LeftOut}). */
  leftOut: Schema.optionalKey(Schema.NonEmptyArray(LeftOut)),
  /**
   * Set for a tenant that answers an address it does not know with 164, the code Ximmio also sends during an
   * outage. `fetchAddress` then tells the two apart. Absent: an unknown address is an empty list.
   */
  refusesUnknown: Schema.optionalKey(RefusesUnknown),
  /**
   * The credit the collector's terms ask for, shown with every answer from
   * this tenant. Absent for tenants whose terms ask for none.
   */
  attribution: Schema.optionalKey(Schema.NonEmptyString),
  /**
   * The collector's own put-out rule per Kliko type key (`GREY`, `PACKAGES`,
   * …), quoted from its own pages. A type without one keeps the default
   * (out the evening before), as for tenants that publish none.
   */
  putOut: Schema.optionalKey(PutOutRules),
  /** Public pages that show this collector uses this code at this host. */
  sources: Schema.NonEmptyArray(HttpsUrl)
})
export interface Tenant extends Schema.Schema.Type<typeof Tenant> {}

/** Refuses unknown fields and keys (a mistyped put-out key among them) rather than dropping them. */
export const decodeTenant = Schema.decodeUnknownSync(Tenant, { onExcessProperty: "error" })

const tenant = (input: typeof Tenant.Encoded): Tenant => decodeTenant(input)

const VERIFIED = "2026-12-11"
const A = "https://wasteapi.ximmio.com"
const B = "https://wasteprod2api.ximmio.com"

const m = (code: string, name: string) => ({ code, name })

/**
 * Avri's put-out rule for its minicontainers and PMD bags, quoted from
 * https://www.avri.nl/nl/inwoners/afval/aanbiedregels (read 2026-12-14), with its
 * stormy-weather exception. The 07:30 deadline lives only in the quoted text:
 * `PutOut` has no field for a latest time.
 */
const AVRI_PUT_OUT = {
  from: "EveningBefore" as const,
  instruction:
    "Zet uw container of pmd-zak de avond van tevoren vanaf 18.00 uur of op de ophaaldag uiterlijk 7.30 uur aan de straat. Zet de container of zak bij stormachtig weer pas in de ochtend neer (uiterlijk 7.30 uur).",
  earliest: "18:00"
}

/** Why Kliko leaves out the ACV municipalities where some homes have no 2027 pickups yet (see VERIFICATION.md). */
const ACV_GAPS = "ACV's calendar has no 2027 pickups yet for some homes here that do have bins (checked 2026-12-23), so " +
  "Kliko does not answer yet. See https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender."

export const tenants: Arr.NonEmptyReadonlyArray<Tenant> = [
  tenant({
    id: "twentemilieu",
    name: "Twente Milieu",
    companyCode: "8d97bb56-5afd-4cbc-a651-b4f7314264b4",
    host: A,
    website: "https://www.twentemilieu.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [
      m("0141", "Almelo"),
      m("1859", "Berkelland"),
      m("0147", "Borne"),
      m("0153", "Enschede"),
      m("0164", "Hengelo"),
      m("1735", "Hof van Twente"),
      m("0168", "Losser"),
      m("0173", "Oldenzaal"),
      m("0189", "Wierden")
    ],
    excluded: [{
      municipality: m("0158", "Haaksbergen"),
      reason: "Twente Milieu's API has no dates for Haaksbergen: addresses there have an empty calendar or are not found " +
        "(checked 2026-12-15). Twente Milieu publishes Haaksbergen's 2027 calendar as one PDF per waste stream, with drawn " +
        "zones and no street list, so an address cannot be placed in them; the calendar per address is in Mijn Twente " +
        "Milieu, after registering or logging in. See https://www.twentemilieu.nl/haaksbergen/afval."
    }],
    sources: ["https://www.twentemilieu.nl/afvalkalender"]
  }),
  tenant({
    id: "meerlanden",
    name: "Meerlanden",
    companyCode: "800bf8d7-6dd1-4490-ba9d-b419d6dc8a45",
    host: B,
    website: "https://meerlanden.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [
      m("0358", "Aalsmeer"),
      m("0377", "Bloemendaal"),
      m("0384", "Diemen"),
      m("0394", "Haarlemmermeer"),
      m("0397", "Heemstede"),
      m("0534", "Hillegom"),
      m("0553", "Lisse"),
      m("0575", "Noordwijk")
    ],
    excluded: [
      {
        municipality: m("0473", "Zandvoort"),
        reason: "Meerlanden's API has no calendar for Zandvoort. Ask the municipality of Zandvoort."
      },
      {
        municipality: m("1884", "Kaag en Braassem"),
        reason: "Cyclus, not Meerlanden, collects in most of Kaag en Braassem. See https://www.cyclusnv.nl."
      }
    ],
    sources: ["https://meerlanden.nl/afvalkalender"]
  }),
  tenant({
    id: "blink",
    name: "Blink",
    companyCode: "252d30d0-2e74-469c-8f1e-c0e2e434eb58",
    host: B,
    website: "https://www.mijnblink.nl/inwoners/afvalkalender",
    verifiedAt: VERIFIED,
    served: [
      m("0743", "Asten"),
      m("0762", "Deurne"),
      m("1652", "Gemert-Bakel"),
      m("1658", "Heeze-Leende"),
      m("1659", "Laarbeek"),
      m("0820", "Nuenen, Gerwen en Nederwetten"),
      m("0847", "Someren"),
      m("0848", "Son en Breugel")
    ],
    excluded: [{
      municipality: m("0794", "Helmond"),
      reason: "Blink's API returns every waste type on every day for Helmond, so it cannot be trusted. " +
        "Kliko answers for Helmond through DeAfvalApp, which Helmond's own pages point to."
    }],
    sources: ["https://www.mijnblink.nl/afval-app"]
  }),
  tenant({
    id: "avalex",
    name: "Avalex",
    companyCode: "f7a74ad1-fdbf-4a43-9f91-44644f4d4222",
    host: B,
    website: "https://www.avalex.nl/kalender/",
    verifiedAt: VERIFIED,
    served: [
      m("0503", "Delft"),
      m("1916", "Leidschendam-Voorburg"),
      m("1842", "Midden-Delfland"),
      m("1926", "Pijnacker-Nootdorp"),
      m("0603", "Rijswijk"),
      m("0629", "Wassenaar")
    ],
    excluded: [{
      municipality: m("0626", "Voorschoten"),
      reason: "The municipality of Voorschoten collects its own waste and has its own app. " +
        "See https://www.voorschoten.nl."
    }],
    sources: ["https://www.avalex.nl/kalender/"]
  }),
  tenant({
    id: "waardlanden",
    name: "Waardlanden",
    companyCode: "942abcf6-3775-400d-ae5d-7380d728b23c",
    host: A,
    website: "https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender",
    verifiedAt: VERIFIED,
    served: [
      m("0512", "Gorinchem"),
      m("0523", "Hardinxveld-Giessendam"),
      m("1978", "Molenlanden"),
      m("1961", "Vijfheerenlanden")
    ],
    excluded: [],
    sources: ["https://www.waardlanden.nl/inwoners/afval-en-grondstoffen/afvalkalender"]
  }),
  tenant({
    id: "rad",
    name: "RAD Hoeksche Waard",
    companyCode: "13a2cad9-36d0-4b01-b877-efcb421a864d",
    host: B,
    website: "https://www.radhw.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [m("1963", "Hoeksche Waard"), m("1924", "Goeree-Overflakkee")],
    excluded: [],
    sources: ["https://www.radhw.nl/afvalkalender"]
  }),
  tenant({
    id: "woerdenoudewater",
    name: "Gemeente Woerden en Oudewater",
    companyCode: "06856f74-6826-4c6a-aabf-69bc9d20b5a6",
    host: B,
    website: "https://www.woerden.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [m("0632", "Woerden"), m("0589", "Oudewater")],
    excluded: [],
    // Woerden's own service takes over GFT, PMD and residual waste in Oudewater from 1 January 2027 (Woerdense
    // Courant, 17 June 2026), and oudewater.nl gives every home a residual day in the week of 11 January 2027 (read
    // 24 December 2026). Yet for 12 of 36 sampled Oudewater homes Ximmio's 2027 calendar has paper and no GREEN or
    // GREY (7 of them no PACKAGES either). The owner's decision of 24 December 2026, for Oudewater only; see `VERIFICATION.md`, "Oudewater's bins in 2027". Remove this entry once
    // 30 fresh Oudewater homes show none of the three stopping at New Year (`test/rechecks.ts`).
    leftOut: [{ municipality: m("0589", "Oudewater"), types: ["GREY", "GREEN", "PACKAGES"], year: 2027 }],
    sources: ["https://www.woerden.nl/afvalkalender"]
  }),
  tenant({
    id: "almere",
    name: "Gemeente Almere",
    companyCode: "53d8db94-7945-42fd-9742-9bbc71dbe4c1",
    host: A,
    website: "https://www.almere.nl/afval/afvalkalender",
    verifiedAt: VERIFIED,
    served: [m("0034", "Almere")],
    excluded: [],
    sources: ["https://www.almere.nl/afval/afvalkalender"]
  }),
  tenant({
    id: "hellendoorn",
    name: "Gemeente Hellendoorn",
    companyCode: "24434f5b-7244-412b-9306-3a2bd1e22bc1",
    host: A,
    website: "https://www.hellendoorn.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [m("0163", "Hellendoorn")],
    excluded: [],
    sources: ["https://www.hellendoorn.nl/afvalkalender"]
  }),
  tenant({
    id: "oostzaan",
    name: "Gemeente Oostzaan",
    companyCode: "6eb81e8f-ca5a-4bad-af0a-667650325511",
    host: B,
    website: "https://www.oostzaan.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [m("0431", "Oostzaan")],
    excluded: [],
    sources: ["https://www.oostzaan.nl/afvalkalender"]
  }),
  tenant({
    id: "venlo",
    name: "Gemeente Venlo",
    companyCode: "280affe9-1428-443b-895a-b90431b8ca31",
    host: A,
    website: "https://www.venlo.nl/afvalkalender",
    verifiedAt: VERIFIED,
    served: [m("0983", "Venlo")],
    excluded: [],
    sources: ["https://www.venlo.nl/afvalkalender"]
  }),
  tenant({
    id: "avri",
    name: "Avri",
    companyCode: "78cd4156-394b-413d-8936-d407e334559a",
    host: A,
    website: "https://www.avri.nl/nl/inwoners/afval/afvalkalender",
    verifiedAt: "2026-12-16",
    served: [
      m("0214", "Buren"),
      m("0216", "Culemborg"),
      m("0263", "Maasdriel"),
      m("1740", "Neder-Betuwe"),
      m("0281", "Tiel"),
      m("1960", "West Betuwe"),
      m("0668", "West Maas en Waal"),
      m("0297", "Zaltbommel")
    ],
    excluded: [],
    // Avri's disclaimer allows personal, non-commercial use only and no distribution without its
    // permission; proceeding is the owner's decision (see VERIFICATION.md), with Avri credited.
    attribution: "Calendar from Avri (avri.nl), read by Kliko. Kliko is not affiliated with Avri.",
    // Only the bins and bags Avri empties at the door; never trees or textiles.
    putOut: { GREY: AVRI_PUT_OUT, GREEN: AVRI_PUT_OUT, PAPER: AVRI_PUT_OUT, PACKAGES: AVRI_PUT_OUT },
    sources: ["https://www.avri.nl/nl/inwoners/afval/afvalkalender"]
  }),
  tenant({
    id: "area",
    name: "Area Reiniging",
    companyCode: "adc418da-d19b-11e5-ab30-625662870761",
    host: A,
    website: "https://www.area-afval.nl/afvalkalender",
    verifiedAt: "2026-12-23",
    served: [
      m("0109", "Coevorden"),
      m("0114", "Emmen"),
      m("0118", "Hoogeveen"),
      m("1690", "De Wolden"),
      // From its first day only (`starts` below).
      m("1681", "Borger-Odoorn")
    ],
    excluded: [],
    starts: [{ municipality: m("1681", "Borger-Odoorn"), firstDay: "2027-01-01" }],
    refusesUnknown: "address",
    // Area's disclaimer forbids reuse without its permission; proceeding is the owner's decision (see VERIFICATION.md).
    attribution: "Calendar from Area Reiniging (area-afval.nl), read by Kliko. Kliko is not affiliated with Area Reiniging.",
    sources: ["https://www.area-afval.nl/afvalkalender"]
  }),
  tenant({
    id: "acv",
    name: "ACV",
    companyCode: "f8e2844a-095e-48f9-9f98-71fceb51d2c3",
    host: A,
    website: "https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender",
    verifiedAt: "2026-12-23",
    served: [
      m("0274", "Renkum"),
      // From its first day only (`starts` below).
      m("0352", "Wijk bij Duurstede")
    ],
    excluded: [
      { municipality: m("0228", "Ede"), reason: ACV_GAPS },
      { municipality: m("0339", "Renswoude"), reason: ACV_GAPS },
      { municipality: m("0279", "Scherpenzeel"), reason: ACV_GAPS },
      { municipality: m("0345", "Veenendaal"), reason: ACV_GAPS },
      { municipality: m("0289", "Wageningen"), reason: ACV_GAPS },
      {
        municipality: m("1581", "Utrechtse Heuvelrug"),
        reason: ACV_GAPS,
        starts: { firstDay: "2027-01-01", previous: { collector: "Remondis", website: "https://www.heuvelrug.nl/afvalapp-en-afvalkalender" } }
      }
    ],
    starts: [{
      municipality: m("0352", "Wijk bij Duurstede"),
      firstDay: "2027-01-01",
      previous: { collector: "PreZero", website: "https://www.wijkbijduurstede.nl/afval" }
    }],
    refusesUnknown: "addressAndCalendar",
    sources: ["https://acv-groep.nl/afval-ophalen-en-wegbrengen/afvalkalender"]
  })
]
