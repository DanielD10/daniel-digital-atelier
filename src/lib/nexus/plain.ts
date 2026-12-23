import type { ColumnProfile, Finding } from "./types";

/**
 * Plain language.
 *
 * The panel was legible to someone who already knows what a
 * Kolmogorov–Smirnov statistic is, which is nobody it is being sold to.
 * A site superintendent looking at "ksStatistic 0.382" learns nothing,
 * and a finding nobody understands is worth less than no finding at
 * all, because it quietly teaches them the tool is not for them.
 *
 * Everything here is deterministic — templated from numbers the engine
 * already computed. Nothing is written by a model, so it costs nothing,
 * never varies between two readings of the same data, and cannot
 * invent. The model's job is the brief; this is the floor underneath
 * it that works whether or not a model is configured.
 *
 * The register to aim for: what a good analyst would say out loud to a
 * client, in one or two sentences. Not a textbook, and not baby talk.
 */

/**
 * The abbreviations that show up in nearly every business export.
 * Expanded only as whole words, so `amount` is never mangled into
 * `amountount` and a column called `id_qty` reads correctly.
 */
const ABBREVIATIONS: Record<string, string> = {
  pct: "percent",
  pc: "percent",
  qty: "quantity",
  amt: "amount",
  avg: "average",
  num: "number",
  no: "number",
  dt: "date",
  ts: "timestamp",
  yr: "year",
  mo: "month",
  wk: "week",
  hrs: "hours",
  hr: "hour",
  mins: "minutes",
  cust: "customer",
  acct: "account",
  dept: "department",
  qtr: "quarter",
  ytd: "year to date",
  mtd: "month to date",
  rev: "revenue",
  cogs: "cost of goods sold",
  po: "purchase order",
  inv: "invoice",
  id: "ID",
};

/** `unit_price` → `unit price`. Headlines should not read like code. */
export function humanize(column: string): string {
  return column
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => ABBREVIATIONS[w.toLowerCase()] ?? w)
    .join(" ");
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * A period the way a person writes a date.
 *
 * The engine labels periods in ISO form because that sorts and compares
 * cleanly, and it stays that way in the data and in exports. On the page,
 * "2025-05-26" makes a reader stop and decode it; "May 26, 2025" doesn't.
 * Parsed by hand rather than through Date, so a time zone can never move
 * a label to the day before.
 */
export function periodLabel(label: string, form: "long" | "short" = "long"): string {
  const s = String(label ?? "");
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (day) {
    const month = MONTHS[Number(day[2]) - 1];
    if (!month) return s;
    return `${form === "short" ? month.slice(0, 3) : month} ${Number(day[3])}, ${day[1]}`;
  }
  const month = /^(\d{4})-(\d{2})$/.exec(s);
  if (month) {
    const name = MONTHS[Number(month[2]) - 1];
    if (!name) return s;
    return `${form === "short" ? name.slice(0, 3) : name} ${month[1]}`;
  }
  return s;
}

/** "in the week of May 26, 2025", "in May 2025", "on May 26, 2025". */
export function whenPhrase(label: string, grain: string): string {
  const when = periodLabel(label);
  if (grain === "week") return `in the week of ${when}`;
  if (grain === "month") return `in ${when}`;
  if (grain === "day") return `on ${when}`;
  return `around ${when}`;
}

/**
 * What to call the rate of a yes/no column: `returned` stays
 * "returned", `is_refunded` becomes "refunded", so "a 19% refunded
 * rate" reads as English rather than "a 19% is refunded rate".
 */
export function flagName(column: string): string {
  return humanize(column).replace(/^(is|was|has|had|flag|flagged)\s+/i, "");
}

/** Words that don't take a plain "s", or are plural already. */
const NO_PLURAL = new Set(["data", "media", "criteria", "series", "species", "staff", "equipment", "information", "feedback"]);

/**
 * "region" → "regions", "category" → "categories". Where English won't
 * cooperate it says "status values" rather than guess at "statuses".
 */
export function pluralOf(noun: string): string {
  const n = noun.trim();
  if (!n) return "values";
  const last = (n.split(" ").pop() ?? "").toLowerCase();
  if (NO_PLURAL.has(last) || /(s|x|z|ch|sh)$/.test(last) || /[^a-z]/.test(last)) return `${n} values`;
  if (/[^aeiou]y$/.test(last)) return `${n.slice(0, -1)}ies`;
  return `${n}s`;
}

/**
 * A relationship between two columns, said without the statistic.
 *
 * "(r = 0.84)" in a headline is a number most readers can't use and
 * the rest can find under "Show the work". The strength is said in
 * words instead, on the same thresholds the plain meaning uses.
 */
export function linkHeadline(a: string, b: string, r: number): string {
  const first = a.charAt(0).toUpperCase() + a.slice(1);
  const s = Math.abs(r);
  const way = r < 0 ? "in opposite directions" : "together";
  if (s >= 0.8) return r < 0 ? `${first} and ${b} move closely in opposite directions` : `${first} and ${b} move closely together`;
  if (s >= 0.6) return `${first} and ${b} tend to move ${way}`;
  return `${first} and ${b} move ${way}, but loosely`;
}

/** What a column holds, said the way a person would say it. */
export const KIND_PLAIN: Record<ColumnProfile["kind"], string> = {
  number: "numbers",
  integer: "whole numbers",
  currency: "money",
  percent: "percentages",
  date: "dates",
  boolean: "yes / no",
  category: "categories",
  identifier: "ID codes",
  text: "free text",
  empty: "empty",
};

/** Jargon-free names for the detector kinds. */
export const KIND_LABEL: Record<Finding["kind"], string> = {
  shift: "Sudden change",
  trend: "Gradual change",
  outlier: "A few extreme values",
  relationship: "Two things linked",
  concentration: "Heavily concentrated",
  paradox: "The headline is misleading",
  gap: "Missing data",
  imbalance: "One group stands out",
};

/**
 * The tag a reader sees on a card.
 *
 * Kinds are the engine's grouping for ranking, and two of them cover
 * more than one shape of finding: a group sitting apart from the rest on
 * some measure is filed as a relationship, and a group whose share of
 * the rows moved is filed as an imbalance. "Two things linked" over
 * "Marketplace typically runs 45% below everything else" describes the
 * engine, not the finding.
 */
export function kindLabel(f: Finding): string {
  if (f.id.startsWith("segment:") || f.id.startsWith("ratio:")) return "One group differs";
  if (f.id.startsWith("mix:")) return "The mix has shifted";
  return KIND_LABEL[f.kind];
}

function pct(n: unknown): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  return `${a < 10 ? a.toFixed(1) : Math.round(a)}%`;
}

function num(n: unknown): string {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n ?? "—");
  return Math.abs(v) >= 1000
    ? Math.round(v).toLocaleString()
    : String(Math.round(v * 100) / 100);
}

/**
 * The name of what a time-based finding measures.
 *
 * Time findings list the date column first and the measured column
 * second. A finding over the date column alone is a count of rows per
 * period, and calling that "order date" — the only column it names —
 * told the reader the wrong thing entirely.
 */
function measured(f: Finding): string {
  if (f.columns.length > 1) return humanize(f.columns[1]);
  const timed = f.kind === "shift" || f.kind === "trend" || f.kind === "gap";
  return timed ? "row count" : humanize(f.columns[0] ?? "this");
}

/**
 * The correlation a relationship finding was reported on: whichever of
 * the straight-line and rank measures read stronger, the same choice the
 * headline made, so the card never calls one link "close" in its title
 * and "loose" underneath.
 */
function linkOf(e: Finding["evidence"]): { r: number; strength: string } {
  const p = Number(e.pearson ?? 0);
  const s = Number(e.spearman ?? 0);
  const r = Math.abs(s) > Math.abs(p) ? s : p;
  const a = Math.abs(r);
  return { r, strength: a >= 0.8 ? "very close" : a >= 0.6 ? "close" : "loose" };
}

/** The `in` dropped from a when-phrase, for "Before the week of May 26, 2025". */
function since(label: string, grain: string): string {
  return whenPhrase(label, grain).replace(/^(in|on|around) /, "");
}

/**
 * One or two sentences saying what a finding means and why it matters.
 *
 * Templated per detector rather than per finding, so the wording is
 * consistent and a reader learns the shape of it once.
 */
export function plainMeaning(f: Finding): string {
  const e = f.evidence;
  const col = (i: number) => humanize(f.columns[i] ?? "");

  if (f.kind === "paradox") {
    return (
      `Taken as a whole, ${col(1)} looks like it moved ${Number(e.overallChangePct) > 0 ? "up" : "down"} ${pct(
        e.overallChangePct,
      )}. It didn't. Every ${col(2)} actually went the other way — the total only moved because the ` +
      `mix of ${pluralOf(col(2))} changed. Acting on the overall number would point you in the wrong direction.`
    );
  }

  if (f.kind === "shift") {
    return (
      `Before ${since(String(e.breakAt), grainOf(e))}, ${measured(f)} typically sat around ${num(e.before)}. Since ` +
      `then the level has held at about ${num(e.after)}. A sudden step like this, rather than a slow drift, usually ` +
      `means something specific changed at that point, and it is worth finding out what.`
    );
  }

  if (f.kind === "trend") {
    const up = Number(e.totalChangePct) > 0;
    // A count is a count: "70 rows a week", not "about 70.12".
    const counted = f.columns.length === 1;
    const level = (v: unknown) =>
      counted ? `${Math.round(Number(v)).toLocaleString("en-US")} rows per ${grainOf(e)}` : num(v);
    return (
      `${lead(measured(f))} has moved gradually ${up ? "up" : "down"} across the whole period, from about ${level(e.start)} ` +
      `to about ${level(e.end)}, rather than jumping at one point. Slow changes like this are easy to miss from month to month.`
    );
  }

  if (f.id.startsWith("rate:")) {
    const seg = String(e.segment);
    const a = Number(e.segmentRatePct);
    const b = Number(e.everyoneElsePct);
    const times = b > 0 ? a / b : 0;
    return (
      `${seg} comes in at ${pct(a)}, against ${pct(b)} for everything else` +
      (times >= 1.5 ? ` — roughly ${times.toFixed(1)} times the rate` : "") +
      `. The gap holds across ${num(e.rowsInSegment)} rows, so it is unlikely to be chance.`
    );
  }

  if (f.id.startsWith("ratio:")) {
    return (
      `${e.segment} comes in at ${num(e.segmentRatio)} ${col(1)} per ${col(2)}, against ${num(
        e.overallRatio,
      )} for everything else, a ${pct(e.differencePct)} difference. Neither column shows this on its own; ` +
      `it only appears when you compare the two.`
    );
  }

  if (f.id.startsWith("segment:")) {
    return (
      `${e.segment} typically comes in at ${num(e.segmentMedian)}, against ${num(
        e.overallMedian,
      )} for everything else. That is based on ${num(e.rowsInSegment)} rows, so it is a real difference, not a few odd entries.`
    );
  }

  if (f.id.startsWith("mix:")) {
    return (
      `${e.level} used to be ${pct(e.shareBeforePct)} of your rows and is now ${pct(e.shareAfterPct)}. ` +
      `${e.level} itself may not have changed at all — there is simply ${Number(e.shareAfterPct) < Number(e.shareBeforePct) ? "less" : "more"} of it, ` +
      `which quietly shifts every average that includes it.`
    );
  }

  if (f.kind === "relationship") {
    const { r, strength } = linkOf(e);
    return (
      `When one of these goes up, the other tends to ${r < 0 ? "go down" : "go up too"}, and the link is ${strength}. ` +
      `That does not mean one causes the other — both may be following something that isn't in this file at all.`
    );
  }

  if (f.kind === "outlier") {
    return (
      `Most values sit near ${num(e.median)}, but ${num(e.count)} are far outside that range, the most extreme being ` +
      `${num(e.mostExtreme)}. Together they make up ${pct(e.shareOfTotalPct)} of the column's total — enough to pull ` +
      `any average you calculate. Check whether they are genuine or data-entry mistakes.`
    );
  }

  if (f.kind === "concentration") {
    return (
      `Three values — ${e.leaders} — make up ${pct(e.top3SharePct)} of all rows. The other ${
        Number(e.distinct) - 3
      } barely appear, so any average you work out for them rests on very few rows and should be treated with caution.`
    );
  }

  if (f.kind === "gap") {
    return (
      `There are ${num(e.missingPeriods)} ${e.grain}s with no rows at all, the longest running from ${periodLabel(
        String(e.longestGapFrom),
      )} to ${periodLabel(String(e.longestGapTo))}. A chart shows those as zero while an average skips them, so ` +
      `the two disagree by exactly that much. This usually points to a system or data-feed problem rather than a quiet ${e.grain}.`
    );
  }

  return "";
}

/** How to read the picture on this card. */
export function chartCaption(f: Finding): string | null {
  if (f.series && f.series.markerIndex !== undefined) {
    return `Each point is one period. The upright line marks ${periodLabel(f.series.labels[f.series.markerIndex])}, where the level changed; the dashed lines are the average before and after.`;
  }
  if (f.series) return "Each point is one period, earliest on the left.";
  if (f.scatter) {
    return `Each dot is one row: ${humanize(f.scatter.xLabel)} across, ${humanize(f.scatter.yLabel)} up. A tilted cloud means they move together.`;
  }
  if (f.kind === "paradox") {
    return "The top bar is the overall change. Every bar below it is one group. They point in opposite directions, and that is the finding.";
  }
  if (f.breakdown && f.breakdown.some((b) => b.value < 0)) {
    return "Bars to the right of the center line went up; bars to the left went down.";
  }
  if (f.breakdown) return "Longer bars are larger values.";
  return null;
}

/**
 * A chart explained to someone who has not read a chart like it before.
 *
 * The one-line captions assumed the reader already knew what a scatter
 * plot was for. Someone who has to stand up and present this needs
 * three things in this order: what the marks on the page represent,
 * the single thing to look at, and the mistake that would embarrass
 * them. Anything more is a statistics lesson nobody asked for.
 */
export interface ReadingGuide {
  /** What the marks on the page are. */
  looking: string;
  /** The one thing to look at. */
  read: string;
  /** The trap. */
  mislead: string;
}

/**
 * The bucket size a finding was computed at.
 *
 * Most detectors record it as `grain`, but the time-series ones only
 * leave it inside `statistic` ("per-week median"), which left the
 * guidance saying "one point per period" when it could say "per week".
 */
function grainOf(e: Finding["evidence"]): string {
  if (typeof e.grain === "string") return e.grain;
  const m = typeof e.statistic === "string" ? /per-(\w+)/.exec(e.statistic) : null;
  return m ? m[1] : "period";
}

/** Sentence-case, for text built from a column name that starts it. */
function lead(sentence: string): string {
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export function howToRead(f: Finding): ReadingGuide | null {
  const grain = grainOf(f.evidence);
  // Time findings list the date column first; the plotted value is the second.
  const plotted = measured(f);

  if (f.series && f.series.markerIndex !== undefined) {
    const at = periodLabel(f.series.labels[f.series.markerIndex]);
    return {
      looking: `A line of ${plotted}, one point per ${grain}, oldest on the left. The upright line marks ${at}.`,
      read: `Compare the two dashed lines — the average before ${at} and the average after. The gap between them is the finding; everything else is detail.`,
      mislead: `One unusual ${grain} can pull an average. Check that the points after the line stay at the new level, rather than one spike creating the jump.`,
    };
  }

  if (f.series) {
    const warn = f.kind === "gap";
    return {
      looking: `A line of ${warn ? "how many rows arrive" : plotted}, one point per ${grain}, oldest on the left.`,
      read: warn
        ? `Look for the flat stretches at zero. Those are ${grain}s with no rows at all — not ${grain}s where nothing happened.`
        : `Ignore the ups and downs between neighboring points and follow the overall direction across the whole chart.`,
      mislead: warn
        ? `A gap in the data is not the same as a gap in the business. It usually means a feed broke, not that work stopped.`
        : `A short window makes almost anything look like a straight line. The fewer points there are, the less a trend means.`,
    };
  }

  if (f.scatter) {
    return {
      looking: `One dot per row. ${lead(humanize(f.scatter.xLabel))} along the bottom, ${humanize(f.scatter.yLabel)} up the side.`,
      read: `Look at the overall tilt. Sloping up to the right means they rise together; sloping down means one rises as the other falls. A round, shapeless cloud means no link.`,
      mislead: `A tilt never proves cause. Both columns may be following something that is not in this data — a season, a policy change, one large customer.`,
    };
  }

  /*
     * A group set against the rest: one bar per group, and the finding is
     * the one that sits apart. These used to fall through to the
     * concentration guide below ("a few long bars and then a cliff"),
     * which describes a different chart and sent the reader looking for
     * the wrong thing.
     */
    const compared = f.id.startsWith("segment:") || f.id.startsWith("ratio:") || f.id.startsWith("rate:");
    if (compared && f.breakdown) {
      const group = humanize(f.columns[0] ?? "group");
      const what = f.id.startsWith("rate:")
        ? `its ${flagName(f.columns[1] ?? "")} rate`
        : f.id.startsWith("ratio:")
          ? `its ${humanize(f.columns[1] ?? "")} per ${humanize(f.columns[2] ?? "")}`
          : `its typical ${humanize(f.columns[1] ?? "value")}`;
      return {
        looking: `One bar per ${group}, showing ${what}.`,
        read: `Look for the bar that sits apart from the rest — here, ${f.evidence.segment}. How far it sits from the others is the finding.`,
        mislead: `A gap between groups doesn't explain itself. Different customers, products or definitions can produce it without anything being wrong.`,
      };
    }

    if (f.kind === "paradox" && f.breakdown) {
    return {
      looking: `The top bar is the overall move. Every bar below it is one group on its own.`,
      read: `Check which way the top bar points, then which way the ones below it point. Here they disagree, and that disagreement is the finding.`,
      mislead: `The overall number isn't wrong; it just doesn't mean what it seems to. Quoting it on its own would have you report the opposite of what happened.`,
    };
  }

  if (f.breakdown && f.breakdown.some((b) => b.value < 0)) {
    return {
      looking: `One bar per group, measured from the center line.`,
      read: `Bars to the right went up; bars to the left went down. The length shows how far each one moved.`,
      mislead: `A long bar on a small group can be just a handful of rows. Check the row counts before you cite it in a meeting.`,
    };
  }

  if (f.breakdown) {
    return {
      looking: `One bar per ${humanize(f.columns[0] ?? "value")}. Longer bars mean more rows.`,
      read: `Look at how quickly the bars get shorter. A few long bars followed by a sharp drop means a handful of values account for nearly everything.`,
      mislead: `The short bars rest on very few rows. Any average or rate you quote for them can swing widely on one or two records.`,
    };
  }

  return null;
}

/**
 * Plain readings for the figures in the evidence table.
 *
 * Shown beside the raw number rather than instead of it: an analyst
 * checking the work wants the statistic, and everyone else wants the
 * sentence. Removing the number to help the second reader would lose
 * the first, who is the one deciding whether to trust any of it.
 */
export const EVIDENCE_PLAIN: Record<string, string> = {
  pValue: "How likely this is coincidence. Under 0.05 is usually taken as real; under 0.0001 is near-certain.",
  ksStatistic: "How far apart two groups' spreads are, 0 to 1. Above 0.25 is a clear separation.",
  zScore: "How far apart the two rates are, allowing for group size. Above 4 is very unlikely to be chance.",
  sigmas: "Size of the step compared with normal week-to-week variation. Above 3 means it stands clear of the noise.",
  rSquared: "How tightly the points follow a straight line, 0 to 1. Above 0.7 is a clean trend.",
  mad: "Typical distance from the middle value. Like a standard deviation, but a few extreme values can't inflate it.",
  median: "The middle value. Half the rows are above it, half below.",
  mean: "The plain average. Pulled around by extreme values, which is why the median sits beside it.",
  pearson: "Straight-line link between two columns, −1 to 1. Zero means no link.",
  spearman: "Rank-based link. Catches relationships that curve, which the straight-line one misses.",
  statistic: "How rows were grouped and summarized before the test ran.",
  mixEffectPct: "How much of the change came from the balance between groups shifting.",
  rateEffectPct: "How much came from the groups' own values changing.",
  interactionPct: "The small remainder where both moved at once.",
  robustGap: "Distance from everything else's middle value, in units of typical spread.",
  coverage: "Share of all rows this finding is about.",
  balance: "How evenly spread the categories are, 0 to 1. Near 0 means one dominates.",
};

/**
 * Plain names for the figures under "Show the work".
 *
 * The engine's keys are camelCase measurements — `segmentsAgainst`,
 * `rowShareAgainstPct` — which read as code even after they are split
 * into words. These say what each figure is. Where a figure has a
 * standard technical name an analyst would look for, it stays in
 * brackets, so the person checking the work can still find it.
 * Keyed without the `Pct` suffix; the label gets a % sign instead.
 */
export const EVIDENCE_LABEL: Record<string, string> = {
  after: "After",
  balance: "Balance (0 to 1)",
  before: "Before",
  breakAt: "Changed",
  biggestDriver: "Biggest driver",
  biggestDriverShare: "Biggest driver's share",
  change: "Change",
  count: "Extreme values",
  difference: "Difference",
  distinct: "Different values",
  end: "Level at the end",
  everyoneElse: "Everyone else",
  fenceAbove: "Upper limit",
  fenceBelow: "Lower limit",
  grain: "Grouped by",
  interaction: "From both at once",
  ksStatistic: "Separation (KS)",
  leaders: "Top three",
  level: "Group",
  longestGapFrom: "Longest gap from",
  longestGapPeriods: "Longest gap, in periods",
  longestGapTo: "Longest gap to",
  mad: "Typical spread (MAD)",
  mean: "Average",
  median: "Median",
  method: "Method",
  missingPeriods: "Periods with no rows",
  mixEffect: "From the mix of groups",
  mostExtreme: "Most extreme value",
  overallChange: "Overall change",
  overallMedian: "Median for everything else",
  overallRatio: "Ratio for everything else",
  pValue: "Chance of coincidence (p)",
  pairs: "Rows compared",
  pearson: "Correlation (Pearson r)",
  perPeriod: "Change per period",
  periods: "Periods",
  periodsAfter: "Periods after",
  periodsBefore: "Periods before",
  pointChange: "Change, in percentage points",
  pointGap: "Gap, in percentage points",
  rSquared: "Fit (R²)",
  rateEffect: "From within the groups",
  relativeChange: "Change",
  robustGap: "Gap, in typical spreads",
  rowShareAgainst: "Rows in those groups",
  rowsAfter: "Rows after",
  rowsBefore: "Rows before",
  rowsInSegment: "Rows in this group",
  segment: "Group",
  segmentMedian: "Median for this group",
  segmentRate: "Rate for this group",
  segmentRatio: "Ratio for this group",
  segmentsAgainst: "Groups moving the other way",
  segmentsTotal: "Groups in total",
  shareAfter: "Share after",
  shareBefore: "Share before",
  shareOfTotal: "Share of the total",
  sigmas: "Step size against normal variation",
  spearman: "Rank correlation (Spearman)",
  start: "Level at the start",
  statistic: "Measured as",
  top3Share: "Top three's share",
  totalChange: "Total change",
  zScore: "Strength of the gap (z)",
};

/** `overallChangePct` → "Overall change %". Unknown keys are split into words. */
export function evidenceLabel(key: string): string {
  const pct = key.endsWith("Pct");
  const base = pct ? key.slice(0, -3) : key;
  const known = EVIDENCE_LABEL[base];
  const words =
    known ??
    base
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/^./, (c) => c.toUpperCase());
  // A change in percentage points is already labelled as one.
    return pct && !base.startsWith("point") ? `${words} %` : words;
}

const GRAIN_WORD: Record<string, string> = { day: "Daily", week: "Weekly", month: "Monthly" };

/** A figure as it should read: dates written out, "per-week median" as "Weekly median". */
export function evidenceValue(key: string, v: number | string): string {
  if (typeof v === "number") {
    return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  }
  const per = key === "statistic" ? /^per-(day|week|month) (.+)$/.exec(v) : null;
  if (per) return `${GRAIN_WORD[per[1]]} ${per[2]}`;
  if (key === "grain") return v.charAt(0).toUpperCase() + v.slice(1);
  return periodLabel(v);
}

/**
 * What to say, what to do, and how far to trust it.
 *
 * The finding tells you what the data says. None of that helps the
 * person who has to stand up on Monday and explain it to someone more
 * senior than them, which is the actual job. So: a sentence written to
 * be said out loud, the next moves, and an honest line on what the
 * number can and cannot carry.
 *
 * The certainty line is deliberately not a disclaimer. A disclaimer is
 * the same words on every card and gets skipped by the second one. This
 * says what would specifically make *this* finding wrong, which is the
 * thing a sharp manager is about to ask anyway.
 */
export interface Briefing {
  /** A sentence written to be read aloud, with the real numbers in it. */
  say: string;
  /** Concrete next moves, most useful first. */
  doNext: string[];
  /** What this number can and cannot carry. */
  certainty: string;
}

export function briefing(f: Finding): Briefing {
  const b = briefingFor(f);
  // Several of these open with a column name, which arrives lower-case.
  return { ...b, say: lead(b.say) };
}

function briefingFor(f: Finding): Briefing {
  const e = f.evidence;
  const col = (i: number) => humanize(f.columns[i] ?? "");
  const grain = grainOf(e);
  /*
   * A time-based finding lists its date column first, so the thing the
   * numbers are about is the second one. Reading col(0) put "order date
   * stepped from 2.74 to 5.16" on screen — the right figures under the
   * wrong column's name, which is worse than no sentence at all.
   */
  const metric = measured(f);
  const rows = Number(e.pairs ?? e.rows ?? e.n ?? 0);
  const basis = Number.isFinite(rows) && rows > 0 ? ` It rests on ${num(rows)} rows.` : "";

  /*
     * A group sitting apart from the rest is filed as a relationship by
     * the engine, but it is not a correlation, and the correlation advice
     * ("don't present this as one causing the other") answered a question
     * the card never asked. It gets the group-difference briefing.
     */
    if (f.id.startsWith("segment:") || f.id.startsWith("ratio:")) return groupGap(f);

    switch (f.kind) {
    case "paradox":
      return {
        say:
          `Our ${col(1)} looks like it went ${Number(e.overallChangePct) > 0 ? "up" : "down"} ${pct(e.overallChangePct)}, ` +
            `but that is not a real move — every ${col(2)} went the other way. The total shifted because the mix of ${pluralOf(col(2))} changed. ` +
            `I would report each ${col(2)} separately rather than the overall figure.`,
          doNext: [
            `Report each ${col(2)} separately until the mix settles — the combined number is misleading right now.`,
            `Find out why the mix of ${pluralOf(col(2))} shifted. That shift is the real story, not the overall number.`,
          `Check whether any target, forecast or bonus is keyed to the overall figure, because it is currently pointing the wrong way.`,
        ],
        certainty:
          `The split between mix and rate is exact arithmetic on these rows, not an estimate. What it cannot tell you is why the mix moved — ` +
          `that needs someone who knows the business.`,
      };

    case "shift":
      return {
        say:
          `${metric} stepped from about ${num(e.before)} to about ${num(e.after)} ${whenPhrase(String(e.breakAt), grain)}, and the new level has held since. ` +
            `That is a sudden change rather than a gradual drift, so something specific happened around that time.`,
        doNext: [
          `Find out what changed around ${periodLabel(String(e.breakAt))} — a process, a supplier, a system update, or a pricing or policy change.`,
          `If the change was deliberate, this is your before-and-after evidence. If nobody owns it, raise it.`,
          `Check whether anyone is quoting an average that spans that date, because it describes neither period accurately.`,
        ],
        certainty:
          `The step is in the data, and the date is where it fits best.${basis} It does not predict that the new level will hold — ` +
          `it only describes where the level has been since.`,
      };

    case "trend":
      return {
        say:
          `${metric} has moved ${Number(e.totalChangePct) > 0 ? "up" : "down"} about ${pct(e.totalChangePct)} over the period, ` +
          `fairly consistently rather than in sudden jumps.`,
        doNext: [
          `Check the most recent ${grain}s on their own. A long trend can already have turned at the near end.`,
          `Find out whether this is intended. A drift nobody chose is a different conversation from one that is on plan.`,
          `Agree the level at which it stops being fine, and watch for that rather than re-reading the chart each month.`,
        ],
        certainty:
          `A straight line fitted through past points describes where things have been. It is not a forecast, and extending it past ` +
          `the most recent data is the most common way to get this wrong. Trends change direction.`,
      };

    case "outlier":
      return {
        say:
          `About ${num(e.count)} rows sit far outside the normal range for ${col(0)}. They are extreme enough to pull any average ` +
          `that includes them, so the overall figure for this column is worth a second look.`,
        doNext: [
          `Open those rows first and check they are genuine rather than typing errors or a mix-up in units.`,
          `If they are real, say whether you are reporting with or without them — and be consistent about it.`,
          `If they are errors, any average already circulated using this column needs correcting.`,
        ],
        certainty:
          `"Unusual" here is measured against the spread of this column, nothing more. Extreme does not mean wrong — your biggest ` +
          `customer is an outlier too, and excluding them would be the mistake.`,
      };

    case "relationship":
      return {
        say:
          `${col(0)} and ${col(1)} move ${linkOf(e).r < 0 ? "in opposite directions" : "together"}, and the link is ${linkOf(e).strength}. ` +
            `I want to be careful with it, though: it is a pattern, not a proven cause.`,
        doNext: [
          `Do not present this as one causing the other. That is the claim a sharp manager will test first.`,
          `Look for the thing that could drive both — a season, a customer, a policy, a date.`,
          `If you believe it is causal, change one deliberately and watch the other. That is the only version worth acting on.`,
        ],
        certainty:
          `A correlation says the two move together in these rows. It says nothing about direction of cause, and nothing about ` +
          `whether it holds outside this data.`,
      };

    case "concentration":
      return {
        say:
          `Three of our ${num(e.distinct)} ${pluralOf(col(0))} — ${e.leaders} — make up ${pct(e.top3SharePct)} of all rows. ` +
          `The rest barely register, so I would not quote separate numbers for them.`,
        doNext: [
          `Report the big few by name and roll the rest into one "other" line rather than listing all of them.`,
          `Avoid quoting averages or rates for the small values — they rest on too few rows to be stable.`,
          `Decide whether the concentration itself is a risk worth raising. Depending on what this column is, it may be the finding.`,
        ],
        certainty:
          `These are exact counts, not estimates. The caution is the other way around: the thin values are where any further ` +
          `number you work out will be unreliable.`,
      };

    case "gap":
      return {
        say:
          `We have no rows at all for ${num(e.missingPeriods)} ${grain}s, the longest stretch running from ${periodLabel(String(e.longestGapFrom))} to ${periodLabel(String(e.longestGapTo))}. ` +
          `Any total covering that span is understated.`,
        doNext: [
          `Establish first whether the business paused or the data collection did. They look identical here and mean opposite things.`,
          `Flag any report already issued that spans those dates, because its totals are too low.`,
          `Fix the collection before reading anything else from this series.`,
        ],
        certainty:
          `This is the one finding where the data cannot speak for itself. Missing rows look the same whether nothing happened ` +
          `or nothing was recorded, and only someone who was there can say which.`,
      };

    case "imbalance": {
      /*
       * Two different findings wear this label: a group whose *share*
       * of the rows moved, and a group that sits apart from the others
       * on some measure. They need opposite advice — one is about the
       * mix changing under you, the other about a group being
       * different — so a single paragraph fitted neither.
       */
      const isShareShift = e.shareBeforePct !== undefined;
      if (isShareShift) {
        const down = Number(e.shareAfterPct) < Number(e.shareBeforePct);
        return {
          say:
          `${e.level} went from ${pct(e.shareBeforePct)} of our rows to ${pct(e.shareAfterPct)} — it is ${down ? "shrinking" : "growing"} ` +
            `as a share of the whole. Nothing about ${e.level} itself has to have changed for this to happen; the mix moved.`,
        doNext: [
            `Check whether ${e.level} actually ${down ? "fell" : "rose"} in absolute terms, or whether everything else just ${down ? "grew" : "shrank"} around it. Those are different problems.`,
            `Re-check any combined average across this period — a shift in mix this size moves totals without any underlying value changing.`,
            `Find out whether the shift was a decision someone made. If it was, this is it working; if not, it is the thing to raise.`,
          ],
          certainty:
            `These are exact row counts, not estimates.${basis} What they cannot tell you is whether the shift is deliberate, ` +
            `seasonal, or the start of something.`,
        };
      }
      return {
        say:
          `${f.headline}. The gap is wide enough that I don't think it is noise, but I would want to know what is different ` +
          `about that group before drawing a conclusion.`,
        doNext: [
          `Check the group is actually comparable — different customers, different mix, or a different definition would explain it without anything being wrong.`,
          `Ask whoever owns that group. They usually know, and it is a short conversation.`,
          `Decide whether this is a problem to fix or just a difference to expect, and write down which.`,
        ],
        certainty:
          `The gap is real in these rows and unlikely to be chance.${basis} Whether it is a problem is a judgment about the ` +
          `business, which the data cannot make for you.`,
      };
    }
  }
}

/**
 * A group set apart from the rest on some measure.
 *
 * Said with the group's own numbers, and with the advice that fits a
 * difference between groups: check they are comparable, ask whoever
 * runs that group, and decide whether it is a problem or simply how
 * things are.
 */
function groupGap(f: Finding): Briefing {
  const e = f.evidence;
  const seg = String(e.segment);
  const rows = Number(e.rowsInSegment);
  const basis = Number.isFinite(rows) && rows > 0 ? ` It rests on ${num(rows)} rows for ${seg}.` : "";
  const fact = f.id.startsWith("ratio:")
    ? `${seg} comes in at ${num(e.segmentRatio)} ${humanize(f.columns[1] ?? "")} per ${humanize(f.columns[2] ?? "")}, ` +
      `against ${num(e.overallRatio)} for everything else — a ${pct(e.differencePct)} difference.`
    : `${seg} typically comes in at ${num(e.segmentMedian)} on ${humanize(f.columns[1] ?? "")}, against ` +
      `${num(e.overallMedian)} for everything else.`;
  return {
    say: `${fact} The gap is wide enough that I don't think it is noise, but I would want to know what is different about ${seg} before drawing a conclusion.`,
    doNext: [
      `Check that ${seg} is directly comparable — different customers, products or pricing would explain the gap without anything being wrong.`,
      `Ask whoever manages ${seg}. They usually know why, and it is a short conversation.`,
      `Decide whether this is a problem to fix or a difference to expect, and write down which.`,
    ],
    certainty: `The gap is real in these rows and unlikely to be chance.${basis} Whether it is a problem is a business judgment the data can't make for you.`,
  };
}

/** The standing caution. Calm, specific, and never hidden. */
export const DUE_DILIGENCE = {
  heading: "Check it before you act on it",
  body:
    "Everything here is computed from the file you provided, and the file can be wrong — a mistyped figure, a missing month, a column that means something different from what its name suggests. Open the rows behind any finding before you act on it, and sense-check it against what you already know about your business. This is a second pair of eyes, not a replacement for yours. And none of it is a forecast: every number here describes rows that already exist, so it says where things have been, never where they are going. A pattern that held all year can stop the week after you present it.",
} as const;

/**
 * The same warning, for a connected table.
 *
 * Telling someone their data "came from the file you gave it" when they
 * pointed this at a production database is the kind of small wrongness
 * that makes a reader stop trusting the rest of the page — and the rest
 * of the page is asking them to trust it enough to act.
 */
export const DUE_DILIGENCE_TABLE = {
  heading: DUE_DILIGENCE.heading,
  body:
    "Everything here was computed by your own database over every row in the table, and a table can be wrong — a mistyped figure, a missing month, a column that means something different from what its name suggests. Open the rows behind any finding before you act on it, and sense-check it against what you already know about your business. This is a second pair of eyes, not a replacement for yours. And none of it is a forecast: every number here describes rows that already exist, so it says where things have been, never where they are going. A pattern that held all year can stop the week after you present it.",
} as const;
