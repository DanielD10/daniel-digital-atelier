/**
 * Wall-clock time for the demo businesses, which are in San Antonio.
 *
 * Everything is a local date ("2026-12-18") plus minutes since
 * midnight, and a slot is written "2026-12-18T16:15". No time zones
 * anywhere past this file: a front desk thinks in the shop's own
 * hours, and so does the calendar it books into. Strings in that
 * shape also sort and compare correctly as plain strings.
 */

export const TZ = "America/Chicago";

export type Clock = { date: string; minutes: number };

const pad = (n: number) => String(n).padStart(2, "0");

/** The shop's local date and time right now. */
export function clockNow(at: Date = new Date(), tz: string = TZ): Clock {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 is Sunday. */
export function weekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const stamp = (date: string, minutes: number) =>
  `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

export function parseStamp(s: unknown): Clock | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 23 || min > 59) return null;
  return { date: m[1], minutes: h * 60 + min };
}

/** "HH:MM" in 24-hour time, as the model is asked to write it. */
export function parseHHMM(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h > 23 || min > 59 ? null : h * 60 + min;
}

export function fmtTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Fri, Dec 18". */
export function fmtDate(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${DAYS[weekday(date)]}, ${MONTHS[m - 1]} ${d}`;
}

/** "today", "tomorrow", "Friday" within the week, else "Fri, Dec 18". */
export function fmtDay(date: string, today: string): string {
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  for (let i = 2; i < 7; i++) if (date === addDays(today, i)) return LONG_DAYS[weekday(date)];
  return fmtDate(date);
}

/** "tomorrow at 4:15 PM". */
export function fmtWhen(s: string, today: string): string {
  const c = parseStamp(s);
  return c ? `${fmtDay(c.date, today)} at ${fmtTime(c.minutes)}` : s;
}

/** The long form, for the model: "Thursday, December 17, 2026". */
export function longDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const month = new Date(Date.UTC(y, m - 1, d)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return `${LONG_DAYS[weekday(date)]}, ${month} ${d}, ${y}`;
}
