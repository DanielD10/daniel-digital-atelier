import { NOTE_SCHEMA, NOTE_SYSTEM, noteRequest, parseNote, reviewNote, type ChartNote, type ChartSummary, type Check, type VisitLine } from "./chart";
import { ModelError } from "./model";

/**
 * The live half of the chart note: one call, and the answer comes back
 * as JSON in the note's shape because the request says it must.
 *
 * Structured output, not a forced tool call: Haiku thinks by default,
 * and a forced tool choice can't be combined with thinking. The schema
 * carries no patient data, because schemas are cached apart from the
 * messages. What the model writes is then held to the page's shape by
 * parseNote and checked by reviewNote, in code, before anyone sees it.
 */

export type DraftResult = { note: ChartNote; checks: Check[]; usage: { input: number; output: number } };

export async function draftNote(opts: {
  key: string;
  model: string;
  visit: VisitLine[];
  chart: ChartSummary;
  fetchImpl?: typeof fetch;
}): Promise<DraftResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": opts.key,
      "anthropic-version": "2026-10-21",
    },
    body: JSON.stringify({
      model: opts.model,
      max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema: NOTE_SCHEMA } },
      system: NOTE_SYSTEM,
      messages: [{ role: "user", content: noteRequest(opts.visit, opts.chart) }],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(40_000),
  });
  if (!res.ok) throw new ModelError(`Model returned ${res.status}`, res.status);
  const json = (await res.json()) as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  // Only a finished answer is guaranteed to match the schema.
  if (json.stop_reason !== "end_turn") throw new ModelError(`Stopped: ${json.stop_reason ?? "unknown"}`, 502);
  const text = (json.content ?? []).find((b) => b.type === "text")?.text ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ModelError("Not JSON", 502);
  }
  const note = parseNote(parsed);
  if (!note) throw new ModelError("Empty note", 502);
  return {
    note,
    checks: reviewNote(note, opts.visit, opts.chart),
    usage: { input: json.usage?.input_tokens ?? 0, output: json.usage?.output_tokens ?? 0 },
  };
}
