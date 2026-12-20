import { describe, expect, it } from "vitest";
import { runTool, sanitizeDesk, seedDesk, type Desk } from "./desk";
import { searchHandbook } from "./hr";
import { staticPrompt } from "./prompt";
import { type Clock } from "./time";

/* Tuesday 3 November 2026, 10:00 AM: HR is open, peak season is six weeks off. */
const NOV: Clock = { date: "2026-11-03", minutes: 10 * 60 };
/* Thursday 17 December 2026, 3:40 AM: over two hours before the warehouse shift, in peak season. */
const DAWN: Clock = { date: "2026-12-17", minutes: 3 * 60 + 40 };

const hr = (clock: Clock = NOV) => seedDesk("hr", clock);

function verified(desk: Desk, id: string, dob: string, clock: Clock = NOV) {
  const out = runTool(desk, "verify_employee", { employee_id: id, dob }, clock);
  expect(out.ok).toBe(true);
  return out.desk;
}

const KEVIN = ["RF-1042", "1984-09-30"] as const;
const MARCUS = ["RF-1187", "1990-02-14"] as const;

describe("the HR line's day", () => {
  it("has people, someone out, requests waiting, and survives the round trip", () => {
    const desk = hr();
    expect(desk.hr?.employees.length).toBeGreaterThan(12);
    expect(desk.hr?.requests.some((t) => t.status === "logged" && t.start === NOV.date)).toBe(true);
    expect(desk.hr?.requests.filter((t) => t.status === "pending")).toHaveLength(2);
    expect(sanitizeDesk(JSON.parse(JSON.stringify(desk)), "hr")).toEqual(desk);
    expect(sanitizeDesk({ ...desk, hr: { ...desk.hr, verified: ["RF-0000"] } }, "hr")).toBeNull();
    expect(sanitizeDesk({ ...desk, hr: { ...desk.hr, reports: [{ id: "C-1", category: "x", summary: "y".repeat(400), anonymous: false, at: "2026-11-03T10:00", source: "aide" }] } }, "hr")).toBeNull();
  });
});

describe("identity first", () => {
  it("shares nothing until the ID and birthday match, and never someone else's", () => {
    let desk = hr();
    expect(runTool(desk, "get_time_off", { employee_id: KEVIN[0] }, NOV).ok).toBe(false);
    const wrong = runTool(desk, "verify_employee", { employee_id: KEVIN[0], dob: "1984-09-29" }, NOV);
    const nobody = runTool(desk, "verify_employee", { employee_id: "RF-9999", dob: "1984-09-30" }, NOV);
    expect(wrong.result.error).toBe(nobody.result.error);
    desk = verified(desk, ...KEVIN);
    expect(runTool(desk, "get_time_off", { employee_id: KEVIN[0] }, NOV).result).toMatchObject({ vacation_hours: 96, sick_hours: 32 });
    // Verified as Kevin is not verified as Marcus.
    expect(runTool(desk, "get_time_off", { employee_id: MARCUS[0] }, NOV).ok).toBe(false);
    expect(runTool(desk, "request_time_off", { employee_id: MARCUS[0], kind: "sick", start: "2026-11-04" }, NOV).ok).toBe(false);
  });

  it("takes an ID however it's typed, and locks after three misses", () => {
    let desk = hr();
    expect(runTool(desk, "verify_employee", { employee_id: "rf1042", dob: "9/30/84" }, NOV).ok).toBe(true);
    for (let i = 0; i < 3; i++) desk = runTool(desk, "verify_employee", { employee_id: "RF-1042", dob: `1984-01-0${i + 1}` }, NOV).desk;
    expect(runTool(desk, "verify_employee", { employee_id: "RF-1042", dob: "1984-09-30" }, NOV).result.error).toMatch(/call HR/);
  });
});

describe("time off", () => {
  it("files vacation for the supervisor to approve, and takes it off the balance", () => {
    const desk = verified(hr(), ...KEVIN);
    const out = runTool(desk, "request_time_off", { employee_id: KEVIN[0], kind: "vacation", start: "2026-11-30", end: "2026-12-04" }, NOV);
    expect(out.ok).toBe(true);
    expect(out.result).toMatchObject({ hours: 40, vacation_hours_left: 56, status: "sent to Tony Reyes to approve" });
    expect(out.confirmation).toMatch(/^Riverline HR: Vacation requested — Mon, Nov 30 to Fri, Dec 4, 40 hours\. Tony will approve or deny it/);
    // The same days twice is caught.
    expect(runTool(out.desk, "request_time_off", { employee_id: KEVIN[0], kind: "vacation", start: "2026-12-02", end: "2026-12-02" }, NOV).result.error).toMatch(/already have vacation/);
  });

  it("holds the notice rule, peak season and the balance, and says the earliest date that works", () => {
    const desk = verified(hr(), ...KEVIN);
    const soon = runTool(desk, "request_time_off", { employee_id: KEVIN[0], kind: "vacation", start: "2026-11-09" }, NOV);
    expect(soon.ok).toBe(false);
    expect(soon.result.reasons).toEqual(["vacation needs 14 days' notice (§2.1)"]);
    expect(soon.result.earliest_start).toBe("2026-11-17");
    const peak = runTool(desk, "request_time_off", { employee_id: KEVIN[0], kind: "vacation", start: "2026-12-21", end: "2026-12-23" }, NOV);
    expect(peak.result.reasons).toEqual(["warehouse vacation is blacked out December 14 to 24 (§2.5)"]);
    const long = runTool(desk, "request_time_off", { employee_id: KEVIN[0], kind: "vacation", start: "2027-01-04", end: "2027-01-22" }, NOV);
    expect(long.result.error).toMatch(/that's 120 hours and they have 96/);
  });

  it("doesn't charge the paid holidays", () => {
    const desk = verified(hr(), ...KEVIN);
    const xmas = runTool(desk, "request_time_off", { employee_id: KEVIN[0], kind: "vacation", start: "2026-12-28", end: "2027-01-01" }, NOV);
    expect(xmas.result.hours).toBe(32);
  });

  it("logs a sick call-out straight away, and notes a late one", () => {
    let desk = verified(hr(DAWN), ...MARCUS, DAWN);
    const ok = runTool(desk, "request_time_off", { employee_id: MARCUS[0], kind: "sick", start: DAWN.date }, DAWN);
    expect(ok.result).toMatchObject({ status: "logged; Tony Reyes has been told", sick_hours_left: 32 });
    expect(ok.result.note).toBeUndefined();
    const late: Clock = { date: DAWN.date, minutes: 5 * 60 + 30 };
    desk = verified(hr(late), ...MARCUS, late);
    expect(runTool(desk, "request_time_off", { employee_id: MARCUS[0], kind: "sick", start: DAWN.date }, late).result.note).toMatch(/Under 2 hours' notice \(§1\.1\)/);
  });

  it("caps bereavement at three paid days", () => {
    const desk = verified(hr(), ...MARCUS);
    expect(runTool(desk, "request_time_off", { employee_id: MARCUS[0], kind: "bereavement", start: "2026-11-04", end: "2026-11-06" }, NOV).ok).toBe(true);
    expect(runTool(desk, "request_time_off", { employee_id: MARCUS[0], kind: "bereavement", start: "2026-11-04", end: "2026-11-09" }, NOV).result.error).toMatch(/§2\.4/);
  });
});

describe("the handbook", () => {
  it("finds the section a person would point to", () => {
    const top = (q: string) => searchHandbook(q)[0]?.id;
    expect(top("how much pto do i get a year")).toBe("2.1");
    expect(top("my grandma passed away, how many days can i take")).toBe("2.4");
    expect(top("when is payday")).toBe("4.1");
    expect(top("can i trade shifts with someone")).toBe("3.1");
    expect(top("does the 401(k) have a match")).toBe("4.3");
    expect(top("my lead keeps making comments about me")).toBe("5.1");
    expect(searchHandbook("what's the wifi password")).toEqual([]);
  });

  it("tells the model to cite, and keeps a record of what was asked", () => {
    const out = runTool(hr(), "search_handbook", { question: "how does overtime work" }, NOV);
    expect(out.result.sections).toEqual([
      expect.objectContaining({ section: "§3.2", title: "Overtime", text: expect.stringMatching(/1\.5 times/) }),
    ]);
    expect(out.desk.hr?.asked.at(-1)).toMatchObject({ q: "how does overtime work", sections: ["§3.2"], source: "aide" });
  });
});

describe("swaps and reports", () => {
  it("swaps only within a team and role, two days ahead", () => {
    const desk = verified(hr(), ...MARCUS);
    const forklift = desk.hr!.employees.find((e) => e.role === "Forklift operator" && e.id !== MARCUS[0])!;
    const driver = desk.hr!.employees.find((e) => e.team === "Drivers")!;
    expect(runTool(desk, "request_shift_swap", { employee_id: MARCUS[0], date: "2026-11-10", coworker: `${forklift.first} ${forklift.last}` }, NOV).ok).toBe(true);
    expect(runTool(desk, "request_shift_swap", { employee_id: MARCUS[0], date: "2026-11-10", coworker: `${driver.first} ${driver.last}` }, NOV).result.error).toMatch(/same team/);
    expect(runTool(desk, "request_shift_swap", { employee_id: MARCUS[0], date: "2026-11-04", coworker: forklift.first }, NOV).result.error).toMatch(/48 hours/);
  });

  it("sends a report to Dana alone: the shared alert says it exists, not what it says", () => {
    const anon = runTool(hr(), "file_report", { category: "safety", summary: "The dock plate on door 4 is cracked and nobody's fixed it.", anonymous: true }, NOV);
    expect(anon.ok).toBe(true);
    expect(anon.result.sent_to).toBe("Dana, the HR manager, only");
    const alert = anon.desk.alerts.at(-1)!;
    expect(alert.urgency).toBe("urgent");
    expect(JSON.stringify(alert)).not.toMatch(/dock plate/);
    expect(runTool(hr(), "file_report", { category: "harassment", summary: "x", employee_id: "RF-1209" }, NOV).ok).toBe(false);
  });

  it("books HR time only for a verified employee, and only open slots", () => {
    const desk = verified(hr(), ...MARCUS);
    const slots = runTool(desk, "check_availability", { meeting: "benefits", staff: "Luis" }, NOV).result.slots as { start: string; staff: string }[];
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) expect(s.staff).toBe("Luis");
    expect(runTool(desk, "check_availability", { meeting: "benefits", staff: "Dana" }, NOV).ok).toBe(false);
    const booked = runTool(desk, "book_appointment", { employee_id: MARCUS[0], meeting: "Benefits question", start: slots[0].start, topic: "401(k)" }, NOV);
    expect(booked.ok).toBe(true);
    expect(runTool(booked.desk, "book_appointment", { employee_id: MARCUS[0], meeting: "Benefits question", start: slots[0].start, topic: "x" }, NOV).ok).toBe(false);
  });

  it("puts the rules in the prompt", () => {
    const p = staticPrompt("hr");
    expect(p).toContain("Never share anything about another employee");
    expect(p).toContain("§2.1 Vacation");
    expect(p).toMatch(/Never discourage a report/);
    expect(p).not.toMatch(/2026/);
  });
});
