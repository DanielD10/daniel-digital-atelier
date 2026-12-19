import { BUSINESSES, cents, money, type BizId, type Business, type MenuItem, type Service } from "./businesses";
import { addDays, fmtDate, fmtDay, fmtTime, fmtWhen, parseHHMM, parseStamp, stamp, weekday, type Clock } from "./time";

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

export type Alert = { id: string; urgency: "urgent" | "normal"; reason: string; summary: string; at: string };

export type Desk = {
  biz: BizId;
  bookings: Booking[];
  orders: Order[];
  leads: Lead[];
  alerts: Alert[];
  seq: number;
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
  | "notify_owner";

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
const LEAD_MINUTES: Record<BizId, number> = { barber: 30, coffee: 0, roofing: 120 };

const str = (x: unknown, max = 120) => (typeof x === "string" ? x.trim().slice(0, max) : "");

/** Ten digits, or null. A leading 1 is dropped. */
export function phoneDigits(x: unknown): string | null {
  const d = str(x, 40).replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  return ten.length === 10 ? ten : null;
}

export const fmtPhone = (d: string) => (d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d);

const norm = (s: string) =>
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
function match<T extends { name: string }>(list: T[], want: string, aliases: Record<string, string> = {}): T | null {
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

function hoursOn(b: Business, date: string): [number, number] | null {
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

function conflicts(desk: Desk, staff: string, start: Clock, minutes: number, except?: string): boolean {
  return desk.bookings.some((x) => {
    if (x.status !== "booked" || x.staff !== staff || x.id === except) return false;
    const s = parseStamp(x.start);
    if (!s || s.date !== start.date) return false;
    return overlaps(start.minutes, start.minutes + minutes, s.minutes, s.minutes + x.minutes);
  });
}

function slotProblem(b: Business, desk: Desk, clock: Clock, start: Clock, minutes: number, staff: string, except?: string): string | null {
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

const nextId = (desk: Desk, prefix: string) => {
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
  const people = opts.staff ? [opts.staff] : b.staff;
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

/* ═════════════════════════ seeding ═════════════════════════ */

const PEOPLE = [
  "Andre", "Bianca", "Carlos", "Dee", "Elena", "Frankie", "Gabe", "Hector", "Isa", "Jo",
  "Kev", "Luis", "Mari", "Nate", "Omar", "Paz", "Rudy", "Sofia", "Tavo", "Yvette",
];

function rng(seed: string) {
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

  return desk;
}

/* ═════════════════════════ the tools ═════════════════════════ */

type Schema = { name: ToolName; description: string; input_schema: Record<string, unknown> };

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
} satisfies Record<ToolName, Schema>;

const TOOLSETS: Record<BizId, ToolName[]> = {
  barber: ["check_availability", "book_appointment", "find_bookings", "change_booking", "cancel_booking", "notify_owner"],
  coffee: ["place_order", "update_order", "find_bookings", "notify_owner"],
  roofing: ["create_lead", "check_availability", "book_appointment", "find_bookings", "change_booking", "cancel_booking", "notify_owner"],
};

export function toolsFor(biz: BizId): Schema[] {
  return TOOLSETS[biz].map((n) => S[n]);
}

export function allowed(biz: BizId, name: string): name is ToolName {
  return (TOOLSETS[biz] as string[]).includes(name);
}

const fail = (desk: Desk, summary: string, error: string): ToolOutcome => ({
  desk,
  ok: false,
  result: { ok: false, error },
  summary,
});

function bookingView(x: Booking, clock: Clock) {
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
export function runTool(desk0: Desk, name: string, input: unknown, clock: Clock): ToolOutcome {
  const b = BUSINESSES[desk0.biz];
  const desk: Desk = structuredClone(desk0);
  const a = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;

  if (!allowed(desk.biz, name)) return fail(desk, `${name} — not available here`, `No tool called ${name} at ${b.name}.`);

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
      x.service = service.name;
      x.minutes = service.minutes;
      x.price = service.price;
      x.start = stamp(start.date, start.minutes);
      x.staff = staff;
      x.source = "aide";
      return {
        desk,
        ok: true,
        result: { ok: true, ...bookingView(x, clock) },
        summary: `change_booking ${x.id}: ${before} → ${x.service} ${fmtWhen(x.start, clock.date)}`,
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
      return {
        desk,
        ok: true,
        result: { ok: true, cancelled: bookingView(x, clock), ...(late ? { fee: "Inside 24 hours: a $15 late-change fee applies." } : {}) },
        summary: `cancel_booking ${x.id} ${x.service} ${fmtWhen(x.start, clock.date)}${late ? " (late fee)" : ""}`,
        confirmation: `${b.short}: Cancelled — ${x.service}, ${fmtDate(s.date)} at ${fmtTime(s.minutes)}.`,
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
      okSource(y.source),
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
      !!parseStamp(y.at),
  );
  if (!goodB || !goodO || !goodL || !goodA) return null;
  return structuredClone({
    biz,
    bookings: B as Booking[],
    orders: O as Order[],
    leads: L as Lead[],
    alerts: A as Alert[],
    seq: Math.floor(x.seq as number),
  });
}

/** The services and menu as the model reads them. */
export function priceList(b: Business): string {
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
