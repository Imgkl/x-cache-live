/** Every time the pages show, in the app's time zone (TZ on the server). The login check brings it, before anything else loads. */
import * as T from "../../../server/src/time.js";

/** Not set on a shared post: its visitor sees their own time and isn't told the owner's. */
let zone: string | undefined;
export const setZone = (z: string | null | undefined) => { zone = z && T.zoneOf(z) ? z : undefined; };

export const exactTime = (iso: string) => T.exactTime(iso, zone);
export const stamp = (iso: string) => T.stamp(iso, zone);
export const date = (iso: string) => T.date(iso, zone);
export const clock = (iso: string) => T.clock(iso, zone);
export const until = (iso: string) => T.until(iso, zone);
export const zoneLabel = (iso: string) => T.zoneLabel(iso, zone);
/** A date or time in the reader's own language, still in the app's zone. */
export const local = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString(undefined, { ...o, timeZone: zone });
/** "Oct 9", with the year only when it isn't this one. */
export function shortDate(iso: string, now = Date.now()) {
  const day = T.dayIn(zone), sameYear = day(iso).slice(0, 4) === day(now).slice(0, 4);
  return local(iso, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}
