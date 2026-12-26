import { HEALTH_FLOOR } from "~/lib/catalog";
import { fmtDay, fmtDayTime, fmtNum } from "~/lib/format";
import type { FitMove, FitNeed, HealthSeries, TemplateFit, TimelineTemplate } from "~/queries/analytics";

/** The stretch a fall is measured over. */
export const WATCH_DAYS = 14;
/** Points lost over the stretch that count as falling. */
export const HEALTH_FALL = 5;
/** New projects a fix needs before it can be judged: health reads the state
 * of deploys already made, which a push doesn't redeploy, so a fix to the
 * image shows only in deploys made after it. */
export const FIX_TEST_PROJECTS = 5;
/** New projects in the stretch at or under which a fall is the deploys
 * already in the score, not the new ones. */
const FEW_PROJECTS = 2;
/** Days a healthy deploy stays in the score. Railway's "success on recent
 * deploys" counts the latest SCORED_DEPLOYS deploys at most and reads each
 * one's state now. The instances running don't enter into it: Alpine KDE had
 * 71 up and a score built on 1 deploy. Measured over every template's hourly
 * history: falls in hours with no new project pile up 744 hours after a
 * project arrived (11 Dec), and rises don't (26 Dec). So a healthy deploy
 * leaves at 31 days and a failing one doesn't: it stays until it recovers, is
 * deleted, or SCORED_DEPLOYS newer ones push it out. */
export const SCORE_WINDOW_DAYS = 31;
/** Health scores at most this many of the latest deploys: one bad deploy
 * among a full set costs 4 points. Each service of a project counts as one,
 * and so does a redeploy inside an existing project. */
export const SCORED_DEPLOYS = 25;
/** Days to collect the scored set past which it no longer fills: a deploy
 * older than the score's window isn't counted, so a slower template has
 * fewer than SCORED_DEPLOYS scored, each for more points. Measured 16 Nov
 * over 14 days: templates that took up to 39 days sat on k/25 values all
 * the time, those over 50 were 80–100% off them. */
export const SLOW_FILL_DAYS = SCORE_WINDOW_DAYS;
/** Short rises in quiet hours over the stretch from which a score reads as
 * an instance sleeping. Free plan services sleep after 5 to 10 minutes with
 * no outbound traffic and wake on a request, and a sleeping one leaves the
 * score until it wakes (tested 11 Dec on a held deploy of ours: 3 of 4
 * became 2 of 3). So the score swings between what the other deploys make
 * it and what they make with it: Wealthfolio read 0 but for weekend days
 * and two weekday evenings, 5 rises in a week; Laya stepped up for an hour
 * most days. Our own canaries never sleep, so they can't show it. */
export const SLEEP_WAKES = 3;

export type HealthState =
  | "fellSinceFix" // a fix is pushed, too few deploys since, and it fell anyway: deploys made before it
  | "untested" // a fix is pushed, too few deploys since to judge it
  | "notHeld" // a fix is pushed, deploys have landed, still low
  | "scoredFail" // falling on the deploys already in the score, not on new ones
  | "newFail" // falling while new deploys land
  | "low"; // low and steady, nothing recorded

export type HealthRead = {
  now: number;
  /** Health at the start of the stretch, or on its first scored day since. */
  change: number | null;
  /** New projects in the stretch, and deploys beyond them: redeploys into
   * projects that already existed. */
  newProjects: number | null;
  redeploys: number | null;
  /** Days for new projects to bring SCORED_DEPLOYS deploys at the stretch's
   * pace, one per service; Infinity when none came in it. */
  fillDays: number | null;
  /** The stretch's hour-to-hour moves split by whether a new project arrived
   * in the hour: a loss with one is new deploys failing, a loss without one
   * is deploys already in the score going down or leaving it. The two sum
   * to `change` but for steps across a gap in sampling. */
  changeWithNew: number;
  changeWithout: number;
  /** Points lost in hours with no new project over the stretch, and the part
   * of them lost in hours SCORE_WINDOW_DAYS after a project arrived, which
   * the server marks: a healthy deploy leaving the count beside failing
   * ones, with nothing going down. Negative or 0. */
  quietLoss: number;
  windowLoss: number;
  /** Short swings in hours with no new project over the stretch: rises that
   * were given back within hours, and falls that were won back as fast. */
  wakes: number;
  dips: number;
  /** The recorded fix: new projects since it went out (since the end of its
   * day when the time isn't known) and the health just before it; both null
   * when no sample predates it. */
  fix: { on: string; at: string | null; newSince: number | null; healthThen: number | null } | null;
  state: HealthState;
  /** Health day by day over the whole series, for the row's sparkline. */
  days: string[];
  spark: (number | null)[];
};

const firstFrom = (values: (number | null)[], from: number) => {
  for (let i = Math.max(0, from); i < values.length; i++) if (values[i] != null) return values[i];
  return null;
};
const lastUpTo = (values: (number | null)[], to: number) => {
  for (let i = Math.min(to, values.length - 1); i >= 0; i--) if (values[i] != null) return values[i];
  return null;
};

/** Read one template's series: where its health stands, what it did over
 * the stretch, and what the counts beside it say about why. Null when it
 * has no score today. */
export function readHealth(t: TimelineTemplate, series: HealthSeries): HealthRead | null {
  const s = series.templates.find((x) => x.templateId === t.templateId);
  if (!s || t.health == null) return null;
  const last = series.days.length - 1;
  const cut = Math.max(0, last - WATCH_DAYS);
  const diff = (values: (number | null)[], from: number) => {
    const then = firstFrom(values, from);
    const now = lastUpTo(values, last);
    return then != null && now != null ? now - then : null;
  };
  const then = firstFrom(s.health, cut);
  const change = then != null ? t.health - then : null;
  const added = diff(s.projects, cut);
  const newProjects = added == null ? null : Math.max(0, added);
  const deploys = diff(s.deployments, cut);
  const redeploys = deploys == null || newProjects == null ? null : Math.max(0, deploys - newProjects);
  const fillDays = newProjects == null ? null : newProjects === 0 ? Infinity : (SCORED_DEPLOYS * WATCH_DAYS) / (newProjects * Math.max(1, t.services));
  // Moves on the days after the stretch's first, which `change` starts from.
  const sumAfter = (values: (number | null)[] | undefined) => (values ?? []).slice(cut + 1).reduce<number>((a, v) => a + (v ?? 0), 0);
  const changeWithNew = sumAfter(s.changeWithNew);
  const changeWithout = sumAfter(s.changeWithout);
  const wakes = sumAfter(s.wakes);
  const dips = sumAfter(s.dips);

  // Quiet losses day by day, and the part of each that came as deploys
  // turned SCORE_WINDOW_DAYS old: no more than the day lost, and nothing on
  // a day those hours gained.
  let quietLoss = 0;
  let windowLoss = 0;
  for (let i = cut + 1; i <= last; i++) {
    const v = s.changeWithout?.[i];
    if (v == null || v >= 0) continue;
    quietLoss += v;
    windowLoss += Math.max(v, Math.min(0, s.changeAged?.[i] ?? 0));
  }

  // Counted server-side from the hourly samples: a day's series can't tell
  // the deploys before a fix that morning from the ones after it.
  const fix: HealthRead["fix"] = t.fixedOn
    ? { on: t.fixedOn, at: t.fixedAt, newSince: t.fixNewProjects, healthThen: t.fixHealthThen }
    : null;

  const falling = change != null && change <= -HEALTH_FALL;
  const low = t.health < HEALTH_FLOOR;
  const untested = fix?.newSince != null && fix.newSince < FIX_TEST_PROJECTS;
  const state: HealthState =
    untested && fix!.newSince! <= FEW_PROJECTS && fix!.healthThen != null && t.health <= fix!.healthThen - HEALTH_FALL
      ? // Next to no new deploys since to have moved it, so the fall is
        // deploys made before the fix, which it didn't reach.
        "fellSinceFix"
      : untested
        ? "untested"
        : fix && low
          ? "notHeld"
          : falling
            ? scoredToBlame({ newProjects, changeWithNew, changeWithout })
              ? "scoredFail"
              : "newFail"
            : "low";
  return { now: t.health, change, newProjects, redeploys, fillDays, changeWithNew, changeWithout, quietLoss, windowLoss, wakes, dips, fix, state, days: series.days, spark: s.health };
}

/** Whether a fall is the deploys already in the score rather than new
 * ones: next to no new projects in the stretch, or more lost in the hours
 * none arrived. A fall with many new projects can still be the deploys
 * already counted, if the hours it fell in had none. */
export const scoredToBlame = (r: Pick<HealthRead, "newProjects" | "changeWithNew" | "changeWithout">) =>
  (r.newProjects ?? 0) <= FEW_PROJECTS || r.changeWithout < r.changeWithNew;

/** Most of the points lost in quiet hours came as deploys turned
 * SCORE_WINDOW_DAYS old: healthy ones left the count while failing ones
 * stayed, so nothing went down and no push fixes it. Inferred from timing,
 * since Railway shows no state per deploy. */
export const leftWindow = (r: Pick<HealthRead, "quietLoss" | "windowLoss">) => r.quietLoss <= -4 && r.windowLoss <= r.quietLoss / 2;

/** The reading's clause for a fall that lines up with deploys leaving the
 * score's window. */
export const windowNote = (r: Pick<HealthRead, "quietLoss" | "windowLoss">) =>
  leftWindow(r)
    ? ` · ${Math.abs(r.windowLoss).toFixed(0)} of the ${Math.abs(r.quietLoss).toFixed(0)} points lost in hours with no new project came ${SCORE_WINDOW_DAYS} days after a project arrived: healthy deploys left the ${SCORE_WINDOW_DAYS}-day count while failing ones stayed, so nothing new went down`
    : "";

/** The score keeps rising for an hour or a few and falling back, far more
 * often than it dips and recovers: one deployer's instance sleeping and
 * waking, which no push fixes. Inferred from timing, like leftWindow. */
export const sleeping = (r: Pick<HealthRead, "wakes" | "dips">) => r.wakes >= SLEEP_WAKES && r.wakes >= 2 * r.dips;

/** The reading's clause for a score that swings with an instance's sleep. */
export const sleepNote = (r: Pick<HealthRead, "wakes" | "dips">) =>
  sleeping(r)
    ? ` · rose and fell back ${r.wakes.toFixed(0)} times in ${WATCH_DAYS} days in hours with no new project: likely a deployer's instance asleep on the Free plan and waking when used, not a defect, and a canary won't show it`
    : "";

/** A template worth a look: under the floor, or falling toward it. */
export const onWatch = (r: HealthRead) => r.now < HEALTH_FLOOR || (r.change != null && r.change <= -HEALTH_FALL);

/** Still in the fast stage: its latest 25 deploys all fall inside the
 * score's window, so new deploys set the score and a fix shows within days. */
export const isFast = (r: HealthRead) => r.fillDays != null && r.fillDays <= SLOW_FILL_DAYS;

/** Off exactly 100 while still fast: the cheapest health to win back, and
 * the last stage before a lost rank slows new projects and the score rests on
 * the few made in the last SCORE_WINDOW_DAYS days. */
export const isFixable = (r: HealthRead) => r.now < 100 && isFast(r);

/** Deploys among the scored 25 that aren't up: each costs 4 points. Only
 * meaningful when all 25 count, which a fast template's do. */
export const badOf25 = (health: number) => Math.round(((100 - health) * SCORED_DEPLOYS) / 100);

export type FastState =
  | "turnedOver" // 25+ new projects in the stretch: every miss is a recent deploy
  | "falling" // losing points in the hours new deploys landed, the set not yet replaced
  | "scoredDown" // losing points in hours with no new project: deploys already in the score went down or left it
  | "agingOut"; // the misses predate most of the set and can still age out

/** Why a fast template is short of 100, from the stretch's hours. A full
 * turnover comes first: once the stretch replaced all 25, a dip of one
 * deploy says no more than the misses left standing. A fall is the new
 * deploys only when it came in the hours they arrived: Pterodactyl lost 12
 * in one hour with none (15 Nov) while 21 came up healthy around it. */
export function fastState(r: HealthRead): FastState {
  if ((r.newProjects ?? 0) >= SCORED_DEPLOYS) return "turnedOver";
  if (r.changeWithNew < 0) return "falling";
  if (r.change != null && r.change < 0 && r.changeWithout < 0) return "scoredDown";
  return "agingOut";
}

/** Where a template shows in the latest search run: each keyword it is
 * listed for, best position first. */
export type SearchStake = { query: string; position: number; demand: number; prevBest: number | null; ourBest: number | null }[];

export function searchStake(templateId: string, keywords: { query: string; demand: number; best: number | null; prevBest: number | null; top: { position: number; templateId: string }[] }[]): SearchStake {
  return keywords
    .flatMap((k) => {
      const hit = k.top.find((x) => x.templateId === templateId);
      return hit ? [{ query: k.query, position: hit.position, demand: k.demand, prevBest: k.prevBest, ourBest: k.best }] : [];
    })
    .sort((a, b) => a.position - b.position || b.demand - a.demand);
}

/** One hour-to-hour move in health, with what else moved in that hour. */
export type HealthMove = {
  at: string;
  from: number;
  to: number;
  /** New projects that arrived in the hour (Railway's count rising). */
  newProjects: number;
  /** Active projects lost in the hour: deleted or stopped. */
  lostActive: number;
  /** A project arrived SCORE_WINDOW_DAYS before this hour, so its deploy
   * left the score in it (the server marks the sample). */
  aged: boolean;
};

/** Every change in an hourly series, newest first. A gap of more than
 * 2.5 hours between samples is skipped: across it, what moved together
 * can't be told apart. */
export function healthMoves(points: { sampledAt: string; health: number | null; projects: number; activeProjects: number; aged?: boolean }[]): HealthMove[] {
  const scored = points.filter((p) => p.health != null);
  const out: HealthMove[] = [];
  for (let i = 1; i < scored.length; i++) {
    const a = scored[i - 1];
    const b = scored[i];
    if (a.health === b.health) continue;
    if (Date.parse(b.sampledAt) - Date.parse(a.sampledAt) > 2.5 * 3_600_000) continue;
    out.push({
      at: b.sampledAt,
      from: a.health!,
      to: b.health!,
      newProjects: Math.max(0, b.projects - a.projects),
      lostActive: Math.max(0, a.activeProjects - b.activeProjects),
      aged: b.aged ?? false,
    });
  }
  return out.reverse();
}

/** A deploy this likely down is spoken of as down. */
const LIKELY_DOWN = 0.5;

/** The days the failing deploys in a score were most likely made, the most
 * first: "22 Dec (6), 23 Dec (7)". Null when none stands out. */
export function failingDays(fit: TemplateFit): string | null {
  const days = new Map<string, number>();
  for (const d of fit.deploys) if (d.down >= LIKELY_DOWN) days.set(d.madeAt.slice(0, 10), (days.get(d.madeAt.slice(0, 10)) ?? 0) + 1);
  if (days.size === 0) return null;
  const rows = [...days].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
  const shown = rows.slice(0, 3).map(([d, n]) => (n > 1 ? `${fmtDay(d)} (${n})` : fmtDay(d)));
  return rows.length > 3 ? `${shown.join(", ")} and ${rows.length - 3} other ${rows.length === 4 ? "day" : "days"}` : shown.join(", ");
}

/** New healthy projects a target takes, as a range when the histories that
 * fit the readings don't agree. */
export const needCount = (n: FitNeed) => (n.high > n.low ? `${fmtNum(n.low)}–${fmtNum(n.high)}` : fmtNum(n.projects));

/** What a move most likely was, in words. */
export function moveCause(m: FitMove): string {
  const made = m.madeAt && m.madeAt.slice(0, 13) !== m.at.slice(0, 13) ? ` made ${fmtDayTime(m.madeAt)}` : "";
  switch (m.cause) {
    case "newDown":
      return m.from - m.to >= 8 ? "new projects' deploys failed" : `a new project's deploy failed${made && `,${made}`}`;
    case "newUp":
      return m.to > m.from ? "a healthy new deploy took a failing one's place" : "a new deploy took a healthy one's place";
    case "wentDown":
      return `a deploy${made || " already counted"} went down`;
    case "cameBack":
      return `a failing deploy${made} came back`;
    case "expired":
      return `a healthy deploy${made} turned ${SCORE_WINDOW_DAYS} days old and left`;
    case "removed":
      return `a ${m.to > m.from ? "failing" : "healthy"} deploy${made} was deleted or fell asleep`;
    case "redeploy":
      return m.to > m.from ? "a redeploy in an existing project came up" : "a redeploy in an existing project failed";
    case "several":
      return "several deploys changed at once";
    default:
      return "can't tell";
  }
}
