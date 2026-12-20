import { BUSINESSES, type Service } from "./businesses";
import {
  conflicts,
  fail,
  nightMoments,
  hoursOn,
  isOpen,
  match,
  minutesUntil,
  nextId,
  nextOpening,
  norm,
  openSlots,
  rng,
  slotProblem,
  str,
  type Booking,
  type Desk,
  type Employee,
  type HrState,
  type Schema,
  type TimeOff,
  type ToolName,
  type ToolOutcome,
} from "./core";
import { addDays, fmtDate, fmtDay, fmtTime, fmtWhen, parseHHMM, parseStamp, stamp, weekday, type Clock } from "./time";

/**
 * The HR line at a freight company.
 *
 * Here the customer is an employee texting at 5 AM that they're sick,
 * or asking how much vacation they have left, or reporting their lead.
 * The same split as everywhere else holds: the model talks, the tools
 * decide. They hold the company's rules — notice periods, the peak
 * season blackout, balances, who may swap with whom — and three that
 * matter more than the rest:
 *
 *  - Nothing about an employee moves until their ID and birthday match.
 *  - Nothing about one employee is ever told to another.
 *  - Policy answers come from the handbook, by section, or not at all.
 *
 * Reports go to the HR manager and nowhere else; the shared board
 * shows that one exists and what kind, never what it says.
 */

const B = BUSINESSES.hr;

/* ═════════════════════════ the handbook ═════════════════════════ */

export type Section = { id: string; title: string; text: string; keys: string[] };

export const HANDBOOK: Section[] = [
  {
    id: "1.1",
    title: "Shifts and calling out",
    text: "Schedules are posted two weeks ahead. If you can't make a shift, call out at least 2 hours before it starts, by texting this line or calling your supervisor. Missing a shift without calling out is a no-call no-show.",
    keys: ["call out", "callout", "calling out", "late", "schedule", "no show", "absent", "miss my shift", "can't make", "cant make"],
  },
  {
    id: "2.1",
    title: "Vacation",
    text: "Full-time employees earn 80 hours of vacation a year for their first four years and 120 hours from year five, added each pay period. Request vacation at least 14 days ahead; your supervisor approves it. Up to 40 unused hours carry over into the next year.",
    keys: ["vacation", "pto", "paid time off", "time off", "days off", "day off", "week off", "carry over", "rollover", "roll over", "accrue", "earn"],
  },
  {
    id: "2.2",
    title: "Sick time",
    text: "Full-time employees get 48 hours of paid sick time each January for their own illness, a family member's, or medical appointments. Call out at least 2 hours before your shift. Out more than three days in a row, bring a doctor's note.",
    keys: ["sick", "ill", "flu", "doctor", "appointment", "dentist", "doctors note", "kid is sick"],
  },
  {
    id: "2.3",
    title: "Holidays",
    text: "Paid holidays are New Year's Day, Memorial Day, Independence Day, Labor Day, Thanksgiving and the day after, Christmas Eve and Christmas Day. Hourly employees who work a holiday get holiday pay plus time and a half for the hours worked.",
    keys: ["holiday", "holidays", "paid holiday", "christmas", "christmas eve", "thanksgiving", "new year", "memorial day", "labor day", "fourth of july", "july 4"],
  },
  {
    id: "2.4",
    title: "Bereavement",
    text: "Up to 3 paid days off for the death of an immediate family member: spouse or partner, child, parent, sibling, grandparent, grandchild, or in-law. One day for other relatives. Tell your supervisor or HR as soon as you can. No paperwork needed.",
    keys: ["bereavement", "funeral", "died", "death", "passed away", "passed", "loss"],
  },
  {
    id: "2.5",
    title: "Peak season",
    text: "Warehouse vacation is blacked out from December 14 to December 24, the busiest stretch of the year, unless it was approved before November 1. Sick time and bereavement still apply.",
    keys: ["peak", "blackout", "black out", "december"],
  },
  {
    id: "3.1",
    title: "Shift swaps",
    text: "You can swap a shift with a coworker on the same team and in the same role. Both of you agree, and your supervisor approves it at least 48 hours before the shift.",
    keys: ["swap", "trade", "switch", "cover my shift", "cover a shift"],
  },
  {
    id: "3.2",
    title: "Overtime",
    text: "Hourly employees are paid 1.5 times their regular rate for hours over 40 in a workweek, Sunday through Saturday. Your supervisor approves overtime ahead of time, except in an emergency.",
    keys: ["overtime", "ot", "time and a half", "extra hours", "40 hours", "7 days", "seven days", "in a row", "straight"],
  },
  {
    id: "4.1",
    title: "Pay",
    text: "Payday is every other Friday, by direct deposit. Pay stubs and W-2s are in the payroll app. If your pay looks wrong, tell HR within 30 days; it's fixed on the next paycheck, or within two business days if it's more than $100.",
    keys: ["pay", "paycheck", "payday", "direct deposit", "stub", "w-2", "w2", "short", "check"],
  },
  {
    id: "4.2",
    title: "Health benefits",
    text: "Medical, dental and vision coverage starts the first of the month after 60 days on the job. Open enrollment runs November 1 to 15. Marriage, a new child, or losing other coverage lets you change plans within 30 days.",
    keys: ["benefits", "insurance", "medical", "dental", "vision", "enroll", "enrollment", "coverage", "health plan", "sign up"],
  },
  {
    id: "4.3",
    title: "401(k)",
    text: "You can join the 401(k) after 90 days. Riverline matches 100% of the first 4% of pay you put in, and the match is yours right away.",
    keys: ["401k", "401 k", "401(k)", "retirement", "match", "matching"],
  },
  {
    id: "5.1",
    title: "Respect at work",
    text: "Harassment and discrimination aren't tolerated. Report it to your supervisor, to HR, or through this line, where reports go to the HR manager confidentially. Riverline doesn't allow retaliation against anyone who reports in good faith or helps an investigation.",
    keys: ["harass", "harassment", "discriminat", "retaliat", "comments", "bully", "hostile", "inappropriate", "report"],
  },
  {
    id: "5.2",
    title: "Injuries and safety",
    text: "Report every injury, however small, and every near miss to your supervisor before the end of your shift. For a serious injury, call 911 first. Workers' compensation claims start with that report.",
    keys: ["injury", "injured", "hurt", "accident", "safety", "near miss", "workers comp", "forklift", "unsafe"],
  },
  {
    id: "6.1",
    title: "Family and medical leave",
    text: "If you need more than a few days for your own serious health condition, a new child, or to care for a family member, talk to HR. Federal law (FMLA) can give eligible employees up to 12 weeks of unpaid, job-protected leave a year; HR checks eligibility with you.",
    keys: ["fmla", "leave", "maternity", "paternity", "baby", "surgery", "caregiver", "medical leave"],
  },
];

/** The sections that answer a question, best first. Plain keyword scoring: predictable, and testable. */
export function searchHandbook(question: string): Section[] {
  const q = ` ${norm(question.replace(/401\s*\(k\)/gi, "401k"))} `;
  const scored = HANDBOOK.map((s) => {
    let score = 0;
    for (const k of s.keys) {
      const key = norm(k);
      if (!key) continue;
      // Whole words, but a stem like "harass" also matches "harassing".
      if (q.includes(` ${key} `)) score += key.includes(" ") ? 3 : 2;
      else if (key.length > 4 && q.includes(` ${key}`)) score += 1;
    }
    for (const w of norm(s.title).split(" ")) if (w.length > 3 && q.includes(` ${w} `)) score += 1;
    return { s, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  return scored.filter((x, i) => i === 0 || (i === 1 && x.score * 2 >= scored[0].score)).map((x) => x.s);
}

const sec = (id: string) => `§${id}`;

/* ═════════════════════════ the calendar ═════════════════════════ */

/** Fixed-date paid holidays: never charged against a balance. */
const HOLIDAYS = ["01-01", "07-04", "12-24", "12-25"];
const isWorkday = (date: string) => weekday(date) >= 1 && weekday(date) <= 5 && !HOLIDAYS.includes(date.slice(5));

function workdays(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end && out.length < 40; d = addDays(d, 1)) if (isWorkday(d)) out.push(d);
  return out;
}

/** The next day this employee works, from today. */
export function nextWorkday(clock: Clock, fromToday = false): string {
  for (let i = fromToday ? 0 : 1; i < 10; i++) {
    const d = addDays(clock.date, i);
    if (isWorkday(d)) return d;
  }
  return addDays(clock.date, 1);
}

/** Warehouse peak season, December 14 to 24 of the year in question. */
const blackout = (date: string) => date.slice(5) >= "12-14" && date.slice(5) <= "12-24";

const shiftStart = (e: Employee) => (e.team === "Warehouse" ? 6 * 60 : e.team === "Drivers" ? 5 * 60 : 8 * 60);

/* ═════════════════════════ people ═════════════════════════ */

export const STORY_EMPLOYEES: Employee[] = [
  {
    id: "RF-1187",
    first: "Marcus",
    last: "Webb",
    dob: "1990-02-14",
    phone: "2105550123",
    role: "Forklift operator",
    team: "Warehouse",
    manager: "Tony Reyes",
    hired: "2019-04-01",
    vacation: 64,
    sick: 40,
    shift: "Mon to Fri, 6 AM to 2:30 PM",
    source: "phone",
  },
  {
    id: "RF-1209",
    first: "Jasmine",
    last: "Ortiz",
    dob: "1996-04-11",
    phone: "2105550129",
    role: "Picker",
    team: "Warehouse",
    manager: "Tony Reyes",
    hired: "2023-08-14",
    vacation: 32,
    sick: 48,
    shift: "Mon to Fri, 6 AM to 2:30 PM",
    source: "phone",
  },
  {
    id: "RF-1042",
    first: "Kevin",
    last: "Tran",
    dob: "1984-09-30",
    phone: "2105550136",
    role: "Shipping lead",
    team: "Warehouse",
    manager: "Tony Reyes",
    hired: "2014-06-02",
    vacation: 96,
    sick: 32,
    shift: "Mon to Fri, 6 AM to 2:30 PM",
    source: "phone",
  },
];

const FIRSTS = ["Andre", "Bianca", "Carlos", "Dee", "Elena", "Gabe", "Hector", "Isa", "Luz", "Nate", "Omar", "Rudy", "Sofia"];
const LASTS = ["Garza", "Nguyen", "Ramirez", "Fischer", "Okafor", "Salinas", "Brooks", "Trevino", "Kim", "Castillo", "Moreno", "Patel", "Vega"];
const ROLES: [Employee["team"], string, string][] = [
  ["Warehouse", "Forklift operator", "Tony Reyes"],
  ["Warehouse", "Picker", "Tony Reyes"],
  ["Warehouse", "Loader", "Tony Reyes"],
  ["Drivers", "CDL driver", "Sandra Ellis"],
  ["Drivers", "Local driver", "Sandra Ellis"],
  ["Office", "Dispatcher", "Mike Chen"],
  ["Office", "Billing clerk", "Mike Chen"],
];

export const boardName = (e: Employee) => `${e.first} ${e.last[0]}.`;

export function seedHr(desk: Desk, clock: Clock) {
  const r = rng(`hr:${clock.date}`);
  const employees: Employee[] = STORY_EMPLOYEES.map((e) => ({ ...e }));
  for (let i = 0; i < 13; i++) {
    const [team, role, manager] = ROLES[i % ROLES.length];
    const y = 1965 + Math.floor(r() * 38);
    employees.push({
      id: `RF-${1300 + i * 7}`,
      first: FIRSTS[i],
      last: LASTS[(i * 5) % LASTS.length],
      dob: `${y}-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-${String(1 + Math.floor(r() * 28)).padStart(2, "0")}`,
      phone: `210555${String(300 + i).padStart(4, "0")}`,
      role,
      team,
      manager,
      hired: `${2012 + Math.floor(r() * 13)}-0${1 + Math.floor(r() * 9)}-15`,
      vacation: 8 * Math.floor(2 + r() * 12),
      sick: 8 * Math.floor(1 + r() * 6),
      shift: team === "Warehouse" ? "Mon to Fri, 6 AM to 2:30 PM" : team === "Drivers" ? "Mon to Fri, 5 AM to 3:30 PM" : "Mon to Fri, 8 AM to 5 PM",
      source: "phone",
    });
  }
  const state: HrState = { employees, requests: [], swaps: [], reports: [], asked: [], verified: [], misses: 0 };
  desk.hr = state;

  /* Someone is already out today: called out to this line before dawn
     if that's happened yet, else by phone. And two vacations are
     waiting on supervisors. */
  if (isWorkday(clock.date)) {
    const e = employees[4];
    const byText = clock.minutes > 4 * 60 + 52;
    const at = byText ? stamp(clock.date, 4 * 60 + 52) : stamp(addDays(clock.date, -1), 21 * 60 + 15);
    state.requests.push({ id: `T${desk.seq++}`, empId: e.id, employee: boardName(e), kind: "sick", start: clock.date, end: clock.date, hours: 8, status: "logged", manager: e.manager, at, source: byText ? "aide" : "phone" });
    e.sick -= 8;
  }
  // Questions answered overnight, straight from the handbook.
  const night = nightMoments(B, clock, 2);
  const qs = ["is christmas eve a paid holiday?", "when's the next payday"];
  night.forEach((t, i) => state.asked.push({ q: qs[i], sections: searchHandbook(qs[i]).map((s) => sec(s.id)), at: t, source: "aide" }));
  for (const [i, wk] of [[6, 4], [9, 6]] as const) {
    const e = employees[i];
    let mon = addDays(clock.date, wk * 7);
    while (weekday(mon) !== 1) mon = addDays(mon, 1);
    const days = workdays(mon, addDays(mon, 2));
    state.requests.push({
      id: `T${desk.seq++}`,
      empId: e.id,
      employee: boardName(e),
      kind: "vacation",
      start: days[0],
      end: days[days.length - 1],
      hours: days.length * 8,
      status: "pending",
      manager: e.manager,
      at: stamp(addDays(clock.date, -1), 14 * 60),
      source: "web",
    });
    e.vacation -= days.length * 8;
  }

  // HR's own calendar, about a third full.
  for (let i = 0; i < 6; i++) {
    const date = addDays(clock.date, i);
    const h = hoursOn(B, date);
    if (!h) continue;
    for (const who of B.staff) {
      for (let m = h[0]; m + 30 <= h[1]; m += 30) {
        if (r() > 0.3 || m === 12 * 60) continue;
        const svc: Service = who === "Luis" && r() < 0.5 ? B.services[1] : B.services[0];
        if (conflicts(desk, who, { date, minutes: m }, svc.minutes)) continue;
        const e = employees[3 + Math.floor(r() * (employees.length - 3))];
        desk.bookings.push({
          id: `B${desk.seq++}`,
          service: svc.name,
          start: stamp(date, m),
          minutes: svc.minutes,
          staff: who,
          name: boardName(e),
          phone: e.phone,
          price: 0,
          status: "booked",
          source: r() < 0.5 ? "phone" : "web",
          patientId: e.id,
          reason: svc.name === "Benefits question" ? "Benefits" : "Check-in",
        });
      }
    }
  }
}

/* ═════════════════════════ the tools ═════════════════════════ */

export const HR_TOOLS: ToolName[] = [
  "verify_employee",
  "get_time_off",
  "request_time_off",
  "search_handbook",
  "request_shift_swap",
  "file_report",
  "check_availability",
  "book_appointment",
  "find_bookings",
  "cancel_booking",
  "notify_staff",
];

const ID = { type: "string", description: "Employee ID, like RF-1187." };

export const HR_SCHEMAS: Partial<Record<ToolName, Schema>> = {
  verify_employee: {
    name: "verify_employee",
    description:
      "Confirm who's texting before sharing or changing anything about them. Needs their employee ID and date of birth. After three misses, send them to HR in person or by phone.",
    input_schema: {
      type: "object",
      properties: { employee_id: ID, dob: { type: "string", description: "Date of birth, YYYY-MM-DD." } },
      required: ["employee_id", "dob"],
    },
  },
  get_time_off: {
    name: "get_time_off",
    description: "A verified employee's vacation and sick balances and their upcoming time off.",
    input_schema: { type: "object", properties: { employee_id: ID }, required: ["employee_id"] },
  },
  request_time_off: {
    name: "request_time_off",
    description:
      "Request vacation or unpaid time (their supervisor approves), or log a sick day or bereavement (logged now, supervisor told). Checks notice, the peak-season blackout and the balance. Confirm the dates with them first.",
    input_schema: {
      type: "object",
      properties: {
        employee_id: ID,
        kind: { type: "string", enum: ["vacation", "sick", "bereavement", "unpaid"] },
        start: { type: "string", description: "First day off, YYYY-MM-DD." },
        end: { type: "string", description: "Last day off, YYYY-MM-DD. Same as start for one day." },
      },
      required: ["employee_id", "kind", "start"],
    },
  },
  search_handbook: {
    name: "search_handbook",
    description:
      "Find the handbook sections that answer a policy question. Answer only from what this returns, and cite the section number, like §3.2. No verification needed.",
    input_schema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  request_shift_swap: {
    name: "request_shift_swap",
    description: "Ask a verified employee's supervisor to approve swapping one shift with a coworker on the same team and role, at least 48 hours ahead.",
    input_schema: {
      type: "object",
      properties: { employee_id: ID, date: { type: "string", description: "The shift's date, YYYY-MM-DD." }, coworker: { type: "string", description: "The coworker's name." } },
      required: ["employee_id", "date", "coworker"],
    },
  },
  file_report: {
    name: "file_report",
    description:
      "Send a confidential report to Dana, the HR manager, and no one else: harassment, discrimination, retaliation, safety, pay or anything else they want HR to look into. Summarize what they said in their own terms, without judging it. Anonymous reports don't need an employee_id.",
    input_schema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["harassment", "discrimination", "retaliation", "safety", "pay", "other"] },
        summary: { type: "string", description: "One or two sentences, for Dana." },
        employee_id: ID,
        anonymous: { type: "boolean" },
      },
      required: ["category", "summary"],
    },
  },
  check_availability: {
    name: "check_availability",
    description: "Open times with HR. Meeting types: Meeting with HR (Dana or Luis), Benefits question (Luis). Only offer times this returns.",
    input_schema: {
      type: "object",
      properties: {
        meeting: { type: "string" },
        day: { type: "string", description: "YYYY-MM-DD." },
        after: { type: "string", description: "Earliest start, HH:MM in 24-hour time." },
        staff: { type: "string", description: "Dana or Luis." },
      },
      required: ["meeting"],
    },
  },
  book_appointment: {
    name: "book_appointment",
    description: "Book a verified employee a time check_availability returned. The topic shows on HR's calendar, so keep it to a word or two, or \"Private\".",
    input_schema: {
      type: "object",
      properties: {
        employee_id: ID,
        meeting: { type: "string" },
        start: { type: "string", description: "YYYY-MM-DDTHH:MM, as returned." },
        staff: { type: "string" },
        topic: { type: "string" },
      },
      required: ["employee_id", "meeting", "start", "topic"],
    },
  },
  find_bookings: {
    name: "find_bookings",
    description: "A verified employee's upcoming meetings with HR.",
    input_schema: { type: "object", properties: { employee_id: ID }, required: ["employee_id"] },
  },
  cancel_booking: {
    name: "cancel_booking",
    description: "Cancel a verified employee's meeting with HR.",
    input_schema: { type: "object", properties: { booking_id: { type: "string" } }, required: ["booking_id"] },
  },
  notify_staff: {
    name: "notify_staff",
    description:
      "Message Dana, the HR manager: urgent for a safety emergency or a threat (after telling them to call 911), normal for anything you can't answer from the handbook, legal questions, and anything else you can't handle.",
    input_schema: {
      type: "object",
      properties: {
        urgency: { type: "string", enum: ["urgent", "normal"] },
        reason: { type: "string" },
        summary: { type: "string" },
      },
      required: ["urgency", "reason", "summary"],
    },
  },
};

/* ═════════════════════════ running them ═════════════════════════ */

const KIND_LABEL: Record<TimeOff["kind"], string> = { vacation: "Vacation", sick: "Sick", bereavement: "Bereavement", unpaid: "Unpaid time" };

const range = (start: string, end: string) => (start === end ? fmtDate(start) : `${fmtDate(start)} to ${fmtDate(end)}`);

function gate(desk: Desk, id: unknown): Employee | string {
  const e = desk.hr!.employees.find((x) => x.id === str(id, 12).toUpperCase());
  if (!e) return "No employee with that ID. Use verify_employee.";
  if (!desk.hr!.verified.includes(e.id)) return "This employee hasn't been verified in this conversation. Ask for their employee ID and date of birth and call verify_employee.";
  return e;
}

const MEETING_ALIASES: Record<string, string> = {
  meeting: "Meeting with HR",
  "hr meeting": "Meeting with HR",
  "meet with hr": "Meeting with HR",
  private: "Meeting with HR",
  benefits: "Benefits question",
  "benefits meeting": "Benefits question",
  "401k": "Benefits question",
  insurance: "Benefits question",
};

const findMeeting = (x: unknown) => match(B.services, str(x, 40), MEETING_ALIASES);
const findStaff = (x: unknown) => B.staff.find((s) => norm(s) === norm(str(x, 20))) ?? null;

/** "Andre", "Andre Garza", "garza", "RF-1307" → one coworker, or null if it's ambiguous. */
function findCoworker(hr: HrState, x: unknown, self: Employee): Employee | null {
  const w = norm(str(x, 40));
  if (!w) return null;
  const pool = hr.employees.filter((e) => e.id !== self.id);
  const byId = pool.find((e) => norm(e.id) === w);
  if (byId) return byId;
  const hits = pool.filter((e) => norm(`${e.first} ${e.last}`) === w || norm(e.first) === w || norm(e.last) === w);
  return hits.length === 1 ? hits[0] : null;
}

export function runHrTool(desk: Desk, name: string, a: Record<string, unknown>, clock: Clock): ToolOutcome {
  const hr = desk.hr!;
  const now = stamp(clock.date, clock.minutes);

  switch (name) {
    case "verify_employee": {
      if ((hr.misses ?? 0) >= 3) return fail(desk, "verify_employee — locked after 3 misses", "Three attempts didn't match. Ask them to call HR at (210) 555-0175 or stop by the office.");
      const id = str(a.employee_id, 12).toUpperCase().replace(/^RF(\d)/, "RF-$1");
      const dob = parseDate(a.dob);
      if (!id || !dob) return fail(desk, "verify_employee — need ID and date of birth", "Need their employee ID and date of birth (YYYY-MM-DD).");
      const e = hr.employees.find((x) => x.id === id && x.dob === dob);
      if (!e) {
        hr.misses = (hr.misses ?? 0) + 1;
        return fail(desk, `verify_employee ${id} — no match (${hr.misses}/3)`, "That ID and date of birth don't match our records. Ask them to check both.");
      }
      if (!hr.verified.includes(e.id)) hr.verified.push(e.id);
      return {
        desk,
        ok: true,
        result: { ok: true, employee_id: e.id, first_name: e.first, team: e.team, role: e.role, supervisor: e.manager, shift: e.shift },
        summary: `verify_employee ${boardName(e)} → verified ${e.id}`,
      };
    }

    case "get_time_off": {
      const e = gate(desk, a.employee_id);
      if (typeof e === "string") return fail(desk, "get_time_off — not verified", e);
      const upcoming = hr.requests.filter((t) => t.empId === e.id && t.end >= clock.date);
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          vacation_hours: e.vacation,
          sick_hours: e.sick,
          upcoming: upcoming.map((t) => ({ kind: t.kind, dates: range(t.start, t.end), hours: t.hours, status: t.status === "pending" ? `waiting on ${t.manager}` : "logged" })),
        },
        summary: `get_time_off ${boardName(e)} → ${e.vacation}h vacation, ${e.sick}h sick`,
      };
    }

    case "request_time_off": {
      const e = gate(desk, a.employee_id);
      if (typeof e === "string") return fail(desk, "request_time_off — not verified", e);
      const kind = (["vacation", "sick", "bereavement", "unpaid"] as const).find((k) => k === a.kind);
      if (!kind) return fail(desk, "request_time_off — unknown kind", "kind is vacation, sick, bereavement or unpaid.");
      const start = parseDate(a.start);
      const end = a.end ? parseDate(a.end) : start;
      if (!start || !end || end < start) return fail(desk, "request_time_off — bad dates", "start and end are YYYY-MM-DD, end on or after start.");
      if (start < clock.date) return fail(desk, "request_time_off — in the past", "That date has passed. For a correction, talk to Dana.");
      if (start > addDays(clock.date, 365)) return fail(desk, "request_time_off — too far out", "Requests can be up to a year ahead.");
      const days = workdays(start, end);
      if (!days.length) return fail(desk, "request_time_off — no workdays", "Those are already days off: weekends or paid holidays.");
      if (days.length > 15) return fail(desk, "request_time_off — too long", `More than three weeks off goes through Dana, and may be family or medical leave (${sec("6.1")}).`);
      const hours = days.length * 8;
      const clash = hr.requests.find((t) => t.empId === e.id && t.start <= end && start <= t.end);
      if (clash) return fail(desk, "request_time_off — overlaps", `They already have ${KIND_LABEL[clash.kind].toLowerCase()} on ${range(clash.start, clash.end)}.`);

      const why: string[] = [];
      let earliest: string | undefined;
      if (kind === "vacation") {
        if (start < addDays(clock.date, 14)) {
          earliest = addDays(clock.date, 14);
          while (!isWorkday(earliest)) earliest = addDays(earliest, 1);
          why.push(`vacation needs 14 days' notice (${sec("2.1")})`);
        }
        if (e.team === "Warehouse" && days.some(blackout)) why.push(`warehouse vacation is blacked out December 14 to 24 (${sec("2.5")})`);
        if (hours > e.vacation) why.push(`that's ${hours} hours and they have ${e.vacation}`);
      }
      if (kind === "sick" && start > addDays(clock.date, 30)) why.push("sick time is for illness or an appointment in the next 30 days");
      if (kind === "sick" && hours > e.sick) why.push(`that's ${hours} sick hours and they have ${e.sick}; the rest would be unpaid, so Dana needs to set it up`);
      if (kind === "bereavement" && days.length > 3) why.push(`bereavement is up to 3 paid days (${sec("2.4")}); the rest can be vacation or unpaid`);
      if (why.length)
        return {
          desk,
          ok: false,
          result: { ok: false, error: `Can't request that: ${why.join("; ")}.`, reasons: why, ...(earliest ? { earliest_start: earliest } : {}), vacation_hours: e.vacation },
          summary: `request_time_off ${kind} ${range(start, end)} — refused`,
        };

      const logged = kind === "sick" || kind === "bereavement";
      const late = kind === "sick" && start === clock.date && clock.minutes > shiftStart(e) - 120;
      const t: TimeOff = {
        id: nextId(desk, "T"),
        empId: e.id,
        employee: boardName(e),
        kind,
        start,
        end,
        hours,
        status: logged ? "logged" : "pending",
        manager: e.manager,
        at: now,
        source: "aide",
      };
      hr.requests.push(t);
      if (kind === "vacation") e.vacation -= hours;
      if (kind === "sick") e.sick -= hours;
      const first = e.manager.split(" ")[0];
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          request_id: t.id,
          kind,
          dates: range(start, end),
          hours,
          status: logged ? `logged; ${e.manager} has been told` : `sent to ${e.manager} to approve`,
          ...(kind === "vacation" ? { vacation_hours_left: e.vacation } : {}),
          ...(kind === "sick" ? { sick_hours_left: e.sick } : {}),
          ...(late ? { note: `Under 2 hours' notice (${sec("1.1")}). It's logged, and ${first} sees it was late.` } : {}),
          ...(kind === "sick" && days.length > 3 ? { note: `Out more than three days needs a doctor's note (${sec("2.2")}).` } : {}),
        },
        summary: `request_time_off ${kind} ${range(start, end)} for ${boardName(e)} → ${logged ? "logged" : `waiting on ${first}`}`,
        confirmation: logged
          ? `${B.short}: ${KIND_LABEL[kind]} logged — ${range(start, end)}, ${hours} hours. ${first} knows.${kind === "sick" ? " Feel better." : ""}`
          : `${B.short}: ${KIND_LABEL[kind]} requested — ${range(start, end)}, ${hours} hours. ${first} will approve or deny it, and you'll get a text either way.`,
      };
    }

    case "search_handbook": {
      const q = str(a.question, 200);
      if (!q) return fail(desk, "search_handbook — empty", "What's the question?");
      const found = searchHandbook(q);
      hr.asked.push({ q, sections: found.map((s) => sec(s.id)), at: now, source: "aide" });
      if (!found.length)
        return {
          desk,
          ok: true,
          result: { ok: true, sections: [], note: "The handbook doesn't cover that. Say so, and offer to send the question to Dana." },
          summary: `search_handbook "${q.slice(0, 40)}" → not covered`,
        };
      return {
        desk,
        ok: true,
        result: { ok: true, sections: found.map((s) => ({ section: sec(s.id), title: s.title, text: s.text })) },
        summary: `search_handbook "${q.slice(0, 40)}" → ${found.map((s) => sec(s.id)).join(", ")}`,
      };
    }

    case "request_shift_swap": {
      const e = gate(desk, a.employee_id);
      if (typeof e === "string") return fail(desk, "request_shift_swap — not verified", e);
      const date = parseDate(a.date);
      if (!date || !isWorkday(date)) return fail(desk, "request_shift_swap — not a shift", "That isn't one of their shift days.");
      if (minutesUntil(clock, { date, minutes: shiftStart(e) }) < 48 * 60)
        return fail(desk, "request_shift_swap — under 48 hours", `Swaps need a supervisor's OK at least 48 hours ahead (${sec("3.1")}). For something sooner, call ${e.manager}.`);
      const other = findCoworker(hr, a.coworker, e);
      if (!other) return fail(desk, "request_shift_swap — coworker not found", "Couldn't find exactly one coworker by that name. Ask for their full name.");
      if (other.team !== e.team || other.role !== e.role)
        return fail(desk, "request_shift_swap — different role", `Swaps are with someone on the same team and in the same role (${sec("3.1")}).`);
      const s = { id: nextId(desk, "S"), empId: e.id, employee: boardName(e), with: boardName(other), date, status: "pending" as const, manager: e.manager, at: now, source: "aide" as const };
      hr.swaps.push(s);
      return {
        desk,
        ok: true,
        result: { ok: true, swap_id: s.id, date: fmtDate(date), with: `${other.first} ${other.last}`, status: `sent to ${e.manager}; ${other.first} confirms with them too` },
        summary: `request_shift_swap ${fmtDate(date)} ${boardName(e)} ⇄ ${boardName(other)} → waiting on ${e.manager.split(" ")[0]}`,
      };
    }

    case "file_report": {
      const category = (["harassment", "discrimination", "retaliation", "safety", "pay", "other"] as const).find((c) => c === a.category) ?? "other";
      const summary = str(a.summary, 300);
      if (!summary) return fail(desk, "file_report — empty", "Summarize what they reported.");
      const anonymous = a.anonymous === true;
      let who: Employee | null = null;
      if (!anonymous) {
        const e = gate(desk, a.employee_id);
        if (typeof e === "string") return fail(desk, "file_report — not verified", `${e} Or file it anonymously.`);
        who = e;
      }
      const rep = { id: `C-${String(desk.seq + 1).slice(-4)}`, category, summary, anonymous, at: now, source: "aide" as const };
      desk.seq += 1;
      hr.reports.push(rep);
      const urgent = category === "safety" || /threat|weapon|gun|knife|hurt (me|someone)|kill/i.test(summary);
      // The shared alert says a report exists. What it says goes to Dana alone.
      desk.alerts.push({ id: nextId(desk, "A"), urgency: urgent ? "urgent" : "normal", reason: `Confidential report, ${category}`, summary: `Case ${rep.id}${who ? ` from ${boardName(who)}` : ", anonymous."} Details are in the case, for Dana only.`, at: now });
      const next = isOpen(B, clock) ? null : nextOpening(B, clock);
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          case: rep.id,
          sent_to: "Dana, the HR manager, only",
          dana_replies: !next ? "today" : next.date === clock.date ? `by ${fmtTime(next.minutes + 120)} today` : `by ${fmtDay(next.date, clock.date)} at ${fmtTime(next.minutes + 120)}`,
          retaliation: `Retaliation for reporting isn't allowed (${sec("5.1")}).`,
        },
        summary: `file_report ${category} → ${rep.id}, Dana only`,
      };
    }

    case "check_availability": {
      const svc = findMeeting(a.meeting);
      if (!svc) return fail(desk, "check_availability — unknown meeting", `Meetings: ${B.services.map((s) => s.name).join(", ")}.`);
      const day = str(a.day, 10);
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return fail(desk, "check_availability — bad day", "day must be YYYY-MM-DD.");
      const staff = a.staff ? findStaff(a.staff) : null;
      if (a.staff && !staff) return fail(desk, "check_availability — unknown staff", "HR is Dana and Luis.");
      if (staff && svc.staff && !svc.staff.includes(staff)) return fail(desk, "check_availability — wrong person", `${svc.name}s are with ${svc.staff.join(" or ")}.`);
      if (day && !hoursOn(B, day))
        return { desk, ok: true, result: { ok: true, slots: [], note: `HR is closed ${fmtDate(day)}.` }, summary: `check_availability ${svc.name} ${fmtDate(day)} → closed` };
      const slots = openSlots(desk, clock, svc, { day: day || undefined, after: parseHHMM(a.after), staff });
      return {
        desk,
        ok: true,
        result: { ok: true, meeting: svc.name, slots: slots.map((s) => ({ start: s.start, staff: s.staff, when: fmtWhen(s.start, clock.date) })) },
        summary: `check_availability ${svc.name}${day ? ` ${fmtDate(day)}` : ""}${staff ? ` ${staff}` : ""} → ${slots.length} open`,
      };
    }

    case "book_appointment": {
      const e = gate(desk, a.employee_id);
      if (typeof e === "string") return fail(desk, "book_appointment — not verified", e);
      const svc = findMeeting(a.meeting);
      if (!svc) return fail(desk, "book_appointment — unknown meeting", `Meetings: ${B.services.map((s) => s.name).join(", ")}.`);
      const start = parseStamp(a.start);
      if (!start) return fail(desk, "book_appointment — bad time", "start must be YYYY-MM-DDTHH:MM.");
      const asked = a.staff ? findStaff(a.staff) : null;
      const pool = asked ? [asked] : (svc.staff ?? B.staff);
      let problem = "";
      const who = pool.find((p) => {
        const w = slotProblem(B, desk, clock, start, svc.minutes, p);
        if (w && !problem) problem = w;
        return !w;
      });
      if (!who) return fail(desk, "book_appointment — refused", problem || "That time isn't open.");
      const topic = str(a.topic, 30) || "Private";
      const x: Booking = {
        id: nextId(desk, "B"),
        service: svc.name,
        start: stamp(start.date, start.minutes),
        minutes: svc.minutes,
        staff: who,
        name: boardName(e),
        phone: e.phone,
        price: 0,
        status: "booked",
        source: "aide",
        patientId: e.id,
        reason: topic,
        made: now,
      };
      desk.bookings.push(x);
      return {
        desk,
        ok: true,
        result: { ok: true, booking_id: x.id, meeting: svc.name, start: x.start, when: fmtWhen(x.start, clock.date), staff: who },
        summary: `book_appointment ${svc.name} ${fmtWhen(x.start, clock.date)} with ${who} for ${boardName(e)} → ${x.id}`,
        confirmation: `${B.short}: Booked with ${who}, ${fmtDate(start.date)} at ${fmtTime(start.minutes)}. HR office, second floor. Reply C to cancel.`,
      };
    }

    case "find_bookings": {
      const e = gate(desk, a.employee_id);
      if (typeof e === "string") return fail(desk, "find_bookings — not verified", e);
      const list = desk.bookings.filter((x) => x.patientId === e.id && x.status === "booked" && x.start >= now);
      return {
        desk,
        ok: true,
        result: { ok: true, meetings: list.map((x) => ({ booking_id: x.id, meeting: x.service, when: fmtWhen(x.start, clock.date), staff: x.staff })) },
        summary: `find_bookings ${boardName(e)} → ${list.length} upcoming`,
      };
    }

    case "cancel_booking": {
      const id = str(a.booking_id, 12).toUpperCase();
      const x = desk.bookings.find((y) => y.id === id && y.status === "booked");
      if (!x) return fail(desk, `cancel_booking ${id} — not found`, "No meeting with that id. Use find_bookings.");
      const e = gate(desk, x.patientId);
      if (typeof e === "string") return fail(desk, `cancel_booking ${id} — not verified`, "Verify the employee this meeting belongs to first.");
      x.status = "cancelled";
      x.source = "aide";
      return { desk, ok: true, result: { ok: true, cancelled: x.id }, summary: `cancel_booking ${x.id} ${x.service} ${fmtWhen(x.start, clock.date)}` };
    }

    case "notify_staff": {
      const reason = str(a.reason, 60);
      const summary = str(a.summary, 240);
      if (!reason || !summary) return fail(desk, "notify_staff — empty", "Give a reason and a summary.");
      const urgency = a.urgency === "urgent" ? "urgent" : "normal";
      const next = isOpen(B, clock) ? null : nextOpening(B, clock);
      const onCall = urgency === "urgent" && !!next;
      desk.alerts.push({ id: nextId(desk, "A"), urgency, reason, summary, at: now, ...(onCall ? { to: "the on-call manager" } : {}) });
      const replies =
        urgency === "urgent"
          ? next
            ? "The on-call manager will call you within 30 minutes"
            : "Dana will call you within 30 minutes"
          : next
            ? `Dana will reply when HR opens${next.date === clock.date ? "" : ` ${fmtDay(next.date, clock.date)}`} at ${fmtTime(next.minutes)}`
            : "Dana will reply today";
      return {
        desk,
        ok: true,
        result: { ok: true, sent_to: onCall ? "the on-call manager" : B.escalation, replies },
        summary: `notify_staff ${urgency}: ${reason} → ${onCall ? "on-call manager" : "Dana"}`,
      };
    }
  }
  return fail(desk, `${name} — unknown`, "Unknown tool.");
}

/** 1990-02-14, 2/14/1990 or 2-14-90. */
export function parseDate(x: unknown): string | null {
  const s = str(x, 20);
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (r) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) {
    [m, d, y] = [+r[1], +r[2], +r[3]];
    if (y < 100) y += y > 30 ? 1900 : 2000;
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/* ═════════════════════════ for the prompt and the board ═════════════════════════ */

export function hrNotes(desk: Desk): string[] {
  const hr = desk.hr!;
  const lines: string[] = [];
  for (const id of hr.verified) {
    const e = hr.employees.find((x) => x.id === id);
    if (e) lines.push(`- Verified ${e.first} ${e.last} (${e.id}), ${e.role}, supervisor ${e.manager}.`);
  }
  for (const t of hr.requests.filter((x) => x.source === "aide")) lines.push(`- ${KIND_LABEL[t.kind]} ${range(t.start, t.end)} for ${t.employee}: ${t.status}.`);
  for (const s of hr.swaps.filter((x) => x.source === "aide")) lines.push(`- Swap requested: ${s.employee} with ${s.with} on ${fmtDate(s.date)}.`);
  for (const r of hr.reports) lines.push(`- Confidential report filed, case ${r.id} (${r.category}).`);
  for (const q of hr.asked) lines.push(`- Handbook: "${q.q.slice(0, 60)}" → ${q.sections.join(", ") || "not covered"}.`);
  if (hr.misses) lines.push(`- ${hr.misses} failed identity check${hr.misses === 1 ? "" : "s"} so far.`);
  return lines;
}

export function hrReference(): string {
  return `Meetings: Meeting with HR (Dana or Luis, 30 min), Benefits question (Luis, 30 min).
Handbook sections: ${HANDBOOK.map((s) => `${sec(s.id)} ${s.title}`).join("; ")}. Use search_handbook for the text before answering.`;
}

/* ═════════════════════════ trust boundary ═════════════════════════ */

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const okStr = (x: unknown, max: number) => typeof x === "string" && x.length <= max;
const okNum = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= -1000 && x <= 1000;
const okSource = (x: unknown) => x === "aide" || x === "phone" || x === "walk-in" || x === "web";
const okDate = (x: unknown) => typeof x === "string" && parseDate(x) === x;

export function sanitizeHr(x: unknown): HrState | null {
  if (!isObj(x)) return null;
  const { employees, requests, swaps, reports, asked, verified } = x;
  if (![employees, requests, swaps, reports, asked, verified].every(Array.isArray)) return null;
  const E = employees as unknown[];
  const T = requests as unknown[];
  const S = swaps as unknown[];
  const R = reports as unknown[];
  const Q = asked as unknown[];
  const V = verified as unknown[];
  if (E.length > 40 || T.length > 40 || S.length > 20 || R.length > 20 || Q.length > 40 || V.length > 12) return null;
  const good =
    E.every(
      (e) =>
        isObj(e) &&
        okStr(e.id, 12) &&
        okStr(e.first, 30) &&
        okStr(e.last, 30) &&
        okDate(e.dob) &&
        okStr(e.phone, 12) &&
        okStr(e.role, 40) &&
        (e.team === "Warehouse" || e.team === "Drivers" || e.team === "Office") &&
        okStr(e.manager, 30) &&
        okDate(e.hired) &&
        okNum(e.vacation) &&
        okNum(e.sick) &&
        okStr(e.shift, 40) &&
        okSource(e.source),
    ) &&
    T.every(
      (t) =>
        isObj(t) &&
        okStr(t.id, 12) &&
        okStr(t.empId, 12) &&
        okStr(t.employee, 40) &&
        (t.kind === "vacation" || t.kind === "sick" || t.kind === "bereavement" || t.kind === "unpaid") &&
        okDate(t.start) &&
        okDate(t.end) &&
        okNum(t.hours) &&
        (t.status === "pending" || t.status === "logged") &&
        okStr(t.manager, 30) &&
        !!parseStamp(t.at) &&
        okSource(t.source),
    ) &&
    S.every((s) => isObj(s) && okStr(s.id, 12) && okStr(s.empId, 12) && okStr(s.employee, 40) && okStr(s.with, 40) && okDate(s.date) && s.status === "pending" && okStr(s.manager, 30) && !!parseStamp(s.at) && okSource(s.source)) &&
    R.every((r) => isObj(r) && okStr(r.id, 12) && okStr(r.category, 20) && okStr(r.summary, 300) && typeof r.anonymous === "boolean" && !!parseStamp(r.at) && okSource(r.source)) &&
    Q.every((q) => isObj(q) && okStr(q.q, 200) && Array.isArray(q.sections) && q.sections.length <= 4 && q.sections.every((s) => okStr(s, 8)) && !!parseStamp(q.at) && okSource(q.source));
  const ids = new Set((E as Employee[]).map((e) => e.id));
  const misses = x.misses === undefined ? 0 : x.misses;
  if (!good || !V.every((v) => typeof v === "string" && ids.has(v)) || typeof misses !== "number" || misses < 0 || misses > 10) return null;
  return structuredClone({
    employees: E as HrState["employees"],
    requests: T as HrState["requests"],
    swaps: S as HrState["swaps"],
    reports: R as HrState["reports"],
    asked: Q as HrState["asked"],
    verified: V as string[],
    misses: Math.floor(misses),
  });
}
