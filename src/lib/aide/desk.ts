import { BUSINESSES, cents, money, type BizId, type Business, type MenuItem, type Service } from "./businesses";
import { CLINIC_SCHEMAS, CLINIC_TOOLS, clinicNotes, clinicPrices, runClinicTool, sanitizeClinic, seedClinic } from "./clinic";
import { HR_SCHEMAS, HR_TOOLS, hrNotes, hrReference, runHrTool, sanitizeHr, seedHr } from "./hr";
import {
  bookingView,
  fail,
  fillFromWaitlist,
  nightMoments,
  waitProblem,
  fmtPhone,
  hoursOn,
  isOpen,
  match,
  minutesUntil,
  nextId,
  nextOpening,
  norm,
  openSlots,
  PEOPLE,
  phoneDigits,
  rng,
  slotProblem,
  str,
  type Alert,
  type Booking,
  type ClinicState,
  type Desk,
  type HrState,
  type Lead,
  type Order,
  type OrderLine,
  type Schema,
  type Source,
  type ToolName,
  type ToolOutcome,
  type Wait,
} from "./core";
import { addDays, fmtDate, fmtDay, fmtTime, fmtWhen, parseHHMM, parseStamp, stamp, weekday, type Clock } from "./time";

export * from "./core";

/**
 * The front desk's world: one business's calendar, order queue,
 * leads and alerts — and the only things the agent can do to them.
 *
 * The model never touches this state directly. It asks for a tool by
 * name, and the tool either does the thing or says exactly why it
 * can't: a slot that is taken, a size the drink doesn't come in, a
 * phone number short a digit. That refusal is the guardrail. An agent
 * cannot book a time that isn't free, quote a price that isn't on the
 * list, or confirm an order it never placed, because the only path to
 * any of those runs through here.
 *
 * Pure functions over plain data, so the same code runs on the server
 * for the live model and in the browser for the scripted scenes, and
 * the tests can drive both.
 */

/* ═════════════════════════ helpers ═════════════════════════ */

const SERVICE_ALIASES: Record<string, string> = {
  fade: "Skin fade",
  "skin fade": "Skin fade",
  "fade and beard": "Fade + beard",
  "fade and beard trim": "Fade + beard",
  "cut and beard": "Fade + beard",
  "haircut and beard": "Fade + beard",
  beard: "Beard trim",
  cut: "Haircut",
  "hair cut": "Haircut",
  kids: "Kids cut",
  "kids haircut": "Kids cut",
  "kid cut": "Kids cut",
  inspection: "Inspection",
  "free inspection": "Inspection",
  "roof inspection": "Inspection",
  estimate: "Inspection",
};

function findService(b: Business, name: unknown): Service | null {
  return match(b.services, str(name), SERVICE_ALIASES);
}

function findStaff(b: Business, name: unknown): string | null {
  const w = norm(str(name));
  if (!w) return null;
  return b.staff.find((s) => norm(s) === w || norm(s).startsWith(w)) ?? null;
}

/* ═════════════════════════ seeding ═════════════════════════ */

/**
 * A believable day already on the books, so the board looks like a
 * working business and the agent has to find real gaps. Seeded by the
 * date, so a visitor who reloads sees the same day.
 */
export function seedDesk(biz: BizId, clock: Clock): Desk {
  const b = BUSINESSES[biz];
  const r = rng(`${biz}:${clock.date}`);
  const desk: Desk = { biz, bookings: [], orders: [], leads: [], alerts: [], seq: 1000 + Math.floor(r() * 400) };
  const person = () => PEOPLE[Math.floor(r() * PEOPLE.length)];
  const phone = () => `210555${String(100 + Math.floor(r() * 99)).padStart(4, "0")}`.slice(0, 10);
  const source = (): Source => (r() < 0.55 ? "phone" : r() < 0.5 ? "walk-in" : "web");

  if (biz === "clinic") {
    seedClinic(desk, clock);
    return desk;
  }
  if (biz === "hr") {
    seedHr(desk, clock);
    return desk;
  }

  if (biz === "barber" || biz === "roofing") {
    let days = 0;
    for (let i = 0; i < 9 && days < 4; i++) {
      const date = addDays(clock.date, i);
      const h = hoursOn(b, date);
      if (!h) continue;
      days += 1;
      for (const staff of b.staff) {
        for (let m = h[0]; m < h[1]; ) {
          const svc = b.services[Math.floor(r() * b.services.length)];
          const fill = biz === "barber" ? 0.46 : 0.3;
          if (m + svc.minutes <= h[1] && r() < fill) {
            desk.bookings.push({
              id: `B${desk.seq++}`,
              service: svc.name,
              start: stamp(date, m),
              minutes: svc.minutes,
              staff,
              name: person(),
              phone: phone(),
              price: svc.price,
              status: "booked",
              source: source(),
            });
            m += svc.minutes + (r() < 0.4 ? b.step : 0);
            m = Math.ceil((m - h[0]) / b.step) * b.step + h[0];
          } else {
            m += b.step;
          }
        }
      }
    }
  }

  if (biz === "coffee") {
    const menu = b.menu!;
    const order = (minutes: number, status: Order["status"], lines: number) => {
      const picked: OrderLine[] = [];
      for (let j = 0; j < lines; j++) {
        const item = menu[Math.floor(r() * menu.length)];
        const size = item.sizes?.[Math.floor(r() * item.sizes.length)];
        const oat = !!item.sizes && r() < 0.25;
        picked.push({
          item: item.name,
          size: size?.label,
          options: oat ? ["Oat milk"] : [],
          qty: 1,
          each: (size?.price ?? item.price ?? 0) + (oat ? 0.75 : 0),
        });
      }
      const sub = Math.round(picked.reduce((t, l) => t + l.each * l.qty, 0) * 100) / 100;
      const tax = Math.round(sub * (b.taxRate ?? 0) * 100) / 100;
      desk.orders.push({
        id: `#${desk.seq++}`,
        name: person(),
        lines: picked,
        subtotal: sub,
        tax,
        total: Math.round((sub + tax) * 100) / 100,
        ready: stamp(clock.date, Math.min(minutes, 23 * 60 + 59)),
        status,
        source: r() < 0.5 ? "web" : "phone",
      });
    };
    // The morning so far, already made and collected.
    const h = hoursOn(b, clock.date);
    if (h && clock.minutes > h[0] + 20) {
      const until = Math.min(clock.minutes - 10, h[1]);
      const n = 4 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) order(h[0] + Math.floor(((i + 0.3 + r() * 0.4) / n) * (until - h[0])), "picked up", 1 + Math.floor(r() * 2));
    }
    // And what's at the window right now.
    if (isOpen(b, clock)) for (let i = 0; i < 3; i++) order(clock.minutes + 3 + i * 3, "queued", 1);
  }

  if (biz === "roofing") {
    const jobs = b.jobs!;
    const yesterday = addDays(clock.date, -1);
    for (let i = 0; i < 2; i++) {
      const job = jobs[Math.floor(r() * (jobs.length - 1))];
      desk.leads.push({
        id: `L${desk.seq++}`,
        job: job.name,
        address: ["Alamo Heights", "Helotes", "Schertz", "Boerne"][Math.floor(r() * 4)],
        details: "Wants a quote",
        urgency: "flexible",
        name: person(),
        phone: phone(),
        range: job.range,
        at: stamp(yesterday, 9 * 60 + Math.floor(r() * 8) * 60),
        source: "web",
      });
    }
  }

  seedNight(desk, clock, r, person, phone);
  return desk;
}

/**
 * What AIDE did while the shop was shut, so the owner's morning summary
 * has something true in it: real bookings in real gaps, a pre-order,
 * a question answered. Same seed, so it's the same night on reload.
 */
function seedNight(desk: Desk, clock: Clock, r: () => number, person: () => string, phone: () => string) {
  const b = BUSINESSES[desk.biz];
  const at = nightMoments(b, clock, 3);
  const log = (i: number, text: string) => at[i] && (desk.log ??= []).push({ at: at[i], text });
  const book = (i: number, service: Service, who?: { name: string; phone: string }) => {
    if (!at[i]) return;
    const made = parseStamp(at[i])!;
    const slot = openSlots(desk, made, service, {}, 12)[3 + Math.floor(r() * 6)];
    if (!slot) return;
    desk.bookings.push({
      id: `B${desk.seq++}`,
      service: service.name,
      start: slot.start,
      minutes: service.minutes,
      staff: slot.staff,
      name: who?.name ?? person(),
      phone: who?.phone ?? phone(),
      price: service.price,
      status: "booked",
      source: "aide",
      made: at[i],
    });
  };
  if (desk.biz === "barber") {
    book(0, b.services[1]);
    log(1, "Answered “are you open Monday?”: closed Sunday and Monday, back Tuesday at 10.");
    book(2, b.services[0]);
  }
  if (desk.biz === "roofing" && at[0]) {
    // A storm-damage job written up after hours, and its inspection booked in the same texts.
    const job = b.jobs!.find((j) => j.name === "Storm damage")!;
    const who = { name: person(), phone: phone() };
    desk.leads.push({
      id: `L${desk.seq++}`,
      job: job.name,
      address: "Helotes",
      details: "Hail last week, dented gutters and some missing shingles. Not leaking.",
      urgency: "soon",
      ...who,
      range: job.range,
      at: at[0],
      source: "aide",
    });
    book(0, b.services[0], who);
  }
  if (desk.biz === "roofing") {
    log(1, "Answered “do you work in Boerne?”: yes, it's in the service area.");
  }
  if (desk.biz === "coffee") {
    const h = hoursOn(b, clock.date);
    if (h && at[0] && at[0] < stamp(clock.date, h[0])) {
      const menu = b.menu!;
      const latte = menu.find((m) => m.name === "Latte")!;
      const taco = menu.find((m) => m.name === "Chorizo and egg taco")!;
      const lines: OrderLine[] = [
        { item: latte.name, size: "16 oz", options: [], qty: 1, each: latte.sizes![1].price },
        { item: taco.name, options: [], qty: 2, each: taco.price! },
      ];
      const sub = Math.round(lines.reduce((t, l) => t + l.each * l.qty, 0) * 100) / 100;
      const tax = Math.round(sub * (b.taxRate ?? 0) * 100) / 100;
      const ready = h[0] + 4;
      desk.orders.push({
        id: `#${desk.seq++}`,
        name: person(),
        lines,
        subtotal: sub,
        tax,
        total: Math.round((sub + tax) * 100) / 100,
        ready: stamp(clock.date, ready),
        status: clock.minutes > ready + 10 ? "picked up" : "queued",
        source: "aide",
        made: at[0],
      });
    }
    log(1, `Answered “where are you parked today?”: ${weekday(clock.date) === 0 || weekday(clock.date) === 6 ? "the Pearl farmers market" : "Hemisfair, by the splash pad"}.`);
  }
}

/* ═════════════════════════ the tools ═════════════════════════ */

const S = {
  check_availability: {
    name: "check_availability",
    description:
      "Find real open times for a service from the calendar. Only ever offer times this returns. Omit `day` to search the next few open days.",
    input_schema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Service name from the list, e.g. \"Skin fade\" or \"Inspection\"." },
        day: { type: "string", description: "YYYY-MM-DD in the shop's local time." },
        after: { type: "string", description: "Earliest start, HH:MM in 24-hour time." },
        staff: { type: "string", description: "Only this person's calendar." },
      },
      required: ["service"],
    },
  },
  book_appointment: {
    name: "book_appointment",
    description:
      "Book a slot that check_availability returned. Needs the customer's first name and a 10-digit phone number. Confirm with the customer before calling this.",
    input_schema: {
      type: "object",
      properties: {
        service: { type: "string" },
        start: { type: "string", description: "Slot start exactly as returned, YYYY-MM-DDTHH:MM." },
        staff: { type: "string" },
        name: { type: "string" },
        phone: { type: "string" },
      },
      required: ["service", "start", "name", "phone"],
    },
  },
  find_bookings: {
    name: "find_bookings",
    description: "Look up this customer's upcoming bookings, orders or leads by phone number or name.",
    input_schema: {
      type: "object",
      properties: { phone: { type: "string" }, name: { type: "string" } },
    },
  },
  change_booking: {
    name: "change_booking",
    description:
      "Move a booking to another time, change its service (for example adding a beard trim) or its barber. Checks the new time is free.",
    input_schema: {
      type: "object",
      properties: {
        booking_id: { type: "string" },
        start: { type: "string", description: "New start, YYYY-MM-DDTHH:MM. Omit to keep the time." },
        service: { type: "string", description: "New service. Omit to keep it." },
        staff: { type: "string" },
      },
      required: ["booking_id"],
    },
  },
  join_waitlist: {
    name: "join_waitlist",
    description:
      "When nothing open suits the customer, put them on the waitlist for a day and a window of start times. If a booking in that window is cancelled or moved, AIDE books them into it automatically and texts them. Needs a first name and a 10-digit phone number. Refuses if a time in the window is already open: book that instead.",
    input_schema: {
      type: "object",
      properties: {
        service: { type: "string" },
        day: { type: "string", description: "YYYY-MM-DD." },
        from: { type: "string", description: "Earliest start they can do, HH:MM in 24-hour time." },
        to: { type: "string", description: "Latest start they can do, HH:MM. Same as from for one exact time." },
        staff: { type: "string", description: "Only if they want one person." },
        name: { type: "string" },
        phone: { type: "string" },
      },
      required: ["service", "day", "from", "to", "name", "phone"],
    },
  },
  cancel_booking: {
    name: "cancel_booking",
    description: "Cancel a booking. Tell the customer about any late-change fee the result mentions.",
    input_schema: {
      type: "object",
      properties: { booking_id: { type: "string" } },
      required: ["booking_id"],
    },
  },
  place_order: {
    name: "place_order",
    description:
      "Place an order for pickup. Items must be on the menu with a size where the drink comes in more than one. Returns prices, total with tax and the ready time.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Name for the order." },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              item: { type: "string" },
              size: { type: "string", description: "\"12 oz\", \"16 oz\" or \"8 oz\"; large is 16 oz, small is 12 oz." },
              options: { type: "array", items: { type: "string" }, description: "e.g. \"Oat milk\", \"Extra shot\", \"Iced\"." },
              qty: { type: "integer", minimum: 1, maximum: 10 },
            },
            required: ["item"],
          },
        },
        note: { type: "string" },
      },
      required: ["name", "items"],
    },
  },
  update_order: {
    name: "update_order",
    description: "Add a note to an order already placed, such as \"oat one extra hot\".",
    input_schema: {
      type: "object",
      properties: { order_id: { type: "string" }, note: { type: "string" } },
      required: ["order_id", "note"],
    },
  },
  create_lead: {
    name: "create_lead",
    description:
      "Log a job enquiry for the owner. Returns the typical price range for that kind of job; it firms up only after an inspection.",
    input_schema: {
      type: "object",
      properties: {
        job: { type: "string", description: "Leak repair, Storm damage, Roof replacement, Kitchen remodel, Bathroom remodel or Other." },
        address: { type: "string" },
        details: { type: "string" },
        urgency: { type: "string", enum: ["emergency", "soon", "flexible"] },
        name: { type: "string" },
        phone: { type: "string" },
      },
      required: ["job", "address", "details", "urgency", "name", "phone"],
    },
  },
  notify_owner: {
    name: "notify_owner",
    description:
      "Text the owner. Use for emergencies, an upset customer, refunds or anything you can't handle. Urgent alerts get a reply within 30 minutes.",
    input_schema: {
      type: "object",
      properties: {
        urgency: { type: "string", enum: ["urgent", "normal"] },
        reason: { type: "string", description: "A few words, e.g. \"Active leak\"." },
        summary: { type: "string", description: "One or two sentences the owner can act on." },
      },
      required: ["urgency", "reason", "summary"],
    },
  },
} satisfies Partial<Record<ToolName, Schema>>;

const TOOLSETS: Record<BizId, ToolName[]> = {
  barber: ["check_availability", "book_appointment", "find_bookings", "change_booking", "cancel_booking", "join_waitlist", "notify_owner"],
  coffee: ["place_order", "update_order", "find_bookings", "notify_owner"],
  roofing: ["create_lead", "check_availability", "book_appointment", "find_bookings", "change_booking", "cancel_booking", "notify_owner"],
  clinic: CLINIC_TOOLS,
  hr: HR_TOOLS,
};

export function toolsFor(biz: BizId): Schema[] {
  if (biz === "clinic") return TOOLSETS.clinic.map((n) => CLINIC_SCHEMAS[n]!);
  if (biz === "hr") return TOOLSETS.hr.map((n) => HR_SCHEMAS[n]!);
  return TOOLSETS[biz].map((n) => S[n as keyof typeof S]);
}

export function allowed(biz: BizId, name: string): name is ToolName {
  return (TOOLSETS[biz] as string[]).includes(name);
}

/** Resolve one order line against the menu, or say what's wrong with it. */
function orderLine(b: Business, raw: Record<string, unknown>): OrderLine | string {
  const want = str(raw.item);
  const item: MenuItem | null = match(b.menu ?? [], want, {
    coffee: "Drip coffee",
    "drip": "Drip coffee",
    horchata: "Horchata latte",
    chai: "Chai latte",
    "hot chocolate": "Mexican hot chocolate",
    "cold coffee": "Cold brew",
    "pan dulce": "Concha",
  });
  if (!item) {
    if (/taco/i.test(want)) return "Which taco: bean and cheese, potato and egg, or chorizo and egg?";
    return `"${want}" isn't on the menu.`;
  }
  let size: string | undefined;
  let price = item.price ?? 0;
  if (item.sizes) {
    const s = norm(str(raw.size));
    const pick =
      item.sizes.length === 1
        ? item.sizes[0]
        : item.sizes.find((z) => {
            const n = norm(z.label);
            return (
              n === s ||
              n.replace(" oz", "") === s ||
              (/(large|big|grande|16)/.test(s) && n.startsWith("16")) ||
              (/(small|regular|12)/.test(s) && n.startsWith("12"))
            );
          });
    if (!pick) return `${item.name} comes in ${item.sizes.map((z) => z.label).join(" or ")} — which size?`;
    size = pick.label;
    price = pick.price;
  }
  const options: string[] = [];
  const list = Array.isArray(raw.options) ? raw.options.slice(0, 6) : [];
  for (const o of list) {
    const opt = match(b.options ?? [], str(o), {
      oat: "Oat milk",
      almond: "Almond milk",
      shot: "Extra shot",
      "double": "Extra shot",
      "double shot": "Extra shot",
      ice: "Iced",
      "on ice": "Iced",
      hot: "Extra hot",
    });
    if (!opt) return `"${str(o)}" isn't an option. Options: ${(b.options ?? []).map((x) => x.name).join(", ")}.`;
    options.push(opt.name);
    price += opt.price;
  }
  const qty = Math.min(10, Math.max(1, Math.floor(Number(raw.qty) || 1)));
  return { item: item.name, size, options, qty, each: Math.round(price * 100) / 100 };
}

const lineText = (l: OrderLine) =>
  `${l.qty > 1 ? `${l.qty} × ` : ""}${l.size ? `${l.size} ` : ""}${l.item}${l.options.length ? ` (${l.options.join(", ").toLowerCase()})` : ""}`;

export const orderText = (o: Order) => o.lines.map(lineText).join(", ");

/**
 * Run one tool call. Never throws: a bad input comes back as an error
 * the model can read and recover from, the way a person at a desk
 * would hear "that slot's gone" and offer the next one.
 */
/** The text a waitlisted customer gets when a cancellation becomes their booking. */
function waitText(b: Business, w: Wait, x: Booking): string {
  const s = parseStamp(x.start)!;
  return `${b.short}: Good news, ${w.name}. A spot opened up, so you're booked: ${x.service.toLowerCase()} with ${x.staff}, ${fmtDate(s.date)} at ${fmtTime(s.minutes)}. Reply C to cancel.`;
}

export function runTool(desk0: Desk, name: string, input: unknown, clock: Clock): ToolOutcome {
  const b = BUSINESSES[desk0.biz];
  const desk: Desk = structuredClone(desk0);
  const a = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;

  if (!allowed(desk.biz, name)) return fail(desk, `${name} — not available here`, `No tool called ${name} at ${b.name}.`);
  if (desk.biz === "clinic") return runClinicTool(desk, name, a, clock);
  if (desk.biz === "hr") return runHrTool(desk, name, a, clock);

  switch (name) {
    case "check_availability": {
      const service = findService(b, a.service);
      if (!service)
        return fail(desk, `check_availability ${str(a.service, 30)} — unknown service`, `Unknown service. Services: ${b.services.map((s) => s.name).join(", ")}.`);
      const day = str(a.day, 10);
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return fail(desk, "check_availability — bad day", "day must be YYYY-MM-DD.");
      const staff = a.staff ? findStaff(b, a.staff) : null;
      if (a.staff && !staff) return fail(desk, "check_availability — unknown staff", `Staff: ${b.staff.join(", ")}.`);
      const after = parseHHMM(a.after);
      if (day && !hoursOn(b, day)) {
        return {
          desk,
          ok: true,
          result: { ok: true, service: service.name, slots: [], note: `Closed on ${fmtDate(day)}.` },
          summary: `check_availability ${service.name} ${fmtDate(day)} → closed that day`,
        };
      }
      const slots = openSlots(desk, clock, service, { day: day || undefined, after, staff });
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          service: service.name,
          minutes: service.minutes,
          price: money(service.price),
          slots: slots.map((s) => ({ start: s.start, staff: s.staff, when: fmtWhen(s.start, clock.date) })),
          ...(slots.length ? {} : { note: "Nothing open then. Try another day or time." }),
        },
        summary: `check_availability ${service.name}${day ? ` ${fmtDate(day)}` : ""}${after != null ? ` after ${fmtTime(after)}` : ""} → ${slots.length} open`,
      };
    }

    case "book_appointment": {
      const service = findService(b, a.service);
      if (!service) return fail(desk, "book_appointment — unknown service", `Unknown service. Services: ${b.services.map((s) => s.name).join(", ")}.`);
      const start = parseStamp(a.start);
      if (!start) return fail(desk, "book_appointment — bad time", "start must be YYYY-MM-DDTHH:MM, as check_availability returns it.");
      const nm = str(a.name, 40);
      if (!nm) return fail(desk, "book_appointment — no name", "Need the customer's name.");
      const ph = phoneDigits(a.phone);
      if (!ph) return fail(desk, "book_appointment — bad phone", "Need a 10-digit phone number.");
      const requested = a.staff ? findStaff(b, a.staff) : null;
      const candidates = requested ? [requested] : b.staff;
      let problem = "";
      const staff = candidates.find((p) => {
        const why = slotProblem(b, desk, clock, start, service.minutes, p);
        if (why && !problem) problem = why;
        return !why;
      });
      if (!staff) return fail(desk, `book_appointment ${fmtWhen(stamp(start.date, start.minutes), clock.date)} — refused`, problem || "That time isn't available.");
      const booking: Booking = {
        id: nextId(desk, "B"),
        service: service.name,
        start: stamp(start.date, start.minutes),
        minutes: service.minutes,
        staff,
        name: nm,
        phone: ph,
        price: service.price,
        status: "booked",
        source: "aide",
        made: stamp(clock.date, clock.minutes),
      };
      desk.bookings.push(booking);
      const inspection = b.id === "roofing";
      return {
        desk,
        ok: true,
        result: { ok: true, ...bookingView(booking, clock) },
        summary: `book_appointment ${service.name} ${fmtWhen(booking.start, clock.date)} with ${staff} → ${booking.id}`,
        confirmation: inspection
          ? `${b.short}: Inspection booked — ${fmtDate(start.date)} at ${fmtTime(start.minutes)} with ${staff}. Free, about an hour on site.`
          : `${b.short}: Confirmed — ${service.name}, ${fmtDate(start.date)} at ${fmtTime(start.minutes)} with ${staff}. Reply C to cancel.`,
      };
    }

    case "find_bookings": {
      const ph = phoneDigits(a.phone);
      const nm = norm(str(a.name, 40));
      if (!ph && !nm) return fail(desk, "find_bookings — nothing to search by", "Give a phone number or a name.");
      const who = (n: string, p: string) => (ph && p === ph) || (!!nm && norm(n).startsWith(nm));
      const now = stamp(clock.date, clock.minutes);
      const bookings = desk.bookings.filter((x) => x.status === "booked" && x.start >= now && who(x.name, x.phone)).map((x) => bookingView(x, clock));
      const orders = desk.orders
        .filter((o) => o.status === "queued" && who(o.name, ""))
        .map((o) => ({ order_id: o.id, items: orderText(o), total: cents(o.total), ready: fmtWhen(o.ready, clock.date) }));
      const leads = desk.leads.filter((l) => who(l.name, l.phone)).map((l) => ({ lead_id: l.id, job: l.job, urgency: l.urgency }));
      const n = bookings.length + orders.length + leads.length;
      return {
        desk,
        ok: true,
        result: { ok: true, bookings, orders, leads },
        summary: `find_bookings ${ph ? fmtPhone(ph) : str(a.name, 20)} → ${n} found`,
      };
    }

    case "change_booking": {
      const id = str(a.booking_id, 12).toUpperCase();
      const x = desk.bookings.find((y) => y.id === id && y.status === "booked");
      if (!x) return fail(desk, `change_booking ${id} — not found`, "No active booking with that id. Use find_bookings.");
      const service = a.service ? findService(b, a.service) : b.services.find((s) => s.name === x.service) ?? null;
      if (!service) return fail(desk, "change_booking — unknown service", `Unknown service. Services: ${b.services.map((s) => s.name).join(", ")}.`);
      const start = a.start ? parseStamp(a.start) : parseStamp(x.start);
      if (!start) return fail(desk, "change_booking — bad time", "start must be YYYY-MM-DDTHH:MM.");
      const staff = a.staff ? findStaff(b, a.staff) : x.staff;
      if (!staff) return fail(desk, "change_booking — unknown staff", `Staff: ${b.staff.join(", ")}.`);
      const why = slotProblem(b, desk, clock, start, service.minutes, staff, x.id);
      if (why) return fail(desk, `change_booking ${x.id} — refused`, why);
      const before = `${x.service} ${fmtWhen(x.start, clock.date)}`;
      const was = parseStamp(x.start)!;
      const wasStaff = x.staff;
      x.service = service.name;
      x.minutes = service.minutes;
      x.price = service.price;
      x.start = stamp(start.date, start.minutes);
      x.staff = staff;
      x.source = "aide";
      // Moving out of a time frees it for whoever's waiting on it.
      const moved = was.date !== start.date || was.minutes !== start.minutes || wasStaff !== staff;
      const filled = moved ? fillFromWaitlist(desk, clock, was, wasStaff, (w, y) => waitText(b, w, y)) : null;
      return {
        desk,
        ok: true,
        result: { ok: true, ...bookingView(x, clock) },
        summary: `change_booking ${x.id}: ${before} → ${x.service} ${fmtWhen(x.start, clock.date)}${filled ? ` · old time → ${filled.wait.name} from the waitlist` : ""}`,
        confirmation: `${b.short}: Updated — ${x.service}, ${fmtDate(start.date)} at ${fmtTime(start.minutes)} with ${staff}.`,
      };
    }

    case "cancel_booking": {
      const id = str(a.booking_id, 12).toUpperCase();
      const x = desk.bookings.find((y) => y.id === id && y.status === "booked");
      if (!x) return fail(desk, `cancel_booking ${id} — not found`, "No active booking with that id. Use find_bookings.");
      x.status = "cancelled";
      const s = parseStamp(x.start)!;
      const late = b.id === "barber" && minutesUntil(clock, s) < 24 * 60;
      // The customer who cancelled is never told who got their time.
      const filled = fillFromWaitlist(desk, clock, s, x.staff, (w, y) => waitText(b, w, y));
      return {
        desk,
        ok: true,
        result: { ok: true, cancelled: bookingView(x, clock), ...(late ? { fee: "Inside 24 hours: a $15 late-change fee applies." } : {}) },
        summary: `cancel_booking ${x.id} ${x.service} ${fmtWhen(x.start, clock.date)}${late ? " (late fee)" : ""}${filled ? ` · slot → ${filled.wait.name} from the waitlist, texted` : ""}`,
        confirmation: `${b.short}: Cancelled — ${x.service}, ${fmtDate(s.date)} at ${fmtTime(s.minutes)}.`,
      };
    }

    case "join_waitlist": {
      const service = findService(b, a.service);
      if (!service) return fail(desk, "join_waitlist — unknown service", `Services: ${b.services.map((s) => s.name).join(", ")}.`);
      const day = str(a.day, 10);
      const from = parseHHMM(a.from);
      const to = a.to ? parseHHMM(a.to) : from;
      const why = waitProblem(b, clock, service, day, from, to);
      if (why) return fail(desk, "join_waitlist — refused", why);
      const staff = a.staff ? findStaff(b, a.staff) : null;
      if (a.staff && !staff) return fail(desk, "join_waitlist — unknown staff", `Staff: ${b.staff.join(", ")}.`);
      const name = str(a.name, 40);
      const ph = phoneDigits(a.phone);
      if (!name || !ph) return fail(desk, "join_waitlist — need name and phone", "Need a first name and a 10-digit phone number.");
      const open = openSlots(desk, clock, service, { day, after: from, staff }, 60).filter((s) => parseStamp(s.start)!.minutes <= to!);
      if (open.length) return fail(desk, "join_waitlist — there's an opening", `${fmtTime(parseStamp(open[0].start)!.minutes)} with ${open[0].staff} is open in that window. Offer it instead.`);
      const list = (desk.waitlist ??= []);
      if (list.filter((w) => w.status === "waiting").length >= 20) return fail(desk, "join_waitlist — full", "The waitlist is full for now.");
      if (list.some((w) => w.status === "waiting" && w.phone === ph && w.day === day)) return fail(desk, "join_waitlist — already on it", "They're already on the waitlist for that day.");
      const w: Wait = { id: nextId(desk, "W"), service: service.name, day, from: from!, to: to!, ...(staff ? { staff } : {}), name, phone: ph, at: stamp(clock.date, clock.minutes), status: "waiting", source: "aide" };
      list.push(w);
      const position = list.filter((y) => y.status === "waiting" && y.day === day).length;
      const window = `${fmtDate(day)}, ${fmtTime(w.from)}${w.to !== w.from ? ` to ${fmtTime(w.to)}` : ""}`;
      return {
        desk,
        ok: true,
        result: { ok: true, waitlist_id: w.id, position, window, note: "If a time in that window opens, they're booked and texted automatically. Nothing for them to do." },
        summary: `join_waitlist ${service.name} ${window} for ${name} → #${position}`,
        confirmation: `${b.short}: You're on the waitlist for a ${service.name.toLowerCase()}, ${window}. If it opens up, we'll book you and text you.`,
      };
    }

    case "place_order": {
      const nm = str(a.name, 40);
      if (!nm) return fail(desk, "place_order — no name", "Need a name for the order.");
      const items = Array.isArray(a.items) ? a.items.slice(0, 12) : [];
      if (!items.length) return fail(desk, "place_order — empty", "The order has no items.");
      const lines: OrderLine[] = [];
      for (const it of items) {
        const line = orderLine(b, (it && typeof it === "object" ? it : {}) as Record<string, unknown>);
        if (typeof line === "string") return fail(desk, `place_order — ${line.slice(0, 48)}`, line);
        lines.push(line);
      }
      const subtotal = Math.round(lines.reduce((t, l) => t + l.each * l.qty, 0) * 100) / 100;
      const tax = Math.round(subtotal * (b.taxRate ?? 0) * 100) / 100;
      const total = Math.round((subtotal + tax) * 100) / 100;
      const work = lines.reduce((t, l) => t + (b.menu!.find((m) => m.name === l.item)?.minutes ?? 2) * l.qty, 0);
      const open = isOpen(b, clock);
      let ready: string;
      if (open) {
        const now = stamp(clock.date, clock.minutes);
        const ahead = desk.orders.filter((o) => o.status === "queued" && o.ready > now).length * 3;
        ready = stamp(clock.date, Math.min(clock.minutes + Math.max(4, ahead + work), 23 * 60 + 59));
      } else {
        const opening = nextOpening(b, clock)!;
        ready = stamp(opening.date, opening.minutes + 5 + work);
      }
      const order: Order = {
        id: nextId(desk, "#"),
        name: nm,
        lines,
        note: str(a.note, 80) || undefined,
        subtotal,
        tax,
        total,
        ready,
        status: "queued",
        source: "aide",
        made: stamp(clock.date, clock.minutes),
      };
      desk.orders.push(order);
      const when = fmtWhen(ready, clock.date);
      const count = lines.reduce((t, l) => t + l.qty, 0);
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          order_id: order.id,
          items: lines.map((l) => ({ line: lineText(l), each: cents(l.each), qty: l.qty })),
          subtotal: cents(subtotal),
          tax: cents(tax),
          total: cents(total),
          ready: when,
          truck_open_now: open,
          ...(open ? {} : { note: `The truck is closed now; this is made first thing when it opens.` }),
        },
        summary: `place_order ${order.id}: ${orderText(order)} → ${cents(total)}, ready ${when}`,
        confirmation: `${b.short}: Order ${order.id} — ${count} item${count === 1 ? "" : "s"}, ${cents(total)}. Ready ${when}. Pay at the window.`,
      };
    }

    case "update_order": {
      const id = str(a.order_id, 12);
      const o = desk.orders.find((y) => y.id === id || y.id === `#${id.replace(/^#/, "")}`);
      if (!o || o.status !== "queued") return fail(desk, `update_order ${id} — not found`, "No open order with that id.");
      const note = str(a.note, 80);
      if (!note) return fail(desk, "update_order — empty note", "The note is empty.");
      o.note = o.note ? `${o.note}; ${note}` : note;
      return { desk, ok: true, result: { ok: true, order_id: o.id, note: o.note }, summary: `update_order ${o.id}: "${note}"` };
    }

    case "create_lead": {
      const job =
        match(b.jobs ?? [], str(a.job), {
          leak: "Leak repair",
          "roof leak": "Leak repair",
          storm: "Storm damage",
          hail: "Storm damage",
          "hail damage": "Storm damage",
          "new roof": "Roof replacement",
          reroof: "Roof replacement",
          replacement: "Roof replacement",
          kitchen: "Kitchen remodel",
          bathroom: "Bathroom remodel",
          bath: "Bathroom remodel",
        }) ?? b.jobs!.find((j) => j.name === "Other")!;
      const address = str(a.address, 100);
      if (address.length < 5) return fail(desk, "create_lead — no address", "Need the job address.");
      const nm = str(a.name, 40);
      if (!nm) return fail(desk, "create_lead — no name", "Need the customer's name.");
      const ph = phoneDigits(a.phone);
      if (!ph) return fail(desk, "create_lead — bad phone", "Need a 10-digit phone number.");
      const urgency = (["emergency", "soon", "flexible"] as const).find((u) => u === a.urgency) ?? "soon";
      const lead: Lead = {
        id: nextId(desk, "L"),
        job: job.name,
        address,
        details: str(a.details, 160) || "—",
        urgency,
        name: nm,
        phone: ph,
        range: job.range,
        at: stamp(clock.date, clock.minutes),
        source: "aide",
      };
      desk.leads.push(lead);
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          lead_id: lead.id,
          job: job.name,
          typical_range: job.range ? `${money(job.range[0])} to ${money(job.range[1])}` : "priced after inspection",
          note: job.note,
        },
        summary: `create_lead ${lead.id}: ${job.name}, ${urgency} → ${job.range ? `${money(job.range[0])}–${money(job.range[1])}` : "after inspection"}`,
      };
    }

    case "notify_owner": {
      const reason = str(a.reason, 60);
      const summary = str(a.summary, 240);
      if (!reason || !summary) return fail(desk, "notify_owner — empty", "Give a reason and a summary.");
      const urgency = a.urgency === "urgent" ? "urgent" : "normal";
      const alert: Alert = { id: nextId(desk, "A"), urgency, reason, summary, at: stamp(clock.date, clock.minutes) };
      desk.alerts.push(alert);
      // An owner answers an emergency whenever it lands; anything else
      // waits for the shop to open, and the customer should hear when.
      const next = isOpen(b, clock) ? null : nextOpening(b, clock);
      const later = !next
        ? "today"
        : `${fmtDay(next.date, clock.date)}${next.minutes < 12 * 60 ? " morning" : ""}`.replace("today morning", "this morning");
      return {
        desk,
        ok: true,
        result: { ok: true, sent_to: b.owner, replies_within: urgency === "urgent" ? "30 minutes" : later },
        summary: `notify_owner ${urgency}: ${reason} → texted ${b.owner}`,
      };
    }
  }
  return fail(desk, `${name} — unknown`, "Unknown tool.");
}

/* ═════════════════════════ for the prompt ═════════════════════════ */

/** What this conversation has already done, so a follow-up can refer to it. */
export function sessionNotes(desk: Desk, clock: Clock): string {
  if (desk.biz === "hr") {
    const lines = hrNotes(desk);
    for (const al of desk.alerts.filter((y) => y.at >= stamp(clock.date, 0))) lines.push(`- Dana alerted (${al.urgency}): ${al.reason}.`);
    return lines.length ? lines.join("\n") : "- Nothing yet. No one has been verified.";
  }
  if (desk.biz === "clinic") {
    const lines = clinicNotes(desk, clock);
    for (const al of desk.alerts.filter((y) => y.at >= stamp(clock.date, 0))) lines.push(`- Nurse alerted (${al.urgency}): ${al.reason}.`);
    return lines.length ? lines.join("\n") : "- Nothing yet. No one has been verified.";
  }
  const lines: string[] = [];
  for (const x of desk.bookings.filter((y) => y.source === "aide"))
    lines.push(`- Booking ${x.id}: ${x.service} ${fmtWhen(x.start, clock.date)} with ${x.staff} for ${x.name}, ${fmtPhone(x.phone)} (${x.status}).`);
  for (const o of desk.orders.filter((y) => y.source === "aide"))
    lines.push(`- Order ${o.id} for ${o.name}: ${orderText(o)}; total ${cents(o.total)}; ready ${fmtWhen(o.ready, clock.date)}${o.note ? `; note "${o.note}"` : ""}.`);
  for (const l of desk.leads.filter((y) => y.source === "aide"))
    lines.push(`- Lead ${l.id}: ${l.job} at ${l.address} for ${l.name}, ${fmtPhone(l.phone)} (${l.urgency}).`);
  for (const al of desk.alerts) lines.push(`- Owner alerted (${al.urgency}): ${al.reason}.`);
  return lines.length ? lines.join("\n") : "- Nothing yet.";
}

/* ═════════════════════════ trust boundary ═════════════════════════ */

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const okStr = (x: unknown, max: number) => typeof x === "string" && x.length <= max;
const okNum = (x: unknown) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 1e6;
const okSource = (x: unknown) => x === "aide" || x === "phone" || x === "walk-in" || x === "web";

/**
 * The desk comes back from the browser on every live turn — the server
 * keeps nothing between messages. It is a sandbox, so a visitor
 * editing it only changes their own demo, but it is still checked
 * field by field and capped before the model or a tool sees it.
 * Anything off and the caller starts the day fresh instead.
 */
export function sanitizeDesk(x: unknown, biz: BizId): Desk | null {
  if (!isObj(x) || x.biz !== biz || !okNum(x.seq)) return null;
  let clinic: ClinicState | undefined;
  if (biz === "clinic") {
    const c = sanitizeClinic(x.clinic);
    if (!c) return null;
    clinic = c;
  }
  let hr: HrState | undefined;
  if (biz === "hr") {
    const h = sanitizeHr(x.hr);
    if (!h) return null;
    hr = h;
  }
  const extras = sanitizeExtras(x);
  if (!extras) return null;
  const { bookings, orders, leads, alerts } = x;
  if (![bookings, orders, leads, alerts].every(Array.isArray)) return null;
  const B = bookings as unknown[];
  const O = orders as unknown[];
  const L = leads as unknown[];
  const A = alerts as unknown[];
  if (B.length > 160 || O.length > 60 || L.length > 40 || A.length > 30) return null;
  const goodB = B.every(
    (y) =>
      isObj(y) &&
      okStr(y.id, 12) &&
      okStr(y.service, 40) &&
      !!parseStamp(y.start) &&
      okNum(y.minutes) &&
      okStr(y.staff, 20) &&
      okStr(y.name, 40) &&
      okStr(y.phone, 12) &&
      okNum(y.price) &&
      (y.status === "booked" || y.status === "cancelled") &&
      okSource(y.source) &&
      (y.patientId === undefined || okStr(y.patientId, 12)) &&
      (y.reason === undefined || okStr(y.reason, 80)) &&
      (y.made === undefined || !!parseStamp(y.made)),
  );
  const goodO = O.every(
    (y) =>
      isObj(y) &&
      okStr(y.id, 12) &&
      okStr(y.name, 40) &&
      Array.isArray(y.lines) &&
      y.lines.length <= 12 &&
      y.lines.every(
        (l: unknown) =>
          isObj(l) &&
          okStr(l.item, 40) &&
          (l.size === undefined || okStr(l.size, 10)) &&
          Array.isArray(l.options) &&
          l.options.length <= 6 &&
          l.options.every((o: unknown) => okStr(o, 20)) &&
          okNum(l.qty) &&
          okNum(l.each),
      ) &&
      (y.note === undefined || okStr(y.note, 200)) &&
      okNum(y.subtotal) &&
      okNum(y.tax) &&
      okNum(y.total) &&
      !!parseStamp(y.ready) &&
      (y.made === undefined || !!parseStamp(y.made)) &&
      (y.status === "queued" || y.status === "picked up") &&
      okSource(y.source),
  );
  const goodL = L.every(
    (y) =>
      isObj(y) &&
      okStr(y.id, 12) &&
      okStr(y.job, 40) &&
      okStr(y.address, 100) &&
      okStr(y.details, 160) &&
      (y.urgency === "emergency" || y.urgency === "soon" || y.urgency === "flexible") &&
      okStr(y.name, 40) &&
      okStr(y.phone, 12) &&
      (y.range === null || (Array.isArray(y.range) && y.range.length === 2 && y.range.every(okNum))) &&
      !!parseStamp(y.at) &&
      okSource(y.source),
  );
  const goodA = A.every(
    (y) =>
      isObj(y) &&
      okStr(y.id, 12) &&
      (y.urgency === "urgent" || y.urgency === "normal") &&
      okStr(y.reason, 60) &&
      okStr(y.summary, 240) &&
      !!parseStamp(y.at) &&
      (y.to === undefined || okStr(y.to, 30)),
  );
  if (!goodB || !goodO || !goodL || !goodA) return null;
  return structuredClone({
    biz,
    bookings: B as Booking[],
    orders: O as Order[],
    leads: L as Lead[],
    alerts: A as Alert[],
    seq: Math.floor(x.seq as number),
    ...(clinic ? { clinic } : {}),
    ...(hr ? { hr } : {}),
    ...extras,
  });
}

/** The services and menu as the model reads them. */
export function priceList(b: Business): string {
  if (b.id === "clinic") return clinicPrices();
  if (b.id === "hr") return hrReference();
  if (b.menu) {
    const menu = b.menu
      .map((m) => `- ${m.name}: ${m.sizes ? m.sizes.map((s) => `${s.label} ${cents(s.price)}`).join(", ") : cents(m.price ?? 0)}`)
      .join("\n");
    const opts = (b.options ?? []).map((o) => `${o.name}${o.price ? ` +${cents(o.price)}` : ""}`).join(", ");
    return `Menu:\n${menu}\nOptions: ${opts}.`;
  }
  const services = b.services
    .map((s) => `- ${s.name}: ${s.minutes} min, ${s.price ? money(s.price) : "free"}${s.note ? ` (${s.note})` : ""}`)
    .join("\n");
  const jobs = b.jobs
    ? `\nTypical job ranges (always say a firm price needs an inspection):\n${b.jobs
        .map((j) => `- ${j.name}: ${j.range ? `${money(j.range[0])} to ${money(j.range[1])}` : "after inspection"} — ${j.note}`)
        .join("\n")}`
    : "";
  return `Services:\n${services}${jobs}`;
}

/** The waitlist, the outbox and the night's log: optional, and held to the same standard as the rest. */
function sanitizeExtras(x: Record<string, unknown>): Pick<Desk, "waitlist" | "outbox" | "log"> | null {
  const isO = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const s = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
  const out: Pick<Desk, "waitlist" | "outbox" | "log"> = {};
  if (x.waitlist !== undefined) {
    const W = x.waitlist;
    if (!Array.isArray(W) || W.length > 30) return null;
    const ok = W.every(
      (w) =>
        isO(w) &&
        s(w.id, 12) &&
        s(w.service, 40) &&
        typeof w.day === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(w.day) &&
        typeof w.from === "number" &&
        typeof w.to === "number" &&
        w.from >= 0 &&
        w.to <= 1440 &&
        w.from <= w.to &&
        (w.staff === undefined || s(w.staff, 20)) &&
        s(w.name, 40) &&
        s(w.phone, 12) &&
        (w.patientId === undefined || s(w.patientId, 12)) &&
        !!parseStamp(w.at) &&
        (w.status === "waiting" || w.status === "booked") &&
        (w.booking === undefined || s(w.booking, 12)) &&
        (w.source === "aide" || w.source === "phone" || w.source === "walk-in" || w.source === "web"),
    );
    if (!ok) return null;
    out.waitlist = W as Wait[];
  }
  if (x.outbox !== undefined) {
    const M = x.outbox;
    if (!Array.isArray(M) || M.length > 30) return null;
    if (!M.every((m) => isO(m) && s(m.id, 12) && s(m.to, 40) && s(m.text, 400) && !!parseStamp(m.at) && s(m.why, 30))) return null;
    out.outbox = M as Desk["outbox"];
  }
  if (x.log !== undefined) {
    const L = x.log;
    if (!Array.isArray(L) || L.length > 30) return null;
    if (!L.every((l) => isO(l) && !!parseStamp(l.at) && s(l.text, 200))) return null;
    out.log = L as Desk["log"];
  }
  return out;
}
