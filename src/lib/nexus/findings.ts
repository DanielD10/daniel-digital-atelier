import {
  changePoint,
  correlationP,
  ksP,
  ksStatistic,
  linearFit,
  mad,
  mean,
  median,
  pearson,
  spearman,
  topShare,
} from "./stats";
import { decompose, explain, type Decomposition } from "./decompose";
import { flagName, humanize, linkHeadline, periodLabel, pluralOf, whenPhrase } from "./plain";
import type { ProfileResult } from "./profile";
import { LIMITS, type ColumnProfile, type Finding, type Table } from "./types";

/**
 * The detector battery.
 *
 * This is the part other tools leave to the person. A passive dashboard
 * waits to be asked; these run every reasonable question against the
 * table up front, score what they find, and let the ranking decide what
 * is worth a human's attention. Each detector returns findings carrying
 * their own arithmetic and row indices, so nothing downstream has to be
 * trusted — it can be checked.
 */

/** Correlation work is sampled above this many rows; the estimate is stable well before it. */
const CORRELATION_SAMPLE = 20_000;
/** Above this, pairwise scanning stops being worth the wall time. */
const MAX_NUMERIC_FOR_PAIRS = 24;

interface Ctx {
  table: Table;
  profile: ProfileResult;
  numericCols: ColumnProfile[];
  dateCols: ColumnProfile[];
  categoryCols: ColumnProfile[];
  /**
   * Series are memoised across detectors. Shifts and trends ask the
   * same question of the same column pairs and were each paying a full
   * table scan for it — a second of wall time at 500k rows spent
   * building the identical arrays twice.
   */
  seriesCache: Map<string, Series | null>;
  /** Interned category values, shared by every categorical detector. */
  levelCache: Map<number, LevelIndex>;
}

interface LevelIndex {
  /** Per row: the level's code, or -1 for blank. */
  codes: Int32Array;
  levels: string[];
}

/**
 * Intern a categorical column once.
 *
 * Four detectors walk the same category columns, and each was paying
 * `trim()` plus a hash lookup on every row every time — six passes
 * became thirty-six. Interning turns all but the first into integer
 * array reads, and an Int32Array of codes is a fraction of the memory
 * of the strings it replaces.
 */
function levelIndex(ctx: Ctx, col: ColumnProfile): LevelIndex {
  const hit = ctx.levelCache.get(col.index);
  if (hit) return hit;

  const n = ctx.table.rows.length;
  const codes = new Int32Array(n);
  const index = new Map<string, number>();
  const levels: string[] = [];

  for (let r = 0; r < n; r++) {
    const raw = (ctx.table.rows[r][col.index] ?? "").trim();
    if (!raw) {
      codes[r] = -1;
      continue;
    }
    let c = index.get(raw);
    if (c === undefined) {
      c = levels.length;
      levels.push(raw);
      index.set(raw, c);
    }
    codes[r] = c;
  }

  const made: LevelIndex = { codes, levels };
  ctx.levelCache.set(col.index, made);
  return made;
}

/**
 * Values kept per group for a distribution comparison.
 *
 * The KS statistic converges fast: at four thousand values the
 * sampling error on d is around 0.015, against a reporting threshold of
 * 0.25. Keeping every value instead made this detector cost five
 * seconds at half a million rows — 75% of the entire scan — for an
 * answer that does not change in the third decimal place.
 */
const SEGMENT_SAMPLE = 4000;

export function detectFindings(table: Table, profile: ProfileResult): Finding[] {
  const byKind = (...kinds: string[]) =>
    profile.columns.filter((c) => kinds.includes(c.kind));

  const ctx: Ctx = {
    table,
    profile,
    numericCols: byKind("number", "integer", "currency", "percent"),
    dateCols: byKind("date"),
    categoryCols: byKind("category", "boolean"),
    seriesCache: new Map(),
    levelCache: new Map(),
  };

  const timed = <T,>(label: string, fn: () => T): T => {
    if (!process.env.NEXUS_PROFILE) return fn();
    const t = Date.now();
    const r = fn();
    console.log(`    ${label.padEnd(20)} ${Date.now() - t}ms`);
    return r;
  };

  const found: Finding[] = [
    ...timed("shifts", () => detectShifts(ctx)),
    ...timed("trends", () => detectTrends(ctx)),
    ...timed("paradoxes", () => detectParadoxes(ctx)),
    ...timed("mixShifts", () => detectMixShifts(ctx)),
    ...timed("segmentGaps", () => detectSegmentGaps(ctx)),
    ...timed("rateGaps", () => detectRateGaps(ctx)),
    ...timed("relationships", () => detectRelationships(ctx)),
    ...timed("ratios", () => detectRatios(ctx)),
    ...timed("outliers", () => detectOutliers(ctx)),
    ...timed("concentration", () => detectConcentration(ctx)),
    ...timed("calendarGaps", () => detectCalendarGaps(ctx)),
  ];

  return rankFindings(found);
}

/* ─────────────────────────── ranking ─────────────────────────── */

/**
 * Rank by impact, then thin out findings that say the same thing twice.
 *
 * Ranking is the whole product. Every tool can list anomalies; a list of
 * two hundred anomalies is just the spreadsheet again. Impact multiplies
 * how big the effect is by how much of the data it covers by how sure we
 * are of it, so a huge swing in 0.3% of rows loses to a moderate one
 * across half the table.
 */
export function rankFindings(findings: Finding[]): Finding[] {
  /*
   * Below this, a finding is technically true and practically noise —
   * seven mildly long shipping times out of six thousand rows. Printing
   * it costs more attention than it returns, and a panel that pads
   * itself teaches people to skim past the top of it.
   */
  const FLOOR = 0.05;

  /*
   * A ratio finding supersedes the bare correlation between the same
   * two columns. "Budget and actual move together, r = 0.97" is true,
   * unavoidable, and tells nobody anything; "Electrical runs 17% over
   * on actual against budget" is the same two columns saying something
   * worth acting on. Keeping both wastes the top of the panel on the
   * weaker one.
   */
  const supersededPairs = new Set<string>();
  for (const f of findings) {
    if (f.id.startsWith("ratio:") && f.columns.length === 3) {
      supersededPairs.add([f.columns[1], f.columns[2]].sort().join("|"));
    }
  }

  const sorted = findings
    .filter((f) => f.impact >= FLOOR)
    .filter((f) => !(f.id.startsWith("rel:") && supersededPairs.has([...f.columns].sort().join("|"))))
    .sort((a, b) => b.impact - a.impact);
  const kept: Finding[] = [];
  const claimed = new Map<string, number>();

  for (const f of sorted) {
    // Allow two findings per column set, so a column can both shift and trend
    // without one column monopolising the whole panel.
    const key = `${f.kind}:${[...f.columns].sort().join("|")}`;
    const colKey = [...f.columns].sort().join("|");
    if (claimed.has(key)) continue;
    if ((claimed.get(colKey) ?? 0) >= 2) continue;
    claimed.set(key, 1);
    claimed.set(colKey, (claimed.get(colKey) ?? 0) + 1);
    kept.push(f);
    if (kept.length >= LIMITS.maxFindings) break;
  }
  return kept;
}

function score(parts: {
  effect: number;
  coverage: number;
  confidence: number;
  recency?: number;
}): number {
  const { effect, coverage, confidence, recency = 1 } = parts;
  const e = Math.min(1, Math.max(0, effect));
  const c = Math.min(1, Math.max(0, coverage));
  // Coverage is square-rooted: going from 1% to 25% of the data matters far
  // more than going from 50% to 100%, and a linear term buries small-but-real
  // segment findings under whole-table trivia.
  return e * Math.sqrt(c) * confidence * recency;
}

/* ──────────────────── time series helpers ───────────────────── */

interface Series {
  labels: string[];
  values: number[];
  /**
   * Per-bucket mean, carried only to cross-check the median.
   *
   * The median is the right bucket statistic (see buildSeriesUncached)
   * but it is badly behaved on a mixture: when one column holds several
   * populations — a cheap channel and a dear one — the median sits
   * inside whichever population owns the middle row, so a change in
   * their *proportions* walks the median from one cluster to the next
   * and shows a step or a trend where no level moved at all. On the
   * demo dataset that produced "unit price has moved up 117% steadily"
   * directly underneath "unit price is up 49% overall while every
   * channel moved the other way" — the panel contradicting itself about
   * the same column. The mean moves smoothly through a mix shift, so
   * when the two disagree sharply the median is the one lying.
   */
  means: number[];
  /** Row indices contributing to each bucket. */
  buckets: number[][];
  /** How `values` were reduced from the rows — reported in every finding's evidence. */
  statistic: "median" | "count";
}

/**
 * True when a claim about `values` is an artefact of a shifting mixture
 * rather than a change in level.
 *
 * `relative` is the claim's own effect size; the same quantity is
 * recomputed on the bucket means and the claim is rejected if the
 * median's version is more than 2.5× the mean's. Count series are
 * exempt: a row count has no second moment to disagree with.
 */
function mixtureArtefact(
  series: Series,
  relative: number,
  onMeans: (means: number[]) => number,
): boolean {
  if (series.statistic !== "median") return false;
  const m = onMeans(series.means);
  if (!Number.isFinite(m)) return false;
  return relative > Math.max(0.15, m * 2.5);
}

/** Choose a bucket that yields enough points to reason about without noise. */
function chooseGrain(spanDays: number): { grain: "day" | "week" | "month"; ms: number } {
  if (spanDays <= 90) return { grain: "day", ms: 86400000 };
  if (spanDays <= 730) return { grain: "week", ms: 7 * 86400000 };
  return { grain: "month", ms: 30 * 86400000 };
}

function bucketKey(t: number, grain: "day" | "week" | "month"): string {
  const d = new Date(t);
  if (grain === "month") return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  if (grain === "week") {
    const monday = new Date(t);
    const dow = (monday.getUTCDay() + 6) % 7;
    monday.setUTCDate(monday.getUTCDate() - dow);
    return monday.toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Aggregate one numeric column over one date column.
 *
 * The bucket statistic is the MEDIAN, not the mean, and that choice is
 * the difference between a trustworthy panel and a useless one. An early
 * version of this used the mean and duly announced that units "rose 440%
 * and stayed there" — which was a handful of wholesale orders landing in
 * late buckets and dragging their averages, not a change in the
 * business. A tool that volunteers conclusions cannot afford a detector
 * whose own summary statistic is that easy to move.
 *
 * Medians rather than sums for the same reason a sum is the wrong
 * question anyway: a total conflates "each order got bigger" with "there
 * were more orders", and those call for completely different responses.
 * Row volume is tracked separately as its own counting series.
 */
/** The last millisecond covered by the bucket a key names. */
function bucketEnd(key: string, grain: "day" | "week" | "month"): number {
  if (grain === "month") {
    const [y, m] = key.split("-").map(Number);
    return Date.UTC(y, m, 1) - 1; // start of next month, minus a tick
  }
  const start = Date.parse(`${key}T00:00:00Z`);
  return start + (grain === "week" ? 7 : 1) * 86400000 - 1;
}

function trimPartial(
  labels: string[],
  groups: Map<string, { lo: number; hi: number }>,
  grain: "day" | "week" | "month",
): string[] {
  if (labels.length < 4) return labels;
  let from = 0;
  let to = labels.length;

  const first = groups.get(labels[0]);
  const firstStart =
    grain === "month" ? Date.parse(`${labels[0]}-01T00:00:00Z`) : Date.parse(`${labels[0]}T00:00:00Z`);
  if (first && first.lo > firstStart) from = 1;

  const last = groups.get(labels[to - 1]);
  if (last && last.hi < bucketEnd(labels[to - 1], grain)) to -= 1;

  // Never trim away so much that there is nothing left to read.
  return to - from < 4 ? labels : labels.slice(from, to);
}

function buildSeriesUncached(
  ctx: Ctx,
  dateCol: ColumnProfile,
  numCol: ColumnProfile | null,
  rowFilter?: (r: number) => boolean,
): Series | null {
  const dates = ctx.profile.dateValues.get(dateCol.index);
  if (!dates || !dateCol.temporal) return null;
  const nums = numCol ? ctx.profile.numericValues.get(numCol.index) : null;
  if (numCol && !nums) return null;

  const { grain } = chooseGrain(dateCol.temporal.spanDays);
  const groups = new Map<string, { values: number[]; n: number; rows: number[]; lo: number; hi: number }>();

  for (let r = 0; r < ctx.table.rows.length; r++) {
    if (rowFilter && !rowFilter(r)) continue;
    const t = dates[r];
    if (Number.isNaN(t)) continue;
    let v = 1;
    if (nums) {
      const n = nums[r];
      if (Number.isNaN(n)) continue;
      v = n;
    }
    const key = bucketKey(t, grain);
    const g = groups.get(key);
    if (g) {
      if (nums) g.values.push(v);
      g.n++;
      if (t < g.lo) g.lo = t;
      if (t > g.hi) g.hi = t;
      if (g.rows.length < 64) g.rows.push(r);
    } else {
      groups.set(key, { values: nums ? [v] : [], n: 1, rows: [r], lo: t, hi: t });
    }
  }

  const all = [...groups.keys()].sort();
  /*
   * Drop a period the data does not fill at both ends.
   *
   * Real data almost never starts or stops on a week or month
   * boundary, so the first and last buckets usually hold part of a
   * period. Left in, one short week is enough to manufacture "row
   * volume fell 20% and stayed there" out of perfectly uniform
   * volume — it drags the mean of the last few buckets and the change
   * point detector lands on it. The warehouse path had this guard and
   * this one did not, which is how it stayed live here.
   *
   * The test is the calendar, not a ratio: a bucket is partial when
   * the rows in it do not reach its edges. That is exact, where "is
   * this bucket much smaller than its neighbours" is a guess that
   * passes a five-of-seven-day week at 73% of normal.
   */
  const labels = trimPartial(all, groups, grain);
  if (labels.length < 6) return null;
  return {
    labels,
    values: labels.map((l) => (nums ? median(groups.get(l)!.values) : groups.get(l)!.n)),
    means: labels.map((l) => (nums ? mean(groups.get(l)!.values) : groups.get(l)!.n)),
    buckets: labels.map((l) => groups.get(l)!.rows),
    statistic: nums ? "median" : "count",
  };
}

/**
 * Cached entry point. Only the unfiltered case is cached — a filtered
 * series is per-segment and never asked for twice.
 */
function buildSeries(
  ctx: Ctx,
  dateCol: ColumnProfile,
  numCol: ColumnProfile | null,
  rowFilter?: (r: number) => boolean,
): Series | null {
  if (rowFilter) return buildSeriesUncached(ctx, dateCol, numCol, rowFilter);
  const key = `${dateCol.index}:${numCol ? numCol.index : "count"}`;
  const hit = ctx.seriesCache.get(key);
  if (hit !== undefined) return hit;
  const made = buildSeriesUncached(ctx, dateCol, numCol);
  ctx.seriesCache.set(key, made);
  return made;
}

/** Residual sum of squares for a two-segment step model split at `index`. */
function stepRss(values: number[], index: number): number {
  const before = values.slice(0, index);
  const after = values.slice(index);
  const mb = mean(before);
  const ma = mean(after);
  let rss = 0;
  for (const v of before) rss += (v - mb) ** 2;
  for (const v of after) rss += (v - ma) ** 2;
  return rss;
}

/** Residual sum of squares for a straight line through the series. */
function linearRss(values: number[]): number {
  const xs = values.map((_, i) => i);
  const fit = linearFit(xs, values);
  let rss = 0;
  for (let i = 0; i < values.length; i++) {
    rss += (values[i] - (fit.intercept + fit.slope * i)) ** 2;
  }
  return rss;
}

function rowsFor(series: Series, from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i < to && i < series.buckets.length; i++) {
    for (const r of series.buckets[i]) {
      if (out.length >= LIMITS.auditRowCap) return out;
      out.push(r);
    }
  }
  return out;
}

/* ───────────────────────── detectors ────────────────────────── */

/** A level change: the series ran at one level, then another. */
function detectShifts(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const dateCol of ctx.dateCols.slice(0, 2)) {
    const targets: Array<ColumnProfile | null> = [null, ...ctx.numericCols.slice(0, 8)];
    for (const numCol of targets) {
      const series = buildSeries(ctx, dateCol, numCol);
      if (!series) continue;

      const cp = changePoint(series.values);
      if (!cp || cp.magnitude < 3) continue;

      /*
       * A median over a small-integer column is a coarse instrument. If
       * units per order are mostly 1–3, its weekly median moving from 2
       * to 1 reads as a 50% collapse, when all that happened is the
       * underlying average crossing a rounding boundary. A step of one
       * unit is the smallest value such a column can express, so it is
       * never evidence on its own; two units is a real move.
       *
       * Counting the series' distinct values would be the obvious guard
       * and is exactly wrong — a clean step function has two.
       */
      if (numCol?.kind === "integer" && Math.abs(cp.after - cp.before) < 2) continue;

      const rel = cp.before === 0 ? 1 : Math.abs(cp.after - cp.before) / Math.abs(cp.before);
      if (rel < 0.08) continue;

      /*
       * The mirror of the check in detectTrends. A smooth ramp always
       * has a "best" split point, and reporting one turns a gradual mix
       * shift into a dated event that never happened. Where a straight
       * line accounts for the series materially better than a step, the
       * trend detector owns this column.
       */
      const stepFit = stepRss(series.values, cp.index);
      const lineFit = linearRss(series.values);
      if (stepFit > 0 && lineFit < stepFit * 0.85) continue;

      // Is this a level change, or the mixture moving under the median?
      if (
        mixtureArtefact(series, rel, (means) => {
          const b = mean(means.slice(0, cp.index));
          const a = mean(means.slice(cp.index));
          return b === 0 ? NaN : Math.abs(a - b) / Math.abs(b);
        })
      ) {
        continue;
      }

      // `label` stays in the id so a finding keeps its identity between runs;
      // `name` is what a reader sees.
      const label = numCol ? humanize(numCol.name) : "row volume";
      const name = numCol ? humanize(numCol.name) : "row count";
      const grain = chooseGrain(dateCol.temporal!.spanDays).grain;
      const dir = cp.after > cp.before ? "rose" : "fell";
      const confidence = Math.min(1, cp.magnitude / 8);
      // Later breaks matter more — a step two years ago is history.
      const recency = 0.6 + 0.4 * (cp.index / series.values.length);

      out.push({
        id: `shift:${dateCol.name}:${label}`,
        kind: "shift",
        headline: `${cap(name)} ${dir} ${fmtPct(rel)} ${whenPhrase(series.labels[cp.index], grain)} and stayed there`,
        columns: numCol ? [dateCol.name, numCol.name] : [dateCol.name],
        impact: score({ effect: Math.min(1, rel / 0.5), coverage: 1, confidence, recency }),
        confidence,
        coverage: 1,
        evidence: {
          before: round(cp.before),
          after: round(cp.after),
          change: round(cp.after - cp.before),
          relativeChangePct: round(rel * 100, 1),
          breakAt: series.labels[cp.index],
          sigmas: round(cp.magnitude, 2),
          periodsBefore: cp.index,
          periodsAfter: series.values.length - cp.index,
          statistic: `per-${chooseGrain(dateCol.temporal!.spanDays).grain} ${series.statistic}`,
        },
        rowRefs: rowsFor(series, Math.max(0, cp.index - 2), cp.index + 4),
        series: { labels: series.labels, values: series.values.map((v) => round(v)), markerIndex: cp.index },
        breakdown: [
          { label: `Before ${periodLabel(series.labels[cp.index])}`, value: round(cp.before) },
          { label: `After`, value: round(cp.after) },
        ],
      });
    }
  }
  return out;
}

/** A sustained direction, as opposed to a single step. */
function detectTrends(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const dateCol of ctx.dateCols.slice(0, 2)) {
    const targets: Array<ColumnProfile | null> = [null, ...ctx.numericCols.slice(0, 8)];
    for (const numCol of targets) {
      const series = buildSeries(ctx, dateCol, numCol);
      if (!series) continue;
      const xs = series.values.map((_, i) => i);
      const fit = linearFit(xs, series.values);
      if (fit.r2 < 0.35) continue;

      /*
       * A step function fits a straight line surprisingly well, so
       * without this the engine describes a one-off carrier change as a
       * gradual 219% drift — true of the line it fitted, false about the
       * world. Where a two-segment step leaves materially less residual
       * than a line, the shift detector already has the better account
       * of this column and the trend is suppressed rather than printed
       * beside it.
       */
      const cp = changePoint(series.values);
      if (cp && cp.magnitude >= 3) {
        const lin = linearRss(series.values);
        if (lin > 0 && stepRss(series.values, cp.index) < lin * 0.85) continue;
      }

      const first = fit.intercept;
      const last = fit.intercept + fit.slope * (series.values.length - 1);
      if (first === 0) continue;
      const total = (last - first) / Math.abs(first);
      if (Math.abs(total) < 0.12) continue;

      // Is the column drifting, or is the mixture drifting under it?
      if (
        mixtureArtefact(series, Math.abs(total), (means) => {
          const mf = linearFit(xs, means);
          const a = mf.intercept;
          const b = mf.intercept + mf.slope * (means.length - 1);
          return a === 0 ? NaN : Math.abs((b - a) / Math.abs(a));
        })
      ) {
        continue;
      }

      const label = numCol ? humanize(numCol.name) : "row volume";
      const name = numCol ? humanize(numCol.name) : "row count";
      // Hedge the wording to the fit. "Steadily" is a claim about scatter.
      const amount = fmtPct(Math.abs(total));
      const headline =
        fit.r2 >= 0.7
          ? `${cap(name)} has ${total > 0 ? "climbed" : "declined"} steadily, ${total > 0 ? "up" : "down"} ${amount} over the period`
          : `${cap(name)} is ${total > 0 ? "up" : "down"} ${amount} over the period`;
      out.push({
        id: `trend:${dateCol.name}:${label}`,
        kind: "trend",
        headline,
        columns: numCol ? [dateCol.name, numCol.name] : [dateCol.name],
        impact: score({
          effect: Math.min(1, Math.abs(total) / 0.75),
          coverage: 1,
          confidence: fit.r2,
        }),
        confidence: fit.r2,
        coverage: 1,
        evidence: {
          start: round(first),
          end: round(last),
          totalChangePct: round(total * 100, 1),
          perPeriod: round(fit.slope),
          rSquared: round(fit.r2, 3),
          periods: series.values.length,
          statistic: `per-${chooseGrain(dateCol.temporal!.spanDays).grain} ${series.statistic}`,
        },
        rowRefs: rowsFor(series, series.values.length - 4, series.values.length),
        series: { labels: series.labels, values: series.values.map((v) => round(v)) },
      });
    }
  }
  return out;
}

/**
 * Simpson's paradox: the whole moves one way while every part moves the
 * other.
 *
 * This is the finding that justifies the entire approach. It is invisible
 * on a passive dashboard — the headline number looks healthy, each
 * segment chart looks unremarkable on its own, and nobody thinks to put
 * them side by side. It takes a tool that is actively looking.
 */
function detectParadoxes(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  if (ctx.dateCols.length === 0) return out;
  const dateCol = ctx.dateCols[0];
  const dates = ctx.profile.dateValues.get(dateCol.index);
  if (!dates) return out;

  for (const numCol of ctx.numericCols.slice(0, 6)) {
    const nums = ctx.profile.numericValues.get(numCol.index);
    if (!nums) continue;

    const overall = buildSeries(ctx, dateCol, numCol);
    if (!overall) continue;
    const mid = Math.floor(overall.values.length / 2);
    const overallBefore = mean(overall.values.slice(0, mid));
    const overallAfter = mean(overall.values.slice(mid));
    if (overallBefore === 0) continue;
    const overallDelta = (overallAfter - overallBefore) / Math.abs(overallBefore);
    if (Math.abs(overallDelta) < 0.03) continue;

    const cutoff = quantileOf(dates, 0.5);
    if (cutoff === null) continue;

    for (const catCol of ctx.categoryCols.slice(0, 6)) {
      if (!catCol.categorical || catCol.categorical.distinct < 2) continue;
      if (catCol.categorical.distinct > 12) continue;

      const segments: Array<{ label: string; delta: number; weight: number }> = [];
      for (const { value } of catCol.categorical.top) {
        let sumB = 0;
        let nB = 0;
        let sumA = 0;
        let nA = 0;
        for (let r = 0; r < ctx.table.rows.length; r++) {
          if ((ctx.table.rows[r][catCol.index] ?? "").trim() !== value) continue;
          const v = nums[r];
          const t = dates[r];
          if (Number.isNaN(v) || Number.isNaN(t)) continue;
          if (t < cutoff) {
            sumB += v;
            nB++;
          } else {
            sumA += v;
            nA++;
          }
        }
        if (nB < 5 || nA < 5) continue;
        const mb = sumB / nB;
        const ma = sumA / nA;
        if (mb === 0) continue;
        segments.push({ label: value, delta: (ma - mb) / Math.abs(mb), weight: nB + nA });
      }
      if (segments.length < 2) continue;

      const totalWeight = segments.reduce((a, s) => a + s.weight, 0);
      const against = segments.filter((s) => Math.sign(s.delta) !== Math.sign(overallDelta));
      const againstWeight = against.reduce((a, s) => a + s.weight, 0);
      const share = againstWeight / totalWeight;
      // Demand near-unanimity: a genuine paradox has the parts agreeing with
      // each other and disagreeing with the total.
      if (share < 0.8 || against.length < segments.length - 1) continue;
      /*
       * Two-level splits need every level to disagree with the total.
       * With only two segments, "almost every" means one, and one
       * segment moving against a total it is half of is arithmetic
       * rather than a paradox.
       */
      if (segments.length < 3 && against.length < segments.length) continue;

      const refs: number[] = [];
      for (let r = 0; r < ctx.table.rows.length && refs.length < LIMITS.auditRowCap; r++) {
        if (!Number.isNaN(nums[r]) && !Number.isNaN(dates[r])) refs.push(r);
      }

      /*
       * Quantify it. Saying "the total moved the other way from every
       * part" states the paradox; the decomposition says how much of
       * the move was the mix shifting and how much was the parts
       * themselves, which is the number someone can act on.
       */
      const { codes, levels } = levelIndex(ctx, catCol);
      const drivers: Decomposition | null = decompose({
        values: nums,
        codes,
        levels,
        inBefore: (r) => !Number.isNaN(dates[r]) && dates[r] < cutoff,
        inAfter: (r) => !Number.isNaN(dates[r]) && dates[r] >= cutoff,
        rows: ctx.table.rows.length,
      });

      out.push({
        id: `paradox:${numCol.name}:${catCol.name}`,
        kind: "paradox",
        headline: `${cap(humanize(numCol.name))} is ${overallDelta > 0 ? "up" : "down"} ${fmtPct(
          Math.abs(overallDelta),
        )} overall while ${segmentPhrase(catCol, against.length, segments.length)} moved the other way`,
        columns: [dateCol.name, numCol.name, catCol.name],
        impact: score({
          effect: 1,
          coverage: 1,
          confidence: Math.min(1, 0.65 + share * 0.35),
        }),
        confidence: Math.min(1, 0.65 + share * 0.35),
        coverage: 1,
        evidence: {
          overallChangePct: round(overallDelta * 100, 1),
          segmentsAgainst: against.length,
          segmentsTotal: segments.length,
          rowShareAgainstPct: round(share * 100, 1),
          ...(drivers
            ? {
                mixEffectPct: round(drivers.mixPct, 0),
                rateEffectPct: round(drivers.ratePct, 0),
                interactionPct: round(drivers.interactionPct, 0),
                biggestDriver: drivers.segments[0]?.label ?? "",
                biggestDriverSharePct: round(drivers.segments[0]?.contributionPct ?? 0, 0),
              }
            : {}),
          explanation: drivers
            ? explain(drivers, humanize(numCol.name), humanize(catCol.name))
            : `The mix shifted toward ${pluralOf(humanize(catCol.name))} with a different typical ${humanize(numCol.name)}, so the total moved even though no single group did.`,
          method:
            "The three effects above add up to the total change exactly, with nothing left over.",
        },
        rowRefs: refs,
        breakdown: [
          { label: "Overall", value: round(overallDelta * 100, 1) },
          ...segments.map((s) => ({
            label: s.label,
            value: round(s.delta * 100, 1),
            weight: s.weight,
          })),
        ],
      });
    }
  }
  return out;
}

/** The composition of a categorical changed between the halves of the window. */
function detectMixShifts(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  if (ctx.dateCols.length === 0) return out;
  const dateCol = ctx.dateCols[0];
  const dates = ctx.profile.dateValues.get(dateCol.index);
  if (!dates) return out;
  const cutoff = quantileOf(dates, 0.5);
  if (cutoff === null) return out;

  for (const catCol of ctx.categoryCols.slice(0, 8)) {
    if (!catCol.categorical || catCol.categorical.distinct < 2 || catCol.categorical.distinct > 20) {
      continue;
    }
    const before = new Map<string, number>();
    const after = new Map<string, number>();
    let nB = 0;
    let nA = 0;
    for (let r = 0; r < ctx.table.rows.length; r++) {
      const t = dates[r];
      if (Number.isNaN(t)) continue;
      const v = (ctx.table.rows[r][catCol.index] ?? "").trim();
      if (!v) continue;
      if (t < cutoff) {
        before.set(v, (before.get(v) ?? 0) + 1);
        nB++;
      } else {
        after.set(v, (after.get(v) ?? 0) + 1);
        nA++;
      }
    }
    if (nB < 30 || nA < 30) continue;

    let biggest = { label: "", delta: 0, from: 0, to: 0 };
    for (const level of new Set([...before.keys(), ...after.keys()])) {
      const pb = (before.get(level) ?? 0) / nB;
      const pa = (after.get(level) ?? 0) / nA;
      if (Math.abs(pa - pb) > Math.abs(biggest.delta)) {
        biggest = { label: level, delta: pa - pb, from: pb, to: pa };
      }
    }
    if (Math.abs(biggest.delta) < 0.06) continue;

    const refs: number[] = [];
    for (let r = 0; r < ctx.table.rows.length && refs.length < LIMITS.auditRowCap; r++) {
      const t = dates[r];
      if (!Number.isNaN(t) && t >= cutoff && (ctx.table.rows[r][catCol.index] ?? "").trim() === biggest.label) {
        refs.push(r);
      }
    }

    const confidence = Math.min(1, Math.abs(biggest.delta) / 0.2);
    out.push({
      id: `mix:${catCol.name}`,
      kind: "imbalance",
      headline: `${levelPhrase(catCol, biggest.label)} ${biggest.to < biggest.from ? "fell" : "grew"} from ${fmtPct(
        biggest.from,
      )} to ${fmtPct(biggest.to)} of all rows`,
      columns: [dateCol.name, catCol.name],
      impact: score({
        effect: Math.min(1, Math.abs(biggest.delta) / 0.3),
        coverage: Math.max(biggest.from, biggest.to),
        confidence,
      }),
      confidence,
      coverage: Math.max(biggest.from, biggest.to),
      evidence: {
        level: biggest.label,
        shareBeforePct: round(biggest.from * 100, 1),
        shareAfterPct: round(biggest.to * 100, 1),
        pointChangePct: round(biggest.delta * 100, 1),
        rowsBefore: nB,
        rowsAfter: nA,
      },
      rowRefs: refs,
      breakdown: [...new Set([...before.keys(), ...after.keys()])]
        .map((level) => ({
          label: level,
          value: round((((after.get(level) ?? 0) / nA) - ((before.get(level) ?? 0) / nB)) * 100, 1),
        }))
        .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
        .slice(0, 8),
    });
  }
  return out;
}

/** One segment's distribution of a metric differs from the rest of the table. */
function detectSegmentGaps(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const catCol of ctx.categoryCols.slice(0, 6)) {
    if (!catCol.categorical || catCol.categorical.distinct < 2 || catCol.categorical.distinct > 20) {
      continue;
    }
    for (const numCol of ctx.numericCols.slice(0, 6)) {
      const nums = ctx.profile.numericValues.get(numCol.index);
      if (!nums) continue;

      /*
       * Keep a bounded sample per group, not the whole column. Every
       * value was being retained and then re-concatenated once per
       * group to form its complement — quadratic in the number of
       * levels and linear in rows on top, which is where five of this
       * scan's seven seconds went. Counts stay exact; only the values
       * fed to the distribution test are thinned.
       */
      const { codes, levels } = levelIndex(ctx, catCol);
      const buckets: Array<{ vals: number[]; total: number }> = levels.map(() => ({
        vals: [],
        total: 0,
      }));
      let seen = 0;
      for (let r = 0; r < ctx.table.rows.length; r++) {
        const v = nums[r];
        if (Number.isNaN(v)) continue;
        const c = codes[r];
        if (c < 0) continue;
        seen++;
        const g = buckets[c];
        g.total++;
        // Reservoir sampling: every value has an equal chance of being
        // kept, so the retained set is unbiased however the rows are
        // ordered — which matters when a file is sorted by date.
        if (g.vals.length < SEGMENT_SAMPLE) g.vals.push(v);
        else {
          const j = Math.floor(Math.random() * g.total);
          if (j < SEGMENT_SAMPLE) g.vals[j] = v;
        }
      }
      const groups = new Map<string, { vals: number[]; total: number }>();
      for (let i = 0; i < levels.length; i++) {
        if (buckets[i].total > 0) groups.set(levels[i], buckets[i]);
      }
      if (groups.size < 2 || seen === 0) continue;

      const all: number[] = [];
      for (const g of groups.values()) all.push(...g.vals);
      const globalMedian = median(all);
      const spread = mad(all);
      if (spread === 0) continue;

      let worst: { label: string; d: number; p: number; med: number; n: number } | null = null;
      for (const [label, g] of groups) {
        if (g.total < 15) continue;
        if (seen - g.total < 15) continue;
        const others: number[] = [];
        for (const [l2, g2] of groups) if (l2 !== label) others.push(...g2.vals);
        if (others.length < 15) continue;
        const d = ksStatistic(g.vals, others);
        // p from the sampled sizes, which understates significance
        // rather than overstating it — the safe direction for a panel
        // that volunteers conclusions.
        const p = ksP(d, g.vals.length, others.length);
        if (p > 0.01) continue;
        if (!worst || d > worst.d) worst = { label, d, p, med: median(g.vals), n: g.total };
      }
      if (!worst || worst.d < 0.25) continue;

      const gap = (worst.med - globalMedian) / spread;

      /*
       * Gate on the relative difference, not on the pooled spread.
       *
       * Dividing by MAD over the whole column looks principled and
       * quietly hides exactly the findings worth having: when a column
       * also has a level shift over time, the pooled spread is inflated
       * by that shift, so a segment genuinely paying 11 days slower
       * scored 0.37 "robust units" and fell under the bar — while its
       * KS test said p = 7e-23. The spread of the thing you are not
       * asking about should not set the threshold for the thing you
       * are.
       *
       * KS plus its p-value already establish that the distributions
       * differ, and both are scale-free. What is left to ask is whether
       * the difference is worth a line, which is a question about the
       * headline's own number: a median 5% apart from everything else.
       * The robust gap stays in the evidence as context.
       */
      const relative =
        Math.abs(globalMedian) > 1e-9
          ? Math.abs(worst.med - globalMedian) / Math.abs(globalMedian)
          : Math.abs(gap) / 4;
      if (relative < 0.05) continue;

      const refs: number[] = [];
      for (let r = 0; r < ctx.table.rows.length && refs.length < LIMITS.auditRowCap; r++) {
        if ((ctx.table.rows[r][catCol.index] ?? "").trim() === worst.label && !Number.isNaN(nums[r])) {
          refs.push(r);
        }
      }
      const coverage = worst.n / seen;
      const confidence = Math.min(1, worst.d / 0.6);

      out.push({
        id: `segment:${catCol.name}:${numCol.name}`,
        kind: "relationship",
        headline: `${levelPhrase(catCol, worst.label)} typically runs ${fmtPct(
          Math.abs(worst.med - globalMedian) / Math.max(1e-9, Math.abs(globalMedian)),
        )} ${worst.med > globalMedian ? "above" : "below"} everything else on ${humanize(numCol.name)}`,
        columns: [catCol.name, numCol.name],
        impact: score({ effect: Math.min(1, worst.d / 0.5), coverage, confidence }),
        confidence,
        coverage,
        evidence: {
          segment: worst.label,
          segmentMedian: round(worst.med),
          overallMedian: round(globalMedian),
          robustGap: round(gap, 2),
          ksStatistic: round(worst.d, 3),
          pValue: worst.p < 1e-4 ? "<0.0001" : round(worst.p, 4),
          rowsInSegment: worst.n,
        },
        rowRefs: refs,
        breakdown: [...groups.entries()]
          .filter(([, g]) => g.total >= 5)
          .map(([label, g]) => ({ label, value: round(median(g.vals)), weight: g.total }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 8),
      });
    }
  }
  return out;
}

const TRUE_TOKENS = new Set(["true", "yes", "y", "t", "1"]);

/**
 * Rates of a yes/no column, broken down by segment.
 *
 * "What share of X is true, and is it different here than elsewhere" —
 * return rate by region, churn by plan, conversion by channel — is
 * probably the most-asked question in commercial analytics, and a
 * boolean column is invisible to every numeric detector above. The test
 * is a two-proportion z, so a 40% rate over twenty rows doesn't outrank
 * a 9% rate over nine thousand.
 */
function detectRateGaps(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const boolCols = ctx.profile.columns.filter((c) => c.kind === "boolean");

  for (const flag of boolCols.slice(0, 4)) {
    for (const catCol of ctx.categoryCols.slice(0, 8)) {
      if (catCol.index === flag.index) continue;
      if (!catCol.categorical || catCol.categorical.distinct < 2) continue;
      if (catCol.categorical.distinct > 20) continue;

      const groups = new Map<string, { hits: number; n: number }>();
      let totalHits = 0;
      let totalN = 0;
      for (let r = 0; r < ctx.table.rows.length; r++) {
        const raw = (ctx.table.rows[r][flag.index] ?? "").trim().toLowerCase();
        if (!raw) continue;
        const level = (ctx.table.rows[r][catCol.index] ?? "").trim();
        if (!level) continue;
        const hit = TRUE_TOKENS.has(raw) ? 1 : 0;
        const g = groups.get(level);
        if (g) {
          g.hits += hit;
          g.n++;
        } else groups.set(level, { hits: hit, n: 1 });
        totalHits += hit;
        totalN++;
      }
      if (totalN < 60 || groups.size < 2) continue;

      let worst: { label: string; rate: number; rest: number; n: number; z: number } | null = null;
      for (const [label, g] of groups) {
        if (g.n < 30) continue;
        const restN = totalN - g.n;
        const restHits = totalHits - g.hits;
        if (restN < 30) continue;
        const p1 = g.hits / g.n;
        const p0 = restHits / restN;
        const pooled = (g.hits + restHits) / (g.n + restN);
        const se = Math.sqrt(pooled * (1 - pooled) * (1 / g.n + 1 / restN));
        if (se === 0) continue;
        const z = Math.abs(p1 - p0) / se;
        if (!worst || z > worst.z) worst = { label, rate: p1, rest: p0, n: g.n, z };
      }
      // z ≈ 4 is p < 0.0001; this panel should not be reporting marginal calls.
      if (!worst || worst.z < 4) continue;
      const absGap = Math.abs(worst.rate - worst.rest);
      if (absGap < 0.03) continue;

      const refs: number[] = [];
      for (let r = 0; r < ctx.table.rows.length && refs.length < LIMITS.auditRowCap; r++) {
        if (
          (ctx.table.rows[r][catCol.index] ?? "").trim() === worst.label &&
          TRUE_TOKENS.has((ctx.table.rows[r][flag.index] ?? "").trim().toLowerCase())
        ) {
          refs.push(r);
        }
      }

      const coverage = worst.n / totalN;
      const confidence = Math.min(1, worst.z / 10);
      const times = worst.rest === 0 ? 0 : worst.rate / worst.rest;

      out.push({
        id: `rate:${flag.name}:${catCol.name}`,
        kind: "imbalance",
        headline: `${worst.label} has a ${fmtPct(worst.rate)} ${flagName(flag.name)} rate${
          times >= 1.5 ? `, ${times.toFixed(1)} times the rate elsewhere` : ""
        }`,
        columns: [catCol.name, flag.name],
        impact: score({ effect: Math.min(1, absGap / 0.2), coverage, confidence }),
        confidence,
        coverage,
        evidence: {
          segment: worst.label,
          segmentRatePct: round(worst.rate * 100, 1),
          everyoneElsePct: round(worst.rest * 100, 1),
          pointGapPct: round(absGap * 100, 1),
          rowsInSegment: worst.n,
          zScore: round(worst.z, 1),
          note: "Compared with the rest of the table using a two-proportion z-test, which takes the size of each group into account.",
        },
        rowRefs: refs,
        breakdown: [...groups.entries()]
          .filter(([, g]) => g.n >= 15)
          .map(([label, g]) => ({ label, value: round((g.hits / g.n) * 100, 1), weight: g.n }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 10),
      });
    }
  }
  return out;
}

/** Pairwise association between numeric columns. */
function detectRelationships(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const cols = ctx.numericCols.slice(0, MAX_NUMERIC_FOR_PAIRS);
  const total = ctx.table.rows.length;
  const step = total > CORRELATION_SAMPLE ? Math.ceil(total / CORRELATION_SAMPLE) : 1;

  for (let i = 0; i < cols.length; i++) {
    for (let j = i + 1; j < cols.length; j++) {
      const a = ctx.profile.numericValues.get(cols[i].index);
      const b = ctx.profile.numericValues.get(cols[j].index);
      if (!a || !b) continue;

      const xs: number[] = [];
      const ys: number[] = [];
      const refs: number[] = [];
      for (let r = 0; r < total; r += step) {
        const x = a[r];
        const y = b[r];
        if (Number.isNaN(x) || Number.isNaN(y)) continue;
        xs.push(x);
        ys.push(y);
        if (refs.length < LIMITS.auditRowCap) refs.push(r);
      }
      if (xs.length < 30) continue;

      const r1 = pearson(xs, ys);
      const r2 = spearman(xs, ys);
      // Take whichever reads stronger: linear misses curves, rank misses
      // nothing but says less about magnitude.
      const r = Math.abs(r2) > Math.abs(r1) ? r2 : r1;
      if (Math.abs(r) < 0.45) continue;
      const p = correlationP(r, xs.length);
      if (p > 0.001) continue;

      const coverage = xs.length / Math.max(1, Math.ceil(total / step));
      const confidence = Math.min(1, Math.abs(r));

      out.push({
        id: `rel:${cols[i].name}:${cols[j].name}`,
        kind: "relationship",
        headline: linkHeadline(humanize(cols[i].name), humanize(cols[j].name), r),
        columns: [cols[i].name, cols[j].name],
        impact: score({ effect: Math.min(1, (Math.abs(r) - 0.4) / 0.5), coverage, confidence }),
        confidence,
        coverage,
        evidence: {
          pearson: round(r1, 3),
          spearman: round(r2, 3),
          pValue: p < 1e-4 ? "<0.0001" : round(p, 4),
          pairs: xs.length,
          note: "A link, not a cause. Both columns may be following something that isn't in this table.",
        },
        rowRefs: refs,
        scatter: sampleScatter(xs, ys, cols[i].name, cols[j].name),
      });
    }
  }
  return out;
}

/**
 * Ratios between paired columns, broken down by segment.
 *
 * The finding this exists for: a construction workbook has `budget`
 * and `actual`, and the thing anyone cares about is the ratio between
 * them. Every column-wise detector missed it — budgets vary so widely
 * that one trade running 22% over leaves no mark on the median of
 * `actual`, and the only signal the panel produced was that budget and
 * actual correlate at 0.97, which is both true and worthless.
 *
 * A ratio is only worth forming when the two columns are plainly
 * measuring the same quantity: strongly correlated, same sign, similar
 * magnitude. Then the question is whether the ratio differs by
 * segment, which is the overrun, the margin, the conversion rate — the
 * number the business actually runs on, and almost never a column.
 */
function detectRatios(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  const cols = ctx.numericCols.slice(0, 10);
  const total = ctx.table.rows.length;
  if (total < 40) return out;

  for (let i = 0; i < cols.length; i++) {
    for (let j = 0; j < cols.length; j++) {
      if (i === j) continue;
      const num = cols[i];
      const den = cols[j];
      const a = ctx.profile.numericValues.get(num.index);
      const b = ctx.profile.numericValues.get(den.index);
      if (!a || !b || !num.numeric || !den.numeric) continue;

      // Comparable scale and one-signed: necessary, nowhere near enough.
      const scale = den.numeric.median === 0 ? Infinity : num.numeric.median / den.numeric.median;
      if (!Number.isFinite(scale) || scale <= 0.2 || scale >= 5) continue;
      if (den.numeric.min <= 0) continue;

      const ratios = new Float64Array(total);
      const sample: number[] = [];
      const xs: number[] = [];
      const ys: number[] = [];
      let usable = 0;
      for (let r = 0; r < total; r++) {
        const x = a[r];
        const y = b[r];
        if (Number.isNaN(x) || Number.isNaN(y) || y === 0) {
          ratios[r] = NaN;
          continue;
        }
        ratios[r] = x / y;
        usable++;
        if (sample.length < CORRELATION_SAMPLE) {
          sample.push(ratios[r]);
          xs.push(x);
          ys.push(y);
        }
      }
      if (usable < 40) continue;

      /*
       * Two guards, both learned from a false positive.
       *
       * Matching magnitude alone had the engine dividing discount
       * percent by unit price and announcing that one channel ran
       * "109% over" — a ratio of two quantities that have nothing to
       * do with each other, which happened to sit within a factor of
       * five.
       *
       * Columns that genuinely measure the same thing move together,
       * so require real correlation. And a meaningful ratio is stable:
       * cost overrun clusters near 1, margin clusters near its margin.
       * A nonsense ratio is scattered, so require the spread to be
       * small relative to the centre.
       */
      if (Math.abs(pearson(xs, ys)) < 0.5) continue;
      const centre = median(sample);
      if (!Number.isFinite(centre) || centre === 0) continue;
      if (mad(sample) / Math.abs(centre) > 0.5) continue;

      for (const catCol of ctx.categoryCols.slice(0, 6)) {
        if (!catCol.categorical || catCol.categorical.distinct < 2) continue;
        if (catCol.categorical.distinct > 20) continue;

        const { codes, levels } = levelIndex(ctx, catCol);
        const buckets: number[][] = levels.map(() => []);
        const all: number[] = [];
        for (let r = 0; r < total; r++) {
          const v = ratios[r];
          if (Number.isNaN(v)) continue;
          const c = codes[r];
          if (c < 0) continue;
          if (buckets[c].length < SEGMENT_SAMPLE) buckets[c].push(v);
          if (all.length < SEGMENT_SAMPLE * 2) all.push(v);
        }
        const overall = median(all);
        if (!Number.isFinite(overall) || overall === 0) continue;

        let worst: { label: string; med: number; n: number; d: number } | null = null;
        for (let c = 0; c < levels.length; c++) {
          const vs = buckets[c];
          if (vs.length < 15) continue;
          const others: number[] = [];
          for (let k = 0; k < levels.length; k++) if (k !== c) others.push(...buckets[k]);
          if (others.length < 15) continue;
          const d = ksStatistic(vs, others);
          if (ksP(d, vs.length, others.length) > 0.001) continue;
          if (!worst || d > worst.d) worst = { label: levels[c], med: median(vs), n: vs.length, d };
        }
        if (!worst) continue;

        const gap = (worst.med - overall) / Math.abs(overall);
        if (Math.abs(gap) < 0.06) continue;

        const refs: number[] = [];
        for (let r = 0; r < total && refs.length < LIMITS.auditRowCap; r++) {
          if (codes[r] >= 0 && levels[codes[r]] === worst.label && !Number.isNaN(ratios[r])) {
            refs.push(r);
          }
        }

        const confidence = Math.min(1, worst.d / 0.5);
        out.push({
          id: `ratio:${num.name}/${den.name}:${catCol.name}`,
          kind: "relationship",
          headline: `${levelPhrase(catCol, worst.label)} is ${fmtPct(Math.abs(gap))} ${
            gap > 0 ? "higher" : "lower"
          } than everything else on ${humanize(num.name)} per ${humanize(den.name)}`,
          columns: [catCol.name, num.name, den.name],
          impact: score({
            effect: Math.min(1, Math.abs(gap) / 0.3),
            coverage: worst.n / Math.max(1, all.length),
            confidence,
          }),
          confidence,
          coverage: worst.n / Math.max(1, all.length),
          evidence: {
            segment: worst.label,
            segmentRatio: round(worst.med, 3),
            overallRatio: round(overall, 3),
            differencePct: round(gap * 100, 1),
            rowsInSegment: worst.n,
            ksStatistic: round(worst.d, 3),
            note: `Worked out for each row as ${humanize(num.name)} divided by ${humanize(den.name)}, then compared across ${pluralOf(humanize(catCol.name))}. Neither column shows this on its own.`,
          },
          rowRefs: refs,
          breakdown: levels
            .map((label, c) => ({ label, value: round(median(buckets[c]), 3), weight: buckets[c].length }))
            .filter((x) => x.weight >= 10 && Number.isFinite(x.value))
            .sort((x, y) => y.value - x.value)
            .slice(0, 8),
        });
      }
    }
  }
  return out;
}

/** Values far enough from the centre to distort any average over them. */
function detectOutliers(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const col of ctx.numericCols.slice(0, 12)) {
    const s = col.numeric;
    const nums = ctx.profile.numericValues.get(col.index);
    if (!s || !nums || s.mad === 0 || s.outlierCount === 0) continue;

    const total = ctx.table.rows.length;
    const share = s.outlierCount / Math.max(1, total);
    if (share > 0.1) continue; // Not outliers — that's the distribution.

    const fence = 3 * s.mad;
    const refs: number[] = [];
    let extreme = 0;
    let carried = 0;
    for (let r = 0; r < total; r++) {
      const v = nums[r];
      if (Number.isNaN(v)) continue;
      const dev = Math.abs(v - s.median);
      if (dev > fence) {
        if (refs.length < LIMITS.auditRowCap) refs.push(r);
        if (dev > Math.abs(extreme - s.median)) extreme = v;
        carried += v;
      }
    }
    // The number that matters is not how many, but how much they move the mean.
    const pull = s.sum === 0 ? 0 : Math.abs(carried / s.sum);
    if (pull < 0.03 && s.outlierCount < 5) continue;

    const confidence = Math.min(1, Math.abs(extreme - s.median) / (6 * s.mad));
    out.push({
      id: `outlier:${col.name}`,
      kind: "outlier",
      headline: `${s.outlierCount.toLocaleString()} extreme ${
        s.outlierCount === 1 ? "value accounts" : "values account"
      } for ${fmtPct(pull)} of the ${humanize(col.name)} total`,
      columns: [col.name],
      impact: score({ effect: Math.min(1, pull / 0.3), coverage: Math.max(share, 0.01), confidence }),
      confidence,
      coverage: share,
      evidence: {
        median: round(s.median),
        mean: round(s.mean),
        mad: round(s.mad),
        fenceAbove: round(s.median + fence),
        fenceBelow: round(s.median - fence),
        mostExtreme: round(extreme),
        shareOfTotalPct: round(pull * 100, 1),
        count: s.outlierCount,
        note: "The limits sit three typical spreads either side of the median, so extreme values can't shift their own threshold.",
      },
      rowRefs: refs,
    });
  }
  return out;
}

/** A handful of levels accounting for nearly everything. */
function detectConcentration(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const col of ctx.categoryCols.slice(0, 8)) {
    const c = col.categorical;
    if (!c || c.distinct < 4) continue;
    const counts = c.top.map((t) => t.count);
    const total = ctx.table.rows.length;
    const share = topShare(counts, 3) * (c.top.reduce((a, b) => a + b.count, 0) / Math.max(1, total));
    if (share < 0.75 || c.distinct < 6) continue;

    const leaders = c.top.slice(0, 3).map((t) => t.value);
    const want = new Set(leaders);
    const refs: number[] = [];
    for (let r = 0; r < total && refs.length < LIMITS.auditRowCap; r++) {
      if (want.has((ctx.table.rows[r][col.index] ?? "").trim())) refs.push(r);
    }

    out.push({
      id: `conc:${col.name}`,
      kind: "concentration",
      headline: `3 of ${c.distinct} ${pluralOf(humanize(col.name))} make up ${fmtPct(share)} of all rows`,
      columns: [col.name],
      impact: score({ effect: Math.min(1, (share - 0.7) / 0.3), coverage: share, confidence: 0.9 }),
      confidence: 0.9,
      coverage: share,
      evidence: {
        distinct: c.distinct,
        top3SharePct: round(share * 100, 1),
        leaders: leaders.join(", "),
        balance: round(c.balance, 3),
        note: "Outside the top few, each value has so few rows that averages for it aren't reliable.",
      },
      rowRefs: refs,
      breakdown: c.top.slice(0, 8).map((t) => ({ label: t.value, value: t.count })),
    });
  }
  return out;
}

/** Periods with no rows at all — usually a broken pipeline, not a quiet week. */
function detectCalendarGaps(ctx: Ctx): Finding[] {
  const out: Finding[] = [];
  for (const dateCol of ctx.dateCols.slice(0, 2)) {
    const series = buildSeries(ctx, dateCol, null);
    if (!series || !dateCol.temporal) continue;
    const { grain } = chooseGrain(dateCol.temporal.spanDays);
    const stepMs = grain === "day" ? 86400000 : grain === "week" ? 7 * 86400000 : 30 * 86400000;

    const times = series.labels.map((l) => Date.parse(grain === "month" ? `${l}-01` : l));
    const gaps: Array<{ from: string; to: string; periods: number }> = [];
    for (let i = 1; i < times.length; i++) {
      const missed = Math.round((times[i] - times[i - 1]) / stepMs) - 1;
      if (missed >= 2) {
        gaps.push({ from: series.labels[i - 1], to: series.labels[i], periods: missed });
      }
    }
    if (gaps.length === 0) continue;
    const worst = gaps.reduce((a, b) => (b.periods > a.periods ? b : a));
    const totalMissing = gaps.reduce((a, g) => a + g.periods, 0);
    const expected = series.labels.length + totalMissing;
    const share = totalMissing / expected;
    if (share < 0.03) continue;

    out.push({
      id: `gap:${dateCol.name}`,
      kind: "gap",
      headline: `${totalMissing} ${grain}${totalMissing === 1 ? " has" : "s have"} no rows at all`,
      columns: [dateCol.name],
      /*
       * Coverage is 1, not the share of periods missing, and that is
       * deliberate. Every other finding is about rows that are present,
       * so scoring on how much of the table they touch is right. A gap
       * is about rows that are absent: three dead weeks are 4% of the
       * calendar and contaminate 100% of every total and average drawn
       * across the window. Scoring it like the others buried a pipeline
       * outage below a mild correlation.
       */
      impact: score({ effect: Math.min(1, share / 0.15), coverage: 1, confidence: 0.95 }),
      confidence: 0.95,
      coverage: share,
      evidence: {
        missingPeriods: totalMissing,
        longestGapFrom: worst.from,
        longestGapTo: worst.to,
        longestGapPeriods: worst.periods,
        grain,
        note: "A gap reads as zero in a chart and as nothing in an average — the two disagree by exactly these periods.",
      },
      rowRefs: [],
      series: { labels: series.labels, values: series.values },
    });
  }
  return out;
}

/* ───────────────────────── utilities ────────────────────────── */

/**
 * Name one level of a segment readably.
 *
 * A category's level speaks for itself — "Gulf Materials" is a name.
 * A boolean's is "true", which on its own reads as nonsense at the
 * front of a sentence: "true runs 22% below everything else". The
 * column has to come with it.
 */
export function levelPhrase(col: ColumnProfile, level: string): string {
  if (col.kind !== "boolean") return level;
  const yes = /^(true|yes|y|t|1)$/i.test(level.trim());
  // `On time = true` rather than a sentence fragment: the headline
  // template continues with a singular verb, and "Rows where on time
  // is true runs 22% below" does not agree with itself.
  return `${cap(humanize(col.name))} = ${yes ? "true" : "false"}`;
}

/**
 * Name a set of segments the way a person would say it out loud.
 *
 * "every channel" is English; "every returned" is not. Boolean columns
 * name a condition rather than a dimension, so they get counted instead.
 */
function segmentPhrase(col: ColumnProfile, against: number, total: number): string {
  if (col.kind === "boolean") {
    return against === total ? `both sides of ${humanize(col.name)}` : `one side of ${humanize(col.name)}`;
  }
  return `${against === total ? "every" : "almost every"} ${humanize(col.name)}`;
}

/**
 * Thin a pair of columns down to a drawable cloud.
 *
 * Evenly strided rather than random: a stride keeps whatever ordering
 * the table already has visible in the sample, and it is deterministic,
 * so the same dataset draws the same picture every time.
 */
const SCATTER_POINTS = 260;

function sampleScatter(xs: number[], ys: number[], xLabel: string, yLabel: string) {
  const n = Math.min(xs.length, ys.length);
  const stride = Math.max(1, Math.ceil(n / SCATTER_POINTS));
  const x: number[] = [];
  const y: number[] = [];
  for (let i = 0; i < n; i += stride) {
    x.push(round(xs[i], 4));
    y.push(round(ys[i], 4));
  }
  return { x, y, xLabel, yLabel };
}

function quantileOf(values: Float64Array, q: number): number | null {
  const clean = Array.from(values).filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  return clean[Math.floor((clean.length - 1) * q)];
}

function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

function fmtPct(x: number): string {
  const p = x * 100;
  return `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
