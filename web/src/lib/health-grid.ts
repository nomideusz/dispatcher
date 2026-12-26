import type { HealthSeries, TimelineTemplate } from "~/queries/analytics";
import { inUse } from "~/lib/catalog";

/** A one-day loss of this many points counts as a fall that day: with 25
 * deploys scored, two of them failing. */
export const GRID_FALL = 8;
/** A template gets a row once its health spanned this much. */
const MOVED = 25;
const ROWS = 30;

/** The most used templates whose health moved, in the order of their biggest
 * one-day fall, and every template that fell on each day. A score is compared
 * with the last one before it, so a fall across unscored days lands on the
 * day it was first read. */
export function healthGrid(templates: TimelineTemplate[], series: HealthSeries) {
  const byId = new Map(templates.map((t) => [t.templateId, t]));
  const falls: TimelineTemplate[][] = series.days.map(() => []);
  const all = [];
  for (const { templateId, health } of series.templates) {
    const t = byId.get(templateId);
    if (!t) continue;
    let last: number | null = null;
    let low = Infinity;
    let high = -Infinity;
    let fall = 0;
    let fellOn = -1;
    health.forEach((v, i) => {
      if (v == null) return;
      if (last != null) {
        const lost = last - v;
        if (lost >= GRID_FALL) falls[i].push(t);
        if (lost > fall) [fall, fellOn] = [lost, i];
      }
      last = v;
      low = Math.min(low, v);
      high = Math.max(high, v);
    });
    // One that only climbed has no fall to place it by.
    if (last != null && fellOn >= 0 && high - low >= MOVED) all.push({ t, health, now: last as number, fall, fellOn });
  }
  const rows = all
    .sort((a, b) => inUse(b.t) - inUse(a.t))
    .slice(0, ROWS)
    .sort((a, b) => a.fellOn - b.fellOn || b.fall - a.fall);
  return { rows, falls };
}
