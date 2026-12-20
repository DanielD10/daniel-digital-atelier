import { describe, expect, it } from "vitest";
import { nightWindow } from "./core";
import { BUSINESSES } from "./businesses";
import { openSlots, runTool, sanitizeDesk, seedDesk, type Desk } from "./desk";
import { digest } from "./digest";
import { parseStamp, type Clock } from "./time";

/* Thursday 17 December 2026: 11 AM, the shop open; 9 PM, shut. */
const OPEN: Clock = { date: "2026-12-17", minutes: 11 * 60 };
const NIGHT: Clock = { date: "2026-12-17", minutes: 21 * 60 };

/** A booking tomorrow afternoon that a fade fits into, and the barber it's with. */
function busyAfternoon(desk: Desk) {
  const x = desk.bookings.find(
    (b) => b.status === "booked" && b.source !== "aide" && b.minutes >= 45 && b.start.startsWith("2026-12-18") && parseStamp(b.start)!.minutes >= 12 * 60,
  )!;
  const at = parseStamp(x.start)!.minutes;
  const hhmm = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
  return { x, hhmm };
}

describe("the waitlist", () => {
  it("won't take a waitlist spot for a time that's already open", () => {
    const desk = seedDesk("barber", OPEN);
    const fade = BUSINESSES.barber.services[1];
    const free = openSlots(desk, OPEN, fade, { day: "2026-12-18" })[0];
    const t = free.start.slice(11);
    const out = runTool(desk, "join_waitlist", { service: "Skin fade", day: "2026-12-18", from: t, to: t, staff: free.staff, name: "Priya", phone: "2105550162" }, OPEN);
    expect(out.ok).toBe(false);
    expect(out.result.error).toMatch(/is open in that window/);
  });

  it("books the first person waiting into a cancelled time, texts them, and tells the canceller nothing", () => {
    let desk = seedDesk("barber", OPEN);
    const { x, hhmm } = busyAfternoon(desk);
    const join = runTool(desk, "join_waitlist", { service: "Skin fade", day: "2026-12-18", from: hhmm, to: hhmm, staff: x.staff, name: "Priya", phone: "210-555-0162" }, OPEN);
    expect(join.ok).toBe(true);
    expect(join.confirmation).toMatch(/You're on the waitlist for a skin fade/);
    desk = join.desk;
    const cx = runTool(desk, "cancel_booking", { booking_id: x.id }, OPEN);
    expect(cx.ok).toBe(true);
    expect(JSON.stringify(cx.result)).not.toMatch(/Priya/);
    expect(cx.summary).toMatch(/slot → Priya from the waitlist, texted/);
    const mine = cx.desk.bookings.find((b) => b.name === "Priya")!;
    expect(mine).toMatchObject({ service: "Skin fade", start: x.start, staff: x.staff, source: "aide", made: "2026-12-17T11:00" });
    expect(cx.desk.waitlist?.[0]).toMatchObject({ status: "booked", booking: mine.id });
    expect(cx.desk.outbox?.[0].text).toMatch(/^Cielo Barber: Good news, Priya\. A spot opened up, so you're booked: skin fade with \w+, Fri, Dec 18 at/);
    // Round-trips through the server like everything else.
    expect(sanitizeDesk(JSON.parse(JSON.stringify(cx.desk)), "barber")).toEqual(cx.desk);
    expect(sanitizeDesk({ ...cx.desk, waitlist: [{ ...cx.desk.waitlist![0], from: 900, to: 600 }] }, "barber")).toBeNull();
  });

  it("fills a time freed by a move, too", () => {
    let desk = seedDesk("barber", OPEN);
    const { x, hhmm } = busyAfternoon(desk);
    desk = runTool(desk, "join_waitlist", { service: "Beard trim", day: "2026-12-18", from: hhmm, to: hhmm, staff: x.staff, name: "Omar", phone: "2105550170" }, OPEN).desk;
    const svc = BUSINESSES.barber.services.find((s) => s.name === x.service)!;
    const later = openSlots(desk, OPEN, svc, { staff: x.staff }, 60).find((s) => s.start > x.start)!;
    const moved = runTool(desk, "change_booking", { booking_id: x.id, start: later.start }, OPEN);
    expect(moved.ok).toBe(true);
    expect(moved.desk.bookings.some((b) => b.name === "Omar" && b.start === x.start)).toBe(true);
  });

  it("waits a patient for a visit and texts them in Spanish when one opens", () => {
    let desk = seedDesk("clinic", OPEN);
    desk = runTool(desk, "verify_patient", { last_name: "Lopez", dob: "1992-07-19" }, OPEN).desk;
    const x = desk.bookings.find((b) => b.status === "booked" && b.service === "Follow-up visit" && b.start.startsWith("2026-12-18") && b.patientId !== "P-1002")!;
    const t = x.start.slice(11);
    const join = runTool(desk, "join_waitlist", { patient_id: "P-1002", visit_type: "Sick visit", day: "2026-12-18", from: t, to: t, provider: x.staff }, OPEN);
    expect(join.ok).toBe(true);
    // The patient whose visit it is cancels, once they've verified.
    let d = join.desk;
    const owner = d.clinic!.patients.find((p) => p.id === x.patientId)!;
    d = runTool(d, "verify_patient", { last_name: owner.last, dob: owner.dob }, OPEN).desk;
    const cx = runTool(d, "cancel_booking", { booking_id: x.id }, OPEN);
    expect(cx.ok).toBe(true);
    expect(cx.desk.bookings.some((b) => b.patientId === "P-1002" && b.start === x.start && b.service === "Sick visit")).toBe(true);
    expect(cx.desk.outbox?.at(-1)?.text).toMatch(/^Larkspur Clinic: Se abrió un espacio y ya tiene cita: consulta por enfermedad/);
  });
});

describe("the morning summary", () => {
  it("covers the night the shop was shut, and only that", () => {
    const w = nightWindow(BUSINESSES.barber, OPEN)!;
    expect(w).toMatchObject({ from: { date: "2026-12-16", minutes: 19 * 60 }, to: { date: "2026-12-17", minutes: 10 * 60 }, open: true });
    expect(nightWindow(BUSINESSES.barber, NIGHT)).toMatchObject({ from: { date: "2026-12-17", minutes: 19 * 60 }, open: false });
    // Monday, closed: back to Saturday's close.
    const monday = { date: "2026-12-21", minutes: 12 * 60 };
    expect(nightWindow(BUSINESSES.barber, monday)?.from).toEqual({ date: "2026-12-19", minutes: 16 * 60 });
    expect(digest(seedDesk("barber", monday), monday)?.title).toBe("Since you closed Saturday at 4:00 PM");
    expect(digest(seedDesk("barber", { date: "2026-12-20", minutes: 600 }), { date: "2026-12-20", minutes: 600 })?.title).toBe("Since you closed yesterday at 4:00 PM");
  });

  it("only says what's really on the board", () => {
    for (const biz of ["barber", "coffee", "roofing", "clinic", "hr"] as const) {
      const desk = seedDesk(biz, OPEN);
      const d = digest(desk, OPEN)!;
      expect(d.title).toMatch(/^Overnight, /);
      expect(d.lines.length).toBeGreaterThan(1);
      for (const l of d.lines) {
        expect(l.at >= "2026-12-16T13:00" && l.at <= "2026-12-17T10:00").toBe(true);
        expect(l.text).not.toMatch(/undefined|NaN/);
      }
    }
    const barber = seedDesk("barber", OPEN);
    const d = digest(barber, OPEN)!;
    const booked = barber.bookings.filter((b) => b.source === "aide" && b.made);
    expect(d.lines.filter((l) => l.text.startsWith("Booked"))).toHaveLength(booked.length);
    expect(d.value).toBe(`$${booked.reduce((t, b) => t + b.price, 0)}`);
  });

  it("after closing, counts what happened since", () => {
    let desk = seedDesk("barber", NIGHT);
    expect(digest(desk, NIGHT)!.title).toBe("Since you closed at 7:00 PM");
    const before = digest(desk, NIGHT)!.lines.length;
    const slot = openSlots(desk, NIGHT, BUSINESSES.barber.services[0], {})[0];
    desk = runTool(desk, "book_appointment", { service: "Haircut", start: slot.start, staff: slot.staff, name: "Jo", phone: "2105550111" }, NIGHT).desk;
    expect(digest(desk, NIGHT)!.lines.length).toBe(before + 1);
  });
});
