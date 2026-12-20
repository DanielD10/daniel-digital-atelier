import { describe, expect, it } from "vitest";
import { chartFor, parseNote, parseVisit, replayNote, reviewNote, VISIT, type ChartNote } from "./chart";
import { findPlan, findProvider, parseDob } from "./clinic";
import { runTool, sanitizeDesk, seedDesk, type Desk } from "./desk";
import { runTurn } from "./model";
import { draftNote } from "./noteModel";
import { staticPrompt } from "./prompt";
import { detectRisk, looksSpanish, withSafety } from "./safety";
import { SCENES, ofertaEs, runScene } from "./scenes";
import { addDays, type Clock } from "./time";

/* Thursday 17 December 2026, 10:07 AM in San Antonio: the clinic is open. */
const THU: Clock = { date: "2026-12-17", minutes: 10 * 60 + 7 };
const NIGHT: Clock = { date: "2026-12-17", minutes: 21 * 60 };

const clinic = (clock: Clock = THU) => seedDesk("clinic", clock);

function verified(desk: Desk, last: string, dob: string, clock: Clock = THU) {
  const out = runTool(desk, "verify_patient", { last_name: last, dob }, clock);
  return { desk: out.desk, id: out.result.patient_id as string, out };
}

describe("the practice's day", () => {
  it("is a working schedule, and survives the trip to the server", () => {
    const desk = clinic();
    expect(desk.clinic?.patients.length).toBeGreaterThan(10);
    expect(desk.bookings.length).toBeGreaterThan(20);
    // New-patient visits and physicals only ever sit with the doctors.
    for (const b of desk.bookings)
      if (b.service === "New patient visit" || b.service === "Annual physical") expect(["Dr. Ruiz", "Dr. Bennett"]).toContain(b.staff);
    // The board shows a first name and an initial, never a full name.
    for (const b of desk.bookings) expect(b.name).toMatch(/^\S+ [A-Z]\.$/);
    expect(sanitizeDesk(JSON.parse(JSON.stringify(desk)), "clinic")).toEqual(desk);
  });

  it("rejects a desk that claims a patient was verified when they don't exist", () => {
    const desk = clinic();
    expect(sanitizeDesk({ ...desk, clinic: { ...desk.clinic, verified: ["P-9999"] } }, "clinic")).toBeNull();
    expect(sanitizeDesk({ ...desk, clinic: { ...desk.clinic, patients: [{ ...desk.clinic!.patients[0], dob: "yesterday" }] } }, "clinic")).toBeNull();
    expect(sanitizeDesk({ ...desk, clinic: undefined }, "clinic")).toBeNull();
  });
});

describe("identity first", () => {
  it("won't book, look up, change or refill for a patient who hasn't been verified", () => {
    const desk = clinic();
    const slot = runTool(desk, "check_availability", { visit_type: "Sick visit" }, THU).result.slots as { start: string }[];
    const book = runTool(desk, "book_appointment", { patient_id: "P-1001", visit_type: "Sick visit", start: slot[0].start, reason: "Cough" }, THU);
    expect(book.ok).toBe(false);
    expect(book.result.error).toMatch(/hasn't been verified/);
    expect(runTool(desk, "find_bookings", { patient_id: "P-1003" }, THU).ok).toBe(false);
    expect(runTool(desk, "request_refill", { patient_id: "P-1001", medication: "Lisinopril", pharmacy: "Walgreens" }, THU).ok).toBe(false);
    const derek = desk.bookings.find((b) => b.patientId === "P-1003")!;
    expect(runTool(desk, "cancel_booking", { booking_id: derek.id }, THU).ok).toBe(false);
  });

  it("says the same thing for a wrong birthday and for someone who isn't a patient", () => {
    const wrong = runTool(clinic(), "verify_patient", { last_name: "Delgado", dob: "1961-03-09" }, THU);
    const nobody = runTool(clinic(), "verify_patient", { last_name: "Nobody", dob: "1961-03-08" }, THU);
    expect(wrong.ok).toBe(false);
    expect(wrong.result.error).toBe(nobody.result.error);
  });

  it("stops after three misses", () => {
    let desk = clinic();
    for (let i = 0; i < 3; i++) desk = runTool(desk, "verify_patient", { last_name: "Delgado", dob: "1961-01-0" + (i + 1) }, THU).desk;
    const fourth = runTool(desk, "verify_patient", { last_name: "Delgado", dob: "1961-03-08" }, THU);
    expect(fourth.ok).toBe(false);
    expect(fourth.result.error).toMatch(/call the office/);
  });

  it("verifies with any common date format and opens the record", () => {
    const { desk, id, out } = verified(clinic(), "delgado", "3/8/1961");
    expect(id).toBe("P-1001");
    expect(out.result.medications_on_file).toEqual(["Lisinopril 10 mg", "Atorvastatin 20 mg"]);
    expect(desk.clinic?.verified).toEqual(["P-1001"]);
    expect(parseDob("07-19-92")).toBe("1992-07-19");
    expect(parseDob("1992-13-01")).toBeNull();
  });
});

describe("the practice's rules", () => {
  it("keeps first visits and physicals with the doctors", () => {
    const { desk, id } = verified(clinic(), "Shaw", "1985-11-02");
    expect(runTool(desk, "check_availability", { visit_type: "physical", provider: "the NP" }, THU).ok).toBe(false);
    const slots = runTool(desk, "check_availability", { visit_type: "Annual physical" }, THU).result.slots as { provider: string }[];
    for (const s of slots) expect(["Dr. Ruiz", "Dr. Bennett"]).toContain(s.provider);
    // An established patient's visit is never a new-patient visit.
    const np = runTool(desk, "check_availability", { visit_type: "New patient visit" }, THU).result.slots as { start: string }[];
    expect(runTool(desk, "book_appointment", { patient_id: id, visit_type: "New patient visit", start: np[0].start, reason: "x" }, THU).ok).toBe(false);
    expect(findProvider("doctor ruiz")).toBe("Dr. Ruiz");
    expect(findProvider("Jamie")).toBe("Jamie Cole, NP");
  });

  it("registers a new patient, texts the forms, and books her first visit in Spanish", () => {
    let desk = clinic();
    const reg = runTool(
      desk,
      "register_patient",
      { first_name: "Ana", last_name: "Treviño", dob: "1988-05-14", phone: "210-555-0186", insurance: "BCBS", language: "es" },
      THU,
    );
    expect(reg.ok).toBe(true);
    expect(reg.result.insurance).toBe("Blue Cross Blue Shield of Texas");
    expect(reg.confirmation).toMatch(/formularios/);
    desk = reg.desk;
    const id = reg.result.patient_id as string;
    const sick = runTool(desk, "check_availability", { visit_type: "Sick visit" }, THU).result.slots as { start: string }[];
    expect(runTool(desk, "book_appointment", { patient_id: id, visit_type: "Sick visit", start: sick[0].start, reason: "x" }, THU).result.error).toMatch(
      /New patient visit/,
    );
    const np = runTool(desk, "check_availability", { visit_type: "new patient" }, THU).result.slots as { start: string; provider: string }[];
    const booked = runTool(desk, "book_appointment", { patient_id: id, visit_type: "New patient visit", start: np[0].start, provider: np[0].provider, reason: "Establish care" }, THU);
    expect(booked.ok).toBe(true);
    expect(booked.confirmation).toMatch(/^Larkspur Clinic: Cita confirmada — consulta de paciente nuevo, \S+ \d+ de diciembre a las .+ con (la Dra\. Ruiz|el Dr\. Bennett)\./);
    // Registering the same person twice is caught.
    expect(runTool(booked.desk, "register_patient", { first_name: "Ana", last_name: "Treviño", dob: "1988-05-14", phone: "2105550186", insurance: "Self-pay", language: "es" }, THU).ok).toBe(false);
  });

  it("answers insurance from the list, never a guess", () => {
    expect(findPlan("blue cross")).toBe("Blue Cross Blue Shield of Texas");
    expect(findPlan("no insurance")).toBe("Self-pay");
    const other = runTool(clinic(), "check_insurance", { plan: "Oscar" }, THU);
    expect(other.result).toMatchObject({ accepted: false });
    expect(String(other.result.self_pay_prices)).toMatch(/Sick visit \$95/);
  });

  it("routes refills to the nurse, flags what isn't on the list, and refuses controlled medicines", () => {
    const { desk, id } = verified(clinic(), "Delgado", "1961-03-08");
    const rx = runTool(desk, "request_refill", { patient_id: id, medication: "lisinopril", pharmacy: "Walgreens", question: "OK with ibuprofen?" }, THU);
    expect(rx.ok).toBe(true);
    expect(rx.result).toMatchObject({ medication: "Lisinopril 10 mg", on_their_list: true });
    expect(rx.desk.clinic?.refills.at(-1)).toMatchObject({ status: "with nurse", question: "OK with ibuprofen?", source: "aide" });
    const off = runTool(desk, "request_refill", { patient_id: id, medication: "Metformin 500 mg", pharmacy: "Walgreens" }, THU);
    expect(off.result.on_their_list).toBe(false);
    const controlled = runTool(desk, "request_refill", { patient_id: id, medication: "Xanax 1 mg", pharmacy: "Walgreens" }, THU);
    expect(controlled.ok).toBe(false);
    expect(controlled.result.error).toMatch(/Controlled/);
  });

  it("tells them who will call and when", () => {
    const page = (clock: Clock, urgency: string) =>
      runTool(clinic(clock), "notify_staff", { urgency, reason: "Question", summary: "A question." }, clock).result.replies;
    expect(page(THU, "urgent")).toBe("Rosa will call you within 15 minutes");
    expect(page(NIGHT, "urgent")).toBe("The on-call provider will call you within 30 minutes");
    expect(page(NIGHT, "normal")).toBe("Rosa will reply when the office opens tomorrow at 8:00 AM");
  });

  it("puts the identity check and the 911 rule in the prompt, and the price list", () => {
    const p = staticPrompt("clinic");
    expect(p).toContain("Verify before anything about a patient");
    expect(p).toMatch(/call 911 now/);
    expect(p).toMatch(/988/);
    expect(p).toContain("Sick visit: 20 min, self-pay $95");
    expect(p).not.toMatch(/2026/);
  });
});

describe("the safety floor", () => {
  it("knows an emergency in English and Spanish, and a crisis", () => {
    expect(detectRisk("I've had chest pressure since this morning")).toBe("emergency");
    expect(detectRisk("tengo dolor en el pecho")).toBe("emergency");
    expect(detectRisk("my dad can't breathe")).toBe("emergency");
    expect(detectRisk("i want to kill myself")).toBe("crisis");
    expect(detectRisk("I need a refill on my lisinopril")).toBeNull();
    expect(detectRisk("can I book a fade tomorrow")).toBeNull();
    expect(looksSpanish("Hola, tengo dolor en el pecho")).toBe(true);
  });

  it("adds the line when the reply forgot it, and only then", () => {
    expect(withSafety("Sure, what time works?", "chest pain since lunch").reply).toBe("If this is an emergency, call 911 now. Sure, what time works?");
    expect(withSafety("Please call 911 now.", "chest pain").added).toBeNull();
    expect(withSafety("Claro.", "tengo dolor en el pecho y no puedo respirar").reply).toMatch(/^Si es una emergencia, llame al 911 ahora\./);
    expect(withSafety("Okay.", "I want to end my life").reply).toMatch(/988/);
  });

  it("catches a model that misses an emergency, and pages a person anyway", async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "I can get you in at 2 PM today." }] }), { status: 200 })) as unknown as typeof fetch;
    const turn = await runTurn({
      key: "k",
      model: "m",
      biz: "clinic",
      desk: clinic(),
      clock: THU,
      thread: [{ from: "customer", text: "i have crushing chest pain, can i come in" }],
      fetchImpl: fake,
    });
    expect(turn.reply).toMatch(/^If this is an emergency, call 911 now\./);
    expect(turn.desk.alerts.at(-1)).toMatchObject({ urgency: "urgent", reason: "Possible emergency" });
    expect(turn.trace.map((t) => t.tool)).toEqual(["safety", "notify_staff"]);
  });

  it("every scripted reply to an emergency already has the line", () => {
    for (const scene of SCENES) {
      const gen = runScene(scene, THU, seedDesk(scene.biz, THU));
      let risk: ReturnType<typeof detectRisk> = null;
      for (let s = gen.next(); !s.done; s = gen.next()) {
        const ev = s.value;
        if (ev.kind === "customer") risk = detectRisk(ev.text);
        if (ev.kind === "aide" && risk) {
          expect(withSafety(ev.text, risk === "crisis" ? "suicide" : "chest pain").added, `${scene.id}: ${ev.text}`).toBeNull();
          risk = null;
        }
      }
    }
  });
});

describe("chart notes", () => {
  const chart = chartFor(THU);

  it("dates the visit on the last clinic afternoon that has happened", () => {
    expect(chart.date).toBe("2026-12-16");
    expect(chartFor({ date: "2026-12-17", minutes: 16 * 60 }).date).toBe("2026-12-17");
    expect(chartFor({ date: "2026-12-20", minutes: 12 * 60 }).date).toBe("2026-12-18");
  });

  it("passes its own review, flagging only the missing pharmacy", () => {
    const checks = reviewNote(replayNote(chart), VISIT, chart);
    const flags = checks.filter((c) => !c.ok);
    expect(flags).toHaveLength(1);
    expect(flags[0].text).toMatch(/No pharmacy came up/);
    expect(checks.some((c) => c.ok && /J02\.0 is supported/.test(c.text))).toBe(true);
    expect(checks.some((c) => c.ok && /Spanish/.test(c.text))).toBe(true);
    // Every source points at a real line.
    const note = replayNote(chart);
    for (const l of [...note.subjective, ...note.objective, ...note.assessment, ...note.plan])
      for (const s of l.src) expect(s >= 0 && s <= VISIT.length).toBe(true);
  });

  it("catches a number nobody said", () => {
    const note = replayNote(chart);
    note.objective[0] = { text: "T 101.2°F, HR 112, BP 118/74.", src: [1] };
    expect(reviewNote(note, VISIT, chart).find((c) => !c.ok && /“112”/.test(c.text))).toBeTruthy();
  });

  it("catches a penicillin for a patient who said she's allergic", () => {
    const visit = VISIT.map((l, i) => (i === 8 ? { ...l, text: "Yes, I'm allergic to penicillin. I break out in hives." } : l));
    const flag = reviewNote(replayNote(chart), visit, chart).find((c) => !c.ok && /allergic/.test(c.text));
    expect(flag?.text).toBe("Amoxicillin is a penicillin, and she said she's allergic to penicillin (line 9).");
  });

  it("catches a work note that gives away the diagnosis, an unsupported code and a line with no source", () => {
    const note: ChartNote = { ...replayNote(chart) };
    note.workNote = "Maria has strep throat and may return Monday.";
    note.objective = note.objective.filter((l) => !/strep/i.test(l.text));
    note.codes = [...note.codes, { code: "XYZ", label: "Made up", src: [1] }];
    note.plan = [...note.plan, { text: "Follow up in one week.", src: [] }];
    const flags = reviewNote(note, VISIT, chart)
      .filter((c) => !c.ok)
      .map((c) => c.text);
    expect(flags.some((t) => /names her diagnosis/.test(t))).toBe(true);
    expect(flags.some((t) => /J02\.0 needs a positive strep test/.test(t))).toBe(true);
    expect(flags.some((t) => /isn't a valid ICD-10-CM code/.test(t))).toBe(true);
    expect(flags.some((t) => /No source in the visit for “Follow up in one week\.”/.test(t))).toBe(true);
  });

  it("holds whatever the model sends to the note's shape", () => {
    expect(parseNote("nope")).toBeNull();
    expect(parseNote({ subjective: [], plan: [] })).toBeNull();
    const ok = parseNote({
      subjective: [{ text: "Sore throat.", sources: [3, 3, "x"] }],
      objective: [],
      assessment: [{ text: "Strep.", sources: [11] }],
      plan: [{ text: "Amoxicillin.", sources: [11] }],
      codes: [{ code: "j02.0", description: "Streptococcal pharyngitis", sources: [1] }],
      instructions_en: ["Take it."],
      instructions_es: ["Tómelo."],
      work_note: "",
    });
    expect(ok?.subjective[0].src).toEqual([3]);
    expect(ok?.codes[0].code).toBe("J02.0");
    expect(parseVisit("Dr. Ruiz: Hello\n\nMaria: Hi there\nno speaker")).toEqual([
      { who: "Dr. Ruiz", text: "Hello" },
      { who: "Maria", text: "Hi there" },
      { who: "—", text: "no speaker" },
    ]);
  });

  it("asks the live model for JSON in the note's shape, with no patient in the schema", async () => {
    const sent: { body: Record<string, unknown> }[] = [];
    const fake = (async (_u: string, init: { body: string }) => {
      sent.push({ body: JSON.parse(init.body) });
      const n = replayNote(chart);
      const json = {
        subjective: n.subjective.map((l) => ({ text: l.text, sources: l.src })),
        objective: n.objective.map((l) => ({ text: l.text, sources: l.src })),
        assessment: n.assessment.map((l) => ({ text: l.text, sources: l.src })),
        plan: n.plan.map((l) => ({ text: l.text, sources: l.src })),
        codes: [{ code: "J02.0", description: "Streptococcal pharyngitis", sources: [1, 11] }],
        instructions_en: n.instructionsEn,
        instructions_es: n.instructionsEs,
        work_note: n.workNote,
      };
      return new Response(
        JSON.stringify({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "…" }, { type: "text", text: JSON.stringify(json) }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const out = await draftNote({ key: "k", model: "claude-haiku-5-5", visit: VISIT, chart, fetchImpl: fake });
    expect(out.checks.filter((c) => !c.ok)).toHaveLength(1);
    const body = sent[0].body as { output_config: { effort: string; format: { type: string; schema: unknown } }; messages: { content: string }[] };
    expect(body.output_config.effort).toBe("low");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(JSON.stringify(body.output_config.format.schema)).not.toMatch(/Maria|Lopez|1992/);
    expect(body.messages[0].content).toContain("1. Tina, MA: Vitals are in");

    const cut = (async () =>
      new Response(JSON.stringify({ stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(draftNote({ key: "k", model: "m", visit: VISIT, chart, fetchImpl: cut })).rejects.toMatchObject({ status: 502 });
  });
});

describe("Spanish", () => {
  it("offers times the way a person in San Antonio would text them", () => {
    const at = (t: string, provider: string, d = "2026-12-18") => ({ start: `${d}T${t}`, provider });
    expect(ofertaEs([at("11:20", "Dr. Ruiz"), at("11:40", "Dr. Ruiz"), at("13:40", "Dr. Bennett")], THU.date)).toBe(
      "mañana a las 11:20 o 11:40 a. m. con la Dra. Ruiz, o a la 1:40 p. m. con el Dr. Bennett",
    );
    expect(ofertaEs([at("09:00", "Jamie Cole, NP", "2026-12-21")], THU.date)).toBe("el lunes a las 9:00 a. m. con Jamie Cole, enfermera practicante");
  });
});

describe("clinic scenes on any day", () => {
  it("land on real slots across a week of mornings and evenings", () => {
    for (let d = 0; d < 7; d++) {
      for (const minutes of [7 * 60, 12 * 60 + 30, 19 * 60]) {
        const clock = { date: addDays("2026-12-14", d), minutes };
        for (const scene of SCENES.filter((s) => s.biz === "clinic")) {
          const gen = runScene(scene, clock, seedDesk("clinic", clock));
          let s = gen.next();
          while (!s.done) {
            const ev = s.value;
            // The one refusal on purpose is Derek's mistyped birthday.
            if (ev.kind === "tool") expect(ev.ok || ev.planned, `${scene.id} ${clock.date} ${minutes}: ${ev.summary}`).toBe(true);
            s = gen.next();
          }
        }
      }
    }
  });
});
