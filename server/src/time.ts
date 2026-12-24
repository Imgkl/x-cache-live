/** Times in the app's one time zone (TZ in compose.yaml). Plain functions shared with the web app, so the pages, the run
 *  messages and the reports always agree. `zone` left out means the clock of whoever runs this: a shared post's visitor. */

/** The zone a TZ value names, spelled the way both Node's own clock and browsers know it; null when it isn't one. */
export function zoneOf(tz: string | undefined): string | null {
  if (!tz || !/^[a-z]/i.test(tz)) return null; // Intl also takes offsets like +05:30, but Node's clock doesn't
  try { return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone; } catch { return null; }
}

/** IST, CET, EDT… Each English variant only knows the short names used in its own part of the world; else "GMT+9". */
export function zoneLabel(iso: string, zone?: string): string {
  let label = "";
  for (const locale of ["en-US", "en-GB", "en-IN", "en-AU", "en-ZA"]) {
    label = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "short" }).formatToParts(new Date(iso)).find((p) => p.type === "timeZoneName")?.value ?? "";
    if (label && !/^GMT[+-]/.test(label)) return label;
  }
  return label;
}

const write = (iso: string, zone: string | undefined, o: Intl.DateTimeFormatOptions) =>
  new Date(iso).toLocaleString("en-GB", { ...o, timeZone: zone }).replace(/\s?\b(am|pm)\b/i, (m) => " " + m.trim().toUpperCase());

/** "Fri 9 Oct, 1:12 PM IST" */
export const exactTime = (iso: string, zone?: string) =>
  `${write(iso, zone, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })} ${zoneLabel(iso, zone)}`;
/** "9 Oct 2026, 13:12 IST" */
export const stamp = (iso: string, zone?: string) => `${write(iso, zone, { dateStyle: "medium", timeStyle: "short" })} ${zoneLabel(iso, zone)}`;
/** "9 Oct 2026" */
export const date = (iso: string, zone?: string) => write(iso, zone, { dateStyle: "medium" });
/** "1:12 PM" */
export const clock = (iso: string, zone?: string) => write(iso, zone, { hour: "numeric", minute: "2-digit", hour12: true });
/** "13:12 IST" */
export const until = (iso: string, zone?: string) => `${write(iso, zone, { hour: "2-digit", minute: "2-digit" })} ${zoneLabel(iso, zone)}`;

/** Which day a moment falls on, as 2026-10-09. Made once and used for many. */
export function dayIn(zone?: string): (at: string | number) => string {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  return (at) => { const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
}
