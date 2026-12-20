"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BIZ_IDS, BUSINESSES, cents, money, type BizId } from "@/lib/aide/businesses";
import { fmtPhone, isOpen, nextOpenDay, nextOpening, orderText, seedDesk, type Desk } from "@/lib/aide/desk";
import { fmtPatientPhone } from "@/lib/aide/clinic";
import { digest } from "@/lib/aide/digest";
import { runScene, scenesFor, type Scene } from "@/lib/aide/scenes";
import { clockNow, fmtDate, fmtDay, fmtTime, parseStamp, stamp, weekday, type Clock } from "@/lib/aide/time";

/**
 * The stage: the customer's phone on one side, the owner's board on
 * the other, and between them a log of every action the agent took.
 *
 * The point of showing all three at once is that an AI front desk is
 * only worth having if the owner can see what it did. A chat window on
 * its own proves the model can write; the board filling in beside it
 * proves the chair is actually booked.
 */

type Msg = { id: number; from: "customer" | "aide" | "system" | "note" | "divider"; text: string };
type Trace = { id: number; at: string; tool: string; ok: boolean; summary: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const reduceMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const nowLabel = () =>
  new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "America/Chicago" });

/** "check availability" — what the phone says while a tool runs. */
const WORKING: Record<string, string> = {
  check_availability: "Checking the book",
  book_appointment: "Booking it",
  find_bookings: "Looking you up",
  change_booking: "Updating the booking",
  cancel_booking: "Cancelling",
  place_order: "Ringing it up",
  update_order: "Adding the note",
  create_lead: "Writing up the job",
  notify_owner: "Texting the owner",
  verify_patient: "Checking your details",
  register_patient: "Registering you",
  check_insurance: "Checking your plan",
  request_refill: "Sending it to the care team",
  notify_staff: "Getting a person",
  safety: "Safety check",
  verify_employee: "Checking your ID",
  get_time_off: "Checking your balance",
  request_time_off: "Putting it in",
  search_handbook: "Checking the handbook",
  request_shift_swap: "Sending the swap",
  file_report: "Sending it to Dana",
};

/** What the desk does for each kind of business, for the tabs. */
const JOB: Record<BizId, string> = {
  barber: "Books chairs",
  coffee: "Takes orders",
  roofing: "Qualifies jobs",
  clinic: "Patients + refills",
  hr: "Time off + policy",
};

/** The board's rows are narrow; a visit type doesn't need its last word there. */
const SHORT_SERVICE: Record<string, string> = {
  "New patient visit": "New patient",
  "Annual physical": "Physical",
  "Follow-up visit": "Follow-up",
  "Sick visit": "Sick visit",
  "Telehealth visit": "Video visit",
};

/** "Today, Dec 17" · "Saturday, Dec 19" · "Mon, Dec 28". */
function dayLabel(day: string, today: string): string {
  const rel = fmtDay(day, today);
  if (rel.includes(",")) return rel;
  return `${rel[0].toUpperCase()}${rel.slice(1)}, ${fmtDate(day).split(", ")[1]}`;
}

/** "Today 3:00 PM" · "Fri 9:00 AM" · "Dec 28 9:00 AM" — short enough for a row. */
function shortWhen(at: string, today: string): string {
  const c = parseStamp(at);
  if (!c) return at;
  const rel = fmtDay(c.date, today);
  const day = rel === "today" ? "Today" : rel.includes(",") ? fmtDate(c.date).split(", ")[1] : fmtDate(c.date).split(",")[0];
  return `${day} ${fmtTime(c.minutes)}`;
}

let uid = 1;

export default function AideStage() {
  const [biz, setBiz] = useState<BizId>("barber");
  const [clock, setClock] = useState<Clock | null>(null);
  const [desk, setDesk] = useState<Desk | null>(null);
  const [thread, setThread] = useState<Msg[]>([]);
  const [trace, setTrace] = useState<Trace[]>([]);
  const [draft, setDraft] = useState("");
  const [typing, setTyping] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const [live, setLive] = useState<"unknown" | "on" | "off">("unknown");
  const [touched, setTouched] = useState(false);

  const run = useRef(0);
  const phone = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const traceBox = useRef<HTMLOListElement>(null);

  const b = BUSINESSES[biz];

  /* Time is read in the browser, after mount: the server and the
     visitor would disagree about the minute and the page would not
     hydrate. */
  useEffect(() => {
    const c = clockNow();
    setClock(c);
    setDesk(seedDesk("barber", c));
    const tick = window.setInterval(() => setClock(clockNow()), 30_000);
    fetch("/api/aide", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { live?: boolean }) => setLive(j.live ? "on" : "off"))
      .catch(() => setLive("off"));
    return () => {
      window.clearInterval(tick);
      // Stops any scene still playing when the page is left.
      run.current += 1;
    };
  }, []);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: reduceMotion() ? "auto" : "smooth" });
  }, [thread, typing, working]);

  useEffect(() => {
    traceBox.current?.scrollTo({ top: traceBox.current.scrollHeight, behavior: "smooth" });
  }, [trace]);

  const push = useCallback((from: Msg["from"], text: string) => {
    setThread((t) => [...t, { id: uid++, from, text }]);
  }, []);

  const logTool = useCallback((tool: string, ok: boolean, summary: string) => {
    setTrace((t) => [...t.slice(-40), { id: uid++, at: nowLabel(), tool, ok, summary }]);
  }, []);

  /** Start a business's day over: fresh book, empty phone, empty log. */
  const reset = useCallback((next: BizId): Desk => {
    run.current += 1;
    const c = clockNow();
    const d = seedDesk(next, c);
    setClock(c);
    setBiz(next);
    setDesk(d);
    setThread([]);
    setTrace([]);
    setDraft("");
    setTyping(false);
    setWorking(null);
    setBusy(false);
    setPlaying(null);
    return d;
  }, []);

  const play = useCallback(
    async (scene: Scene) => {
      const fresh = reset(scene.biz);
      const me = run.current;
      const c = clockNow();
      const quick = reduceMotion();
      const alive = () => run.current === me;
      setPlaying(scene.id);
      setBusy(true);
      const gen = runScene(scene, c, fresh);
      for (let step = gen.next(); !step.done; step = gen.next()) {
        if (!alive()) return;
        const ev = step.value;
        if (ev.kind === "customer") {
          /* Typed into the composer first, so it reads as someone
             texting rather than a transcript appearing. */
          if (!quick) {
            for (let i = 1; i <= ev.text.length; i += 2) {
              setDraft(ev.text.slice(0, i));
              await wait(16);
              if (!alive()) return;
            }
            await wait(260);
          }
          setDraft("");
          push("customer", ev.text);
          await wait(quick ? 150 : 500);
        } else if (ev.kind === "tool") {
          setWorking(WORKING[ev.name] ?? "Working");
          await wait(quick ? 100 : 700);
          if (!alive()) return;
          logTool(ev.name, ev.ok, ev.summary);
          setDesk(ev.desk);
          await wait(quick ? 100 : 380);
        } else if (ev.kind === "aide") {
          setWorking(null);
          setTyping(true);
          await wait(quick ? 150 : 700 + Math.min(900, ev.text.length * 6));
          if (!alive()) return;
          setTyping(false);
          push("aide", ev.text);
          await wait(quick ? 150 : 900);
        } else if (ev.kind === "note") {
          setWorking(null);
          await wait(quick ? 80 : 900);
          push("divider", ev.text);
          await wait(quick ? 80 : 900);
        } else {
          await wait(quick ? 80 : 450);
          push("system", ev.text);
          await wait(quick ? 80 : 350);
        }
      }
      if (!alive()) return;
      setWorking(null);
      setTyping(false);
      setBusy(false);
      setPlaying(null);
    },
    [logTool, push, reset],
  );

  /* The first scene plays itself the first time the phone is on
     screen, so the page demonstrates the thing before anyone has to
     work out what to press. Once, and never after someone has touched
     it. The phone is watched rather than the whole stage: on a phone
     the stage is several screens tall and never half visible. */
  useEffect(() => {
    const el = phone.current;
    if (!el || !desk || touched) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          setTouched(true);
          void play(scenesFor("barber")[0]);
        }
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [desk, touched, play]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || busy || live !== "on" || !desk) return;
    setTouched(true);
    const me = run.current;
    const next: Msg[] = [...thread, { id: uid++, from: "customer", text }];
    setThread(next);
    setDraft("");
    setBusy(true);
    setTyping(true);
    try {
      const res = await fetch("/api/aide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          biz,
          desk,
          thread: next.filter((m) => m.from === "customer" || m.from === "aide").map(({ from, text: t }) => ({ from, text: t })),
        }),
      });
      const json = (await res.json()) as {
        reply?: string;
        trace?: { tool: string; ok: boolean; summary: string }[];
        desk?: Desk;
        confirmations?: string[];
        error?: string;
        fallback?: boolean;
      };
      if (run.current !== me) return;
      if (!res.ok || !json.reply) {
        setTyping(false);
        if (json.fallback) setLive("off");
        push("note", `${json.error ?? "The live desk didn't answer."} Try a scene below.`);
        return;
      }
      setTyping(false);
      for (const t of json.trace ?? []) {
        setWorking(WORKING[t.tool] ?? "Working");
        await wait(420);
        if (run.current !== me) return;
        logTool(t.tool, t.ok, t.summary);
      }
      setWorking(null);
      if (json.desk) setDesk(json.desk);
      setTyping(true);
      await wait(350);
      setTyping(false);
      push("aide", json.reply);
      for (const c of json.confirmations ?? []) {
        await wait(400);
        push("system", c);
      }
    } catch {
      if (run.current === me) push("note", "Couldn't reach the desk. Try a scene below.");
    } finally {
      if (run.current === me) {
        setBusy(false);
        setTyping(false);
        setWorking(null);
      }
    }
  }, [biz, busy, desk, draft, live, logTool, push, thread]);

  const scenes = scenesFor(biz);

  return (
    <section className="aide-stage" aria-label="AIDE, live demo">
      <div className="aide-bar">
        <div className="aide-tabs" role="tablist" aria-label="Business" style={{ "--n": BIZ_IDS.length } as React.CSSProperties}>
          {BIZ_IDS.map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={biz === id}
              className={`aide-tab${biz === id ? " is-on" : ""}`}
              onClick={() => {
                setTouched(true);
                if (id !== biz) reset(id);
              }}
            >
              <span className="aide-tab-name">{BUSINESSES[id].short}</span>
              <span className="aide-tab-kind">{JOB[id]}</span>
            </button>
          ))}
        </div>
        <p className={`aide-mode aide-mode-${live}`}>
          <span className="aide-mode-dot" aria-hidden="true" />
          {live === "on" ? "Live · text it yourself" : live === "off" ? "Replay · real tools, scripted texts" : "Connecting"}
        </p>
      </div>

      <div className="aide-grid">
        {/* ── The customer's phone ── */}
        <div className="aide-left">
          <div className="aide-phone" ref={phone}>
            <div className="aide-phone-head">
              <span className="aide-avatar" aria-hidden="true">
                {b.short
                  .split(" ")
                  .map((w) => w[0])
                  .join("")
                  .slice(0, 2)}
              </span>
              <div>
                <p className="aide-phone-name">{b.name}</p>
                <p className="aide-phone-num">{b.phone} · text</p>
              </div>
            </div>

            <div className="aide-thread" ref={scroller} role="log" aria-live="polite" aria-label={`Texts with ${b.name}`}>
              {thread.length === 0 && (
                <p className="aide-empty">
                  {live === "on" ? `Text ${b.short} anything a customer would, or play a scene.` : "Pick a scene below to watch it work."}
                </p>
              )}
              {thread.map((m) => (
                <div key={m.id} className={`aide-msg aide-msg-${m.from}`}>
                  {m.from === "system" && <span className="aide-msg-tag">Automated</span>}
                  <p>{m.text}</p>
                </div>
              ))}
              {working && (
                <p className="aide-working">
                  <span className="aide-spin" aria-hidden="true" />
                  {working}
                </p>
              )}
              {typing && !working && (
                <div className="aide-msg aide-msg-aide aide-typing" aria-label="Typing">
                  <span />
                  <span />
                  <span />
                </div>
              )}
            </div>

            <form
              className="aide-compose"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value.slice(0, 400))}
                placeholder={live === "on" ? `Text ${b.short}` : "Replay mode: pick a scene below"}
                disabled={live !== "on" || !!playing}
                aria-label={`Message ${b.name}`}
                enterKeyHint="send"
              />
              <button type="submit" disabled={live !== "on" || busy || !draft.trim()} aria-label="Send">
                <span aria-hidden="true">&#8593;</span>
              </button>
            </form>
          </div>

          <div className="aide-scenes">
            <p className="aide-kicker">Scenes</p>
            {scenes.map((s) => (
              <button
                key={s.id}
                className={`aide-scene${playing === s.id ? " is-on" : ""}`}
                onClick={() => {
                  setTouched(true);
                  void play(s);
                }}
              >
                <span className="aide-scene-title">{playing === s.id ? "Playing — " : ""}{s.title}</span>
                <span className="aide-scene-line">{s.line}</span>
              </button>
            ))}
            {scenes.length < 2 && (
              <p className="aide-scene-more">
                {BIZ_IDS.filter((id) => id !== biz).map((id, i, arr) => (
                  <span key={id}>
                    <button className="aide-link" onClick={() => void play(scenesFor(id)[0])}>
                      {BUSINESSES[id].short}
                    </button>
                    {i < arr.length - 1 ? " · " : ""}
                  </span>
                ))}
              </p>
            )}
          </div>
        </div>

        {/* ── The owner's side ── */}
        <div className="aide-right">
          {clock && desk ? <Board desk={desk} clock={clock} /> : <div className="aide-board aide-board-wait" />}
          <div className="aide-trace">
            <p className="aide-kicker">
              Agent log <span>every action it took, as it took it</span>
            </p>
            <ol ref={traceBox}>
              {trace.length === 0 && <li className="aide-trace-empty">Nothing yet.</li>}
              {trace.map((t) => (
                <li key={t.id} className={t.ok ? "" : "is-refused"}>
                  <time>{t.at}</time>
                  <code>{t.summary}</code>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ══════════════════════════ the owner's board ══════════════════════════ */

function Board({ desk, clock }: { desk: Desk; clock: Clock }) {
  const b = BUSINESSES[desk.biz];
  const open = isOpen(b, clock);
  const next = open ? null : nextOpening(b, clock);
  const alerts = [...desk.alerts].reverse();
  const dg = useMemo(() => digest(desk, clock), [desk, clock]);

  const kpi = useMemo(() => {
    if (desk.biz === "coffee") {
      const mine = desk.orders.filter((o) => o.source === "aide");
      return { label: "Rung up by AIDE", value: cents(mine.reduce((t, o) => t + o.total, 0)), count: `${mine.length} order${mine.length === 1 ? "" : "s"}` };
    }
    if (desk.biz === "roofing") {
      const mine = desk.leads.filter((l) => l.source === "aide" && l.range);
      const lo = mine.reduce((t, l) => t + (l.range?.[0] ?? 0), 0);
      const hi = mine.reduce((t, l) => t + (l.range?.[1] ?? 0), 0);
      const visits = desk.bookings.filter((x) => x.source === "aide" && x.status === "booked").length;
      return {
        label: "Pipeline from AIDE",
        value: mine.length ? `${money(lo)}–${money(hi)}` : "$0",
        count: `${visits} inspection${visits === 1 ? "" : "s"} booked`,
      };
    }
    if (desk.biz === "hr" && desk.hr) {
      const hr = desk.hr;
      const outs = hr.requests.filter((t) => t.source === "aide" && t.status === "logged").length;
      const asks = hr.requests.filter((t) => t.source === "aide" && t.status === "pending").length + hr.swaps.filter((s) => s.source === "aide").length;
      const answers = hr.asked.filter((q) => q.source === "aide").length;
      const reports = hr.reports.length;
      const meetings = desk.bookings.filter((x) => x.source === "aide" && x.status === "booked").length;
      const parts = [
        outs && `${outs} logged`,
        asks && `${asks} request${asks === 1 ? "" : "s"}`,
        answers && `${answers} answer${answers === 1 ? "" : "s"}`,
        reports && `${reports} report${reports === 1 ? "" : "s"}`,
        meetings && `${meetings} meeting${meetings === 1 ? "" : "s"}`,
      ].filter(Boolean);
      return {
        label: "Handled by AIDE",
        value: String(outs + asks + answers + reports + meetings),
        count: parts.length ? parts.join(" · ") : `${hr.verified.length} verified`,
      };
    }
    if (desk.biz === "clinic" && desk.clinic) {
      const visits = desk.bookings.filter((x) => x.source === "aide" && x.status === "booked").length;
      const refills = desk.clinic.refills.filter((r) => r.source === "aide").length;
      const fresh = desk.clinic.patients.filter((p) => p.source === "aide").length;
      const paged = desk.alerts.length;
      const parts = [
        visits && `${visits} visit${visits === 1 ? "" : "s"}`,
        refills && `${refills} refill${refills === 1 ? "" : "s"}`,
        fresh && `${fresh} new patient${fresh === 1 ? "" : "s"}`,
        paged && `${paged} to the nurse`,
      ].filter(Boolean);
      return {
        label: "Handled by AIDE",
        value: String(visits + refills + fresh + paged),
        count: parts.length ? parts.join(" · ") : `${desk.clinic.verified.length} verified`,
      };
    }
    const mine = desk.bookings.filter((x) => x.source === "aide" && x.status === "booked");
    return { label: "Booked by AIDE", value: money(mine.reduce((t, x) => t + x.price, 0)), count: `${mine.length} appointment${mine.length === 1 ? "" : "s"}` };
  }, [desk]);

  return (
    <div className="aide-board">
      <header className="aide-board-head">
        <div>
          <p className="aide-kicker">{desk.biz === "clinic" ? "The front office" : desk.biz === "hr" ? "HR\u2019s board" : "The owner\u2019s board"}</p>
          <p className="aide-board-title">{b.name}</p>
          <p className="aide-board-time">
            {fmtDate(clock.date)} · {fmtTime(clock.minutes)} ·{" "}
            <span className={open ? "is-open" : "is-closed"}>
              {open ? "Open" : next ? `${b.closedNote} · opens ${fmtDay(next.date, clock.date)} ${fmtTime(next.minutes)}` : b.closedNote}
            </span>
          </p>
        </div>
        <div className="aide-kpi">
          <p className="aide-kpi-label">{kpi.label}</p>
          <p className="aide-kpi-value" key={kpi.value}>
            {kpi.value}
          </p>
          <p className="aide-kpi-count">{kpi.count}</p>
        </div>
      </header>

      {dg && dg.lines.length > 0 && (
        <section className="aide-digest" aria-label="Morning summary">
          <p className="aide-digest-head">
            <span className="aide-digest-title">{dg.title}</span>
            <span className="aide-digest-sum">
              AIDE handled {dg.lines.length}
              {dg.value ? ` · ${dg.value} ${desk.biz === "coffee" ? "rung up" : "booked"}` : ""}
            </span>
          </p>
          <ol>
            {dg.lines.slice(-4).map((l, i) => (
              <li key={`${l.at}-${i}`}>
                <time>{fmtTime(parseStamp(l.at)!.minutes)}</time>
                <span>{l.text}</span>
              </li>
            ))}
          </ol>
          {dg.lines.length > 4 && <p className="aide-digest-more">and {dg.lines.length - 4} earlier</p>}
        </section>
      )}

      {alerts.length > 0 && (
        <ul className="aide-alerts">
          {alerts.map((a) => (
            <li key={a.id} className={`aide-alert is-${a.urgency}`}>
              <strong>
                {a.urgency === "urgent" ? "Urgent" : desk.biz === "clinic" ? "Nurse" : desk.biz === "hr" ? "HR" : "Owner"} ·{" "}
                {desk.biz === "clinic" ? "paged" : desk.biz === "hr" ? "sent to" : "texted"} {a.to ?? b.owner}
              </strong>
              <span>
                {a.reason}: {a.summary}
              </span>
            </li>
          ))}
        </ul>
      )}

      {desk.biz === "barber" && <Book desk={desk} clock={clock} />}
      {desk.biz === "clinic" && <Practice desk={desk} clock={clock} />}
      {(desk.biz === "barber" || desk.biz === "clinic") && <Waiting desk={desk} />}
      {desk.biz === "hr" && <People desk={desk} clock={clock} />}
      {desk.biz === "coffee" && <Queue desk={desk} clock={clock} />}
      {desk.biz === "roofing" && <Jobs desk={desk} clock={clock} />}
    </div>
  );
}

const Tag = () => <span className="aide-tag">AIDE</span>;

/** A day of appointments: a column per chair, or per provider. */
function Book({ desk, clock }: { desk: Desk; clock: Clock }) {
  const b = BUSINESSES[desk.biz];
  // Follow the agent: the day it last booked, else the next day worth showing.
  const latest = [...desk.bookings].reverse().find((x) => x.source === "aide");
  const h = b.hours[weekday(clock.date)];
  const todayLeft = !!h && clock.minutes < h[1] - 45;
  const day = latest ? parseStamp(latest.start)!.date : todayLeft ? clock.date : nextOpenDay(b, clock);
  const hours = b.hours[weekday(day)];
  /* On a phone a full day is two screens of rows, so only the stretch
     around what matters stays: the agent's booking, or now. The rest
     is counted rather than listed. Wider screens show the whole day. */
  const focus = latest && latest.start.startsWith(day) ? parseStamp(latest.start)!.minutes : day === clock.date ? clock.minutes : 12 * 60;
  return (
    <div className="aide-book">
      <p className="aide-sub">
        {desk.biz === "clinic" ? "The schedule" : "The book"} · {dayLabel(day, clock.date)}
      </p>
      <div className={`aide-chairs is-${b.staff.length}`} style={{ "--cols": b.staff.length } as React.CSSProperties}>
        {b.staff.map((staff) => {
          const rows = desk.bookings
            .filter((x) => x.staff === staff && x.start.startsWith(day))
            .sort((p, q) => (p.start < q.start ? -1 : 1));
          let near = 0;
          rows.forEach((x, i) => {
            const gap = (y: typeof x) => Math.abs(parseStamp(y.start)!.minutes - focus);
            if (gap(x) < gap(rows[near])) near = i;
          });
          const far = (i: number) => Math.abs(i - near) > 2;
          const hidden = rows.filter((_, i) => far(i)).length;
          /* Three providers' full days are forty rows; even a wide
             screen keeps only the stretch around what matters. */
          const wideFar = (i: number) => desk.biz === "clinic" && Math.abs(i - near) > 3;
          const hiddenWide = rows.filter((_, i) => wideFar(i)).length;
          return (
            <div key={staff} className="aide-chair">
              <p className="aide-chair-name">{staff}</p>
              <ol>
                {rows.length === 0 && <li className="aide-row-empty">{hours ? "Open all day" : "Closed"}</li>}
                {rows.map((x, i) => {
                  const s = parseStamp(x.start)!;
                  const past = s.date === clock.date && s.minutes + x.minutes <= clock.minutes;
                  return (
                    <li
                      key={`${x.id}-${x.start}-${x.service}-${x.status}`}
                      className={`aide-row${x.source === "aide" ? " is-aide" : ""}${x.status === "cancelled" ? " is-cancelled" : ""}${past ? " is-past" : ""}${far(i) ? " is-far" : ""}${wideFar(i) ? " is-far-wide" : ""}`}
                    >
                      <time>{fmtTime(s.minutes)}</time>
                      <span className="aide-row-what">
                        {SHORT_SERVICE[x.service] ?? x.service} <em>{x.name}</em>
                      </span>
                      {x.source === "aide" ? <Tag /> : <span className="aide-src">{x.source}</span>}
                    </li>
                  );
                })}
                {hidden > 0 && (
                  <li className="aide-row-more">
                    +{hidden} more on {staff}&rsquo;s day
                  </li>
                )}
                {hiddenWide > 0 && (
                  <li className="aide-row-more-wide">
                    +{hiddenWide} more on {staff}&rsquo;s day
                  </li>
                )}
              </ol>
            </div>
          );
        })}
      </div>
      {hours && (
        <p className="aide-foot">
          {fmtTime(hours[0])} to {fmtTime(hours[1])}
        </p>
      )}
    </div>
  );
}

/** The coffee truck's window: what's being made, in order, then the morning so far. */
function Queue({ desk, clock }: { desk: Desk; clock: Clock }) {
  const open = desk.orders.filter((o) => o.status === "queued").sort((p, q) => (p.ready < q.ready ? -1 : 1));
  const done = desk.orders.filter((o) => o.status === "picked up").sort((p, q) => (p.ready < q.ready ? 1 : -1));
  /* Where the truck will be for the next order out the window, which
     after hours is tomorrow's spot, not today's. */
  const b = BUSINESSES.coffee;
  const serving = open[0] ? parseStamp(open[0].ready)!.date : isOpen(b, clock) ? clock.date : (nextOpening(b, clock)?.date ?? nextOpenDay(b, clock));
  const spot = weekday(serving) === 0 || weekday(serving) === 6 ? "Pearl farmers market" : "Hemisfair, by the splash pad";
  const sales = done.reduce((t, o) => t + o.total, 0);
  return (
    <div className="aide-book">
      <p className="aide-sub">
        The window · {spot}
        {serving !== clock.date ? ` · ${dayLabel(serving, clock.date)}` : ""}
      </p>
      <ol className="aide-queue">
        {open.length === 0 && <li className="aide-row-empty">No orders waiting.</li>}
        {open.map((o) => (
          <li key={`${o.id}-${o.note ?? ""}`} className={`aide-order${o.source === "aide" ? " is-aide" : ""}`}>
            <div className="aide-order-top">
              <span className="aide-order-id">{o.id}</span>
              <span className="aide-order-name">{o.name}</span>
              <time>{shortWhen(o.ready, clock.date).replace(/^Today /, "")}</time>
              {o.source === "aide" ? <Tag /> : <span className="aide-src">{o.source}</span>}
            </div>
            <p className="aide-order-items">{orderText(o)}</p>
            {o.note && <p className="aide-order-note">Note: {o.note}</p>}
            <p className="aide-order-total">{cents(o.total)}</p>
          </li>
        ))}
      </ol>
      {done.length > 0 && (
        <>
          <p className="aide-sub aide-sub-gap">
            Picked up today · {done.length} orders · {cents(sales)}
          </p>
          <ol className="aide-done">
            {done.map((o) => (
              <li key={o.id}>
                <time>{fmtTime(parseStamp(o.ready)!.minutes)}</time>
                <span>
                  {o.name} <em>{orderText(o)}</em>
                </span>
                <b>{cents(o.total)}</b>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

/** The roofer's jobs: leads in, inspections on the calendar. */
function Jobs({ desk, clock }: { desk: Desk; clock: Clock }) {
  const leads = [...desk.leads].reverse();
  const now = stamp(clock.date, clock.minutes);
  const visits = desk.bookings
    .filter((x) => x.status === "booked" && x.start >= now)
    .sort((p, q) => (p.start < q.start ? -1 : 1))
    .slice(0, 6);
  return (
    <div className="aide-book aide-jobs">
      <div>
        <p className="aide-sub">New jobs</p>
        <ol className="aide-leads">
          {leads.map((l) => (
            <li key={l.id} className={`aide-lead${l.source === "aide" ? " is-aide" : ""}`}>
              <div className="aide-order-top">
                <span className={`aide-urgency is-${l.urgency}`}>{l.urgency}</span>
                <span className="aide-order-name">{l.job}</span>
                {l.source === "aide" ? <Tag /> : <span className="aide-src">{l.source}</span>}
              </div>
              <p className="aide-order-items">
                {l.name} · {l.address}
                {l.phone ? ` · ${fmtPhone(l.phone)}` : ""}
              </p>
              <p className="aide-order-total">{l.range ? `${money(l.range[0])}–${money(l.range[1])}` : "After inspection"}</p>
            </li>
          ))}
        </ol>
      </div>
      <div>
        <p className="aide-sub">Inspections</p>
        <ol className="aide-visits">
          {visits.length === 0 && <li className="aide-row-empty">None booked.</li>}
          {visits.map((x) => (
            <li key={`${x.id}-${x.start}`} className={`aide-row${x.source === "aide" ? " is-aide" : ""}`}>
              <time>{shortWhen(x.start, clock.date)}</time>
              <span className="aide-row-what">
                {x.staff} <em>{x.name}</em>
              </span>
              {x.source === "aide" ? <Tag /> : <span className="aide-src">{x.source}</span>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** The practice: the providers' day, then what's waiting for the nurse and who's new. */
function Practice({ desk, clock }: { desk: Desk; clock: Clock }) {
  const c = desk.clinic;
  if (!c) return null;
  const refills = [...c.refills].reverse();
  const fresh = c.patients.filter((p) => p.source === "aide").reverse();
  const verified = c.verified.length;
  const misses = c.misses ?? 0;
  return (
    <>
      <Book desk={desk} clock={clock} />
      <div className="aide-clinic">
        <div>
          <p className="aide-sub aide-sub-gap">Refills · with the nurse</p>
          <ol className="aide-leads">
            {refills.map((r) => (
              <li key={r.id} className={`aide-lead${r.source === "aide" ? " is-aide" : ""}`}>
                <div className="aide-order-top">
                  <span className="aide-order-id">{r.id}</span>
                  <span className="aide-order-name">{r.medication}</span>
                  {r.source === "aide" ? <Tag /> : <span className="aide-src">{r.source}</span>}
                </div>
                <p className="aide-order-items">
                  {r.patient} · {r.pharmacy}
                  {!r.onFile && <span className="aide-flag">Not on med list</span>}
                </p>
                {r.question && <p className="aide-order-note">Question for the nurse: {r.question}</p>}
              </li>
            ))}
          </ol>
        </div>
        <div>
          <p className="aide-sub aide-sub-gap">New patients</p>
          <ol className="aide-leads">
            {fresh.length === 0 && <li className="aide-row-empty">None today yet.</li>}
            {fresh.map((p) => (
              <li key={p.id} className="aide-lead is-aide">
                <div className="aide-order-top">
                  <span className="aide-order-id">{p.id}</span>
                  <span className="aide-order-name">
                    {p.first} {p.last[0]}.
                  </span>
                  <Tag />
                </div>
                <p className="aide-order-items">
                  {p.insurance} · {fmtPatientPhone(p)} · {p.lang === "es" ? "Spanish" : "English"}
                </p>
                <p className="aide-order-note">{p.forms === "sent" ? "Forms texted, not back yet" : "Forms done"}</p>
              </li>
            ))}
          </ol>
          <p className="aide-foot">
            ID checks this session: {verified} passed{misses ? ` · ${misses} didn\u2019t match` : ""}. Nothing about a patient moves
            without one.
          </p>
        </div>
      </div>
    </>
  );
}

const KIND: Record<string, string> = { vacation: "Vacation", sick: "Sick", bereavement: "Bereavement", unpaid: "Unpaid" };

/** "Mon, Dec 21" or "Mon, Jan 11 – Fri, Jan 15", short enough for a row. */
const span = (start: string, end: string) => (start === end ? fmtDate(start) : `${fmtDate(start)} – ${fmtDate(end)}`);

/** HR's side: who's out, what's waiting on a supervisor, what the handbook answered, and what only Dana sees. */
function People({ desk, clock }: { desk: Desk; clock: Clock }) {
  const hr = desk.hr;
  if (!hr) return null;
  const team = (id: string) => hr.employees.find((e) => e.id === id)?.team ?? "";
  const out = hr.requests.filter((t) => t.status === "logged" && t.end >= clock.date).sort((p, q) => (p.start < q.start ? -1 : 1));
  const waiting = [
    ...hr.requests.filter((t) => t.status === "pending").map((t) => ({ key: t.id, at: t.at, source: t.source, who: t.employee, what: `${KIND[t.kind]} · ${span(t.start, t.end)} · ${t.hours}h`, to: t.manager })),
    ...hr.swaps.map((s) => ({ key: s.id, at: s.at, source: s.source, who: s.employee, what: `Swap with ${s.with} · ${fmtDate(s.date)}`, to: s.manager })),
  ].sort((p, q) => (p.at < q.at ? 1 : -1));
  const now = stamp(clock.date, clock.minutes);
  // What AIDE booked always makes the list; the rest of the week fills it.
  const upcoming = desk.bookings.filter((x) => x.status === "booked" && x.start >= now).sort((p, q) => (p.start < q.start ? -1 : 1));
  const mine = upcoming.filter((x) => x.source === "aide");
  const meetings = [...mine, ...upcoming.filter((x) => x.source !== "aide").slice(0, Math.max(0, 4 - mine.length))].sort((p, q) =>
    p.start < q.start ? -1 : 1,
  );
  return (
    <div className="aide-book aide-hr">
      <div>
        <p className="aide-sub">Out · logged, supervisor told</p>
        <ol className="aide-leads">
          {out.length === 0 && <li className="aide-row-empty">Nobody out.</li>}
          {out.map((t) => (
            <li key={t.id} className={`aide-lead${t.source === "aide" ? " is-aide" : ""}`}>
              <div className="aide-order-top">
                <span className={`aide-urgency${t.kind === "sick" ? " is-soon" : ""}`}>{KIND[t.kind]}</span>
                <span className="aide-order-name">
                  {t.employee} <em className="aide-dim">{team(t.empId)}</em>
                </span>
                {t.source === "aide" ? <Tag /> : <span className="aide-src">{t.source}</span>}
              </div>
              <p className="aide-order-items">
                {span(t.start, t.end)} · {t.hours}h · {t.manager.split(" ")[0]} knows
              </p>
            </li>
          ))}
        </ol>
        <p className="aide-sub aide-sub-gap">Waiting on supervisors</p>
        <ol className="aide-leads">
          {waiting.length === 0 && <li className="aide-row-empty">Nothing waiting.</li>}
          {waiting.map((w) => (
            <li key={w.key} className={`aide-lead${w.source === "aide" ? " is-aide" : ""}`}>
              <div className="aide-order-top">
                <span className="aide-order-id">{w.key}</span>
                <span className="aide-order-name">{w.who}</span>
                {w.source === "aide" ? <Tag /> : <span className="aide-src">{w.source}</span>}
              </div>
              <p className="aide-order-items">
                {w.what} · to {w.to.split(" ")[0]}
              </p>
            </li>
          ))}
        </ol>
      </div>
      <div>
        <p className="aide-sub">Answered from the handbook</p>
        <ol className="aide-done aide-asked">
          {hr.asked.length === 0 && <li className="aide-row-empty">No questions yet today.</li>}
          {[...hr.asked].reverse().map((q, i) => (
            <li key={`${q.at}-${i}`}>
              <time>{fmtTime(parseStamp(q.at)!.minutes)}</time>
              <span>{q.q}</span>
              <b>{q.sections.join(" ") || "→ Dana"}</b>
            </li>
          ))}
        </ol>
        <p className="aide-sub aide-sub-gap">Confidential · Dana only</p>
        <ol className="aide-leads">
          {hr.reports.length === 0 && <li className="aide-row-empty">No reports.</li>}
          {[...hr.reports].reverse().map((r) => (
            <li key={r.id} className="aide-lead is-aide aide-sealed">
              <div className="aide-order-top">
                <span className="aide-order-id">{r.id}</span>
                <span className="aide-order-name">{r.category[0].toUpperCase() + r.category.slice(1)}</span>
                <Tag />
              </div>
              <p className="aide-order-items">Details sealed. {r.anonymous ? "Anonymous." : "Reporter known to Dana."}</p>
            </li>
          ))}
        </ol>
        <p className="aide-sub aide-sub-gap">HR calendar</p>
        <ol className="aide-visits">
          {meetings.map((x) => (
            <li key={`${x.id}-${x.start}`} className={`aide-row${x.source === "aide" ? " is-aide" : ""}`}>
              <time>{shortWhen(x.start, clock.date)}</time>
              <span className="aide-row-what">
                {x.staff} <em>{x.source === "aide" ? x.reason : x.service}</em>
              </span>
              {x.source === "aide" ? <Tag /> : <span className="aide-src">{x.source}</span>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** The waitlist, and the texts AIDE sent without anyone asking it to. */
function Waiting({ desk }: { desk: Desk }) {
  const list = desk.waitlist ?? [];
  const out = [...(desk.outbox ?? [])].reverse();
  if (!list.length && !out.length) return null;
  return (
    <div className="aide-clinic aide-auto">
      <div>
        <p className="aide-sub aide-sub-gap">Waitlist</p>
        <ol className="aide-leads">
          {list.map((w) => (
            <li key={`${w.id}-${w.status}`} className={`aide-lead${w.status === "booked" ? " is-aide" : ""}`}>
              <div className="aide-order-top">
                <span className="aide-order-id">{w.id}</span>
                <span className="aide-order-name">{w.name}</span>
                {w.status === "booked" ? <Tag /> : <span className="aide-src">waiting</span>}
              </div>
              <p className="aide-order-items">
                {SHORT_SERVICE[w.service] ?? w.service} · {fmtDate(w.day)}, {fmtTime(w.from)}
                {w.to !== w.from ? `–${fmtTime(w.to)}` : ""}
                {w.staff ? ` · ${w.staff}` : ""}
              </p>
              {w.status === "booked" && <p className="aide-order-note">A cancellation opened it. Booked and texted.</p>}
            </li>
          ))}
        </ol>
      </div>
      <div>
        <p className="aide-sub aide-sub-gap">Texted on its own</p>
        <ol className="aide-leads">
          {out.length === 0 && <li className="aide-row-empty">Nothing yet.</li>}
          {out.map((m) => (
            <li key={m.id} className="aide-lead is-aide">
              <div className="aide-order-top">
                <span className="aide-order-id">{fmtTime(parseStamp(m.at)!.minutes)}</span>
                <span className="aide-order-name">To {m.to}</span>
                <Tag />
              </div>
              <p className="aide-order-items">{m.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
