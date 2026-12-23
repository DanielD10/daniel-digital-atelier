"use client";

import { useCallback, useRef, useState } from "react";
import FindingCard, { type AuditRows } from "./FindingCard";
import { exportFilename, findingsCsv } from "@/lib/nexus/export";
import { ColumnRail, QualityStrip } from "./Panels";
import { Bars, Series } from "./Charts";
import SinceLast from "./SinceLast";
import WatchForm from "./WatchForm";
import { Beyond, UnlockPanel } from "./Unlock";
import type { FindingChange, RunDiff } from "@/lib/nexus/diff";
import { parseCsv } from "@/lib/nexus/csv";
import type { Tier } from "@/lib/nexus/entitlements";
import { DUE_DILIGENCE, DUE_DILIGENCE_TABLE } from "@/lib/nexus/plain";
import { LIMITS, type Analysis, type Finding, type QualityIssue } from "@/lib/nexus/types";

/**
 * The panel.
 *
 * Server-rendered with the demo already analysed, so the first paint is
 * a working instrument rather than a spinner over an empty grid. Nothing
 * here computes anything: every number on screen came out of the engine
 * and can be traced back to rows through the audit endpoint.
 */

interface Loaded {
  id: string;
  name: string;
  analysis: Analysis;
  stored: boolean;
  /** Held only when the write to storage failed, so auditing still works locally. */
  csv?: string;
  /**
   * Set when the analysis ran against a live table rather than a file.
   * The connection string is kept in component state for the length of
   * the visit so audits can re-query, and is never written anywhere.
   */
  warehouse?: { conn: string; schema: string; table: string; rowCount: number };
}

interface Ceiling {
  note: string;
}

interface AskState {
  question: string;
  reading: string | null;
  statement: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  chart?: { labels: string[]; values: number[] };
}

export default function NexusConsole({
  initial,
  tier: initialTier,
}: {
  initial: Loaded;
  tier: Tier;
}) {
  const [data, setData] = useState<Loaded>(initial);
  const [tier, setTier] = useState<Tier>(initialTier);
  const [lock, setLock] = useState<string | null>(null);
  const [ceiling, setCeiling] = useState<Ceiling | null>(null);
  const [sheet, setSheet] = useState<{ used: string; all: string[] } | null>(null);
  const [diff, setDiff] = useState<RunDiff | null>(null);
  const [join, setJoin] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);

  const [brief, setBrief] = useState<{ text: string; live: boolean } | null>(null);
  const [question, setQuestion] = useState("");
  const [ask, setAsk] = useState<AskState | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [askHints, setAskHints] = useState<string[]>([]);

  /* Live-table connection: form state only, never persisted. */
  const [connOpen, setConnOpen] = useState(false);
  const [connString, setConnString] = useState("");
  const [connTables, setConnTables] = useState<
    Array<{ schema: string; table: string; rows: number }> | null
  >(null);

  const fileInput = useRef<HTMLInputElement>(null);

  const ingest = useCallback(async (files: File[]) => {
    const file = files[0];
    const partner = files[1] ?? null;
    setError(null);
    setAsk(null);
    setAskError(null);
    setBrief(null);
    setCeiling(null);
    setSheet(null);
    setDiff(null);
    setJoin(null);

    /*
     * The file picker's accept list does nothing for drag-and-drop, so
     * the common mistake — dragging the .xlsx straight out of the
     * folder — has to be caught here. Reading one as text produces
     * mojibake that parses into a single enormous column, and the panel
     * would answer "nothing found", which is true and unhelpful.
     */
    if (/\.(xls|numbers|ods|pdf|docx?|pptx?|png|jpe?g|gif|webp|parquet)$/i.test(file.name)) {
      const ext = file.name.split(".").pop()!.toUpperCase();
      setError(
        /^(xls|numbers|ods)$/i.test(ext)
          ? `${ext} is an older or non-Excel spreadsheet format. Save it as .xlsx or .csv and drop that — both work here.`
          : `${ext} isn't a table. NEXUS reads .xlsx, .csv and .tsv.`,
      );
      return;
    }

    const isWorkbook = /\.xlsx$/i.test(file.name);
    if (partner && isWorkbook) {
      setError(
        "Joining two files works with CSV and TSV for now. Save the workbook as CSV and drop both again.",
      );
      return;
    }

    if (file.size > LIMITS.maxBytes) {
      setError(
        `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB. Files here can be up to ${
          LIMITS.maxBytes / 1024 / 1024
        } MB.`,
      );
      return;
    }

    setBusy("Reading");
    try {
      // A workbook goes over as bytes; the server unzips it and pulls
      // out the sheet that actually holds a table.
      const text = isWorkbook ? "" : await file.text();
      setBusy(isWorkbook ? "Opening the workbook" : "Analyzing");
      if (partner) setBusy("Matching the two files");
      const res = isWorkbook
        ? await fetch("/api/nexus/analyze", {
            method: "POST",
            headers: {
              "content-type": "application/octet-stream",
              "x-nexus-filename": encodeURIComponent(file.name),
            },
            body: await file.arrayBuffer(),
          })
        : await fetch("/api/nexus/analyze", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              csv: text,
              name: file.name,
              ...(partner ? { second: await partner.text(), secondName: partner.name } : {}),
            }),
          });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "That file couldn't be read.");
        if (json.beyond) setCeiling({ note: "" });
        return;
      }
      if (json.atCeiling) setCeiling({ note: json.ceilingNote ?? "" });
      setSheet(json.sheet ? { used: json.sheet, all: json.sheets ?? [] } : null);
      setDiff(json.diff ?? null);
      setJoin(json.join ?? null);
      setData({
        id: json.id,
        name: json.name,
        analysis: json.analysis,
        stored: json.stored,
        // A workbook's rows live only on the server, so local audit
        // fallback applies to delimited text alone.
        csv: json.stored || isWorkbook ? undefined : text,
      });
    } catch {
      setError("Couldn't read that file.");
    } finally {
      setBusy(null);
    }
  }, []);

  const loadDemo = useCallback(async () => {
    setBusy("Loading");
    setError(null);
    setAsk(null);
    setBrief(null);
    try {
      const res = await fetch("/api/nexus/analyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ demo: true }),
      });
      const json = await res.json();
      if (res.ok) {
        setData({ id: json.id, name: json.name, analysis: json.analysis, stored: false });
      }
    } finally {
      setBusy(null);
    }
  }, []);

  /**
   * Point the engine at a live table.
   *
   * Two steps on purpose: introspect first so the table picker shows
   * what this login can actually read, then analyse the one they pick.
   * Typing a schema-qualified name from memory is how people end up
   * staring at an error about a table that does exist, just not under
   * the name they guessed.
   */
  /*
   * Hand the findings over.
   *
   * The CSV is built in the browser from the analysis already on the
   * page — no round trip, nothing to go wrong server-side, and it
   * works on a dataset that was never stored.
   */
  const downloadCsv = useCallback(() => {
    const csv = findingsCsv(data.analysis, data.name);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFilename(data.name, "csv");
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoking immediately can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, [data.analysis, data.name]);

  const connect = useCallback(async () => {
    const conn = connString.trim();
    if (!conn) return;
    setError(null);
    setConnTables(null);
    setBusy("Connecting");
    try {
      const res = await fetch("/api/nexus/connect", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connectionString: conn }),
      });
      const json = await res.json();
      if (!res.ok) {
        // A named visitor asking to connect a warehouse is the most
        // qualified this page gets, so the refusal is the pitch.
        if (json.error === "upgrade") setCeiling({ note: json.reason });
        else if (json.error === "locked") setLock(json.reason);
        else setError(json.error ?? "Couldn't connect.");
        return;
      }
      if (!json.tables?.length) {
        setError("Connected, but this login can't read any tables.");
        return;
      }
      setConnTables(json.tables);
    } catch {
      setError("Couldn't reach that database.");
    } finally {
      setBusy(null);
    }
  }, [connString]);

  const analyzeTable = useCallback(
    async (t: { schema: string; table: string }) => {
      const conn = connString.trim();
      setError(null);
      setAsk(null);
      setBrief(null);
      setCeiling(null);
      setSheet(null);
      setDiff(null);
      setJoin(null);
      setBusy(`Analyzing ${t.schema === "public" ? t.table : `${t.schema}.${t.table}`}`);
      try {
        const res = await fetch("/api/nexus/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ connectionString: conn, schema: t.schema, table: t.table }),
        });
        const json = await res.json();
        if (!res.ok) {
          if (json.error === "upgrade") setCeiling({ note: json.reason });
          else if (json.error === "locked") setLock(json.reason);
          else setError(json.error ?? "That table couldn't be analyzed.");
          return;
        }
        setData({
          id: json.id,
          name: json.name,
          analysis: json.analysis,
          stored: false,
          warehouse: {
            conn,
            schema: t.schema,
            table: t.table,
            rowCount: json.rowCount ?? json.analysis.table.rows,
          },
        });
        setConnOpen(false);
        setConnTables(null);
      } catch {
        setError("The database didn't respond. Try again in a moment.");
      } finally {
        setBusy(null);
      }
    },
    [connString],
  );

  /**
   * Fetch the rows behind a claim. If storage was unavailable the file
   * never left the browser, so the same slice happens here instead —
   * the audit trail should not depend on the database being up.
   */
  const audit = useCallback(
    async (
      rowRefs: number[],
      columns: string[],
      sample?: { column: string | null; value: string | null },
    ): Promise<AuditRows> => {
      void columns;

      // A live table cites a filter rather than row indices, so the
      // rows come back from the database on demand.
      if (data.warehouse) {
        const res = await fetch("/api/nexus/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            connectionString: data.warehouse.conn,
            schema: data.warehouse.schema,
            table: data.warehouse.table,
            rows: sample?.column ? { column: sample.column, value: sample.value } : {},
          }),
        });
        if (!res.ok) throw new Error("audit failed");
        const json = await res.json();
        return { headers: json.headers, rows: json.rows, total: json.rows.length };
      }

      if (data.csv) {
        const parsed = parseCsv(data.csv);
        return {
          headers: parsed.headers,
          rows: rowRefs.filter((i) => i < parsed.rows.length).slice(0, 60).map((i) => parsed.rows[i]),
          total: rowRefs.length,
        };
      }
      const res = await fetch("/api/nexus/rows", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: data.id, rows: rowRefs.slice(0, 60) }),
      });
      if (!res.ok) throw new Error("audit failed");
      return (await res.json()) as AuditRows;
    },
    [data],
  );

  const auditFinding = useCallback(
    (f: Finding) => audit(f.rowRefs, f.columns, f.sample),
    [audit],
  );

  const [issueRows, setIssueRows] = useState<{ issue: QualityIssue; rows: AuditRows } | null>(null);
  const inspectIssue = useCallback(
    async (issue: QualityIssue) => {
      try {
        const rows = await audit(issue.rowRefs, issue.column ? [issue.column] : []);
        setIssueRows({ issue, rows });
      } catch {
        /* Inspecting is a convenience; a failure here is not worth an alert. */
      }
    },
    [audit],
  );

  const requestBrief = useCallback(async () => {
    setBusy("Writing the summary");
    try {
      const res = await fetch("/api/nexus/narrate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: data.id }),
      });
      const json = await res.json();
      if (res.ok) {
        setBrief({ text: json.text, live: json.live });
      } else if (json.error === "locked") {
        setLock(json.reason);
      } else if (json.error === "quota") {
        setError(json.reason);
      } else {
        setError(json.error ?? "Couldn't write the summary.");
      }
    } catch {
      setError("Couldn't reach the server. Try again in a moment.");
    } finally {
      setBusy(null);
    }
  }, [data.id]);

  const submitAsk = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const q = question.trim();
      if (!q) return;
      setBusy("Working it out");
      setAskError(null);
      setAsk(null);
      try {
        const res = await fetch("/api/nexus/ask", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: data.id, question: q }),
        });
        const json = await res.json();
        if (!res.ok) {
          if (json.error === "locked") setLock(json.reason);
          else {
            setAskError(json.error === "quota" ? json.reason : json.error ?? "Couldn't answer that.");
            setAskHints(Array.isArray(json.examples) ? json.examples : []);
          }
          return;
        }
        setAskHints([]);
        setAsk({
          question: q,
          reading: json.reading ?? null,
          statement: json.result.statement,
          columns: json.result.columns,
          rows: json.result.rows,
          chart: json.result.chart,
        });
      } catch {
        setAskError("Couldn't reach the server. Try again in a moment.");
      } finally {
        setBusy(null);
      }
    },
    [data.id, question],
  );

  const a = data.analysis;
  // A connected table did not come out of a file; say so.
  const care = data.warehouse ? DUE_DILIGENCE_TABLE : DUE_DILIGENCE;
  const changeFor = new Map<string, FindingChange>(
    (diff?.changes ?? []).map((c) => [c.id, c]),
  );

  return (
    <div
      className={drag ? "nex-console is-drag" : "nex-console"}
      onDragOver={(e) => {
        e.preventDefault();
        if (!drag) setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const fs = Array.from(e.dataTransfer.files ?? []).slice(0, 2);
        if (fs.length) void ingest(fs);
      }}
    >
      <header className="nex-head">
        <div className="nex-head-id">
          <span className="nex-head-dot" aria-hidden="true" />
          <h2 className="nex-head-name">{data.name}</h2>
          {data.id === "demo" && <span className="nex-tag">sample</span>}
          {tier !== "anonymous" && <span className="nex-tag">{tier}</span>}
          {sheet && (
            <span className="nex-tag" title={sheet.all.join(" · ")}>
              sheet: {sheet.used}
              {sheet.all.length > 1 ? ` of ${sheet.all.length}` : ""}
            </span>
          )}
          {data.warehouse && <span className="nex-tag nex-tag--live">live table</span>}
          {!data.stored && data.id !== "demo" && !data.warehouse && (
            <span className="nex-tag nex-tag--warn">not saved</span>
          )}
        </div>

        {/*
          Provenance, on paper only. A printout that leaves this page
          gets forwarded, and a page of figures with no date and no
          source is the kind of thing that turns up in a meeting six
          months later being read as current.
        */}
        <p className="nex-printed">
          {data.name} · {a.table.rows.toLocaleString()} rows ·{" "}
          {data.warehouse ? "read from a live table" : "from an uploaded file"} · printed{" "}
          {new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}
          . Describes rows that already exist; not a forecast.
        </p>

        <dl className="nex-head-stats">
          <div><dt>rows</dt><dd>{a.table.rows.toLocaleString()}</dd></div>
          <div><dt>columns</dt><dd>{a.table.columns}</dd></div>
          <div><dt>findings</dt><dd>{a.findings.length}</dd></div>
          {a.elapsedMs > 0 && (
            <div title="How long the analysis took">
              <dt>time</dt>
              <dd>{a.elapsedMs < 1000 ? `${a.elapsedMs} ms` : `${(a.elapsedMs / 1000).toFixed(1)} s`}</dd>
            </div>
          )}
          {/*
            The split is the claim this path makes, so it is shown
            rather than asserted: almost all the time is the database
            aggregating, and almost none of it is this server.
          */}
          {a.pushdown && (
            <div title="Time spent computing here versus in your database">
              <dt>on this server</dt>
              <dd>{a.pushdown.localMs} ms</dd>
            </div>
          )}
        </dl>

        <div className="nex-head-acts">
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.tsv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="nex-file"
            multiple
            onChange={(e) => {
              const fs = Array.from(e.target.files ?? []).slice(0, 2);
              if (fs.length) void ingest(fs);
              e.target.value = "";
            }}
          />
          <button type="button" className="nex-btn" onClick={() => fileInput.current?.click()}>
            Drop your own data
          </button>
          <button type="button" className="nex-btn nex-btn--ghost" onClick={downloadCsv}>
            Download findings
          </button>
          <button
            type="button"
            className="nex-btn nex-btn--ghost"
            onClick={() => window.print()}
          >
            Print / PDF
          </button>
          <button
            type="button"
            className="nex-btn nex-btn--ghost"
            onClick={() => setConnOpen((v) => !v)}
            aria-expanded={connOpen}
          >
            {connOpen ? "Close" : "Connect a database"}
            {!connOpen && <span className="nex-btn-tag">Pro</span>}
          </button>
          {data.id !== "demo" && (
            <button type="button" className="nex-btn nex-btn--ghost" onClick={() => void loadDemo()}>
              Back to sample
            </button>
          )}
        </div>
      </header>

      {connOpen && (
        <section className="nex-conn">
          <h3 className="nex-conn-title">Connect a live database</h3>
          <p className="nex-conn-note">
            Uploaded files work up to about a million rows. Connecting a PostgreSQL database removes
            that limit: the analysis runs inside your database, and only the results come back
            here. Tables with hundreds of millions of rows are routine.
          </p>
          {/* Said before the field, not after they have pasted a
              credential and pressed the button. */}
          <p className="nex-conn-note">
            <strong>This is a paid service.</strong> Uploads are free and always will be. Live
            database connections are set up for each client, with read-only access and a quote. You
            can preview your tables below to see what it would analyze.
          </p>
          <p className="nex-conn-note">
            Use a <strong>read-only</strong> login. NEXUS also opens the connection as read-only and
            stops any query after 25 seconds, but a login that can&apos;t make changes is the real
            protection. Your connection details are used for this visit only and never stored.
          </p>
          <div className="nex-conn-row">
            <input
              type="password"
              className="nex-conn-input"
              placeholder="postgresql://readonly:…@host:5432/dbname"
              value={connString}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setConnString(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void connect();
              }}
            />
            <button
              type="button"
              className="nex-btn"
              onClick={() => void connect()}
              disabled={!connString.trim() || busy !== null}
            >
              Preview tables
            </button>
          </div>

          {connTables && (
            <div className="nex-conn-tables">
              <p className="nex-conn-note">
                This login can read {connTables.length} table{connTables.length === 1 ? "" : "s"}.
                Choose one to analyze.
              </p>
              <ul>
                {connTables.map((t) => (
                  <li key={`${t.schema}.${t.table}`}>
                    <button type="button" onClick={() => void analyzeTable(t)} disabled={busy !== null}>
                      <span className="nex-conn-tname">
                        {t.schema === "public" ? t.table : `${t.schema}.${t.table}`}
                      </span>
                      <span className="nex-conn-trows">
                        {t.rows >= 0 ? `~${t.rows.toLocaleString()} rows` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {busy && (
        <p className="nex-busy" role="status">
          <span className="nex-busy-bar" aria-hidden="true" />
          {busy}…
        </p>
      )}
      {error && <p className="nex-error" role="alert">{error}</p>}

      {join && (
        <p className="nex-join" role="status">
          <span className="nex-join-tag">Joined</span>
          {join}
        </p>
      )}

      {diff && <SinceLast diff={diff} />}

      {ceiling && <Beyond note={ceiling.note} />}

      <section className="nex-brief">
        {lock ? (
          <UnlockPanel
            reason={
              lock ??
              "The summary and answers are written by an AI model, which costs money for each request. Tell me who you are and both unlock in this browser."
            }
            datasetName={data.name}
            onUnlocked={() => {
              setTier("identified");
              setLock(null);
            }}
          />
        ) : brief ? (
          <>
            <div className="nex-brief-text">
              {brief.text.split("\n\n").map((p, i) => <p key={i}>{p}</p>)}
            </div>
            <p className="nex-brief-foot">
              {brief.live
                ? "Written by Claude from the findings below. Every figure was calculated before the AI saw anything; it only puts the results into words."
                : "Written from the findings below, on this server. Every figure was calculated from your file, and nothing was sent anywhere."}
            </p>
          </>
        ) : (
          <>
            <p className="nex-brief-invite">
              Short on time? Get a summary of the findings below in a few
              sentences, most important first.
            </p>
            <button
              type="button"
              className="nex-btn nex-btn--wide"
              onClick={() => void requestBrief()}
              disabled={busy !== null}
            >
              Summarize this for me
            </button>
          </>
        )}
      </section>

      <form className="nex-ask" onSubmit={submitAsk}>
        <label className="nex-ask-label" htmlFor="nex-q">Question</label>
        <input
          id="nex-q"
          className="nex-ask-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask in plain English, e.g. which region has the highest return rate?"
          autoComplete="off"
        />
        <button type="submit" className="nex-btn" disabled={busy !== null || !question.trim()}>
          Ask
        </button>
      </form>

      {askError && (
        <div className="nex-error" role="alert">
          <p>{askError}</p>
          {askHints.length > 0 && (
            <ul className="nex-hints">
              {askHints.map((h) => (
                <li key={h}>
                  <button type="button" onClick={() => setQuestion(h)}>{h}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {ask && (
        <section className="nex-result">
          <h3 className="nex-result-q">{ask.question}</h3>
          {ask.reading && <p className="nex-result-read">Answering: {ask.reading}</p>}
          <p className="nex-result-stmt">{ask.statement}</p>
          {ask.chart && ask.chart.values.length > 1 && (
            <div className="nex-result-chart">
              {ask.chart.labels.length > 14 ? (
                <Series values={ask.chart.values} labels={ask.chart.labels} tone="cool" />
              ) : (
                <Bars items={ask.chart.labels.map((l, i) => ({ label: l, value: ask.chart!.values[i] }))} />
              )}
            </div>
          )}
          <div className="nex-rows">
            <table>
              <thead>
                <tr>{ask.columns.map((c) => <th key={c}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {ask.rows.slice(0, 30).map((r, i) => (
                  <tr key={i}>{r.map((cell, j) => <td key={j}>{String(cell)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="nex-result-foot">
            Calculated on this server from your file. If this isn&apos;t what you meant, try rephrasing the
            question using a column name.
          </p>
        </section>
      )}

      <div className="nex-body">
        <main className="nex-stack">
          <h2 className="nex-stack-title">
            What stands out
            <span className="nex-stack-sub">
              Most important first. Each card says what was found, what it means,
              and lets you open the exact rows behind it.
            </span>
          </h2>

          <details className="nex-howto">
            <summary>New to this? How to read a card</summary>
            <ol>
              <li>
                <strong>The headline</strong> says what was found, in one line. The
                paragraph below it explains what that means for you.
              </li>
              <li>
                <strong>The chart</strong> comes with a short note on how to read it,
                so you never have to work that out yourself.
              </li>
              <li>
                <strong>Strong, Clear or Tentative</strong>, in the top corner, is how
                sure the math is. Treat Tentative as a lead, not a fact.
              </li>
              <li>
                <strong>Presenting this</strong> gives you a sentence you can use in a
                meeting, the next steps, and the limits of the finding.
              </li>
              <li>
                <strong>Show the work</strong> opens the calculations and the actual
                rows behind the finding, so you can check it yourself.
              </li>
            </ol>
          </details>
          {a.findings.length === 0 ? (
            <p className="nex-empty">
              Nothing stood out strongly enough to report. For a table this size, that usually means
              the data is consistent and steady, which is useful to know in itself.
            </p>
          ) : (
            a.findings.map((f, i) => (
              <FindingCard
                key={f.id}
                finding={f}
                rank={i + 1}
                onAudit={auditFinding}
                change={changeFor.get(f.id)}
              />
            ))
          )}
        </main>

        <aside className="nex-aside">
          {/*
            A scheduled digest needs to re-read the data on its own, and
            for a connected table that would mean storing the
            credentials — which this deliberately does not do. Offering
            the subscription anyway would be selling a mail that could
            never arrive, so the live-table case says plainly what it
            would take instead.
          */}
          {data.warehouse ? (
            <section className="nex-watch">
              <h2 className="nex-rail-title">Keep an eye on this</h2>
              <p className="nex-watch-note">
                Scheduled email updates would need to re-run this analysis on their own, which means
                keeping your database login. NEXUS doesn&apos;t store it; the details you entered are
                already gone. Ongoing access to a live database should be set up deliberately, with
                its own read-only user, so <a href="/contact">get in touch</a> to arrange it. Email
                updates already work for files you upload.
              </p>
            </section>
          ) : (
            data.id !== "demo" && <WatchForm dataset={data.name} />
          )}

          <section className="nex-care">
            <h2 className="nex-rail-title">{care.heading}</h2>
            <p>{care.body}</p>
          </section>
          <QualityStrip
            issues={a.quality}
            onInspect={(q) => void inspectIssue(q)}
            noun={data.warehouse ? "table" : "file"}
          />
          {issueRows && (
            <div className="nex-issue-rows">
              <div className="nex-issue-rows-top">
                <strong>{issueRows.issue.title}</strong>
                <button type="button" className="nex-x" onClick={() => setIssueRows(null)} aria-label="Close">
                  ×
                </button>
              </div>
              <div className="nex-rows">
                <table>
                  <thead>
                    <tr>{issueRows.rows.headers.map((h) => <th key={h}>{h}</th>)}</tr>
                  </thead>
                  <tbody>
                    {issueRows.rows.rows.slice(0, 12).map((r, i) => (
                      <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <ColumnRail columns={a.columns} />
        </aside>
      </div>
    </div>
  );
}
