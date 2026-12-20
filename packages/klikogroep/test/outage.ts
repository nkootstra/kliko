/**
 * The outage alarm. Kliko Groep answers an unknown address, a made-up house
 * number and another client's id with the same 412, so a changed client id
 * (or an outage that answers the same way) looks like every home being
 * unknown: only the share tells them apart. Both portals know most plain
 * addresses (11 and 7 of 90 sampled unknown, December 2026), so more than
 * half of at least four plain addresses unknown is an outage, not the
 * portal's address list. Applied in both municipalities; plain addresses only.
 */
export const outage = (tally: { readonly plainTried: number; readonly missedPlain: number }) =>
  tally.plainTried >= 4 && tally.missedPlain * 2 > tally.plainTried
