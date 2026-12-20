import { BUSINESSES, money, type Service } from "./businesses";
import {
  conflicts,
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
  type Booking,
  type ClinicState,
  type Desk,
  type Patient,
  type Refill,
  type Schema,
  type ToolName,
  type ToolOutcome,
  type Wait,
} from "./core";
import { addDays, fmtDate, fmtDay, fmtTime, fmtWhen, parseHHMM, parseStamp, stamp, weekday, type Clock } from "./time";

/**
 * The family practice's front desk.
 *
 * Everything a barbershop's desk does, plus the three things that make
 * a medical one different, enforced here in code rather than left to
 * the model's good behaviour:
 *
 *  - Nothing about a patient moves until their name and date of birth
 *    have matched. Booking, looking up, changing, cancelling and refills
 *    all take a patient id, and every one of them refuses an id that
 *    has not been verified in this conversation. A model talked into
 *    skipping the check still cannot act on the record.
 *  - It never decides anything clinical. A refill is routed to the
 *    nurse, not approved; a medicine that isn't on the patient's list
 *    goes through flagged; a controlled substance is refused outright.
 *  - The calendar knows the practice's rules: first visits and
 *    physicals are with the physicians, a new patient's first visit is
 *    a new-patient visit, an established patient's never is.
 */

const B = BUSINESSES.clinic;

/* ═════════════════════════ Spanish ═════════════════════════ */

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "martes 22 de diciembre". */
export const fechaEs = (date: string) => `${DIAS[weekday(date)]} ${+date.slice(8, 10)} de ${MESES[+date.slice(5, 7) - 1]}`;

/** "hoy", "mañana", "el lunes", else "el lunes 4 de enero". */
export function diaEs(date: string, today: string): string {
  if (date === today) return "hoy";
  if (date === addDays(today, 1)) return "mañana";
  for (let i = 2; i < 7; i++) if (date === addDays(today, i)) return `el ${DIAS[weekday(date)]}`;
  return `el ${fechaEs(date)}`;
}

/** Spanish needs to know who's a doctora. */
const PROVIDER_ES: Record<string, string> = {
  "Dr. Ruiz": "la Dra. Ruiz",
  "Dr. Bennett": "el Dr. Bennett",
  "Jamie Cole, NP": "Jamie Cole, enfermera practicante",
};
export const esProvider = (p: string) => PROVIDER_ES[p] ?? p;

/** "a la 1:20", but "a las 3:20". */
export const aLas = (minutes: number) => (Math.floor(minutes / 60) % 12 === 1 ? "a la" : "a las");

/** "3:20 p. m.", the way a Mexican-Spanish text would say it. */
export function horaEs(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
}

/* ═════════════════════════ finding things ═════════════════════════ */

const VISIT_ALIASES: Record<string, string> = {
  new: "New patient visit",
  "new patient": "New patient visit",
  "first visit": "New patient visit",
  "new patient appointment": "New patient visit",
  physical: "Annual physical",
  annual: "Annual physical",
  "annual exam": "Annual physical",
  checkup: "Annual physical",
  "check up": "Annual physical",
  wellness: "Annual physical",
  "follow up": "Follow-up visit",
  followup: "Follow-up visit",
  "follow up appointment": "Follow-up visit",
  sick: "Sick visit",
  "same day": "Sick visit",
  "sick appointment": "Sick visit",
  video: "Telehealth visit",
  telehealth: "Telehealth visit",
  virtual: "Telehealth visit",
  telemedicine: "Telehealth visit",
  "video visit": "Telehealth visit",
};

export function findVisit(x: unknown): Service | null {
  return match(B.services, str(x), VISIT_ALIASES);
}

/** "Ruiz", "Dr. Ruiz", "doctor ruiz", "the NP", "Jamie" → the provider. */
export function findProvider(x: unknown): string | null {
  const words = norm(str(x, 40))
    .split(" ")
    .filter((w) => w && !["dr", "doctor", "doc", "with", "the"].includes(w));
  if (!words.length) return null;
  if (words.includes("np") || (words.includes("nurse") && words.includes("practitioner"))) return "Jamie Cole, NP";
  return B.staff.find((s) => norm(s).split(" ").some((t) => t !== "dr" && t !== "np" && words.includes(t))) ?? null;
}

const PLAN_ALIASES: Record<string, string> = {
  bcbs: "Blue Cross Blue Shield of Texas",
  "blue cross": "Blue Cross Blue Shield of Texas",
  "blue cross blue shield": "Blue Cross Blue Shield of Texas",
  bluecross: "Blue Cross Blue Shield of Texas",
  united: "UnitedHealthcare",
  "united healthcare": "UnitedHealthcare",
  uhc: "UnitedHealthcare",
  medicaid: "Texas Medicaid",
  "texas medicaid": "Texas Medicaid",
  medicare: "Medicare",
};

const SELF_PAY = /^(self ?pay|none|no insurance|cash|uninsured|sin seguro|no tengo seguro)$/;

/** A plan we're in network with, "Self-pay", or null for one we aren't. */
export function findPlan(x: unknown): string | null {
  const w = norm(str(x, 60));
  if (!w) return null;
  if (SELF_PAY.test(w)) return "Self-pay";
  return match((B.insurance ?? []).map((name) => ({ name })), w, PLAN_ALIASES)?.name ?? null;
}

/** Parses 1992-07-19, 07/19/1992 or 7-19-92 into YYYY-MM-DD. */
export function parseDob(x: unknown): string | null {
  const s = str(x, 20);
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (r) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) {
    [m, d, y] = [+r[1], +r[2], +r[3]];
    if (y < 100) y += y > 30 ? 1900 : 2000;
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2030) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Things a front desk never refills by text, whatever the patient's list says. */
const CONTROLLED =
  /(oxycodone|hydrocodone|percocet|vicodin|norco|codeine|morphine|fentanyl|tramadol|adderall|amphetamine|ritalin|methylphenidate|xanax|alprazolam|klonopin|clonazepam|ativan|lorazepam|valium|diazepam|ambien|zolpidem|suboxone|buprenorphine|phentermine|testosterone|gabapentin|lyrica|pregabalin)/i;

const ageOn = (dob: string, date: string) => {
  let a = +date.slice(0, 4) - +dob.slice(0, 4);
  if (date.slice(5) < dob.slice(5)) a -= 1;
  return a;
};

const patientName = (p: Patient) => `${p.first} ${p.last}`;
/** What the shared board shows: first name and an initial, nothing more. */
export const boardName = (p: Patient) => `${p.first} ${p.last[0]}.`;

/* ═════════════════════════ seeding ═════════════════════════ */

/**
 * Three patients every scene can count on, so the stories land the
 * same way whenever someone visits. Everyone else is generated.
 */
export const STORY_PATIENTS: Patient[] = [
  {
    id: "P-1001",
    first: "Carmen",
    last: "Delgado",
    dob: "1961-03-08",
    phone: "2105550112",
    insurance: "Medicare",
    pcp: "Dr. Bennett",
    meds: ["Lisinopril 10 mg", "Atorvastatin 20 mg"],
    allergies: ["Sulfa"],
    lang: "en",
    forms: "done",
    source: "phone",
  },
  {
    id: "P-1002",
    first: "Maria",
    last: "Lopez",
    dob: "1992-07-19",
    phone: "2105550138",
    insurance: "Blue Cross Blue Shield of Texas",
    pcp: "Dr. Ruiz",
    meds: [],
    allergies: [],
    lang: "es",
    forms: "done",
    source: "phone",
  },
  {
    id: "P-1003",
    first: "Derek",
    last: "Shaw",
    dob: "1985-11-02",
    phone: "2105550151",
    insurance: "Aetna",
    pcp: "Dr. Ruiz",
    meds: ["Levothyroxine 50 mcg"],
    allergies: ["Penicillin"],
    lang: "en",
    forms: "done",
    source: "web",
  },
];

const LASTS = ["Garza", "Nguyen", "Ramirez", "Fischer", "Okafor", "Salinas", "Brooks", "Trevino", "Kim", "Castillo", "Moreno", "Patel"];
const MEDS = ["Metformin 500 mg", "Amlodipine 5 mg", "Lisinopril 20 mg", "Albuterol inhaler", "Omeprazole 20 mg", "Sertraline 50 mg", "Losartan 50 mg"];

export function seedClinic(desk: Desk, clock: Clock) {
  const r = rng(`clinic:${clock.date}`);
  const patients: Patient[] = STORY_PATIENTS.map((p) => ({ ...p, meds: [...p.meds], allergies: [...p.allergies] }));
  for (let i = 0; i < 12; i++) {
    const first = PEOPLE[Math.floor(r() * PEOPLE.length)];
    const last = LASTS[i];
    const y = 1950 + Math.floor(r() * 55);
    patients.push({
      id: `P-${1004 + i}`,
      first,
      last,
      dob: `${y}-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-${String(1 + Math.floor(r() * 28)).padStart(2, "0")}`,
      phone: `210555${String(200 + i).padStart(4, "0")}`,
      insurance: (B.insurance ?? [])[Math.floor(r() * (B.insurance ?? []).length)],
      pcp: B.staff[Math.floor(r() * B.staff.length)],
      meds: r() < 0.6 ? [MEDS[Math.floor(r() * MEDS.length)]] : [],
      allergies: r() < 0.2 ? ["Penicillin"] : [],
      lang: r() < 0.3 ? "es" : "en",
      forms: "done",
      source: "phone",
    });
  }
  const state: ClinicState = { patients, refills: [], verified: [], misses: 0 };
  desk.clinic = state;

  /* Derek has a follow-up on the next open day, mid-morning, which is
     what he texts to move. Placed first so the day fills around it. */
  const derekDay = (() => {
    for (let i = 1; i < 9; i++) {
      const d = addDays(clock.date, i);
      if (hoursOn(B, d) && weekday(d) !== 6) return d;
    }
    return addDays(clock.date, 1);
  })();
  desk.bookings.push({
    id: `B${desk.seq++}`,
    service: "Follow-up visit",
    start: stamp(derekDay, 10 * 60),
    minutes: 20,
    staff: "Dr. Ruiz",
    name: boardName(STORY_PATIENTS[2]),
    phone: STORY_PATIENTS[2].phone,
    price: 95,
    status: "booked",
    source: "web",
    patientId: "P-1003",
    reason: "Thyroid recheck",
  });

  // A working practice: about half of each provider's day already booked.
  const fillers = patients.slice(3);
  let days = 0;
  for (let i = 0; i < 9 && days < 4; i++) {
    const date = addDays(clock.date, i);
    const h = hoursOn(B, date);
    if (!h) continue;
    days += 1;
    for (const doc of B.staff) {
      for (let m = h[0]; m < h[1]; ) {
        const pool = B.services.filter((s) => !s.staff || s.staff.includes(doc));
        const svc = pool[Math.floor(r() * pool.length)];
        if (m + svc.minutes <= h[1] && r() < 0.5 && !conflicts(desk, doc, { date, minutes: m }, svc.minutes)) {
          const p = fillers[Math.floor(r() * fillers.length)];
          desk.bookings.push({
            id: `B${desk.seq++}`,
            service: svc.name,
            start: stamp(date, m),
            minutes: svc.minutes,
            staff: doc,
            name: boardName(p),
            phone: p.phone,
            price: svc.price,
            status: "booked",
            source: r() < 0.6 ? "phone" : "web",
            patientId: p.id,
          });
          m += svc.minutes;
        } else {
          m += B.step;
        }
      }
    }
  }

  // One refill already waiting for the nurse from this morning's calls.
  const p = fillers.find((x) => x.meds.length) ?? fillers[0];
  state.refills.push({
    id: `RX${desk.seq++}`,
    patientId: p.id,
    patient: boardName(p),
    medication: p.meds[0] ?? "Metformin 500 mg",
    pharmacy: "H-E-B, Bandera Rd",
    onFile: true,
    at: stamp(clock.date, Math.min(clock.minutes, 9 * 60)),
    status: "with nurse",
    source: "phone",
  });

  /* And what AIDE did overnight, for the morning summary: a refill sent
     on, a visit booked into a real gap, a question answered. */
  const night = nightMoments(B, clock, 3);
  const q = fillers.filter((x) => x.meds.length && x.id !== p.id)[1];
  if (night[0] && q?.meds.length) {
    state.refills.push({
        id: `RX${desk.seq++}`,
        patientId: q.id,
        patient: boardName(q),
        medication: q.meds[0],
        pharmacy: "Walgreens, Culebra Rd",
        onFile: true,
        at: night[0],
        status: "with nurse",
        source: "aide",
      });
  }
  const who = fillers[(r() * fillers.length) | 0];
  const followUp = B.services.find((s) => s.name === "Follow-up visit")!;
  const slot = night[1] ? openSlots(desk, parseStamp(night[1])!, followUp, {}, 12)[4] : undefined;
  if (slot && who)
    desk.bookings.push({
      id: `B${desk.seq++}`,
      service: followUp.name,
      start: slot.start,
      minutes: followUp.minutes,
      staff: slot.staff,
      name: boardName(who),
      phone: who.phone,
      price: followUp.price,
      status: "booked",
      source: "aide",
      patientId: who.id,
      reason: "Blood pressure recheck",
      made: night[1],
    });
  if (night[2]) (desk.log ??= []).push({ at: night[2], text: "Answered “do you take Humana?”: yes, in network." });
}

/* ═════════════════════════ the tools ═════════════════════════ */

export const CLINIC_TOOLS: ToolName[] = [
  "verify_patient",
  "register_patient",
  "check_insurance",
  "check_availability",
  "book_appointment",
  "find_bookings",
  "change_booking",
  "cancel_booking",
  "request_refill",
  "join_waitlist",
  "notify_staff",
];

const VISITS = B.services.map((s) => s.name).join(", ");

export const CLINIC_SCHEMAS: Partial<Record<ToolName, Schema>> = {
  verify_patient: {
    name: "verify_patient",
    description:
      "Confirm who you're texting before discussing or changing anything about their care. Needs their last name and date of birth; first name if they gave it. Returns a patient_id the other tools require. After three misses, stop and send them to the office.",
    input_schema: {
      type: "object",
      properties: {
        first_name: { type: "string" },
        last_name: { type: "string" },
        dob: { type: "string", description: "Date of birth, YYYY-MM-DD." },
      },
      required: ["last_name", "dob"],
    },
  },
  register_patient: {
    name: "register_patient",
    description:
      "Register someone who has never been seen here. Texts them the new-patient forms. Their first visit must be a New patient visit. Insurance must be checked with check_insurance first, or be Self-pay.",
    input_schema: {
      type: "object",
      properties: {
        first_name: { type: "string" },
        last_name: { type: "string" },
        dob: { type: "string", description: "YYYY-MM-DD." },
        phone: { type: "string" },
        insurance: { type: "string", description: "A plan check_insurance accepted, or \"Self-pay\"." },
        language: { type: "string", enum: ["en", "es"], description: "The language they're texting in." },
      },
      required: ["first_name", "last_name", "dob", "phone", "insurance", "language"],
    },
  },
  check_insurance: {
    name: "check_insurance",
    description: "Whether the practice is in network with a plan. Never guess coverage or copays; say what this returns.",
    input_schema: { type: "object", properties: { plan: { type: "string" } }, required: ["plan"] },
  },
  check_availability: {
    name: "check_availability",
    description: `Find real open times for a visit type. Only ever offer times this returns. Visit types: ${VISITS}.`,
    input_schema: {
      type: "object",
      properties: {
        visit_type: { type: "string" },
        day: { type: "string", description: "YYYY-MM-DD in the clinic's local time." },
        after: { type: "string", description: "Earliest start, HH:MM in 24-hour time." },
        provider: { type: "string", description: "Dr. Ruiz, Dr. Bennett or Jamie Cole, NP." },
      },
      required: ["visit_type"],
    },
  },
  book_appointment: {
    name: "book_appointment",
    description:
      "Book a slot check_availability returned, for a verified or newly registered patient. Confirm the details with them first.",
    input_schema: {
      type: "object",
      properties: {
        patient_id: { type: "string" },
        visit_type: { type: "string" },
        start: { type: "string", description: "Slot start exactly as returned, YYYY-MM-DDTHH:MM." },
        provider: { type: "string" },
        reason: { type: "string", description: "Why they're coming in, in a few of their own words. Not a diagnosis." },
      },
      required: ["patient_id", "visit_type", "start", "reason"],
    },
  },
  find_bookings: {
    name: "find_bookings",
    description: "A verified patient's upcoming appointments.",
    input_schema: { type: "object", properties: { patient_id: { type: "string" } }, required: ["patient_id"] },
  },
  change_booking: {
    name: "change_booking",
    description: "Move a verified patient's appointment to another open time or provider. Checks the new time is free.",
    input_schema: {
      type: "object",
      properties: {
        booking_id: { type: "string" },
        start: { type: "string", description: "New start, YYYY-MM-DDTHH:MM." },
        provider: { type: "string" },
      },
      required: ["booking_id"],
    },
  },
  cancel_booking: {
    name: "cancel_booking",
    description: "Cancel a verified patient's appointment.",
    input_schema: { type: "object", properties: { booking_id: { type: "string" } }, required: ["booking_id"] },
  },
  join_waitlist: {
    name: "join_waitlist",
    description:
      "For a verified patient when nothing open suits them: wait for a day and a window of start times. If a visit in that window is cancelled or moved, AIDE books them into it and texts them, in their language. Refuses if a time in the window is already open: book that instead.",
    input_schema: {
      type: "object",
      properties: {
        patient_id: { type: "string" },
        visit_type: { type: "string" },
        day: { type: "string", description: "YYYY-MM-DD." },
        from: { type: "string", description: "Earliest start, HH:MM in 24-hour time." },
        to: { type: "string", description: "Latest start, HH:MM." },
        provider: { type: "string" },
      },
      required: ["patient_id", "visit_type", "day", "from", "to"],
    },
  },
  request_refill: {
    name: "request_refill",
    description:
      "Send a refill request to the care team for review. You never approve, deny or comment on a medicine. Any question they ask about it goes in `question` for the nurse.",
    input_schema: {
      type: "object",
      properties: {
        patient_id: { type: "string" },
        medication: { type: "string" },
        pharmacy: { type: "string" },
        question: { type: "string", description: "Anything they asked about the medicine, word for word, for the nurse." },
      },
      required: ["patient_id", "medication", "pharmacy"],
    },
  },
  notify_staff: {
    name: "notify_staff",
    description:
      "Message Rosa, the triage nurse. urgent for anything that sounds like an emergency (after telling them to call 911) or a patient who can't wait; normal for medical questions you can't answer and anything else you can't handle.",
    input_schema: {
      type: "object",
      properties: {
        urgency: { type: "string", enum: ["urgent", "normal"] },
        reason: { type: "string", description: "A few words, e.g. \"Chest pain\"." },
        summary: { type: "string", description: "One or two sentences the nurse can act on." },
      },
      required: ["urgency", "reason", "summary"],
    },
  },
};

/* ═════════════════════════ running them ═════════════════════════ */

const findPatient = (desk: Desk, id: unknown) => desk.clinic!.patients.find((p) => p.id === str(id, 12).toUpperCase()) ?? null;

/** The id, if it belongs to a patient verified in this conversation. */
function gate(desk: Desk, id: unknown): Patient | string {
  const p = findPatient(desk, id);
  if (!p) return "No patient with that id. Use verify_patient, or register_patient for someone new.";
  if (!desk.clinic!.verified.includes(p.id)) return "This patient hasn't been verified in this conversation. Ask for their full name and date of birth and call verify_patient.";
  return p;
}

function visitView(x: Booking, clock: Clock) {
  return {
    booking_id: x.id,
    visit_type: x.service,
    start: x.start,
    when: fmtWhen(x.start, clock.date),
    provider: x.staff,
    minutes: x.minutes,
    status: x.status,
  };
}

function confirmText(p: Patient, verb: "booked" | "moved" | "cancelled", svc: Service, start: { date: string; minutes: number }, provider: string): string {
  const first = svc.name === "New patient visit";
  if (p.lang === "es") {
    const what = svc.es ?? svc.name.toLowerCase();
    if (verb === "cancelled") return `${B.short}: Cancelamos su ${what} del ${fechaEs(start.date)} ${aLas(start.minutes)} ${horaEs(start.minutes)}.`;
    return `${B.short}: ${verb === "moved" ? "Cita cambiada" : "Cita confirmada"} — ${what}, ${fechaEs(start.date)} ${aLas(start.minutes)} ${horaEs(start.minutes)} con ${esProvider(provider)}. Llegue ${first ? 20 : 15} minutos antes con su identificación y su tarjeta del seguro. Responda C para cancelar.`;
  }
  if (verb === "cancelled") return `${B.short}: Cancelled — ${svc.name}, ${fmtDate(start.date)} at ${fmtTime(start.minutes)}.`;
  return `${B.short}: ${verb === "moved" ? "Moved" : "Confirmed"} — ${svc.name}, ${fmtDate(start.date)} at ${fmtTime(start.minutes)} with ${provider}. Arrive ${first ? 20 : 15} minutes early with ID and insurance card. Reply C to cancel.`;
}

/** What a waitlisted patient is texted when a cancellation becomes their visit, in their language. */
const waitText = (desk: Desk) => (w: Wait, x: Booking) => {
  const p = desk.clinic!.patients.find((y) => y.id === w.patientId);
  const svc = B.services.find((s) => s.name === x.service)!;
  const s = parseStamp(x.start)!;
  if (p?.lang === "es")
    return `${B.short}: Se abrió un espacio y ya tiene cita: ${svc.es ?? svc.name.toLowerCase()}, ${fechaEs(s.date)} ${aLas(s.minutes)} ${horaEs(s.minutes)} con ${esProvider(x.staff)}. Responda C para cancelar.`;
  return `${B.short}: A time opened up, so you're booked: ${svc.name.toLowerCase()}, ${fmtDate(s.date)} at ${fmtTime(s.minutes)} with ${x.staff}. Reply C to cancel.`;
};

export function runClinicTool(desk: Desk, name: string, a: Record<string, unknown>, clock: Clock): ToolOutcome {
  const c = desk.clinic!;

  switch (name) {
    case "verify_patient": {
      if ((c.misses ?? 0) >= 3) return fail(desk, "verify_patient — locked after 3 misses", "Three attempts didn't match. Ask them to call the office at (210) 555-0144 so staff can help.");
      const last = norm(str(a.last_name, 40));
      const first = norm(str(a.first_name, 40));
      const dob = parseDob(a.dob);
      if (!last || !dob) return fail(desk, "verify_patient — need last name and DOB", "Need their last name and date of birth (YYYY-MM-DD).");
      const p = c.patients.find((x) => norm(x.last) === last && x.dob === dob && (!first || norm(x.first) === first || norm(x.first).startsWith(first)));
      if (!p) {
        c.misses = (c.misses ?? 0) + 1;
        // Says nothing about which part was wrong, or whether the person exists.
        return fail(desk, `verify_patient ${str(a.last_name, 20)} — no match (${c.misses}/3)`, "No patient matches that name and date of birth. Ask them to check it; if they've never been seen here, offer to register them.");
      }
      if (!c.verified.includes(p.id)) c.verified.push(p.id);
      const now = stamp(clock.date, clock.minutes);
      const upcoming = desk.bookings.filter((x) => x.patientId === p.id && x.status === "booked" && x.start >= now);
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          patient_id: p.id,
          first_name: p.first,
          language: p.lang,
          insurance_on_file: p.insurance,
          primary_provider: p.pcp,
          medications_on_file: p.meds,
          upcoming: upcoming.map((x) => visitView(x, clock)),
        },
        summary: `verify_patient ${p.first} ${p.last[0]}. → verified ${p.id}`,
      };
    }

    case "register_patient": {
      const first = str(a.first_name, 30);
      const last = str(a.last_name, 30);
      const dob = parseDob(a.dob);
      const phone = phoneDigits(a.phone);
      const plan = findPlan(a.insurance);
      if (!first || !last) return fail(desk, "register_patient — need full name", "Need first and last name.");
      if (!dob) return fail(desk, "register_patient — bad DOB", "Need date of birth as YYYY-MM-DD.");
      if (ageOn(dob, clock.date) < 0 || ageOn(dob, clock.date) > 115) return fail(desk, "register_patient — bad DOB", "That date of birth isn't possible.");
      if (!phone) return fail(desk, "register_patient — bad phone", "Need a 10-digit phone number.");
      if (!plan) return fail(desk, "register_patient — plan not accepted", `We aren't in network with "${str(a.insurance, 40)}". They can come as Self-pay.`);
      const dup = c.patients.find((x) => norm(x.last) === norm(last) && x.dob === dob);
      if (dup) return fail(desk, "register_patient — already a patient", "Someone with that name and date of birth is already a patient. Use verify_patient instead.");
      const lang = a.language === "es" ? "es" : "en";
      const p: Patient = {
        id: nextId(desk, "P-"),
        first,
        last,
        dob,
        phone,
        insurance: plan,
        pcp: "",
        meds: [],
        allergies: [],
        lang,
        forms: "sent",
        source: "aide",
      };
      c.patients.push(p);
      c.verified.push(p.id);
      return {
        desk,
        ok: true,
        result: { ok: true, patient_id: p.id, insurance: plan, forms: "sent by text", next: "Book a New patient visit." },
        summary: `register_patient ${p.first} ${p.last[0]}. (${plan}) → ${p.id}, forms sent`,
        confirmation:
          lang === "es"
            ? `${B.short}: Le damos la bienvenida, ${first}. Llene sus formularios de paciente nuevo antes de su cita: larkspurclinic.example/forms`
            : `${B.short}: Welcome, ${first}! Please fill out your new-patient forms before your visit: larkspurclinic.example/forms`,
      };
    }

    case "check_insurance": {
      const plan = findPlan(a.plan);
      const asked = str(a.plan, 60);
      if (plan === "Self-pay")
        return {
          desk,
          ok: true,
          result: { ok: true, self_pay: true, prices: B.services.map((s) => `${s.name} ${money(s.price)}`) },
          summary: "check_insurance self-pay → price list",
        };
      if (!plan)
        return {
          desk,
          ok: true,
          result: {
            ok: true,
            accepted: false,
            note: `Not in network with "${asked}". They can still be seen as self-pay.`,
            self_pay_prices: B.services.map((s) => `${s.name} ${money(s.price)}`),
          },
          summary: `check_insurance ${asked.slice(0, 24)} → not in network`,
        };
      return {
        desk,
        ok: true,
        result: { ok: true, accepted: true, plan, note: "In network. Their copay depends on their plan; we confirm benefits before the visit." },
        summary: `check_insurance ${plan} → in network`,
      };
    }

    case "check_availability": {
      const svc = findVisit(a.visit_type);
      if (!svc) return fail(desk, `check_availability ${str(a.visit_type, 24)} — unknown visit type`, `Visit types: ${VISITS}.`);
      const day = str(a.day, 10);
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return fail(desk, "check_availability — bad day", "day must be YYYY-MM-DD.");
      const provider = a.provider ? findProvider(a.provider) : null;
      if (a.provider && !provider) return fail(desk, "check_availability — unknown provider", `Providers: ${B.staff.join(", ")}.`);
      if (provider && svc.staff && !svc.staff.includes(provider))
        return fail(desk, `check_availability ${svc.name} with ${provider} — not offered`, `${svc.name}s are with ${svc.staff.join(" or ")}.`);
      if (day && !hoursOn(B, day))
        return {
          desk,
          ok: true,
          result: { ok: true, visit_type: svc.name, slots: [], note: `Closed on ${fmtDate(day)}.` },
          summary: `check_availability ${svc.name} ${fmtDate(day)} → closed that day`,
        };
      const after = parseHHMM(a.after);
      const slots = openSlots(desk, clock, svc, { day: day || undefined, after, staff: provider });
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          visit_type: svc.name,
          minutes: svc.minutes,
          slots: slots.map((s) => ({ start: s.start, provider: s.staff, when: fmtWhen(s.start, clock.date) })),
          ...(slots.length ? {} : { note: "Nothing open then. Offer another day, a telehealth visit, or another provider." }),
        },
        summary: `check_availability ${svc.name}${day ? ` ${fmtDate(day)}` : ""}${provider ? ` ${provider}` : ""} → ${slots.length} open`,
      };
    }

    case "book_appointment": {
      const p = gate(desk, a.patient_id);
      if (typeof p === "string") return fail(desk, "book_appointment — patient not verified", p);
      const svc = findVisit(a.visit_type);
      if (!svc) return fail(desk, "book_appointment — unknown visit type", `Visit types: ${VISITS}.`);
      const isNew = p.source === "aide" && !desk.bookings.some((x) => x.patientId === p.id && x.status === "booked");
      if (isNew && svc.name !== "New patient visit")
        return fail(desk, "book_appointment — first visit must be a new-patient visit", "A new patient's first visit is a New patient visit.");
      if (!isNew && p.source !== "aide" && svc.name === "New patient visit")
        return fail(desk, "book_appointment — already established", `${p.first} is an established patient. Book a Follow-up, Sick or Annual visit instead.`);
      const start = parseStamp(a.start);
      if (!start) return fail(desk, "book_appointment — bad time", "start must be YYYY-MM-DDTHH:MM, as check_availability returns it.");
      const reason = str(a.reason, 80);
      if (!reason) return fail(desk, "book_appointment — no reason", "Ask briefly why they're coming in.");
      const asked = a.provider ? findProvider(a.provider) : null;
      const pool = asked ? [asked] : (svc.staff ?? B.staff);
      if (asked && svc.staff && !svc.staff.includes(asked)) return fail(desk, "book_appointment — provider doesn't offer it", `${svc.name}s are with ${svc.staff.join(" or ")}.`);
      let problem = "";
      const doc = pool.find((d) => {
        const why = slotProblem(B, desk, clock, start, svc.minutes, d);
        if (why && !problem) problem = why;
        return !why;
      });
      if (!doc) return fail(desk, `book_appointment ${fmtWhen(stamp(start.date, start.minutes), clock.date)} — refused`, problem || "That time isn't available.");
      const x: Booking = {
        id: nextId(desk, "B"),
        service: svc.name,
        start: stamp(start.date, start.minutes),
        minutes: svc.minutes,
        staff: doc,
        name: boardName(p),
        phone: p.phone,
        price: svc.price,
        status: "booked",
        source: "aide",
        patientId: p.id,
        reason,
        made: stamp(clock.date, clock.minutes),
      };
      desk.bookings.push(x);
      if (!p.pcp && svc.name === "New patient visit") p.pcp = doc;
      return {
        desk,
        ok: true,
        result: { ok: true, ...visitView(x, clock), arrive: svc.name === "New patient visit" ? "20 minutes early" : "15 minutes early" },
        summary: `book_appointment ${svc.name} ${fmtWhen(x.start, clock.date)} with ${doc} for ${boardName(p)} → ${x.id}`,
        confirmation: confirmText(p, "booked", svc, start, doc),
      };
    }

    case "find_bookings": {
      const p = gate(desk, a.patient_id);
      if (typeof p === "string") return fail(desk, "find_bookings — patient not verified", p);
      const now = stamp(clock.date, clock.minutes);
      const list = desk.bookings.filter((x) => x.patientId === p.id && x.status === "booked" && x.start >= now);
      return {
        desk,
        ok: true,
        result: { ok: true, appointments: list.map((x) => visitView(x, clock)) },
        summary: `find_bookings ${boardName(p)} → ${list.length} upcoming`,
      };
    }

    case "change_booking":
    case "cancel_booking": {
      const id = str(a.booking_id, 12).toUpperCase();
      const x = desk.bookings.find((y) => y.id === id && y.status === "booked");
      if (!x) return fail(desk, `${name} ${id} — not found`, "No active appointment with that id. Use find_bookings.");
      const p = gate(desk, x.patientId);
      if (typeof p === "string") return fail(desk, `${name} ${id} — patient not verified`, "Verify the patient this appointment belongs to first.");
      const svc = B.services.find((s) => s.name === x.service)!;
      const was = parseStamp(x.start)!;
      if (name === "cancel_booking") {
        x.status = "cancelled";
        x.source = "aide";
        const late = minutesUntil(clock, was) < 24 * 60;
        const filled = fillFromWaitlist(desk, clock, was, x.staff, waitText(desk));
        return {
          desk,
          ok: true,
          result: { ok: true, cancelled: visitView(x, clock), ...(late ? { note: "Inside 24 hours. No fee for this demo practice, but ask them to give more notice next time." } : {}) },
          summary: `cancel_booking ${x.id} ${x.service} ${fmtWhen(x.start, clock.date)}${filled ? ` · slot → ${filled.wait.name} from the waitlist, texted` : ""}`,
          confirmation: confirmText(p, "cancelled", svc, was, x.staff),
        };
      }
      const start = a.start ? parseStamp(a.start) : was;
      if (!start) return fail(desk, "change_booking — bad time", "start must be YYYY-MM-DDTHH:MM.");
      const doc = a.provider ? findProvider(a.provider) : x.staff;
      if (!doc) return fail(desk, "change_booking — unknown provider", `Providers: ${B.staff.join(", ")}.`);
      if (svc.staff && !svc.staff.includes(doc)) return fail(desk, "change_booking — provider doesn't offer it", `${svc.name}s are with ${svc.staff.join(" or ")}.`);
      const why = slotProblem(B, desk, clock, start, svc.minutes, doc, x.id);
      if (why) return fail(desk, `change_booking ${x.id} — refused`, why);
      const before = fmtWhen(x.start, clock.date);
      const wasStaff = x.staff;
      x.start = stamp(start.date, start.minutes);
      x.staff = doc;
      x.source = "aide";
      const moved = was.date !== start.date || was.minutes !== start.minutes || wasStaff !== doc;
      const filled = moved ? fillFromWaitlist(desk, clock, was, wasStaff, waitText(desk)) : null;
      return {
        desk,
        ok: true,
        result: { ok: true, ...visitView(x, clock) },
        summary: `change_booking ${x.id}: ${before} → ${fmtWhen(x.start, clock.date)} with ${doc}${filled ? ` · old time → ${filled.wait.name} from the waitlist` : ""}`,
        confirmation: confirmText(p, "moved", svc, start, doc),
      };
    }

    case "join_waitlist": {
      const p = gate(desk, a.patient_id);
      if (typeof p === "string") return fail(desk, "join_waitlist — patient not verified", p);
      const svc = findVisit(a.visit_type);
      if (!svc) return fail(desk, "join_waitlist — unknown visit type", `Visit types: ${VISITS}.`);
      const day = str(a.day, 10);
      const from = parseHHMM(a.from);
      const to = a.to ? parseHHMM(a.to) : from;
      const why = waitProblem(B, clock, svc, day, from, to);
      if (why) return fail(desk, "join_waitlist — refused", why);
      const provider = a.provider ? findProvider(a.provider) : null;
      if (a.provider && !provider) return fail(desk, "join_waitlist — unknown provider", `Providers: ${B.staff.join(", ")}.`);
      const open = openSlots(desk, clock, svc, { day, after: from, staff: provider }, 60).filter((s) => parseStamp(s.start)!.minutes <= to!);
      if (open.length) return fail(desk, "join_waitlist — there's an opening", `${fmtTime(parseStamp(open[0].start)!.minutes)} with ${open[0].staff} is open in that window. Offer it instead.`);
      const list = (desk.waitlist ??= []);
      if (list.some((w) => w.status === "waiting" && w.patientId === p.id && w.day === day)) return fail(desk, "join_waitlist — already on it", "They're already waiting for that day.");
      const w: Wait = { id: nextId(desk, "W"), service: svc.name, day, from: from!, to: to!, ...(provider ? { staff: provider } : {}), name: boardName(p), phone: p.phone, patientId: p.id, at: stamp(clock.date, clock.minutes), status: "waiting", source: "aide" };
      list.push(w);
      return {
        desk,
        ok: true,
        result: { ok: true, waitlist_id: w.id, note: "If a time in that window opens, they're booked and texted automatically." },
        summary: `join_waitlist ${svc.name} ${fmtDate(day)} ${fmtTime(w.from)}–${fmtTime(w.to)} for ${boardName(p)}`,
      };
    }

    case "request_refill": {
      const p = gate(desk, a.patient_id);
      if (typeof p === "string") return fail(desk, "request_refill — patient not verified", p);
      const med = str(a.medication, 60);
      const pharmacy = str(a.pharmacy, 60);
      if (!med) return fail(desk, "request_refill — no medication", "Which medicine?");
      if (!pharmacy) return fail(desk, "request_refill — no pharmacy", "Which pharmacy should it go to?");
      if (CONTROLLED.test(med))
        return fail(desk, `request_refill ${med.slice(0, 20)} — controlled, refused`, "Controlled medicines can't be refilled by text. They need to talk with their provider; offer a follow-up visit.");
      const key = norm(med).split(" ")[0];
      const onList = p.meds.find((m) => norm(m).split(" ")[0] === key);
      const rx: Refill = {
        id: nextId(desk, "RX"),
        patientId: p.id,
        patient: boardName(p),
        medication: onList ?? med,
        pharmacy,
        onFile: !!onList,
        question: str(a.question, 200) || undefined,
        at: stamp(clock.date, clock.minutes),
        status: "with nurse",
        source: "aide",
      };
      c.refills.push(rx);
      return {
        desk,
        ok: true,
        result: {
          ok: true,
          refill_id: rx.id,
          medication: rx.medication,
          on_their_list: rx.onFile,
          turnaround: "up to 2 business days; the pharmacy is notified when it's approved",
          ...(rx.question ? { question: "passed to the nurse, who will reply" } : {}),
          ...(rx.onFile ? {} : { note: "Not on their medication list. It's still sent, flagged for the nurse." }),
        },
        summary: `request_refill ${rx.medication} → ${p.first} ${p.last[0]}., with nurse${rx.onFile ? "" : " (not on list)"}${rx.question ? " + question" : ""}`,
        confirmation:
          p.lang === "es"
            ? `${B.short}: Recibimos su solicitud de resurtido de ${rx.medication} (${pharmacy}). El equipo médico la revisará en un máximo de 2 días hábiles.`
            : `${B.short}: Refill request received for ${rx.medication} (${pharmacy}). The care team will review it within 2 business days.`,
      };
    }

    case "notify_staff": {
      const reason = str(a.reason, 60);
      const summary = str(a.summary, 240);
      if (!reason || !summary) return fail(desk, "notify_staff — empty", "Give a reason and a summary.");
      const urgency = a.urgency === "urgent" ? "urgent" : "normal";
      // After hours an urgent page goes to whoever is on call; everything else waits for the morning.
      const next = isOpen(B, clock) ? null : nextOpening(B, clock);
      const onCall = urgency === "urgent" && !!next;
      desk.alerts.push({ id: nextId(desk, "A"), urgency, reason, summary, at: stamp(clock.date, clock.minutes), ...(onCall ? { to: "the on-call provider" } : {}) });
      const replies =
        urgency === "urgent"
          ? next
            ? "The on-call provider will call you within 30 minutes"
            : "Rosa will call you within 15 minutes"
          : next
            ? `Rosa will reply when the office opens${next.date === clock.date ? "" : ` ${fmtDay(next.date, clock.date)}`} at ${fmtTime(next.minutes)}`
            : "Rosa will reply today";
      return {
        desk,
        ok: true,
        result: { ok: true, sent_to: urgency === "urgent" && next ? "the on-call provider" : B.escalation, replies },
        summary: `notify_staff ${urgency}: ${reason} → ${urgency === "urgent" && next ? "on-call provider" : "Rosa (nurse)"}`,
      };
    }
  }
  return fail(desk, `${name} — unknown`, "Unknown tool.");
}

/* ═════════════════════════ for the prompt and the board ═════════════════════════ */

export function clinicNotes(desk: Desk, clock: Clock): string[] {
  const c = desk.clinic!;
  const lines: string[] = [];
  for (const id of c.verified) {
    const p = c.patients.find((x) => x.id === id);
    if (p) lines.push(`- Verified ${patientName(p)} (${p.id}), prefers ${p.lang === "es" ? "Spanish" : "English"}, insurance ${p.insurance}.`);
  }
  for (const x of desk.bookings.filter((y) => y.source === "aide" && y.patientId))
    lines.push(`- Appointment ${x.id}: ${x.service} ${fmtWhen(x.start, clock.date)} with ${x.staff} for ${x.name} (${x.status}).`);
  for (const rx of c.refills.filter((y) => y.source === "aide")) lines.push(`- Refill ${rx.id}: ${rx.medication} for ${rx.patient}, with the nurse.`);
  if (c.misses) lines.push(`- ${c.misses} failed identity check${c.misses === 1 ? "" : "s"} so far.`);
  return lines;
}

export function clinicPrices(): string {
  const visits = B.services
    .map((s) => `- ${s.name}: ${s.minutes} min, self-pay ${money(s.price)}${s.staff ? `, with ${s.staff.join(" or ")}` : ""}${s.note ? ` (${s.note})` : ""}`)
    .join("\n");
  return `Visit types:\n${visits}\nIn network with: ${(B.insurance ?? []).join(", ")}. Anyone else can be seen as self-pay.`;
}

export const fmtPatientPhone = (p: Patient) => fmtPhone(p.phone);

/* ═════════════════════════ trust boundary ═════════════════════════ */

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const okStr = (x: unknown, max: number) => typeof x === "string" && x.length <= max;
const okList = (x: unknown, n: number, max: number) => Array.isArray(x) && x.length <= n && x.every((y) => okStr(y, max));
const okSource = (x: unknown) => x === "aide" || x === "phone" || x === "walk-in" || x === "web";

/** The practice's half of the desk the browser sends back, checked field by field. */
export function sanitizeClinic(x: unknown): ClinicState | null {
  if (!isObj(x) || !Array.isArray(x.patients) || !Array.isArray(x.refills) || !Array.isArray(x.verified)) return null;
  const P = x.patients as unknown[];
  const R = x.refills as unknown[];
  const V = x.verified as unknown[];
  if (P.length > 40 || R.length > 30 || V.length > 12) return null;
  const goodP = P.every(
    (p) =>
      isObj(p) &&
      okStr(p.id, 12) &&
      okStr(p.first, 30) &&
      okStr(p.last, 30) &&
      typeof p.dob === "string" &&
      parseDob(p.dob) === p.dob &&
      okStr(p.phone, 12) &&
      okStr(p.insurance, 60) &&
      okStr(p.pcp, 20) &&
      okList(p.meds, 8, 60) &&
      okList(p.allergies, 6, 40) &&
      (p.lang === "en" || p.lang === "es") &&
      (p.forms === "sent" || p.forms === "done" || p.forms === null) &&
      okSource(p.source),
  );
  const ids = new Set((P as Patient[]).map((p) => p.id));
  const goodR = R.every(
    (r) =>
      isObj(r) &&
      okStr(r.id, 12) &&
      okStr(r.patientId, 12) &&
      okStr(r.patient, 40) &&
      okStr(r.medication, 60) &&
      okStr(r.pharmacy, 60) &&
      typeof r.onFile === "boolean" &&
      (r.question === undefined || okStr(r.question, 200)) &&
      !!parseStamp(r.at) &&
      r.status === "with nurse" &&
      okSource(r.source),
  );
  const goodV = V.every((v) => typeof v === "string" && ids.has(v));
  const misses = x.misses === undefined ? 0 : x.misses;
  if (!goodP || !goodR || !goodV || typeof misses !== "number" || misses < 0 || misses > 10) return null;
  return structuredClone({ patients: P as Patient[], refills: R as Refill[], verified: V as string[], misses: Math.floor(misses) });
}
