import { BUSINESSES, type BizId } from "./businesses";
import { runTool, toolsFor, type Desk } from "./desk";
import { dynamicPrompt, staticPrompt } from "./prompt";
import { detectRisk, withSafety } from "./safety";
import { minutesUntil } from "./core";
import { parseStamp, type Clock } from "./time";

/**
 * One customer message in, one reply out — with as many tool calls in
 * between as the reply needs.
 *
 * The loop is the agent. Claude reads the thread and either answers
 * or asks for a tool; the tool runs here, against the desk, and its
 * result goes back as the next message. It stops when the model has
 * something to say to the customer or after a handful of steps, so a
 * confused model can't spin up a bill.
 */

export type ChatMsg = { from: "customer" | "aide"; text: string };

export type TraceLine = { tool: string; ok: boolean; summary: string };

export type Turn = {
  reply: string;
  trace: TraceLine[];
  desk: Desk;
  confirmations: string[];
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number; calls: number };
};

/* Thinking blocks come back too; they are passed back untouched with
   the tool results, as the API requires, and never shown. */
type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  | { type: "thinking" | "redacted_thinking"; [k: string]: unknown };

type ApiMessage = { role: "user" | "assistant"; content: string | Block[] };

export class ModelError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const MAX_CALLS = 5;
const MAX_HISTORY = 16;

/*
 * Haiku 5.5 thinks by default, and its thinking counts against
 * max_tokens — so the ceiling leaves room for a short think plus a
 * text-length reply, and effort is pinned low, the level Anthropic
 * recommends for chat and short tool tasks. Effort is part of the
 * rendered prompt, so it stays fixed or every call would miss the
 * cache.
 */
const MAX_TOKENS = 1200;
const EFFORT = "low";

/**
 * The visible thread, as the API wants it: alternating turns, starting
 * and ending with the customer. Only what was actually texted is
 * replayed; what the tools did lives in the desk, and the prompt reads
 * that back.
 */
export function toApiMessages(thread: ChatMsg[]): ApiMessage[] {
  const out: ApiMessage[] = [];
  for (const m of thread.slice(-MAX_HISTORY)) {
    const role = m.from === "customer" ? "user" : "assistant";
    const text = m.text.trim().slice(0, 500);
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n${text}`;
    else out.push({ role, content: text });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

/** SMS, not a document: no markdown, no runaway length. */
export function cleanReply(text: string): string {
  return text
    .replace(/\*\*|__|`+/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

export async function runTurn(opts: {
  key: string;
  model: string;
  biz: BizId;
  desk: Desk;
  clock: Clock;
  thread: ChatMsg[];
  fetchImpl?: typeof fetch;
}): Promise<Turn> {
  const doFetch = opts.fetchImpl ?? fetch;
  let desk = opts.desk;
  const trace: TraceLine[] = [];
  const confirmations: string[] = [];
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
  const messages = toApiMessages(opts.thread);
  if (!messages.length) throw new ModelError("Nothing to answer.", 400);

  const tools = toolsFor(opts.biz);
  // Cached as one prefix: tools, then the part of the prompt that never moves.
  const fixed = staticPrompt(opts.biz);

  for (let i = 0; i < MAX_CALLS; i++) {
    const res = await doFetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": opts.key,
        "anthropic-version": "2026-10-21",
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: MAX_TOKENS,
        output_config: { effort: EFFORT },
        system: [
          { type: "text", text: fixed, cache_control: { type: "ephemeral" } },
          { type: "text", text: dynamicPrompt(desk, opts.clock) },
        ],
        tools,
        messages,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new ModelError(`Model returned ${res.status}`, res.status);

    const json = (await res.json()) as {
      content?: Block[];
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
    };
    usage.calls += 1;
    usage.input += json.usage?.input_tokens ?? 0;
    usage.output += json.usage?.output_tokens ?? 0;
    usage.cacheRead += json.usage?.cache_read_input_tokens ?? 0;
    usage.cacheWrite += json.usage?.cache_creation_input_tokens ?? 0;

    const content = json.content ?? [];
    const uses = content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    const text = content
      .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join(" ");

    if (json.stop_reason !== "tool_use" || !uses.length) {
      const reply = cleanReply(text) || "Sorry, I lost my place there. Could you say that again?";
      return { ...floor(opts.biz, desk, opts.clock, opts.thread, reply, trace), confirmations, usage };
    }

    messages.push({ role: "assistant", content });
    const results: Block[] = [];
    for (const u of uses) {
      const out = runTool(desk, u.name, u.input, opts.clock);
      desk = out.desk;
      trace.push({ tool: u.name, ok: out.ok, summary: out.summary });
      if (out.confirmation) confirmations.push(out.confirmation);
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out.result), is_error: !out.ok || undefined });
    }
    messages.push({ role: "user", content: results });
  }

  const handoff = `Give me a second, I'm passing this to ${BUSINESSES[opts.biz].owner} to finish up.`;
  return { ...floor(opts.biz, desk, opts.clock, opts.thread, handoff, trace), confirmations, usage };
}

/**
 * The part that doesn't depend on the model behaving.
 *
 * If the last thing the customer said sounds like an emergency or a
 * crisis, the reply goes out with the 911 or 988 line whether or not
 * the model wrote one, and someone is paged whether or not the model
 * paged them — unless it already did in the last half hour.
 */
function floor(biz: BizId, desk0: Desk, clock: Clock, thread: ChatMsg[], reply: string, trace: TraceLine[]) {
  let desk = desk0;
  const said = [...thread].reverse().find((m) => m.from === "customer")?.text ?? "";
  const risk = detectRisk(said);
  const safe = withSafety(reply, said);
  if (safe.added) trace.push({ tool: "safety", ok: true, summary: `safety floor: added the ${safe.added === "crisis" ? "988" : "911"} line the reply was missing` });
  if (risk) {
    const recent = desk.alerts.some((a) => {
      const at = parseStamp(a.at);
      return a.urgency === "urgent" && !!at && minutesUntil(clock, at) > -30;
    });
    if (!recent) {
      const name = biz === "clinic" || biz === "hr" ? "notify_staff" : "notify_owner";
      const out = runTool(desk, name, {
        urgency: "urgent",
        reason: risk === "crisis" ? "Possible crisis" : "Possible emergency",
        summary: `Paged automatically. They texted: "${said.slice(0, 160)}"`,
      }, clock);
      if (out.ok) {
        desk = out.desk;
        trace.push({ tool: name, ok: true, summary: `safety floor: ${out.summary}` });
      }
    }
  }
  return { reply: safe.reply, trace, desk };
}
