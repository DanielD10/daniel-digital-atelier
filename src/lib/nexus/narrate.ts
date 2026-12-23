import { plainMeaning } from "./plain";
import type { Analysis, Finding } from "./types";

/**
 * The narration layer.
 *
 * The division of labour is the point: statistics decide WHAT is true,
 * the model only decides how to say it. Every number in the brief comes
 * from a finding the engine already computed and can already prove — the
 * model is handed those numbers and told, in the strongest terms the
 * prompt can manage, that it may not produce any others.
 *
 * That ordering is what makes an assertive dashboard safe. A model asked
 * to find the insight can invent one; a model asked to phrase a ranked
 * list of computed facts can only phrase them well or badly, and badly
 * is recoverable.
 *
 * With no API key configured the templated fallback runs instead, and
 * the panel is fully usable without it — narration is the one part of
 * this system that is genuinely optional.
 */

const MODEL = "claude-sonnet-5-5";
const MAX_TOKENS = 700;

export function narrationConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/** Strip findings down to exactly what the model is allowed to talk about. */
function brief(analysis: Analysis) {
  return {
    rows: analysis.table.rows,
    columns: analysis.table.columns,
    findings: analysis.findings.slice(0, 8).map((f) => ({
      kind: f.kind,
      statement: f.headline,
      columns: f.columns,
      confidence: Number(f.confidence.toFixed(2)),
      sharePfRowsCovered: Number((f.coverage * 100).toFixed(1)),
      numbers: f.evidence,
    })),
    integrity: analysis.quality.slice(0, 5).map((q) => ({
      severity: q.severity,
      statement: q.title,
      rowsAffected: q.affected,
    })),
  };
}

const SYSTEM = `You write the opening brief for a data analysis panel.

You will be given a JSON object of findings that a statistical engine has already computed and verified. Your job is to turn them into three short paragraphs a busy person can read in twenty seconds.

Absolute rules:
- Use ONLY numbers that appear in the JSON. Never compute, estimate, round differently, or infer a new figure. If a number is not in the JSON, it does not go in the brief.
- Never assert causation. The engine measures association. Say "alongside", "while", "coincides with" — not "because", "drove", "caused".
- Never invent a business explanation for a pattern. You do not know what the company did. You may say a pattern is "consistent with" something only if the JSON's own note says so.
- If the integrity list is non-empty, the FIRST paragraph is about it, because data problems change what every other number means.
- Lead with what should change someone's decisions, not with what is easiest to describe.

Style: plain, direct, unhedged where the confidence is high and explicitly hedged where it is not. Short sentences. No bullet points, no headings, no preamble, no sign-off. Do not start with "This dataset" or "The data shows". Never use the words "delve", "leverage", "robust", "insights", or "key takeaway".

Three paragraphs maximum. Under 180 words total.`;

export async function narrate(analysis: Analysis): Promise<{ text: string; live: boolean }> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { text: templated(analysis), live: false };
  if (analysis.findings.length === 0 && analysis.quality.length === 0) {
    return { text: templated(analysis), live: false };
  }

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: SYSTEM,
        messages: [{ role: "user", content: JSON.stringify(brief(analysis)) }],
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(25_000),
    });

    if (!res.ok) {
      console.error("[nexus] narration rejected", res.status, (await res.text()).slice(0, 240));
      return { text: templated(analysis), live: false };
    }

    const json = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const text = (json.content ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("")
      .trim();

    return text ? { text, live: true } : { text: templated(analysis), live: false };
  } catch (err) {
    console.error("[nexus] narration threw", err);
    return { text: templated(analysis), live: false };
  }
}

/**
 * The brief with no model involved.
 *
 * Not a degraded version of the model's output — a different route to
 * the same place. Every finding already carries a plain-English
 * explanation of itself, written from its own numbers, so a readable
 * brief is a matter of choosing which ones matter and putting them in
 * order. That makes the whole panel work, properly, with no API key,
 * no per-call cost, and nothing leaving the server.
 */
function templated(analysis: Analysis): string {
  const paras: string[] = [];
  const serious = analysis.quality.filter((q) => q.severity !== "low");

  /*
   * Headlines and issue titles go in as whole sentences, never spliced
   * into the middle of one. Splicing meant lower-casing their first
   * letter, which is right for a column name and wrong for a group
   * name: "west has a 19% returned rate".
   */
  if (serious.length > 0) {
    const shown = serious.slice(0, 3);
    const one = shown.length === 1;
    paras.push(
      `Start with the file itself. ${shown.map((q) => sentence(q.title)).join(" ")} ` +
        `${one ? "This affects" : "These affect"} what the numbers below mean, so ${one ? "it is" : "they are"} worth ` +
        `fixing before you act on anything else.`,
    );
  }

  const [first, ...rest] = analysis.findings;
  if (first) {
    const meaning = plainMeaning(first);
    paras.push(`Most important: ${sentence(first.headline)}${meaning ? ` ${meaning}` : ""}`);
  }

  const next = rest.slice(0, 2);
  if (next.length > 0) {
    const more = rest.length - next.length;
    const both = next.length > 1;
    paras.push(
      `${both ? "Two more worth knowing" : "Also worth knowing"}: ${next.map((f) => sentence(f.headline)).join(" ")} ` +
        (more > 0
          ? `${more} further ${more === 1 ? "finding is" : "findings are"} listed below, each with its calculations and the rows behind it.`
          : `${both ? "Both are" : "It is"} set out below with the calculations and the rows behind ${both ? "them" : "it"}.`),
    );
  }

  if (paras.length === 0) {
    return (
      `Across ${analysis.table.rows.toLocaleString("en-US")} rows and ${analysis.table.columns} columns, nothing stood out ` +
      `strongly enough to report. That is useful to know: the file is consistent and steady, with no sudden changes, ` +
      `no group behaving differently from the rest, and no data problems large enough to distort an average.`
    );
  }
  return paras.join("\n\n");
}

/** A headline or issue title, punctuated as a sentence of its own. */
function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

export type { Finding };
