import { BUSINESSES, cents, money } from "./businesses";
import { nightWindow, type Desk } from "./core";
import { addDays, fmtDate, fmtDay, fmtTime, fmtWhen, parseStamp, stamp, weekday, type Clock } from "./time";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "", "yesterday", "Saturday", or "Fri, Dec 11", for a day in the past. */
function ago(date: string, today: string): string {
  if (date === today) return "";
  if (date === addDays(today, -1)) return "yesterday";
  for (let i = 2; i < 7; i++) if (date === addDays(today, -i)) return DAYS[weekday(date)];
  return fmtDate(date);
}

/**
 * The morning summary: what AIDE handled while the business was shut,
 * in the order it happened, so the owner's first look at the board is
 * a paragraph rather than a scroll through texts.
 *
 * Built from the board itself, never written separately: every line
 * points at a booking, an order, a refill or a request that is really
 * there. If it isn't on the board, it isn't in the summary.
 */

export type DigestLine = { at: string; text: string };

export type Digest = {
  title: string;
  lines: DigestLine[];
  /** Money AIDE booked or rang up in the window, where that means something. */
  value: string | null;
};

export function digest(desk: Desk, clock: Clock): Digest | null {
  const b = BUSINESSES[desk.biz];
  const w = nightWindow(b, clock);
  if (!w) return null;
  const from = stamp(w.from.date, w.from.minutes);
  const to = stamp(w.to.date, w.to.minutes);
  const inside = (at?: string) => !!at && at >= from && at <= to;
  const lines: DigestLine[] = [];
  let value = 0;

  for (const x of desk.bookings) {
    if (x.source !== "aide" || !inside(x.made)) continue;
    const when = fmtWhen(x.start, clock.date);
    const what = x.service.toLowerCase();
    if (desk.biz === "roofing") lines.push({ at: x.made!, text: `Booked an inspection for ${x.name}, ${when}` });
    else if (desk.biz === "hr") lines.push({ at: x.made!, text: `Booked ${x.name} time with ${x.staff}, ${when}` });
    else if (desk.biz === "clinic") lines.push({ at: x.made!, text: `Booked ${x.name} a ${what} with ${x.staff}, ${when}` });
    else lines.push({ at: x.made!, text: `Booked a ${what} for ${x.name} with ${x.staff}, ${when} (${money(x.price)})` });
    if (desk.biz === "barber") value += x.price;
  }
  for (const o of desk.orders) {
    if (o.source !== "aide" || !inside(o.made)) continue;
    lines.push({ at: o.made!, text: `Took ${o.name}'s order for the ${fmtTime(parseStamp(o.ready)!.minutes)} open, ${cents(o.total)}` });
    value += o.total;
  }
  for (const l of desk.leads) if (l.source === "aide" && inside(l.at)) lines.push({ at: l.at, text: `Wrote up a ${l.job.toLowerCase()} job for ${l.name} in ${l.address}` });
  for (const a of desk.alerts) if (inside(a.at)) lines.push({ at: a.at, text: `Flagged for ${a.to ?? b.owner}: ${a.reason.toLowerCase()}` });
  for (const r of desk.clinic?.refills ?? []) if (r.source === "aide" && inside(r.at)) lines.push({ at: r.at, text: `Sent ${r.patient}'s ${r.medication} refill to the nurse` });
  for (const t of desk.hr?.requests ?? [])
    if (t.source === "aide" && inside(t.at))
      lines.push({
        at: t.at,
        text: t.kind === "sick" ? `Logged ${t.employee} out sick ${fmtDay(t.start, clock.date)} and told ${t.manager.split(" ")[0]}` : `Requested ${t.kind} for ${t.employee}`,
      });
  for (const q of desk.hr?.asked ?? []) if (q.source === "aide" && inside(q.at)) lines.push({ at: q.at, text: `Answered “${q.q}” from ${q.sections.join(", ") || "nothing; sent to Dana"}` });
  for (const g of desk.log ?? []) if (inside(g.at)) lines.push({ at: g.at, text: g.text });

  lines.sort((p, q) => (p.at < q.at ? -1 : 1));
  const since = fmtTime(w.from.minutes);
  const day = ago(w.from.date, clock.date);
  return {
    title: w.open ? `Overnight, ${since} to ${fmtTime(w.to.minutes)}` : `Since you closed${day ? ` ${day}` : ""} at ${since}`,
    lines,
    value: value ? (desk.biz === "coffee" ? cents(value) : money(value)) : null,
  };
}
