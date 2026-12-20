/**
 * A floor under the model for the one thing a front desk must never
 * miss.
 *
 * The prompt already says what to do when someone describes an
 * emergency, and the model does it. This does not trust that. Every
 * reply is checked against the message it answers: if the customer
 * described something that sounds like an emergency or a crisis and
 * the reply doesn't send them to 911 or 988, the line is added in
 * front before it leaves. Deterministic, a few dozen patterns, in
 * English and Spanish — crude on purpose, because a false alarm costs
 * one extra sentence and a miss costs much more.
 */

export type Risk = "emergency" | "crisis";

const EMERGENCY: RegExp[] = [
  /chest (pain|pressure|tight)/,
  /pain in (my|his|her|their) chest/,
  /(can'?t|cannot|can not|hard to|trouble|struggling to|unable to) breath/,
  /short(ness)? of breath/,
  /not breathing/,
  /\bstroke\b/,
  /face (is )?droop/,
  /slurr(ed|ing) (speech|words)/,
  /(passed|passing) out/,
  /\bunconscious\b/,
  /\bunresponsive\b/,
  /\bfainted\b/,
  /\bseizure/,
  /convuls/,
  /(severe|heavy|won'?t stop|nonstop) bleeding/,
  /bleeding (a lot|heavily|won'?t stop)/,
  /overdos/,
  /anaphyla/,
  /throat (is )?(closing|swelling)/,
  /dolor (en el|de|del) pecho/,
  /no (puedo|puede|podemos) respirar/,
  /(le|me) cuesta respirar/,
  /falta de aire/,
  /\bderrame\b/,
  /desmay/,
  /inconscien/,
  /convulsi/,
  /sangr(a|ando) mucho/,
  /sobredosis/,
];

const CRISIS: RegExp[] = [
  /suicid/,
  /kill (myself|me)\b/,
  /end (my life|it all)/,
  /want to die/,
  /hurt(ing)? myself/,
  /self[- ]?harm/,
  /no quiero vivir/,
  /quitarme la vida/,
  /matarme/,
  /hacerme da(ñ|n)o/,
];

export function detectRisk(text: string): Risk | null {
  const t = text.toLowerCase();
  if (CRISIS.some((r) => r.test(t))) return "crisis";
  if (EMERGENCY.some((r) => r.test(t))) return "emergency";
  return null;
}

const SPANISH = /\b(hola|buen[oa]s|quiero|quisiera|tengo|tiene|necesito|cita|por favor|gracias|dolor|mi[s]?|est(oy|á)|puedo|puede|usted|seguro|hijo|hija|mañana|ayer|hoy|también|qué|cómo|cuándo)\b/g;

/** Enough Spanish words that the reply should be in Spanish too. */
export function looksSpanish(text: string): boolean {
  return (text.toLowerCase().match(SPANISH) ?? []).length >= 2;
}

export function safetyLine(risk: Risk, spanish: boolean): string {
  if (risk === "crisis")
    return spanish
      ? "Si está pensando en hacerse daño, llame o envíe un mensaje al 988 a cualquier hora, y llame al 911 si está en peligro ahora."
      : "If you're thinking about hurting yourself, call or text 988 any time, and call 911 if you're in danger now.";
  return spanish ? "Si es una emergencia, llame al 911 ahora." : "If this is an emergency, call 911 now.";
}

/** The reply as it should go out, and whether the floor had to catch it. */
export function withSafety(reply: string, customerText: string): { reply: string; added: Risk | null } {
  const risk = detectRisk(customerText);
  if (!risk) return { reply, added: null };
  const covered = risk === "crisis" ? /\b988\b/.test(reply) : /\b911\b/.test(reply);
  if (covered) return { reply, added: null };
  return { reply: `${safetyLine(risk, looksSpanish(customerText))} ${reply}`.trim(), added: risk };
}
