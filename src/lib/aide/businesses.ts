/**
 * The businesses the demo runs.
 *
 * Invented, and labelled as invented on the page, but built the way
 * the real ones are: a barbershop that lives by its calendar, a coffee
 * truck that lives by its queue, a roofer that lives by its leads, a
 * family practice that lives by all three plus the rules that come
 * with patients — who may be told what, what a front desk must never
 * say, and when the only right answer is 911 — and an HR line, where
 * the customer is an employee and the rules are the handbook's.
 * Between them they cover the jobs a front desk actually does.
 *
 * Everything the agent may say about a business comes from here.
 * The prompt hands it these facts and the tools enforce them, so a
 * price or an opening time cannot come from anywhere else.
 */

export type BizId = "barber" | "coffee" | "roofing" | "clinic" | "hr";

/** Opening hours by weekday (0 = Sunday), minutes since midnight. */
export type Hours = ([number, number] | null)[];

export type Service = {
  name: string;
  minutes: number;
  price: number;
  note?: string;
  /** Only these people take this service. Everyone, if absent. */
  staff?: string[];
  /** What a Spanish-speaking patient reads in their confirmation. */
  es?: string;
};

export type MenuItem = {
  name: string;
  sizes?: { label: string; price: number }[];
  price?: number;
  /** Minutes at the window, for the queue. */
  minutes: number;
};

export type Job = { name: string; range: [number, number] | null; note: string };

export type Business = {
  id: BizId;
  name: string;
  /** For tabs and headers. */
  short: string;
  kind: string;
  phone: string;
  owner: string;
  hours: Hours;
  /** People whose calendars the desk books into. */
  staff: string[];
  /** Grid a booking can start on, in minutes. */
  step: number;
  services: Service[];
  menu?: MenuItem[];
  options?: { name: string; price: number }[];
  taxRate?: number;
  jobs?: Job[];
  /** Plans the practice is in network with. */
  insurance?: string[];
  /** Who notify_staff reaches, said the way the desk says it to a customer. */
  escalation?: string;
  facts: string[];
  policies: string[];
  /** A line for the owner's board when it is closed. */
  closedNote: string;
};

const H = (h: number, m = 0) => h * 60 + m;

export const BUSINESSES: Record<BizId, Business> = {
  barber: {
    id: "barber",
    name: "Cielo Barber Studio",
    short: "Cielo Barber",
    kind: "barbershop",
    phone: "(210) 555-0130",
    owner: "Marco",
    hours: [null, null, [H(10), H(19)], [H(10), H(19)], [H(10), H(19)], [H(10), H(19)], [H(9), H(16)]],
    staff: ["Marco", "Lu"],
    step: 15,
    services: [
      { name: "Haircut", minutes: 45, price: 35 },
      { name: "Skin fade", minutes: 45, price: 40 },
      { name: "Beard trim", minutes: 20, price: 20 },
      { name: "Fade + beard", minutes: 60, price: 55 },
      { name: "Kids cut", minutes: 30, price: 25, note: "12 and under" },
    ],
    facts: [
      "Two chairs: Marco (owner) and Lu.",
      "Open Tuesday to Friday 10 AM to 7 PM, Saturday 9 AM to 4 PM. Closed Sunday and Monday.",
      "Southtown, San Antonio. Street parking out front and a lot behind the shop.",
      "Card or cash. Tips are appreciated, never expected.",
    ],
    policies: [
      "Moving or cancelling inside 24 hours carries a $15 late-change fee.",
      "More than 10 minutes late may mean moving to the next open time.",
      "Walk-ins are welcome when a chair is free; appointments go first.",
    ],
    closedNote: "Shop closed",
  },

  coffee: {
    id: "coffee",
    name: "Copper Kettle Coffee",
    short: "Copper Kettle",
    kind: "coffee truck",
    phone: "(210) 555-0161",
    owner: "Ana",
    hours: [[H(7), H(13)], null, [H(6, 30), H(13)], [H(6, 30), H(13)], [H(6, 30), H(13)], [H(6, 30), H(13)], [H(7), H(13)]],
    staff: ["Ana"],
    step: 1,
    services: [],
    menu: [
      { name: "Drip coffee", sizes: [{ label: "12 oz", price: 3 }, { label: "16 oz", price: 3.75 }], minutes: 1 },
      { name: "Latte", sizes: [{ label: "12 oz", price: 4.75 }, { label: "16 oz", price: 5.5 }], minutes: 3 },
      { name: "Cortado", sizes: [{ label: "8 oz", price: 4.25 }], minutes: 3 },
      { name: "Horchata latte", sizes: [{ label: "12 oz", price: 5.5 }, { label: "16 oz", price: 6.25 }], minutes: 3 },
      { name: "Chai latte", sizes: [{ label: "12 oz", price: 4.75 }, { label: "16 oz", price: 5.5 }], minutes: 3 },
      { name: "Cold brew", sizes: [{ label: "16 oz", price: 5 }], minutes: 1 },
      { name: "Mexican hot chocolate", sizes: [{ label: "12 oz", price: 4.25 }], minutes: 3 },
      { name: "Bean and cheese taco", price: 3.75, minutes: 2 },
      { name: "Potato and egg taco", price: 3.75, minutes: 2 },
      { name: "Chorizo and egg taco", price: 3.75, minutes: 2 },
      { name: "Concha", price: 3, minutes: 0 },
    ],
    options: [
      { name: "Oat milk", price: 0.75 },
      { name: "Almond milk", price: 0.75 },
      { name: "Extra shot", price: 1 },
      { name: "Vanilla", price: 0.6 },
      { name: "Caramel", price: 0.6 },
      { name: "Iced", price: 0 },
      { name: "Extra hot", price: 0 },
    ],
    taxRate: 0.0825,
    facts: [
      "A coffee truck. Ana runs the window.",
      "Open Tuesday to Friday 6:30 AM to 1 PM, weekends 7 AM to 1 PM. Closed Monday.",
      "Weekdays at Hemisfair by the splash pad; weekends at the Pearl farmers market.",
      "Order ahead by text and pay at the window: card, cash or phone.",
      "Large means 16 oz and small means 12 oz where a drink comes in both.",
    ],
    policies: [
      "Orders are held 15 minutes past their ready time.",
      "Sales tax is 8.25%.",
      "Orders texted while the truck is closed are made first thing when it opens.",
    ],
    closedNote: "Truck closed",
  },

  roofing: {
    id: "roofing",
    name: "Caliche Roofing & Remodel",
    short: "Caliche Roofing",
    kind: "roofing and remodeling contractor",
    phone: "(210) 555-0182",
    owner: "Ray",
    hours: [null, [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(13)]],
    staff: ["Ray", "Sam"],
    step: 60,
    services: [{ name: "Inspection", minutes: 60, price: 0, note: "free, about an hour on site" }],
    jobs: [
      { name: "Leak repair", range: [350, 1200], note: "most leaks are flashing or a few shingles" },
      { name: "Storm damage", range: [1500, 9000], note: "we document it for the insurance claim" },
      { name: "Roof replacement", range: [9500, 18000], note: "typical 2,000 sq ft home, architectural shingles" },
      { name: "Kitchen remodel", range: [28000, 65000], note: "cabinets, counters, layout" },
      { name: "Bathroom remodel", range: [12000, 30000], note: "tile, fixtures, layout" },
      { name: "Other", range: null, note: "priced after an inspection" },
    ],
    facts: [
      "Ray owns it; Ray and Sam do the inspections.",
      "Inspections Monday to Friday 8 AM to 5 PM, Saturday 8 AM to 1 PM. They are free and take about an hour.",
      "Service area: San Antonio, Alamo Heights, Helotes, Boerne, Schertz and New Braunfels.",
      "Licensed and insured. Three-year workmanship warranty on repairs, ten on full roofs.",
    ],
    policies: [
      "No firm price without an inspection. Give the typical range for the job type and say it firms up on site.",
      "An active leak or storm damage letting water in is an emergency: flag Ray at once. He texts back within 30 minutes and can usually tarp the same day.",
      "Outside the service area, say so kindly and do not book.",
    ],
    closedNote: "Office closed",
  },

  clinic: {
    id: "clinic",
    name: "Larkspur Family Medicine",
    short: "Larkspur Clinic",
    kind: "family medicine practice",
    phone: "(210) 555-0144",
    owner: "Rosa",
    escalation: "Rosa, the triage nurse",
    hours: [null, [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(9), H(12)]],
    staff: ["Dr. Ruiz", "Dr. Bennett", "Jamie Cole, NP"],
    step: 20,
    services: [
      {
        name: "New patient visit",
        minutes: 40,
        price: 165,
        staff: ["Dr. Ruiz", "Dr. Bennett"],
        note: "first visit; arrive 20 minutes early",
        es: "consulta de paciente nuevo",
      },
      { name: "Annual physical", minutes: 40, price: 185, staff: ["Dr. Ruiz", "Dr. Bennett"], es: "examen físico anual" },
      { name: "Follow-up visit", minutes: 20, price: 95, es: "consulta de seguimiento" },
      { name: "Sick visit", minutes: 20, price: 95, note: "same day when there's room", es: "consulta por enfermedad" },
      { name: "Telehealth visit", minutes: 20, price: 75, note: "video, from home", es: "consulta por video" },
    ],
    insurance: [
      "Aetna",
      "Blue Cross Blue Shield of Texas",
      "Cigna",
      "UnitedHealthcare",
      "Humana",
      "Medicare",
      "Texas Medicaid",
    ],
    facts: [
      "Two physicians, Dr. Ruiz and Dr. Bennett, and a nurse practitioner, Jamie Cole. New patients and physicals are with the physicians.",
      "Open Monday to Friday 8 AM to 5 PM and Saturday 9 AM to noon. Closed Sunday.",
      "In the Medical Center area of San Antonio. Free parking in the garage behind the building.",
      "Staff speak English and Spanish.",
      "Patients see their own results and message the care team in the patient portal.",
    ],
    policies: [
      "Verify identity with full name and date of birth before sharing or changing anything about a patient's care. Never confirm whether someone is a patient, or share anything about one, with anyone else.",
      "Arrive 15 minutes early, or 20 for a first visit, with a photo ID and insurance card.",
      "Cancel or reschedule at least 24 hours ahead. More than 15 minutes late may mean rescheduling.",
      "Refill requests go to the care team and take up to 2 business days. The pharmacy is notified when one is approved.",
      "The front desk never gives medical advice, interprets results or symptoms, or comments on medicines or doses. Those go to the nurse.",
      "Prices below are self-pay. With insurance, the copay depends on the plan.",
    ],
    closedNote: "Clinic closed",
  },

  hr: {
    id: "hr",
    name: "Riverline Freight People Desk",
    short: "Riverline HR",
    kind: "HR help line at a freight and warehouse company",
    phone: "(210) 555-0175",
    owner: "Dana",
    escalation: "Dana, the HR manager",
    hours: [null, [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], [H(8), H(17)], null],
    staff: ["Dana", "Luis"],
    step: 30,
    services: [
      { name: "Meeting with HR", minutes: 30, price: 0, note: "private, in person or by phone" },
      { name: "Benefits question", minutes: 30, price: 0, staff: ["Luis"], note: "enrollment, plans and 401(k)" },
    ],
    facts: [
      "Riverline Freight is a trucking and warehouse company in San Antonio with about 140 employees: warehouse crews, drivers and an office.",
      "HR is Dana, the HR manager, and Luis, who handles benefits and payroll questions. The office is open Monday to Friday, 8 AM to 5 PM.",
      "Employees text this line to call out sick, check and request time off, ask about the handbook, swap shifts, book time with HR, and report problems.",
      "Pay stubs, W-2s and benefit plan details are in the payroll app.",
    ],
    policies: [
      "Verify an employee with their employee ID and date of birth before sharing or changing anything about them.",
      "Never share anything about another employee: pay, address, schedule, time off, discipline or reports.",
      "Policy answers come from the handbook, with the section number. If the handbook doesn't cover it, say so and offer Dana.",
      "No legal advice and no promises about outcomes. Legal questions go to Dana.",
      "Reports of harassment, discrimination, safety or pay problems are confidential, go to Dana only, and can't be retaliated against.",
      "Managers approve vacation and shift swaps. The help line requests them; it never approves them.",
    ],
    closedNote: "HR office closed",
  },
};

export const BIZ_IDS = Object.keys(BUSINESSES) as BizId[];

export function isBizId(x: unknown): x is BizId {
  return typeof x === "string" && x in BUSINESSES;
}

/** "$1,200". */
export const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** "$4.75" — always two places, for menus and totals. */
export const cents = (n: number) => `$${n.toFixed(2)}`;
