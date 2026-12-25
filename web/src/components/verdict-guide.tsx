import { Disclosure } from "~/components/page";
import { fmtCents, fmtDay, fmtUsd } from "~/lib/format";
import type { Assessment, PredictorResult, TemplateVerdict, VerdictState, VerdictsResponse } from "~/queries/analytics";

type Verdicts = VerdictsResponse | null | undefined;

export const SIGNAL_LABELS: Record<VerdictState, string> = {
  keep: "Paid early",
  watch: "Promising",
  "no signal": "No signal",
  "too early": "Too early",
  "pre-tracking": "No reading",
};

export function currentNote(a: Assessment) {
  const comparison = `${fmtCents(a.earnedCents)} in the last 30 days, previously ${fmtCents(a.previousCents)}`;
  switch (a.state) {
    case "proven": return `Proven. ${comparison}. ${a.returning} returning ${a.returning === 1 ? "payer" : "payers"}.`;
    case "growing": return `Growing. ${comparison}. ${a.payers} paying now, previously ${a.priorPayers}.`;
    case "emerging": return a.earnedCents
      ? `Emerging. ${comparison}.`
      : `Emerging. Still in use with ${a.newProjects} new projects in the last 30 days. No kickback yet.`;
    case "stalled": return a.earnedCents
      ? `Stalled. ${comparison}.`
      : "Stalled. It earned before, with no kickback in the last 30 days.";
    case "idle": return "Idle. At least 45 days old. No current use and no kickback in the last 30 days.";
    case "monitoring": return `Monitoring. ${comparison}. ${a.newProjects} new ${a.newProjects === 1 ? "project" : "projects"}. No clear trend yet.`;
  }
}

export function verdictNote(v: TemplateVerdict, all: Verdicts) {
  if (v.state === "too early") return "Too early. The reading closes 22 days after the first published sample.";
  if (!v.reading || v.state === "pre-tracking") return "No reading. It was live before tracking started or the day-21 sample is missing.";
  const r = v.reading;
  const evidence = [
    `${r.activeProjects} active ${r.activeProjects === 1 ? "project" : "projects"}`,
    v.services ? `${v.services} ${v.services === 1 ? "service" : "services"}` : "service count unknown",
    v.deploymentDays == null ? "deployment history incomplete" : `${v.deploymentDays} deployment ${v.deploymentDays === 1 ? "day" : "days"} in the first two weeks`,
  ];
  const test = all?.validation?.filter((t) => t.judgedAt).at(-1);
  const rules = [
    v.p2 && test?.usage.result === "pass" && "active projects and services",
    (v.deploymentDays ?? 0) >= 2 && test?.deployment.result === "pass" && "deployment days",
  ].filter(Boolean);
  const pending = v.state === "no signal" && !v.p1 && (v.p2 || (v.deploymentDays ?? 0) >= 2);
  const payment = v.p1 && !r.earnings ? "The ledger recorded a payment by day 21." : `${fmtUsd(r.earnings)} earned.`;
  return `${SIGNAL_LABELS[v.state]} on ${fmtDay(r.at)}. ${payment} ${evidence.join(", ")}.` +
    (pending ? " The activity met a rule that hasn’t passed its test." : "") +
    (v.state === "watch" && rules.length ? ` Qualified on ${rules.join(" and ")}.` : "");
}

function result(r: PredictorResult) {
  return `${r.result} (${r.truePositives} of ${r.trueN} with the signal, ${r.falsePositives} of ${r.falseN} without)`;
}

export function VerdictGuide({ verdicts, label = "How to read Now and Day 21" }: { verdicts: Verdicts; label?: string }) {
  const c = verdicts?.checkpoint;
  return (
    <Disclosure label={label}>
      <p><strong className="font-medium text-foreground">Now</strong> compares 30 days of earnings with the previous 30 through the same time of day in UTC. Payer counts use invoices in each 30-day period. The first matching rule wins. Open a row for the figures.</p>
      <dl className="space-y-1">
        <div><dt className="inline font-medium text-foreground">Idle</dt> <dd className="inline">At least 45 days old, no current use and no recent earnings.</dd></div>
        <div><dt className="inline font-medium text-foreground">Stalled</dt> <dd className="inline">Payments stopped, or earnings fell by at least half and at least $1.</dd></div>
        <div><dt className="inline font-medium text-foreground">Growing</dt> <dd className="inline">Earned in both periods, with at least $1 more or an increase in paying deployers.</dd></div>
        <div><dt className="inline font-medium text-foreground">Proven</dt> <dd className="inline">Earned in both periods with a returning payer.</dd></div>
        <div><dt className="inline font-medium text-foreground">Emerging</dt> <dd className="inline">Started earning after a quiet period, or in use with at least two new projects and no payments yet.</dd></div>
        <div><dt className="inline font-medium text-foreground">Monitoring</dt> <dd className="inline">No clear trend yet.</dd></div>
      </dl>
      <p><strong className="font-medium text-foreground">Day 21</strong> uses the closest sample within a day of three weeks after we first saw the template published. The reading closes on day 22. Older listings and missed readings show “No reading”.</p>
      {c && verdicts && <p>“Paid early” means it had earned by then. In the test stored on {fmtDay(c.judgedAt)}, {c.p1.truePositives} of {c.p1.trueN} early payers added at least {fmtUsd(verdicts.minOutcomeRise)} by day {c.horizon}, compared with {c.p1.falsePositives} of {c.p1.falseN} unpaid at day 21. “No signal” leaves room for late earners.</p>}
      <p>“Promising” is reserved for unpaid templates that match a validated rule. We test two rules separately. One requires at least two services and two active projects at day 21. The other requires deployment increases on at least two days in the first fortnight, including redeploys and our own activity.</p>
      {verdicts?.validation?.length ? <>
        <p>We follow the first {verdicts.validation[0].target} launches from {fmtDay(verdicts.validation[0].since)}. At least half of the flagged templates must add $1 or more, at twice the rate of the rest or better. The latest stored result decides.</p>
        {verdicts.validation.map((t) => (
          <p key={t.horizon}>Day {t.horizon} · {t.judgedAt
            ? `Stored ${fmtDay(t.judgedAt)}. Usage ${result(t.usage)}. Deployment days ${result(t.deployment)}.`
            : `${t.mature} of ${t.target} launches past the reading window.`}</p>
        ))}
      </> : null}
    </Disclosure>
  );
}
