import { NextResponse } from "next/server";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { isBizId } from "@/lib/aide/businesses";
import { sanitizeDesk, seedDesk } from "@/lib/aide/desk";
import { ModelError, runTurn, type ChatMsg } from "@/lib/aide/model";
import { clockNow } from "@/lib/aide/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * AIDE's live desk.
 *
 * Stateless: the browser holds the thread and the day's bookings and
 * sends both with each message; nothing about a visitor is stored
 * here. The live model only runs with a key configured, and every
 * failure — no key, a spent budget, an outage — answers with
 * `fallback`, which tells the page to carry on with its scripted
 * scenes rather than show an error.
 *
 * Spend is bounded three ways: a burst limit per visitor, a daily
 * ceiling per visitor, and the monthly limit set on the key's
 * workspace in the Anthropic console, which is the one that cannot
 * be talked around.
 */

const MODEL = process.env.AIDE_MODEL || "claude-haiku-5-5";
const DAILY_TURNS = 40;

const liveOn = () => !!process.env.ANTHROPIC_API_KEY && process.env.AIDE_LIVE !== "off";

/* Per-visitor daily count. In memory, so per instance — the burst
   limit and the console's spend cap carry the rest. */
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
  return e.n <= DAILY_TURNS;
}

const fallback = (error: string, status = 503) =>
  NextResponse.json({ error, fallback: true }, { status, headers: { "cache-control": "no-store" } });

export async function GET() {
  return NextResponse.json({ live: liveOn() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (!liveOn()) return fallback("The live model is off right now.");

  const ip = clientKey(req.headers);
  const burst = rateLimit(`aide:${ip}`, 10);
  if (!burst.allowed) {
    return NextResponse.json(
      { error: "That's a lot of texts at once. Give it a minute." },
      { status: 429, headers: { "Retry-After": String(burst.retryAfter) } },
    );
  }
  if (!dailyAllowed(ip)) return fallback("That's today's share of the live desk. The scenes still run.", 429);

  let body: { biz?: unknown; thread?: unknown; desk?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected JSON." }, { status: 400 });
  }

  if (!isBizId(body.biz)) return NextResponse.json({ error: "Unknown business." }, { status: 400 });
  const biz = body.biz;

  const raw = Array.isArray(body.thread) ? body.thread.slice(-30) : [];
  const thread: ChatMsg[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") continue;
    const from = (m as { from?: unknown }).from;
    const text = (m as { text?: unknown }).text;
    if ((from === "customer" || from === "aide") && typeof text === "string" && text.trim())
      thread.push({ from, text: text.slice(0, 500) });
  }
  if (!thread.length || thread[thread.length - 1].from !== "customer")
    return NextResponse.json({ error: "Nothing to answer." }, { status: 400 });

  const clock = clockNow();
  const desk = sanitizeDesk(body.desk, biz) ?? seedDesk(biz, clock);

  try {
    const turn = await runTurn({ key: process.env.ANTHROPIC_API_KEY!, model: MODEL, biz, desk, clock, thread });
    // Counts only: never the conversation.
    console.info(
      `aide ${biz} calls=${turn.usage.calls} in=${turn.usage.input} out=${turn.usage.output} cacheRead=${turn.usage.cacheRead} tools=${turn.trace.length}`,
    );
    return NextResponse.json(
      { reply: turn.reply, trace: turn.trace, desk: turn.desk, confirmations: turn.confirmations },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    const status = e instanceof ModelError ? e.status : 0;
    console.warn(`aide ${biz} model failed status=${status}`);
    return fallback("The live desk is resting. The scenes still run.");
  }
}
