import { NextResponse } from "next/server";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { analyzeCsv, DataRejected } from "@/lib/nexus/analyze";
import { xlsxToCsv, XlsxError } from "@/lib/nexus/xlsx";
import { describeJoin, findJoinKeys, joinTables } from "@/lib/nexus/join";
import { parseCsv } from "@/lib/nexus/csv";
import { resolveDemo } from "@/lib/nexus/resolve";
import {
  countDatasets,
  getAccess,
  getSession,
  previousRun,
  recordRun,
  saveDataset,
  storeConfigured,
} from "@/lib/nexus/store";
import { diffRuns, type RunDiff } from "@/lib/nexus/diff";
import { BEYOND, entitlementsFor } from "@/lib/nexus/entitlements";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/* A Pro-ceiling file measures around 20 seconds end to end, so the
   default 10s window would kill the request rather than the limit. */
export const maxDuration = 60;

/**
 * Parse, profile and interrogate a table.
 *
 * The demo path touches no storage and needs no session, so the panel
 * on the page works whether or not the database is reachable. Uploads
 * are analysed first and stored second: if the write fails the caller
 * still gets their findings, they just do not persist between visits.
 */
export async function POST(req: Request) {
  const limit = rateLimit(`nexus-analyze:${clientKey(req.headers)}`, 12);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many uploads in a row. Please wait a minute and try again." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  /*
   * Two intake shapes. JSON carries delimited text; anything else is
   * the raw bytes of a workbook, sent as-is rather than base64 in a
   * JSON field, which would inflate a 5MB upload by a third for no
   * reason. The filename rides in a header.
   */
  const contentType = req.headers.get("content-type") ?? "";
  let body: { csv?: unknown; name?: unknown; demo?: unknown; second?: unknown; secondName?: unknown };
  let sheetUsed: string | null = null;
  let sheetsAvailable: string[] = [];

  if (contentType.includes("application/json")) {
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Expected JSON." }, { status: 400 });
    }
  } else {
    const bytes = Buffer.from(await req.arrayBuffer());
    if (bytes.length === 0) {
      return NextResponse.json({ error: "Empty upload." }, { status: 400 });
    }
    const headerName = req.headers.get("x-nexus-filename") ?? "workbook.xlsx";
    const wantSheet = req.headers.get("x-nexus-sheet") ?? undefined;
    try {
      const book = xlsxToCsv(bytes, wantSheet || undefined);
      sheetUsed = book.sheet;
      sheetsAvailable = book.sheets;
      body = { csv: book.csv, name: decodeURIComponent(headerName) };
    } catch (err) {
      if (err instanceof XlsxError) {
        return NextResponse.json({ error: err.message }, { status: 422 });
      }
      console.error("[nexus] xlsx threw", err);
      return NextResponse.json(
        { error: "Couldn't open that workbook." },
        { status: 422 },
      );
    }
  }

  if (body.demo === true) {
    const demo = resolveDemo();
    return NextResponse.json({
      id: demo.id,
      name: demo.name,
      analysis: demo.analysis,
      stored: false,
    });
  }

  if (typeof body.csv !== "string" || body.csv.trim() === "") {
    return NextResponse.json({ error: "No CSV in the request." }, { status: 400 });
  }

  const session = await getSession();
  const access = await getAccess(session);
  const ent = entitlementsFor(access?.tier ?? "anonymous");

  if (body.csv.length > ent.maxBytes) {
    return NextResponse.json(
      {
        error: `That file is ${(body.csv.length / 1024 / 1024).toFixed(1)} MB. The free version accepts files up to ${
          ent.maxBytes / 1024 / 1024
        } MB.`,
        ceiling: "size",
        beyond: BEYOND,
      },
      { status: 413 },
    );
  }

  /*
   * Estimate the row count from newlines before parsing.
   *
   * Rejecting a 400k-row file only after the engine has profiled every
   * column means paying for the work in order to refuse it. Counting
   * line breaks is one pass over the string and is never an
   * underestimate by enough to matter — quoted newlines inflate it, and
   * inflating toward the ceiling is the safe direction.
   */
  let newlines = 0;
  for (let i = 0; i < body.csv.length; i++) if (body.csv.charCodeAt(i) === 10) newlines++;
  if (newlines > ent.maxRows * 1.05) {
    return NextResponse.json(
      {
        error: `That's roughly ${newlines.toLocaleString("en-US")} rows. The free version handles up to ${ent.maxRows.toLocaleString("en-US")}.`,
        ceiling: "rows",
        beyond: BEYOND,
      },
      { status: 413 },
    );
  }

  let name =
    typeof body.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 120)
      : "untitled.csv";

  /*
   * A second file is joined before anything is analysed.
   *
   * Every interesting question spans tables — jobs and suppliers,
   * claims and payments — and the key is detected from the values
   * rather than asked for, because `job_id` in one export is
   * `JobNumber` in the next and nobody remembers which.
   */
  let csvText = body.csv;
  let joinNote: string | null = null;
  if (typeof body.second === "string" && body.second.trim()) {
    const secondName =
      typeof body.secondName === "string" && body.secondName.trim()
        ? body.secondName.trim().slice(0, 120)
        : "second file";
    try {
      const left = parseCsv(csvText);
      const right = parseCsv(body.second);
      const candidates = findJoinKeys(left, right);
      if (candidates.length === 0) {
        return NextResponse.json(
          {
            error: `Couldn't find a column linking ${name} to ${secondName}. They need a shared value — an ID, a code, a date — appearing in both.`,
          },
          { status: 422 },
        );
      }
      const joined = joinTables(left, right, candidates[0]);
      joinNote = describeJoin(joined, name, secondName);
      csvText = [joined.table.headers, ...joined.table.rows]
        .map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(","))
        .join("\n");
      name = `${name} + ${secondName}`;
    } catch (err) {
      console.error("[nexus] join threw", err);
      return NextResponse.json({ error: "Couldn't join those two files." }, { status: 422 });
    }
  }

  let analysis;
  try {
    ({ analysis } = analyzeCsv(csvText, { maxRows: ent.maxRows, maxBytes: ent.maxBytes }));
  } catch (err) {
    if (err instanceof DataRejected) {
      return NextResponse.json({ error: err.detail }, { status: err.status });
    }
    console.error("[nexus] analyze threw", err);
    return NextResponse.json(
      { error: "Couldn't read that file. Make sure it's a CSV, TSV or Excel (.xlsx) file." },
      { status: 422 },
    );
  }

  /*
   * Compare against the last time this file was looked at, before
   * writing this run. Order matters: reading first means the diff is
   * against the previous upload rather than against the one being
   * made now.
   */
  let diff: RunDiff | null = null;
  if (storeConfigured() && !body.demo) {
    const prior = await previousRun(session, name);
    if (prior) diff = diffRuns(prior, analysis);
    void recordRun({ session, datasetName: name, analysis });
  }

  let id: string | null = null;
  let atCeiling = false;

  if (storeConfigured()) {
    /*
     * The dataset ceiling is enforced here rather than by refusing the
     * upload. Someone on their fourth file has already watched this
     * work three times — that is the warmest they will ever be, and
     * answering with a locked door instead of their findings would
     * waste it. They get the full analysis; what they lose is it being
     * kept, and they are told so alongside what the paid version does.
     */
    if ((await countDatasets(session)) >= ent.maxDatasets) {
      atCeiling = true;
    } else {
      id = await saveDataset({ session, name, csv: csvText, analysis });
    }
  }

  return NextResponse.json({
    id: id ?? "ephemeral",
    name,
    analysis,
    stored: id !== null,
    tier: ent.tier,
    ...(diff ? { diff } : {}),
    ...(sheetUsed ? { sheet: sheetUsed, sheets: sheetsAvailable } : {}),
    ...(joinNote ? { join: joinNote } : {}),
    atCeiling,
    ...(atCeiling
      ? {
          ceiling: "datasets",
          ceilingNote: `The free version keeps ${ent.maxDatasets} datasets per browser. This one was analyzed but not saved.`,
          beyond: BEYOND,
        }
      : {}),
  });
}
