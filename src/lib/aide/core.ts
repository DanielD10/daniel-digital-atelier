import { BUSINESSES, money, type BizId, type Business, type Service } from "./businesses";
import { addDays, fmtDate, fmtTime, fmtWhen, parseStamp, stamp, weekday, type Clock } from "./time";

/**
 * What every desk shares: the shape of a business's day, the calendar
 * arithmetic, and the small, strict helpers the tools are built from.
 *
 * The desks themselves — the shops in desk.ts, the practice in
 * clinic.ts, the HR line in hr.ts — import from here and never from
 * each other, so each can grow its own rules without the others
 * noticing.
 */

export type Source = "aide" | "phone" | "walk-in" | "web";

export type Booking = {
  id: string;
  service: string;
  start: string;
  minutes: number;
  staff: string;
  name: string;
  phone: string;
  price: number;
  status: "booked" | "cancelled";
  source: Source;
  /** The patient this visit belongs to, at a practice. */
  patientId?: string;
  /** Why they're coming in, in their words. */
  reason?: string;
  /** When AIDE made it, for the morning summary. */
  made?: string;
};

export type OrderLine = { item: string; size?: string; options: string[]; qty: number; each: number };

export type Order = {
  id: string;
  name: string;
  lines: OrderLine[];
  note?: string;
  subtotal: number;
  tax: number;
  total: number;
  ready: string;
  status: "queued" | "picked up";
  source: Source;
  /** When AIDE took it. */
  made?: string;
};

export type Lead = {
  id: string;
  job: string;
  address: string;
  details: string;
  urgency: "emergency" | "soon" | "flexible";
  name: string;
  phone: string;
  range: [number, number] | null;
  at: string;
  source: Source;
};

export type Alert = {
  id: string;
  urgency: "urgent" | "normal";
  reason: string;
  summary: string;
  at: string;
  /** Who was actually paged, when it isn't the owner: after hours, the on-call provider. */
  to?: string;
};

/** A patient's record, as much of it as the front desk may see. */
export type Patient = {
  id: string;
  first: string;
  last: string;
  dob: string;
  phone: string;
  /** Plan name, or "Self-pay". */
  insurance: string;
  pcp: string;
  meds: string[];
  allergies: string[];
  /** Written instructions and texts in this language. */
  lang: "en" | "es";
  forms: "sent" | "done" | null;
  source: Source;
};

export type Refill = {
  id: string;
  patientId: string;
  patient: string;
  medication: string;
  pharmacy: string;
  /** Whether the medicine is on the patient's list; if not, the nurse sees that. */
  onFile: boolean;
  question?: string;
  at: string;
  status: "with nurse";
  source: Source;
};

export type ClinicState = {
  patients: Patient[];
  refills: Refill[];
  /** Patients whose name and date of birth matched in this conversation. Nothing about a patient moves without this. */
  verified: string[];
  /** Identity checks that didn't match. Three and the desk stops trying. */
  misses?: number;
};

/** Someone who works at the company, as much as HR's front line may see. */
export type Employee = {
  id: string;
  first: string;
  last: string;
  dob: string;
  phone: string;
  role: string;
  team: "Warehouse" | "Drivers" | "Office";
  /** Their supervisor, who approves time off and swaps. */
  manager: string;
  hired: string;
  /** Hours left this year. */
  vacation: number;
  sick: number;
  shift: string;
  source: Source;
};

export type TimeOff = {
  id: string;
  empId: string;
  employee: string;
  kind: "vacation" | "sick" | "bereavement" | "unpaid";
  start: string;
  end: string;
  hours: number;
  /** Vacation and unpaid wait on the manager; sick and bereavement are logged and the manager told. */
  status: "pending" | "logged";
  manager: string;
  at: string;
  source: Source;
};

export type Swap = {
  id: string;
  empId: string;
  employee: string;
  with: string;
  date: string;
  status: "pending";
  manager: string;
  at: string;
  source: Source;
};

/** A confidential report. The board shows its category; the details go to the HR manager. */
export type Report = { id: string; category: string; summary: string; anonymous: boolean; at: string; source: Source };

/** A question the handbook answered, and where. */
export type Asked = { q: string; sections: string[]; at: string; source: Source };

export type HrState = {
  employees: Employee[];
  requests: TimeOff[];
  swaps: Swap[];
  reports: Report[];
  asked: Asked[];
  /** Employees whose ID and date of birth matched in this conversation. */
  verified: string[];
  misses?: number;
};

/** Someone waiting for a time that's full. When one opens that fits, AIDE books them and texts them, on its own. */
export type Wait = {
  id: string;
  service: string;
  day: string;
  /** The window of start times they can do, minutes since midnight. */
  from: number;
  to: number;
  staff?: string;
  name: string;
  phone: string;
  patientId?: string;
  at: string;
  status: "waiting" | "booked";
  booking?: string;
  source: Source;
};

/** A text AIDE sent without anyone asking it to: a waitlist booking, say. */
export type Outgoing = { id: string; to: string; text: string; at: string; why: string };

/** Something handled that left no other mark on the board: a question answered, say. For the morning summary. */
export type LogLine = { at: string; text: string };

export type Desk = {
  biz: BizId;
  bookings: Booking[];
  orders: Order[];
  leads: Lead[];
  alerts: Alert[];
  seq: number;
  clinic?: ClinicState;
  hr?: HrState;
  waitlist?: Wait[];
  outbox?: Outgoing[];
  log?: LogLine[];
};

export type ToolName =
  | "check_availability"
  | "book_appointment"
  | "find_bookings"
  | "change_booking"
  | "cancel_booking"
  | "place_order"
  | "update_order"
  | "create_lead"
  | "notify_owner"
  | "notify_staff"
  | "verify_patient"
  | "register_patient"
  | "check_insurance"
  | "request_refill"
  | "verify_employee"
  | "get_time_off"
  | "request_time_off"
  | "search_handbook"
  | "request_shift_swap"
  | "file_report"
  | "join_waitlist";

export type ToolOutcome = {
  desk: Desk;
  ok: boolean;
  /** What the model reads back. */
  result: Record<string, unknown>;
  /** One line for the trace on the owner's side. */
  summary: string;
  /** The text the business's own system sends the customer, if any. */
  confirmation?: string;
};

/* ═════════════════════════ helpers ═════════════════════════ */

/** How far ahead a booking must start, so nobody books the chair in five minutes. */
export const LEAD_MINUTES: Record<BizId, number> = { barber: 30, coffee: 0, roofing: 120, clinic: 60, hr: 60 };

export const str = (x: unknown, max = 120) => (typeof x === "string" ? x.trim().slice(0, max) : "");

/** Ten digits, or null. A leading 1 is dropped. */
export function phoneDigits(x: unknown): string | null {
  const d = str(x, 40).replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return ten.length === 10 ? ten : null;
}

export const fmtPhone = (d: string) => (d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d);

export const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\+/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Exact, then the name inside what was asked for ("a large horchata
 * latte please" → Horchata latte, longest name first so it beats
 * Latte), then what was asked for inside one name. That last step
 * only answers when exactly one item fits: "taco" matches three, and
 * guessing which would put the wrong breakfast in someone's bag.
 */
export function match<T extends { name: string }>(list: T[], want: string, aliases: Record<string, string> = {}): T | null {
  const w = norm(want);
  if (!w) return null;
  const alias = aliases[w];
  const target = alias ? norm(alias) : w;
  const exact = list.find((x) => norm(x.name) === target);
  if (exact) return exact;
  const byLength = [...list].sort((a, b) => b.name.length - a.name.length);
  const named = byLength.find((x) => ` ${target} `.includes(` ${norm(x.name)} `));
  if (named) return named;
  const holders = list.filter((x) => ` ${norm(x.name)} `.includes(` ${target} `));
  return holders.length === 1 ? holders[0] : null;
}

export function hoursOn(b: Business, date: string): [number, number] | null {
  return b.hours[weekday(date)] ?? null;
}

/** The next moment the business is open, from `clock` on. */
export function nextOpening(b: Business, clock: Clock): Clock | null {
  for (let i = 0; i < 8; i++) {
    const date = addDays(clock.date, i);
    const h = hoursOn(b, date);
    if (!h) continue;
    if (i === 0) {
      if (clock.minutes < h[0]) return { date, minutes: h[0] };
      if (clock.minutes < h[1]) return clock;
      continue;
    }
    return { date, minutes: h[0] };
  }
  return null;
}

export function isOpen(b: Business, clock: Clock): boolean {
  const h = hoursOn(b, clock.date);
  return !!h && clock.minutes >= h[0] && clock.minutes < h[1];
}

/** The first open day after today, for scenes that need "the next day they're open". */
export function nextOpenDay(b: Business, clock: Clock): string {
  for (let i = 1; i < 9; i++) {
    const d = addDays(clock.date, i);
    if (hoursOn(b, d)) return d;
  }
  return addDays(clock.date, 1);
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

const dayNumber = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 864e5;

/** Minutes from now until a moment; negative if it has passed. */
export function minutesUntil(clock: Clock, at: Clock): number {
  return (dayNumber(at.date) - dayNumber(clock.date)) * 1440 + at.minutes - clock.minutes;
}

export function conflicts(desk: Desk, staff: string, start: Clock, minutes: number, except?: string): boolean {
  return desk.bookings.some((x) => {
    if (x.status !== "booked" || x.staff !== staff || x.id === except) return false;
    const s = parseStamp(x.start);
    if (!s || s.date !== start.date) return false;
    return overlaps(start.minutes, start.minutes + minutes, s.minutes, s.minutes + x.minutes);
  });
}

export function slotProblem(b: Business, desk: Desk, clock: Clock, start: Clock, minutes: number, staff: string, except?: string): string | null {
  const h = hoursOn(b, start.date);
  if (!h) return `${b.short} is closed on ${fmtDate(start.date)}.`;
  if (start.minutes < h[0] || start.minutes + minutes > h[1])
    return `That runs outside opening hours (${fmtTime(h[0])} to ${fmtTime(h[1])} that day).`;
  if (start.minutes % b.step !== 0 && b.step > 1) return `Times start every ${b.step} minutes.`;
  const earliest = clock.minutes + LEAD_MINUTES[b.id];
  if (start.date < clock.date || (start.date === clock.date && start.minutes < earliest))
    return "That time has passed or is too soon to book.";
  if (start.date > addDays(clock.date, 30)) return "Bookings open 30 days ahead.";
  if (conflicts(desk, staff, start, minutes, except)) return `${staff} is already booked then.`;
  return null;
}

export const nextId = (desk: Desk, prefix: string) => {
  desk.seq += 1;
  return `${prefix}${desk.seq}`;
};

/* ═════════════════════════ availability ═════════════════════════ */

export type Slot = { start: string; staff: string; label: string };

export function openSlots(
  desk: Desk,
  clock: Clock,
  service: Service,
  opts: { day?: string; after?: number | null; staff?: string | null } = {},
  limit = 6,
): Slot[] {
  const b = BUSINESSES[desk.biz];
  const days = opts.day ? [opts.day] : [0, 1, 2, 3, 4, 5].map((i) => addDays(clock.date, i));
  const people = opts.staff ? [opts.staff] : (service.staff ?? b.staff);
  const found: Slot[] = [];
  for (const date of days) {
    const h = hoursOn(b, date);
    if (!h) continue;
    for (let m = h[0]; m + service.minutes <= h[1]; m += b.step) {
      if (opts.after != null && m < opts.after) continue;
      // Each time once, with whoever is free first.
      const who = people.find((p) => !slotProblem(b, desk, clock, { date, minutes: m }, service.minutes, p));
      if (!who) continue;
      found.push({ start: stamp(date, m), staff: who, label: `${fmtDate(date)} ${fmtTime(m)}` });
    }
    if (!opts.day && found.length >= limit) break;
  }
  if (found.length <= limit) return found;
  // Spread across the day rather than six slots fifteen minutes apart.
  const stride = found.length / limit;
  return Array.from({ length: limit }, (_, i) => found[Math.floor(i * stride)]);
}

/* ═════════════════════════ the night ═════════════════════════ */

export function plusMinutes(c: Clock, m: number): Clock {
  const total = c.minutes + m;
  const days = Math.floor(total / 1440);
  return { date: addDays(c.date, days), minutes: ((total % 1440) + 1440) % 1440 };
}

/**
 * The stretch the business was last shut: from its last closing to its
 * opening this morning if it's open now, or to now if it's still shut.
 * Whatever AIDE did in it is the morning summary.
 */
export function nightWindow(b: Business, clock: Clock): { from: Clock; to: Clock; open: boolean } | null {
  let last: Clock | null = null;
  for (let i = 0; i < 8 && !last; i++) {
    const d = addDays(clock.date, -i);
    const h = hoursOn(b, d);
    if (!h || (i === 0 && clock.minutes < h[1])) continue;
    last = { date: d, minutes: h[1] };
  }
  if (!last) return null;
  if (isOpen(b, clock)) return { from: last, to: { date: clock.date, minutes: hoursOn(b, clock.date)![0] }, open: true };
  return { from: last, to: clock, open: false };
}

/** Moments spread through the night, for the work seeded into it. Only ones that have happened. */
export function nightMoments(b: Business, clock: Clock, n: number): string[] {
  const w = nightWindow(b, clock);
  if (!w) return [];
  const span = minutesUntil(w.from, w.to);
  if (span < 40) return [];
  const out: string[] = [];
  for (const f of [0.12, 0.34, 0.58, 0.83].slice(0, n)) {
    const c = plusMinutes(w.from, Math.round(span * f));
    if (minutesUntil(clock, c) < 0) out.push(stamp(c.date, c.minutes));
  }
  return out;
}

/* ═════════════════════════ the waitlist ═════════════════════════ */

/**
 * A time just came free. The first person waiting whose window it
 * fits gets it: booked, and texted, with no one at the shop lifting a
 * finger. Returns what happened, for the log; the customer who freed
 * the slot is never told who got it.
 */
export function fillFromWaitlist(
  desk: Desk,
  clock: Clock,
  start: Clock,
  staff: string,
  text: (w: Wait, x: Booking) => string,
): { wait: Wait; booking: Booking } | null {
  const b = BUSINESSES[desk.biz];
  const now = stamp(clock.date, clock.minutes);
  for (const w of desk.waitlist ?? []) {
    if (w.status !== "waiting" || w.day !== start.date) continue;
    if (start.minutes < w.from || start.minutes > w.to) continue;
    if (w.staff && w.staff !== staff) continue;
    const svc = b.services.find((s) => s.name === w.service);
    if (!svc || (svc.staff && !svc.staff.includes(staff))) continue;
    if (slotProblem(b, desk, clock, start, svc.minutes, staff)) continue;
    const x: Booking = {
      id: nextId(desk, "B"),
      service: svc.name,
      start: stamp(start.date, start.minutes),
      minutes: svc.minutes,
      staff,
      name: w.name,
      phone: w.phone,
      price: svc.price,
      status: "booked",
      source: "aide",
      made: now,
      ...(w.patientId ? { patientId: w.patientId, reason: "From the waitlist" } : {}),
    };
    desk.bookings.push(x);
    w.status = "booked";
    w.booking = x.id;
    (desk.outbox ??= []).push({ id: nextId(desk, "M"), to: w.name, text: text(w, x), at: now, why: "Waitlist" });
    return { wait: w, booking: x };
  }
  return null;
}

/** The checks every desk's join_waitlist shares. A string is the reason it can't. */
export function waitProblem(b: Business, clock: Clock, svc: Service, day: string, from: number | null, to: number | null): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "day must be YYYY-MM-DD.";
  if (day < clock.date || day > addDays(clock.date, 30)) return "The waitlist covers the next 30 days.";
  const h = hoursOn(b, day);
  if (!h) return `${b.short} is closed on ${fmtDate(day)}.`;
  if (from == null || to == null || to < from) return "from and to are HH:MM, from no later than to.";
  if (to < h[0] || from + svc.minutes > h[1]) return `That window is outside opening hours (${fmtTime(h[0])} to ${fmtTime(h[1])}).`;
  return null;
}

/* ═════════════════════════ seeding ═════════════════════════ */

export const PEOPLE = [
  "Andre", "Bianca", "Carlos", "Dee", "Elena", "Frankie", "Gabe", "Hector", "Isa", "Jo",
  "Kev", "Luis", "Mari", "Nate", "Omar", "Paz", "Rudy", "Sofia", "Tavo", "Yvette",
];

export function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Schema = { name: ToolName; description: string; input_schema: Record<string, unknown> };

export const fail = (desk: Desk, summary: string, error: string): ToolOutcome => ({
  desk,
  ok: false,
  result: { ok: false, error },
  summary,
});

export function bookingView(x: Booking, clock: Clock) {
  return {
    booking_id: x.id,
    service: x.service,
    start: x.start,
    when: fmtWhen(x.start, clock.date),
    staff: x.staff,
    minutes: x.minutes,
    price: money(x.price),
    status: x.status,
  };
}

