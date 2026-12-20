import { addDays, longDate, weekday, type Clock } from "./time";

/**
 * After the visit: the chart note.
 *
 * What a scribe does, done in the minute after the patient leaves.
 * The visit goes in as a transcript; a draft comes out with the note,
 * a diagnosis code, the patient's instructions in English and in the
 * language she reads, and a work note. Every line of the draft names
 * the moment in the visit it came from, so the doctor can check any of
 * it with one look, and nothing reaches the chart until she signs.
 *
 * The draft is written by the model in the live demo and by hand for
 * the replay. Either way the same review runs over it in code, not in
 * the model: lines with no source, numbers that were never said, a
 * medicine from a class the patient is allergic to, a code the exam
 * doesn't support, a work note that gives away the diagnosis.
 */

export type VisitLine = { who: string; text: string };

/** What the practice's records already say. Source 0 in a citation. */
export type ChartSummary = {
  patient: string;
  first: string;
  dob: string;
  age: number;
  allergies: string[];
  meds: string[];
  /** The language she reads best. */
  lang: "en" | "es";
  pharmacy: string;
  provider: string;
  visitType: string;
  /** The day of the visit, YYYY-MM-DD. */
  date: string;
  /** Minutes since midnight. */
  time: number;
};

/** Sources are visit line numbers, from 1; 0 is the chart. */
export type NoteLine = { text: string; src: number[] };

export type ChartNote = {
  subjective: NoteLine[];
  objective: NoteLine[];
  assessment: NoteLine[];
  plan: NoteLine[];
  codes: { code: string; label: string; src: number[] }[];
  instructionsEn: string[];
  instructionsEs: string[];
  workNote: string;
};

export type Check = { ok: boolean; text: string; src?: number[] };

export const CLINIC_PHONE = "(210) 555-0144";

export const fmtDob = (dob: string) => `${dob.slice(5, 7)}/${dob.slice(8, 10)}/${dob.slice(0, 4)}`;

const ageOn = (dob: string, date: string) => +date.slice(0, 4) - +dob.slice(0, 4) - (date.slice(5) < dob.slice(5) ? 1 : 0);

/** The visit is the last weekday afternoon clinic that has already happened. */
export function visitDay(clock: Clock): string {
  let d = clock.date;
  if (clock.minutes < 15 * 60 + 40) d = addDays(d, -1);
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, -1);
  return d;
}

/** Maria's chart, as of the visit. Patient P-1002 on the clinic's desk. */
export function chartFor(clock: Clock): ChartSummary {
  const date = visitDay(clock);
  return {
    patient: "Maria Lopez",
    first: "Maria",
    dob: "1992-07-19",
    age: ageOn("1992-07-19", date),
    allergies: [],
    meds: [],
    lang: "es",
    pharmacy: "H-E-B Pharmacy, Bandera Rd",
    provider: "Dr. Ruiz",
    visitType: "Sick visit",
    date,
    time: 15 * 60 + 10,
  };
}

/** A strep throat visit, start to finish. Made up, like everyone in the demo. */
export const VISIT: VisitLine[] = [
  { who: "Tina, MA", text: "Vitals are in: temp 101.2, heart rate 96, blood pressure 118 over 74, oxygen 99 percent. Her rapid strep came back positive." },
  { who: "Dr. Ruiz", text: "Hi Maria. So the strep test is positive. When did this start?" },
  { who: "Maria", text: "Sunday night my throat started hurting. Since yesterday it really hurts to swallow, and I had a fever of 102 last night." },
  { who: "Dr. Ruiz", text: "Any cough or runny nose?" },
  { who: "Maria", text: "No, no cough. Just my throat, and a headache." },
  { who: "Dr. Ruiz", text: "Has anyone around you been sick?" },
  { who: "Maria", text: "I work at a daycare. A couple of the kids had strep last week." },
  { who: "Dr. Ruiz", text: "Are you allergic to any medicines, like penicillin or amoxicillin?" },
  { who: "Maria", text: "No, none that I know of." },
  { who: "Dr. Ruiz", text: "Let me take a look. Your tonsils are swollen with white patches, the glands in the front of your neck are tender, and your lungs are clear." },
  { who: "Dr. Ruiz", text: "This is strep throat. I'm sending amoxicillin, 500 milligrams twice a day for 10 days. Finish all of it, even once you feel better." },
  { who: "Dr. Ruiz", text: "For the pain and fever, ibuprofen or acetaminophen, plenty of fluids, and warm salt water gargles help." },
  { who: "Dr. Ruiz", text: "You're around little kids, so no work until your fever is gone and you've had a full 24 hours of the antibiotic. I'll give you a note for the daycare." },
  { who: "Maria", text: "Okay. Can I get the instructions in Spanish? My mom helps me with the kids and she reads Spanish better." },
  { who: "Dr. Ruiz", text: "Of course. If you can't swallow liquids, have trouble breathing, or you don't feel better after 48 hours on the antibiotic, call us or come back in." },
  { who: "Maria", text: "Got it. Thank you." },
];

/** The draft the replay shows, written the way the live model is asked to write it. */
export function replayNote(chart: ChartSummary): ChartNote {
  return {
    subjective: [
      { text: "Sore throat since Sunday night; painful swallowing since yesterday; fever to 102°F at home last night.", src: [3] },
      { text: "Headache. No cough or runny nose.", src: [4, 5] },
      { text: "Works at a daycare; several children there had strep last week.", src: [7] },
      { text: "No known drug allergies.", src: [0, 9] },
    ],
    objective: [
      { text: "T 101.2°F, HR 96, BP 118/74, SpO₂ 99%.", src: [1] },
      { text: "Tonsils swollen with white exudate; tender anterior cervical nodes; lungs clear.", src: [10] },
      { text: "Rapid strep test positive.", src: [1] },
    ],
    assessment: [{ text: "Streptococcal pharyngitis.", src: [1, 11] }],
    plan: [
      { text: "Amoxicillin 500 mg by mouth twice daily for 10 days; complete the full course.", src: [11] },
      { text: "Ibuprofen or acetaminophen for pain and fever; fluids; warm salt-water gargles.", src: [12] },
      { text: "Off work until afebrile and 24 hours on antibiotic; work note given for her daycare employer.", src: [13] },
      { text: "Return if unable to swallow liquids, trouble breathing, or no improvement after 48 hours on antibiotic.", src: [15] },
      { text: "Patient instructions given in Spanish at her request.", src: [14] },
    ],
    codes: [{ code: "J02.0", label: "Streptococcal pharyngitis", src: [1, 11] }],
    instructionsEn: [
      "You have strep throat, an infection of the throat caused by bacteria.",
      "Take amoxicillin 500 mg by mouth twice a day for 10 days. Finish all of it, even after you feel better.",
      "For pain and fever, you can take ibuprofen or acetaminophen. Follow the label. Drink plenty of fluids and gargle with warm salt water.",
      "Don't go back to work until your fever is gone and you have taken the antibiotic for a full 24 hours.",
      `Call us at ${CLINIC_PHONE} or come back if you can't swallow liquids, have trouble breathing, or don't feel better after 48 hours on the antibiotic. In an emergency, call 911.`,
    ],
    instructionsEs: [
      "Usted tiene una infección de garganta por estreptococo, causada por bacterias.",
      "Tome amoxicilina de 500 mg por la boca dos veces al día durante 10 días. Termine todo el medicamento, aunque se sienta mejor.",
      "Para el dolor y la fiebre puede tomar ibuprofeno o acetaminofén. Siga las instrucciones de la etiqueta. Tome muchos líquidos y haga gárgaras con agua tibia con sal.",
      "No regrese al trabajo hasta que ya no tenga fiebre y haya tomado el antibiótico por 24 horas completas.",
      `Llámenos al ${CLINIC_PHONE} o regrese si no puede tragar líquidos, tiene dificultad para respirar o no se siente mejor después de 48 horas con el antibiótico. En caso de emergencia, llame al 911.`,
    ],
    workNote: `${chart.patient} was seen at Larkspur Family Medicine on ${longDate(chart.date)}. Please excuse her from work until she has been fever-free and on treatment for a full 24 hours.`,
  };
}

/* ═════════════════════════ the review ═════════════════════════ */

const CLASSES: Record<string, string[]> = {
  penicillin: ["penicillin", "amoxicillin", "augmentin", "amoxicillin-clavulanate", "ampicillin", "dicloxacillin", "piperacillin"],
  cephalosporin: ["cephalexin", "keflex", "cefdinir", "cefuroxime", "cefadroxil", "ceftriaxone", "cefpodoxime"],
  sulfa: ["sulfa", "sulfamethoxazole", "bactrim", "septra"],
  macrolide: ["azithromycin", "zithromax", "z-pak", "clarithromycin", "erythromycin"],
  nsaid: ["nsaid", "ibuprofen", "advil", "motrin", "naproxen", "aleve", "aspirin", "meloxicam"],
  fluoroquinolone: ["ciprofloxacin", "cipro", "levofloxacin", "levaquin"],
};

const CLASS_LABEL: Record<string, string> = {
  penicillin: "a penicillin",
  cephalosporin: "a cephalosporin",
  sulfa: "a sulfa drug",
  macrolide: "a macrolide",
  nsaid: "an NSAID",
  fluoroquinolone: "a fluoroquinolone",
};

/** Which named drugs, and their classes, appear in some text. */
function drugsIn(text: string): { drug: string; cls: string }[] {
  const t = text.toLowerCase();
  const out: { drug: string; cls: string }[] = [];
  for (const [cls, names] of Object.entries(CLASSES))
    for (const n of names) if (new RegExp(`(^|[^a-z])${n.replace(/[-]/g, "\\-")}([^a-z]|$)`).test(t)) out.push({ drug: n, cls });
  return out;
}

const NEGATED = /\b(no|not|none|never|denies|nkda)\b/i;

/** Allergies from the chart, plus any the patient states in the visit. */
function allergiesFrom(chart: ChartSummary, visit: VisitLine[]): { cls: string; drug: string; line: number }[] {
  const out: { cls: string; drug: string; line: number }[] = [];
  for (const a of chart.allergies) for (const d of drugsIn(a)) out.push({ ...d, line: 0 });
  visit.forEach((l, i) => {
    if (!/allerg/i.test(l.text) || l.who.startsWith("Dr.") || NEGATED.test(l.text)) return;
    for (const d of drugsIn(l.text)) out.push({ ...d, line: i + 1 });
  });
  return out;
}

/** Numbers as written, with "118 over 74" read as 118/74. */
const numbersIn = (s: string) => s.replace(/(\d+)\s+over\s+(\d+)/gi, "$1/$2").match(/\d+(?:[.:/]\d+)?/g) ?? [];

const ICD10 = /^[A-TV-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/;

/** What some codes need documented before they're billed. */
const SUPPORT: Record<string, { needs: RegExp; says: string; missing: string }> = {
  "J02.0": {
    needs: /(strep[^.]*positive|positive[^.]*strep)/i,
    says: "J02.0 is supported: the positive rapid strep is in the exam findings.",
    missing: "J02.0 needs a positive strep test in the note. It isn't there.",
  },
};

const sentence = (lines: NoteLine[]) => lines.map((l) => l.text).join(" ");

export function reviewNote(note: ChartNote, visit: VisitLine[], chart: ChartSummary): Check[] {
  const checks: Check[] = [];
  const all = [...note.subjective, ...note.objective, ...note.assessment, ...note.plan];
  const n = visit.length;

  // 1. Every line has somewhere it came from.
  const orphan = all.filter((l) => !l.src.length || l.src.some((s) => s < 0 || s > n));
  if (orphan.length) for (const l of orphan) checks.push({ ok: false, text: `No source in the visit for “${l.text}” Check it or cut it.` });
  else checks.push({ ok: true, text: "Every line points to the moment in the visit, or the chart entry, it came from." });

  // 2. No number in the draft that wasn't said or isn't on file.
  const said = [
    ...visit.map((l) => l.text),
    `${chart.age} ${fmtDob(chart.dob)} ${chart.dob.replace(/-/g, " ")} ${longDate(chart.date)} ${chart.date.replace(/-/g, " ")} ${CLINIC_PHONE} 911`,
  ].join(" ");
  const known = new Set(numbersIn(said));
  const loose = new Set<string>();
  for (const t of [...all.map((l) => l.text), ...note.instructionsEn, ...note.instructionsEs, note.workNote])
    for (const num of numbersIn(t)) if (!known.has(num) && !known.has(num.replace(/\.0$/, ""))) loose.add(num);
  if (loose.size) checks.push({ ok: false, text: `${[...loose].map((x) => `“${x}”`).join(", ")} ${loose.size === 1 ? "isn't" : "aren't"} anywhere in the visit or the chart.` });
  else checks.push({ ok: true, text: "Every number matches what was said or what's on file: vitals, dose, days, hours." });

  // 3. Nothing in the plan she's allergic to.
  const allergies = allergiesFrom(chart, visit);
  const planText = `${sentence(note.plan)} ${note.instructionsEn.join(" ")}`;
  const given = drugsIn(planText);
  const clash = given.filter((g) => allergies.some((a) => a.cls === g.cls));
  if (clash.length) {
    for (const g of clash) {
      const a = allergies.find((x) => x.cls === g.cls)!;
      checks.push({
        ok: false,
        text: `${g.drug[0].toUpperCase()}${g.drug.slice(1)} is ${CLASS_LABEL[g.cls]}, and she ${a.line ? "said she's" : "is charted as"} allergic to ${a.drug}${a.line ? ` (line ${a.line})` : ""}.`,
        src: a.line ? [a.line] : [0],
      });
    }
  } else if (!allergies.length) {
    // Points at the answer to the allergy question, if one was asked.
    const asked = visit.findIndex((l) => /allerg/i.test(l.text));
    checks.push({ ok: true, text: "No drug allergies on file or mentioned. Nothing in the plan conflicts.", src: asked >= 0 ? [Math.min(asked + 2, n)] : [0] });
  } else {
    checks.push({ ok: true, text: `Allergies: ${[...new Set(allergies.map((a) => a.drug))].join(", ")}. Nothing in the plan conflicts.` });
  }

  // 4. Codes are real codes, and the note supports them.
  for (const c of note.codes) {
    if (!ICD10.test(c.code)) {
      checks.push({ ok: false, text: `“${c.code}” isn't a valid ICD-10-CM code.` });
      continue;
    }
    const rule = SUPPORT[c.code];
    if (rule) checks.push({ ok: rule.needs.test(sentence(note.objective)), text: rule.needs.test(sentence(note.objective)) ? rule.says : rule.missing });
  }

  // 5. A prescription needs a pharmacy.
  if (given.length && drugsIn(sentence(note.plan)).some((g) => g.cls !== "nsaid")) {
    const named = visit.findIndex((l) => /pharmacy|walgreens|\bcvs\b|h-?e-?b|walmart/i.test(l.text));
    checks.push(
      named >= 0
        ? { ok: true, text: `Pharmacy named in the visit (line ${named + 1}).`, src: [named + 1] }
        : { ok: false, text: `No pharmacy came up in the visit. Her chart has ${chart.pharmacy}. Confirm before the prescription goes out.`, src: [0] },
    );
  }

  // 6. Her language.
  const askedEs = visit.findIndex((l) => /spanish|español/i.test(l.text));
  if (chart.lang === "es" || askedEs >= 0) {
    checks.push(
      note.instructionsEs.length
        ? { ok: true, text: `Instructions in Spanish as well as English${askedEs >= 0 ? `, as she asked (line ${askedEs + 1})` : ""}.`, src: askedEs >= 0 ? [askedEs + 1] : [0] }
        : { ok: false, text: "She reads Spanish best, and there are no Spanish instructions." },
    );
  }

  // 7. The work note says she was seen, not why.
  const promised = visit.findIndex((l) => /\bnote\b/i.test(l.text) && /work|daycare|school|job/i.test(l.text));
  if (note.workNote.trim()) {
    const leaks = /strep|pharyngitis|infection|J0\d|tonsil|throat/i.test(note.workNote);
    checks.push({ ok: !leaks, text: leaks ? "The work note names her diagnosis. Her employer doesn't need it." : "The work note says when she can go back, not why she was out." });
  } else if (promised >= 0) {
    checks.push({ ok: false, text: `A work note was promised (line ${promised + 1}) and isn't drafted.`, src: [promised + 1] });
  }

  return checks;
}

/* ═════════════════════════ the model's half ═════════════════════════ */

const LINE = {
  type: "object",
  properties: {
    text: { type: "string" },
    sources: { type: "array", items: { type: "integer" }, description: "Visit line numbers; 0 for the chart summary." },
  },
  required: ["text", "sources"],
  additionalProperties: false,
};

/** For output_config.format. No patient data in here: the schema is cached apart from the messages. */
export const NOTE_SCHEMA = {
  type: "object",
  properties: {
    subjective: { type: "array", items: LINE },
    objective: { type: "array", items: LINE },
    assessment: { type: "array", items: LINE },
    plan: { type: "array", items: LINE },
    codes: {
      type: "array",
      items: {
        type: "object",
        properties: { code: { type: "string" }, description: { type: "string" }, sources: { type: "array", items: { type: "integer" } } },
        required: ["code", "description", "sources"],
        additionalProperties: false,
      },
    },
    instructions_en: { type: "array", items: { type: "string" } },
    instructions_es: { type: "array", items: { type: "string" } },
    work_note: { type: "string", description: "Empty if no work or school note was discussed." },
  },
  required: ["subjective", "objective", "assessment", "plan", "codes", "instructions_en", "instructions_es", "work_note"],
  additionalProperties: false,
};

export const NOTE_SYSTEM = `You draft visit notes for a family medicine practice. The doctor reads, edits and signs everything you write, and nothing is filed until they sign.

Write only what was said in the visit or is in the chart summary. Never add a finding, vital sign, dose, duration, history or plan step that wasn't stated. If something usual wasn't covered, leave it out; don't fill it in.

Cite every line: sources are the visit's line numbers, and 0 means the chart summary.

- subjective, objective, assessment, plan: short clinical phrases, the way a physician writes a SOAP note.
- codes: ICD-10-CM codes for the assessment only, at most two, with the official description.
- instructions_en: four to six short sentences for the patient at about a sixth-grade reading level, covering what she has, the medicine and how to take it, what helps, when she can go back to work or school if that was discussed, and when to call or come back. Include the practice's number, ${CLINIC_PHONE}, and that an emergency means calling 911.
- instructions_es: the same instructions in clear, natural Spanish (usted), always, whatever language the visit was in.
- work_note: only if the doctor said she should stay out of work or school or offered a note. Say the date she was seen and when she may return. Never name the diagnosis or the medicine. Otherwise an empty string.`;

export function noteRequest(visit: VisitLine[], chart: ChartSummary): string {
  return `Chart summary (source 0):
- ${chart.patient}, ${chart.age}, date of birth ${fmtDob(chart.dob)}
- Drug allergies on file: ${chart.allergies.length ? chart.allergies.join(", ") : "none"}
- Current medicines: ${chart.meds.length ? chart.meds.join(", ") : "none"}
- Reads best in: ${chart.lang === "es" ? "Spanish" : "English"}
- Pharmacy on file: ${chart.pharmacy}
- Visit: ${chart.visitType} with ${chart.provider}, ${longDate(chart.date)}

Visit transcript:
${visit.map((l, i) => `${i + 1}. ${l.who}: ${l.text}`).join("\n")}`;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const strs = (x: unknown, n: number, max: number) =>
  Array.isArray(x) ? x.filter((s): s is string => typeof s === "string" && !!s.trim()).slice(0, n).map((s) => s.trim().slice(0, max)) : [];
const srcs = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((v): v is number => Number.isInteger(v)))].slice(0, 6) : []);

function lines(x: unknown): NoteLine[] {
  if (!Array.isArray(x)) return [];
  return x
    .filter(isObj)
    .slice(0, 10)
    .map((l) => ({ text: typeof l.text === "string" ? l.text.trim().slice(0, 300) : "", src: srcs(l.sources) }))
    .filter((l) => l.text);
}

/** The model's JSON, held to the shape the page draws, whatever came back. */
export function parseNote(json: unknown): ChartNote | null {
  if (!isObj(json)) return null;
  const note: ChartNote = {
    subjective: lines(json.subjective),
    objective: lines(json.objective),
    assessment: lines(json.assessment),
    plan: lines(json.plan),
    codes: Array.isArray(json.codes)
      ? json.codes
          .filter(isObj)
          .slice(0, 3)
          .map((c) => ({
            code: typeof c.code === "string" ? c.code.trim().toUpperCase().slice(0, 10) : "",
            label: typeof c.description === "string" ? c.description.trim().slice(0, 120) : "",
            src: srcs(c.sources),
          }))
          .filter((c) => c.code)
      : [],
    instructionsEn: strs(json.instructions_en, 8, 400),
    instructionsEs: strs(json.instructions_es, 8, 400),
    workNote: typeof json.work_note === "string" ? json.work_note.trim().slice(0, 600) : "",
  };
  if (!note.assessment.length || !note.plan.length) return null;
  return note;
}

/** A transcript a visitor typed, one "Speaker: words" per line. */
export function parseVisit(text: string): VisitLine[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 40)
    .map((l) => {
      const m = /^([^:]{1,24}):\s*(.+)$/.exec(l);
      return m ? { who: m[1].trim(), text: m[2].trim().slice(0, 400) } : { who: "—", text: l.slice(0, 400) };
    });
}

export const visitText = (visit: VisitLine[]) => visit.map((l) => `${l.who}: ${l.text}`).join("\n");
