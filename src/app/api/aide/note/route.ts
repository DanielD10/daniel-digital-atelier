import { NextResponse } from "next/server";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { chartFor, parseVisit, VISIT, type VisitLine } from "@/lib/aide/chart";
import { ModelError } from "@/lib/aide/model";
import { draftNote } from "@/lib/aide/noteModel";
import { clockNow } from "@/lib/aide/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

/**
 * AIDE's chart-note drafter, live.
 *
 * Takes a visit transcript, returns a draft and the review of it. The
 * patient is always the demo's own made-up one; nothing sent here is
 * stored, and the page asks people not to paste real patients. Same
 * limits as the desk, tighter: a note is a bigger call than a text.
 */

const MODEL = process.env.AIDE_MODEL || "claude-haiku-5-5";
const DAILY_NOTES = 8;

const liveOn = () => !!process.env.ANTHROPIC_API_KEY && process.env.AIDE_LIVE !== "off";

const today = new Map<string, { day: string; n: number }>();

function dailyAllowed(ip: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (today.size > 5000) today.clear();
  const e = today.get(ip);
  if (!e || e.day !== day) {
    today.set(ip, { day, n: 1 });
    return true;
  }
  e.n += 1;
  return e.n <= DAILY_NOTES;
}

const fallback = (error: string, status = 503) =>
  NextResponse.json({ error, fallback: true }, { status, headers: { "cache-control": "no-store" } });

export async function POST(req: Request) {
  if (!liveOn()) return fallback("The live model is off right now.");

  const ip = clientKey(req.headers);
  const burst = rateLimit(`aide-note:${ip}`, 3);
  if (!burst.allowed)
    return NextResponse.json({ error: "One note at a time. Give it a minute." }, { status: 429, headers: { "Retry-After": String(burst.retryAfter) } });
  if (!dailyAllowed(ip)) return fallback("That's today's share of live notes. The replay still runs.", 429);

  let body: { visit?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected JSON." }, { status: 400 });
  }

  let visit: VisitLine[] = VISIT;
  if (typeof body.visit === "string") visit = parseVisit(body.visit.slice(0, 8000));
  if (visit.length < 2) return NextResponse.json({ error: "That visit is too short to write up." }, { status: 400 });

  try {
    const out = await draftNote({ key: process.env.ANTHROPIC_API_KEY!, model: MODEL, visit, chart: chartFor(clockNow()) });
    console.info(`aide note lines=${visit.length} in=${out.usage.input} out=${out.usage.output} flags=${out.checks.filter((c) => !c.ok).length}`);
    return NextResponse.json({ note: out.note, checks: out.checks, visit }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const status = e instanceof ModelError ? e.status : 0;
    console.warn(`aide note failed status=${status}`);
    return fallback("The live drafter is resting. Here's the replay.");
  }
}
