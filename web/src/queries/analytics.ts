import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "~/lib/api";

/** One UTC day. earnedCents and newProjects are what the day's snapshots saw
 * arrive; the counts are the day's last sample, null on a day without one
 * (before tracking or during a collection gap). published/services are the
 * catalog as of the end of the day. */
export interface TimelinePoint {
  date: string;
  earnedCents: number;
  newProjects: number;
  projects: number | null;
  activeProjects: number | null;
  /** templateMetrics.activeDeployments — Railway's metrics page "Active":
   * running instances, not projects. Null before metrics were collected. */
  running: number | null;
  /** Published templates with any project ever, with an active project, and
   * with kickback in Railway's trailing 30 days (null before Railway
   * reported it), at the day's last sample; null on a day without one. */
  deployedTemplates: number | null;
  activeTemplates: number | null;
  earningTemplates: number | null;
  /** What the published templates had earned by the day's last sample. */
  lifetimeCents: number | null;
  published: number;
  services: number;
}

export interface TimelineActivity {
  date: string;
  earnedCents: number;
  newProjects: number;
  newDeployments?: number;
}

export interface TimelineTemplate {
  templateId: string;
  name: string;
  code: string;
  /** What it is for, set by hand; "" until sorted. */
  kind: Kind | "";
  /** Original (nothing like it on Railway when published) or a competitive
   * pick, set by hand; "" until marked. */
  origin: Origin | "";
  /** The day a health fix was pushed (YYYY-MM-DD), recorded with
   * dispatcherctl fixed; "" when none was. Health lags a fix until deploys
   * made after it enter the score. */
  fixedOn: string;
  /** When the fix went out (ISO, UTC), if known: recorded on its own day or
   * given as a time; null when only the day is. */
  fixedAt: string | null;
  /** Projects made since the fix went out (since the end of its day when the
   * time isn't known), and health on the last sample before it; null when no
   * sample predates it. */
  fixNewProjects: number | null;
  fixHealthThen: number | null;
  /** Railway's Template.createdAt; the API has no separate publish date. */
  publishedAt: string | null;
  firstSeenAt: string;
  /** First published sample with a deployment counter, before any observed increases. */
  deploymentsSince: string | null;
  services: number;
  /** Projects other users created from the template (the public page's
   * "Total Projects"); activeProjects are the ones still up (its "Active
   * Projects"). */
  projects: number;
  activeProjects: number;
  running: number | null;
  /** Deployments (templateMetrics.totalDeployments): every deploy, redeploys
   * and the author's own included. */
  deployments: number | null;
  /** Deploy health and support health, 0–100. Support health of 80+ earns
   * the +10% kickback bonus; null (no threads to grade) counts as healthy. */
  health: number | null;
  supportHealth: number | null;
  /** templateMetrics.earningsLast30Days, in dollars. */
  earned30d: number | null;
  /** Previous 30 UTC days up to the same time of day as Money. */
  previous30Cents: number;
  lifetimeCents: number;
  /** In the selected range; activity is the same, day by day. */
  earnedCents: number;
  newProjects: number;
  activity: TimelineActivity[];
  /** The snapshot that saw the latest new project, and the one before it:
   * the project arrived in between (days apart across a collection gap). */
  lastDeployAt: string | null;
  lastDeployAfter: string | null;
  firstPaidAt: string | null;
  lastPaidAt: string | null;
}

export interface TimelineResponse {
  previous30Cents: number;
  sampledAt: string;
  trackedSince: string;
  window: {
    days: number;
    earnedCents: number;
    previousEarnedCents: number;
    newProjects: number;
    /** Null when the previous range began before tracking did. */
    previousNewProjects: number | null;
  };
  /** Stretches of more than a day without a sample; what arrived during one
   * lands on its `to` day. A gap ending near now means the collector stopped. */
  gaps: { from: string; to: string }[];
  points: TimelinePoint[];
  templates: TimelineTemplate[];
}

/** Support health of 80%+ earns the +10% kickback bonus. No threads to
 * grade counts as healthy. */
export const SUPPORT_BONUS_THRESHOLD = 80;

export function qualifiesForBonus(t: TimelineTemplate): boolean {
  return (t.supportHealth ?? 100) >= SUPPORT_BONUS_THRESHOLD;
}

export const timelineQuery = (days: number) =>
  queryOptions({
    queryKey: ["analytics", "timeline", days],
    queryFn: ({ signal }) =>
      api
        .get("analytics/timeline", { searchParams: { days }, signal })
        .json<TimelineResponse | null>(),
    // Keep the previous range on screen while the next one loads.
    placeholderData: (previous) => previous,
  });

export interface MetricChange {
  current: number;
  previous: number | null;
  changePct: number | null;
}

export interface ProjectPoint {
  sampledAt: string;
  projects: number;
  /** Recent projects: made in the 90 days before the sample. */
  recentProjects: number;
  activeProjects: number;
  /** Running instances; null on samples taken before metrics were collected. */
  running: number | null;
  /** Deploy health, 0–100; null while unscored or on a sample without metrics. */
  health: number | null;
  /** Lifetime kickback in dollars as of the sample. */
  kickback: number;
  /** Deployments: every deploy so far, redeploys into existing projects
   * included; null on a sample without metrics. */
  deployments: number | null;
  /** A project arrived 31 days before this sample, give or take the hour:
   * its deploy leaves the score here, so a health move with no new project
   * is most likely the count losing it. */
  aged?: boolean;
}

export interface TemplateProjects {
  days: number;
  /** Newest sample in the window against the oldest; null when the window
   * holds no samples. */
  change: {
    projects: MetricChange;
    recentProjects: MetricChange;
    activeProjects: MetricChange;
    /** Null when no sample in the window has running instances. */
    running: MetricChange | null;
  } | null;
  points: ProjectPoint[];
}

export const templateProjectsQuery = (templateId: string, days: number) =>
  queryOptions({
    queryKey: ["analytics", "projects", templateId, days],
    queryFn: ({ signal }) =>
      api
        .get(`analytics/templates/${encodeURIComponent(templateId)}/projects`, {
          searchParams: { days },
          signal,
        })
        .json<TemplateProjects>(),
    // Hold the previous range on screen while the next one loads.
    placeholderData: (previous) => previous,
  });

/** Collect a fresh snapshot server-side, then refetch everything it feeds. */
export function useRefreshAnalytics() {
  const qc = useQueryClient();
  return useMutation({
    // Snapshots every template, then syncs payouts: ~30 s, past ky's 10 s
    // default, which dropped the response and left the page stale.
    mutationFn: () => api.post("analytics/refresh", { timeout: 300_000 }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["analytics"] }),
        qc.invalidateQueries({ queryKey: ["payouts"] }),
        // The upgrade queue shows each template's latest earnings.
        qc.invalidateQueries({ queryKey: ["upgrades"] }),
      ]),
  });
}

/** Template kinds, in the order the dashboard lists them. */
export const KINDS = [
  { key: "business", label: "Business & team" },
  { key: "ai", label: "AI infrastructure" },
  { key: "media", label: "Media & hobby" },
  { key: "agent", label: "Coding agents" },
  { key: "devtools", label: "Dev & infra" },
  { key: "desktop", label: "Desktops & browsers" },
] as const;
export type Kind = (typeof KINDS)[number]["key"];

/** Where a template came from: the day-14 verdict splits its backtest by it. */
export const ORIGINS = [
  { key: "original", label: "Original" },
  { key: "competitive", label: "Competitive" },
] as const;
export type Origin = (typeof ORIGINS)[number]["key"];

export function useSetOrigin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ templateId, origin }: { templateId: string; origin: Origin | "" }) =>
      api.put(`templates/${encodeURIComponent(templateId)}/origin`, { json: { origin } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["analytics", "timeline"] }),
  });
}

export function useSetKind() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ templateId, kind }: { templateId: string; kind: Kind | "" }) =>
      api.put(`templates/${encodeURIComponent(templateId)}/kind`, { json: { kind } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["analytics", "timeline"] }),
  });
}

/** A template's day-21 verdict state. keep and watch show only while their
 * predictor passes at the latest stored checkpoint. */
export const VERDICT_STATES = ["keep", "watch", "no signal", "too early", "pre-tracking"] as const;
export type VerdictState = (typeof VERDICT_STATES)[number];

export interface PredictorResult {
  trueN: number;
  truePositives: number;
  trueRate: number | null;
  falseN: number;
  falsePositives: number;
  falseRate: number | null;
  result: "pass" | "fail" | "not enough data";
}

export interface VerdictBacktest {
  horizon: number;
  n: number;
  positives: number;
  p1: PredictorResult;
  p2: PredictorResult;
}

export const CURRENT_STATES = ["proven", "growing", "emerging", "stalled", "idle", "monitoring"] as const;
export interface Assessment {
  state: (typeof CURRENT_STATES)[number];
  earnedCents: number;
  previousCents: number;
  payers: number;
  priorPayers: number;
  returning: number;
  newProjects: number;
  active: boolean;
}

export interface SignalTest {
  horizon: number;
  since: string;
  target: number;
  mature: number;
  judgedAt: string | null;
  usage: PredictorResult;
  deployment: PredictorResult;
}

export interface TemplateVerdict {
  current: Assessment | null;
  deploymentDays: number | null;
  services: number;
  templateId: string;
  state: VerdictState;
  /** The real snapshot closest to the read day; null before it or in a gap. */
  reading: { at: string; earnings: number; activeProjects: number } | null;
  /** Frozen at the reading; null when there is none or it is pre-tracking. */
  p1: boolean | null;
  p2: boolean | null;
}

export interface VerdictsResponse {
  validation: SignalTest[];
  trackedSince: string;
  minOutcomeRise: number;
  /** The latest stored checkpoint, judged once by the hourly run. */
  checkpoint: (VerdictBacktest & { judgedAt: string }) | null;
  templates: TemplateVerdict[];
}

/** Every template's health day by day, beside its projects and
 * deployments: each array lines up with `days`, null where the day has no sample
 * or no score. */
export interface HealthSeries {
  days: string[];
  templates: {
    templateId: string;
    health: (number | null)[];
    projects: (number | null)[];
    /** Deployments: every deploy so far, redeploys included; Railway updates it about once a day. */
    deployments: (number | null)[];
    /** Each day's lowest scored health: the floor of a score that swings. */
    low: (number | null)[];
    /** The day's hour-to-hour health moves, summed by whether a new project
     * arrived in the hour: a fall with one is new deploys failing, a fall
     * without one is deploys already in the score going down or leaving it. */
    changeWithNew: (number | null)[];
    changeWithout: (number | null)[];
    /** The part of changeWithout that came 31 days after a project arrived,
     * to the hour: a deploy turning 31 days old and leaving the score, not
     * one changing state. */
    changeAged?: (number | null)[];
    /** The day's short swings in hours with no new project: rises given back
     * within hours (an instance waking and going back to sleep) and falls
     * won back as fast (an instance restarting). */
    wakes?: (number | null)[];
    dips?: (number | null)[];
  }[];
}

/** 45 days: long enough to hold a fix pushed a month ago and the health it
 * stood at before. The server reads further back by itself to mark the
 * moves that came as deploys turned 31 days old. */
export const healthSeriesQuery = queryOptions({
  queryKey: ["analytics", "template-health", 45],
  queryFn: ({ signal }) => api.get("analytics/template-health", { searchParams: { days: 45 }, signal }).json<HealthSeries>(),
});

/** New projects a target takes, if they come up healthy. */
export interface FitNeed {
  projects: number;
  low: number;
  high: number;
  /** Days at the current pace; null when that pace won't do it in 90 days. */
  days: number | null;
  /** Chance that so many get it there when they fail as often as this
   * template's do; null where the backtest showed it reads far too high. */
  chance: number | null;
}

export interface FitMove {
  at: string;
  from: number;
  to: number;
  cause: "newDown" | "newUp" | "wentDown" | "cameBack" | "expired" | "removed" | "redeploy" | "several" | "unclear";
  chance: number;
  /** When the deploy behind the move was made, when one time stands out. */
  madeAt: string | null;
}

/** What one template's score is made of, inferred from its hourly readings
 * (healthfit.go): Railway shows no state per deploy. */
export interface TemplateFit {
  templateId: string;
  counted: number;
  down: number;
  certain: number;
  perDay: number;
  failRate: number;
  toFloor: FitNeed | null;
  toFull: FitNeed | null;
  /** The counted deploys, newest first, with how likely each is down. */
  deploys: { madeAt: string; down: number; project: boolean }[];
  /** Oldest first, 45 days. */
  moves: FitMove[];
  /** The score after 0, 1, 2 ... new projects, all healthy, and when they
   * fail as often as this template's do; null with nothing down. */
  path: number[] | null;
  pathFails: number[] | null;
}

export const healthFitQuery = queryOptions({
  queryKey: ["analytics", "health-fit"],
  // The first read after a server start takes a while.
  queryFn: ({ signal }) => api.get("analytics/health-fit", { signal, timeout: 90_000 }).json<{ sampledAt: string; floor: number; templates: TemplateFit[] }>(),
});

export const verdictsQuery = queryOptions({
  queryKey: ["analytics", "verdicts"],
  queryFn: ({ signal }) => api.get("analytics/verdicts", { signal }).json<VerdictsResponse | null>(),
});

/** A template that fell under 100 and came back to exactly 100, from the
 * hourly snapshots across their whole history (recoveries.go). */
export interface Recovery {
  templateId: string;
  name: string;
  fellAt: string;
  /** Already under 100 when the snapshots begin. */
  fellBeforeRecords: boolean;
  low: number;
  lowAt: string;
  recoveredAt: string;
  /** First reading under 100 after the return; null while still at 100. */
  heldUntil: string | null;
  /** Projects created from the low to the return. */
  newProjects: number;
  /** Active projects at the return: with one or two, the score is a few
   * people's deploys and the way back is mostly what they did. */
  activeProjects: number;
  /** The recorded fix and upgrade days, when they fall in the dip. */
  fixedOn?: string;
  upgradedOn?: string;
  /** Deployments rose after the push and close to the return (from 6 h
   * before it to a day after, as Railway reports them in a daily batch).
   * An untaken push gets no credit. */
  fixTaken: boolean;
  upgradeTaken: boolean;
  healthNow: number | null;
}

export const recoveriesQuery = queryOptions({
  queryKey: ["analytics", "recoveries"],
  queryFn: ({ signal }) =>
    api.get("analytics/recoveries", { signal }).json<{ recoveries: Recovery[]; depth: number; holdHours: number; dipHours: number }>(),
  staleTime: 10 * 60_000,
});
