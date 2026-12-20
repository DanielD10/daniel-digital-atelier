"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CLINIC_PHONE,
  chartFor,
  fmtDob,
  parseVisit,
  replayNote,
  reviewNote,
  VISIT,
  visitText,
  type ChartNote,
  type ChartSummary,
  type Check,
  type NoteLine,
  type VisitLine,
} from "@/lib/aide/chart";
import { clockNow, fmtDate, fmtTime, longDate } from "@/lib/aide/time";

/**
 * After the visit: the visit on the left, the draft on the right, and
 * a line between any sentence of the draft and the moment it came
 * from. The doctor confirms what the review flagged, signs, and only
 * then does anything reach the chart or the patient.
 */

type Phase = "idle" | "drafting" | "draft" | "signed";
type Tab = "note" | "patient" | "work";

const SECTIONS: { key: "subjective" | "objective" | "assessment" | "plan"; label: string }[] = [
  { key: "subjective", label: "Subjective" },
  { key: "objective", label: "Objective" },
  { key: "assessment", label: "Assessment" },
  { key: "plan", label: "Plan" },
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reduceMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function steps(n: number, chart: ChartSummary): string[] {
  return [
    `Reading the visit, ${n} lines`,
    "Pulling out the history, vitals, exam and plan",
    `Checking the plan against her allergies`,
    chart.lang === "es" ? "Writing her instructions in English and Spanish" : "Writing her instructions",
    "Checking every line and number against the visit",
  ];
}

type RowProps = {
  id: string;
  line: NoteLine;
  active: { key: string; src: number[] } | null;
  editable: boolean;
  visit: VisitLine[];
  chartLine: string;
  onPick: (a: { key: string; src: number[] } | null) => void;
  onHover: (src: number[]) => void;
};

/* Its own component, outside the desk, so a hover re-render never
   remounts a line someone is in the middle of editing. */
function NoteRow({ id, line, active, editable, visit, chartLine, onPick, onHover }: RowProps) {
  const on = active?.key === id;
  return (
    <li className={`cd-line${on ? " is-active" : ""}`}>
      <span className="cd-text" contentEditable={editable} suppressContentEditableWarning spellCheck={false}>
        {line.text}
      </span>
      <span className="cd-cites">
        {line.src.length === 0 && <span className="cd-cite is-none">no source</span>}
        {line.src.map((s) => (
          <button
            key={s}
            type="button"
            className="cd-cite"
            aria-pressed={on}
            aria-label={s === 0 ? "From her chart" : `From line ${s} of the visit`}
            onClick={() => onPick(on ? null : { key: id, src: line.src })}
            onMouseEnter={() => onHover(line.src)}
            onMouseLeave={() => onHover([])}
          >
            {s === 0 ? "chart" : s}
          </button>
        ))}
      </span>
      {on && (
        <blockquote className="cd-quote">
          {line.src.map((s) =>
            s === 0 ? (
              <p key={s}>
                <b>Chart</b> {chartLine}
              </p>
            ) : visit[s - 1] ? (
              <p key={s}>
                <b>
                  {s} · {visit[s - 1].who}
                </b>{" "}
                {visit[s - 1].text}
              </p>
            ) : null,
          )}
        </blockquote>
      )}
    </li>
  );
}

export default function ChartDesk() {
  const [chart, setChart] = useState<ChartSummary | null>(null);
  const [visit, setVisit] = useState<VisitLine[]>(VISIT);
  const [phase, setPhase] = useState<Phase>("idle");
  const [step, setStep] = useState(0);
  const [note, setNote] = useState<ChartNote | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [confirmed, setConfirmed] = useState<number[]>([]);
  const [tab, setTab] = useState<Tab>("note");
  const [lang, setLang] = useState<"en" | "es">("es");
  const [active, setActive] = useState<{ key: string; src: number[] } | null>(null);
  const [hover, setHover] = useState<number[]>([]);
  const [live, setLive] = useState<"unknown" | "on" | "off">("unknown");
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [signedAt, setSignedAt] = useState("");
  const [seen, setSeen] = useState(false);

  const run = useRef(0);
  const box = useRef<HTMLElement>(null);
  const linesRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    setChart(chartFor(clockNow()));
    fetch("/api/aide", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { live?: boolean }) => setLive(j.live ? "on" : "off"))
      .catch(() => setLive("off"));
    return () => {
      run.current += 1;
    };
  }, []);

  const draft = useCallback(async () => {
    if (!chart) return;
    const me = ++run.current;
    const alive = () => run.current === me;
    const quick = reduceMotion();
    setPhase("drafting");
    setNote(null);
    setChecks([]);
    setConfirmed([]);
    setTab("note");
    setActive(null);
    setNotice(null);
    setEditing(false);

    const ask =
      live === "on"
        ? fetch("/api/aide/note", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ visit: visitText(visit) }),
          })
            .then((r) => r.json() as Promise<{ note?: ChartNote; checks?: Check[]; visit?: VisitLine[]; error?: string }>)
            .catch(() => null)
        : null;

    const list = steps(visit.length, chart);
    for (let i = 0; i < list.length - 1; i++) {
      setStep(i);
      await wait(quick ? 60 : 560);
      if (!alive()) return;
    }
    setStep(list.length - 1);

    let out: { note: ChartNote; checks: Check[] } | null = null;
    if (ask) {
      const j = await ask;
      if (!alive()) return;
      if (j?.note && j.checks) {
        out = { note: j.note, checks: j.checks };
        if (j.visit) setVisit(j.visit);
      } else {
        setNotice(`${j?.error ?? "The live drafter didn't answer."} Showing the replay of the original visit.`);
      }
    }
    if (!out) {
      await wait(quick ? 60 : 640);
      if (!alive()) return;
      const n = replayNote(chart);
      out = { note: n, checks: reviewNote(n, VISIT, chart) };
      setVisit(VISIT);
    }
    setNote(out.note);
    setChecks(out.checks);
    setPhase("draft");
  }, [chart, live, visit]);

  /* Drafts itself the first time it's on screen, like the phone plays
     its first scene: the point is seeing it, not finding the button. */
  useEffect(() => {
    const el = box.current;
    if (!el || !chart || seen || live === "unknown") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          setSeen(true);
          void draft();
        }
      },
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [chart, seen, live, draft]);

  const open = checks.map((c, i) => (!c.ok && !confirmed.includes(i) ? i : -1)).filter((i) => i >= 0);

  const sign = () => {
    if (open.length || phase !== "draft") return;
    const c = clockNow();
    setSignedAt(fmtTime(c.minutes));
    setPhase("signed");
    setActive(null);
  };

  const reset = () => {
    run.current += 1;
    setPhase("idle");
    setNote(null);
    setChecks([]);
    setConfirmed([]);
    setActive(null);
    setNotice(null);
  };

  const cited = useMemo(() => new Set([...(active?.src ?? []), ...hover]), [active, hover]);

  /* Bring the cited line into view inside the transcript, never by
     scrolling the page out from under the reader. */
  useEffect(() => {
    const ol = linesRef.current;
    const first = Math.min(...[...cited].filter((s) => s > 0));
    if (!ol || !Number.isFinite(first)) return;
    const li = ol.children[first - 1] as HTMLElement | undefined;
    if (!li) return;
    const y = li.offsetTop - ol.offsetTop;
    if (y < ol.scrollTop || y + li.offsetHeight > ol.scrollTop + ol.clientHeight)
      ol.scrollTo({ top: Math.max(0, y - 24), behavior: reduceMotion() ? "auto" : "smooth" });
  }, [cited]);

  const chartLine = chart
    ? `${chart.patient}, ${chart.age}. Allergies: ${chart.allergies.length ? chart.allergies.join(", ") : "none on file"}. Medicines: ${chart.meds.length ? chart.meds.join(", ") : "none"}. Reads best in ${chart.lang === "es" ? "Spanish" : "English"}. Pharmacy: ${chart.pharmacy}.`
    : "";

  /* The heading is the same for everyone, so it's in the page from the
     start; the visit and the draft wait for the browser's clock. */
  const head = (
    <header className="cd-head">
      <p className="aide-eyebrow">After the visit</p>
      <h2 className="cd-title">The note drafts itself. The doctor signs it.</h2>
      <p className="cd-lede">
        The part of the day doctors hate most is the hour after it, typing up visits. Here the visit goes in and a draft
        comes out: the note, the code, her instructions in the language she reads, and the note for her job.{" "}
        <strong>Every line points to the moment it came from, the checks run in code, and nothing reaches her chart until
        the doctor signs.</strong>
      </p>
      <p className={`aide-mode aide-mode-${live}`}>
        <span className="aide-mode-dot" aria-hidden="true" />
        {live === "on" ? "Live · edit the visit and redraft" : live === "off" ? "Replay · the draft is written in advance, the checks run here" : "Connecting"}
      </p>
    </header>
  );

  if (!chart)
    return (
      <section className="aide-chart" aria-label="Chart notes, live demo" ref={box}>
        {head}
        <div className="cd-grid cd-wait" />
      </section>
    );

  const rowProps = { active, editable: phase === "draft", visit, chartLine, onPick: setActive, onHover: setHover };
  const list = steps(visit.length, chart);
  const who = `${chart.patient} · ${chart.age} · DOB ${fmtDob(chart.dob)}`;
  const when = `${chart.visitType} with ${chart.provider} · ${fmtDate(chart.date)}, ${fmtTime(chart.time)}`;

  return (
    <section className="aide-chart" aria-label="Chart notes, live demo" ref={box}>
      {head}

      <div className="cd-grid">
        {/* ── The visit ── */}
        <div className="cd-visit">
          <div className="cd-panel-head">
            <p className="aide-kicker">The visit</p>
            <p className="cd-who">{who}</p>
            <p className="cd-when">{when}</p>
          </div>
          {editing ? (
            <div className="cd-edit">
              <textarea
                value={draftText}
                onChange={(e) => setDraftText(e.target.value.slice(0, 8000))}
                rows={16}
                aria-label="Visit transcript, one line per speaker"
                spellCheck={false}
              />
              <p className="cd-warn">Made-up patients only. Don&rsquo;t paste anything about a real person.</p>
              <div className="cd-actions">
                <button
                  type="button"
                  className="cd-btn is-primary"
                  onClick={() => {
                    const v = parseVisit(draftText);
                    if (v.length >= 2) {
                      setVisit(v);
                      setEditing(false);
                      reset();
                    }
                  }}
                >
                  Use this visit
                </button>
                <button type="button" className="cd-btn" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <ol className="cd-lines" ref={linesRef}>
              {visit.map((l, i) => (
                <li key={`${i}-${l.text.slice(0, 12)}`} className={cited.has(i + 1) ? "is-cited" : ""}>
                  <span className="cd-n">{i + 1}</span>
                  <span className="cd-speaker">{l.who}</span>
                  <p>{l.text}</p>
                </li>
              ))}
            </ol>
          )}
          {live === "on" && !editing && phase !== "drafting" && (
            <button
              type="button"
              className="cd-link"
              onClick={() => {
                setDraftText(visitText(visit));
                setEditing(true);
              }}
            >
              Edit the visit
            </button>
          )}
        </div>

        {/* ── The draft ── */}
        <div className={`cd-draft is-${phase}`}>
          <div className="cd-panel-head cd-draft-head">
            <p className="aide-kicker">The draft</p>
            <p className={`cd-status is-${phase}`}>
              {phase === "signed" ? `Signed by ${chart.provider} at ${signedAt} · in her chart` : phase === "draft" ? "Draft · not in her chart" : phase === "drafting" ? "Drafting" : "Waiting for the visit"}
            </p>
          </div>

          {notice && <p className="cd-notice">{notice}</p>}

          {phase === "idle" && (
            <div className="cd-start">
              <button type="button" className="cd-btn is-primary" onClick={() => void draft()}>
                Draft the note
              </button>
            </div>
          )}

          {phase === "drafting" && (
            <ol className="cd-steps" aria-live="polite">
              {list.map((s, i) => (
                <li key={s} className={i < step ? "is-done" : i === step ? "is-now" : ""}>
                  <span className="cd-step-mark" aria-hidden="true">
                    {i < step ? "✓" : i === step ? <span className="aide-spin" /> : ""}
                  </span>
                  {s}
                </li>
              ))}
            </ol>
          )}

          {note && (phase === "draft" || phase === "signed") && (
            <>
              <div className="cd-tabs" role="tablist" aria-label="Draft parts">
                {(
                  [
                    ["note", "Note"],
                    ["patient", "For the patient"],
                    ["work", "Work note"],
                  ] as [Tab, string][]
                ).map(([t, label]) => (
                  <button key={t} type="button" role="tab" aria-selected={tab === t} className={`cd-tab${tab === t ? " is-on" : ""}`} onClick={() => setTab(t)}>
                    {label}
                  </button>
                ))}
              </div>

              {tab === "note" && (
                <div className="cd-note">
                  {SECTIONS.map(({ key, label }) => (
                    <div key={key} className="cd-sec">
                      <h4>{label}</h4>
                      <ul>
                        {note[key].map((l, i) => (
                          <NoteRow key={`${key}-${i}`} id={`${key}-${i}`} line={l} {...rowProps} />
                        ))}
                      </ul>
                    </div>
                  ))}
                  <div className="cd-sec">
                    <h4>Diagnosis code</h4>
                    <ul>
                      {note.codes.map((c, i) => (
                        <NoteRow key={`code-${i}`} id={`code-${i}`} line={{ text: `${c.code} · ${c.label}`, src: c.src }} {...rowProps} />
                      ))}
                    </ul>
                  </div>
                  {phase === "draft" && <p className="cd-hint">Tap a number to see what was said. Click any line to edit it.</p>}
                </div>
              )}

              {tab === "patient" && (
                <div className="cd-patient">
                  <div className="cd-lang" role="group" aria-label="Language">
                    <button type="button" className={lang === "es" ? "is-on" : ""} onClick={() => setLang("es")}>
                      Español
                    </button>
                    <button type="button" className={lang === "en" ? "is-on" : ""} onClick={() => setLang("en")}>
                      English
                    </button>
                  </div>
                  <ol lang={lang}>
                    {(lang === "es" ? note.instructionsEs : note.instructionsEn).map((t, i) => (
                      <li key={`${lang}-${i}`} contentEditable={phase === "draft"} suppressContentEditableWarning>
                        {t}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {tab === "work" && (
                <div className="cd-letter">
                  <p className="cd-letter-head">
                    Larkspur Family Medicine · {CLINIC_PHONE}
                    <br />
                    {longDate(chart.date)}
                  </p>
                  {note.workNote ? (
                    <p contentEditable={phase === "draft"} suppressContentEditableWarning>
                      {note.workNote}
                    </p>
                  ) : (
                    <p className="cd-empty">No work note came up in this visit.</p>
                  )}
                  <p className="cd-letter-sig">
                    {chart.provider}, MD · {phase === "signed" ? "signed" : "unsigned"}
                  </p>
                </div>
              )}

              <div className="cd-review">
                <p className="aide-kicker">
                  Checked in code <span>before the doctor sees it</span>
                </p>
                <ul className="cd-checks">
                  {checks.map((c, i) => {
                    const done = confirmed.includes(i);
                    return (
                      <li key={`${i}-${c.text.slice(0, 16)}`} className={c.ok ? "is-ok" : done ? "is-confirmed" : "is-flag"}>
                        <span className="cd-mark" aria-hidden="true">
                          {c.ok || done ? "✓" : "!"}
                        </span>
                        <span className="cd-check-text">{c.text}</span>
                        {!c.ok && !done && phase === "draft" && (
                          <button type="button" className="cd-btn is-small" onClick={() => setConfirmed((x) => [...x, i])}>
                            Checked
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>

              {phase === "draft" ? (
                <div className="cd-sign">
                  <button type="button" className="cd-btn is-primary" disabled={open.length > 0} onClick={sign}>
                    {open.length ? `Confirm ${open.length} flagged item${open.length === 1 ? "" : "s"} to sign` : "Sign and file"}
                  </button>
                  <button type="button" className="cd-btn" onClick={() => void draft()}>
                    Redraft
                  </button>
                </div>
              ) : (
                <div className="cd-after">
                  <p className="aide-kicker">Then the front desk takes over</p>
                  <div className="aide-msg aide-msg-system">
                    <span className="aide-msg-tag">Texted to {chart.first}, in Spanish</span>
                    <p>
                      Larkspur Clinic: Hola {chart.first}, aquí están las instrucciones de su consulta con la Dra. Ruiz y su nota
                      para el trabajo: larkspurclinic.example/v/4KX9
                    </p>
                  </div>
                  <button type="button" className="cd-link" onClick={reset}>
                    Start over
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
