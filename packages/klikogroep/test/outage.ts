/**
 * The outage alarm. Kliko Groep answers an unknown address, a made-up house
 * number and another client's id with the same 412, so a changed client id
 * (or an outage that answers the same way) looks like every home being
 * unknown: only the share tells them apart. Where the calendar lists every
 * home (Oude IJsselstreek: 7 of 7 sampled plain addresses known, December
 * 2026), more than half of at least four plain addresses unknown is an
 * outage, not the portal's address list. Not applied where the calendar lists
 * some homes only (Maassluis). Plain addresses only, first answers only.
 */
export const outage = (tally: { readonly plainTried: number; readonly missedPlain: number }) =>
  tally.plainTried >= 4 && tally.missedPlain * 2 > tally.plainTried
