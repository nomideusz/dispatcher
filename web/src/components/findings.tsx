import type { ReactNode } from "react";
import { Link } from "react-router";
import { Fig, Section } from "~/components/page";
import { signedUsd, type StrategyModel } from "~/components/strategy";
import { FAIR_CHANCE_DAYS, notTakenUp, triedThenIdle, payerStats } from "~/lib/catalog";
import { fmtNum } from "~/lib/format";
import { apart, differ, type Trait, type TraitRow } from "~/lib/traits";
import type { TimelineResponse } from "~/queries/analytics";
import type { PayerChain } from "~/queries/payouts";

const pct = (v: number) => <Fig>{Math.round(v * 100)}%</Fig>;
/** A label inside a sentence: "Media & hobby" → "media & hobby", "AI …" as it is. */
const mid = (label: string) => (/^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label);
/** Batches this close at the same age are doing about the same. */
const CLOSE = 0.05;

type Finding = { key: string; say: string; why: ReactNode; to: string; link: string };

/** Every row's share, "Coding agents 53%, Desktops 29%". */
const shares = (rows: TraitRow[]) =>
  rows.filter((r) => r.paid != null).map((r, i) => (
    <span key={r.label}>
      {i > 0 && ", "}
      {i > 0 ? mid(r.label) : r.label} {pct(r.paid!)}
    </span>
  ));

function findingsOf(data: TimelineResponse, model: StrategyModel, traits: Trait[], payers: PayerChain[] | null): Finding[] {
  const out: Finding[] = [];
  const { batches, growth, otherChange, fromNew, newTemplates, checkpoint, atCheckpoint, drawn } = model;
  const total = data.templates.length;

  const since = batches.find((b) => b.key !== "before")?.label;
  out.push({
    key: "growth",
    say: growth === 0 ? "Monthly kickback is unchanged." : growth < 0 ? "Monthly kickback is shrinking."
      : otherChange > growth / 2 ? "Most growth came from outside the current catalog."
      : fromNew >= growth / 2 ? "New templates bring the growth." : "Older templates bring the growth.",
    why: (
      <>
        <Fig>{signedUsd(growth)}</Fig> over the previous 30 days. <Fig>{signedUsd(fromNew)}</Fig> from the <Fig>{fmtNum(newTemplates)}</Fig> published since{" "}
        {since}, <Fig>{signedUsd(growth - fromNew - otherChange)}</Fig> from the <Fig>{fmtNum(total - newTemplates)}</Fig> before.
        {otherChange !== 0 && <> Outside the current catalog, <Fig>{signedUsd(otherChange)}</Fig>.</>}
      </>
    ),
    to: "#trend",
    link: "Growth",
  });

  const lines = batches.flatMap((b, i) => (drawn[i] && atCheckpoint[i]?.share != null ? [{ label: b.label, share: atCheckpoint[i]!.share! }] : []));
  if (lines.length >= 2 && checkpoint != null) {
    const newest = lines[lines.length - 1];
    const older = lines.slice(0, -1).map((l) => l.share);
    out.push({
      key: "batches",
      say:
        newest.share < Math.min(...older) - CLOSE
          ? "So far the newest batch is slower to pay than any before."
          : newest.share > Math.max(...older) + CLOSE
            ? "So far the newest batch is quicker to pay than any before."
            : "So far the newest batch pays about as soon as older ones.",
      why: (
        <>
          Paid by day <Fig>{checkpoint}</Fig>:{" "}
          {[...lines].reverse().map((l, i) => (
            <span key={l.label}>
              {i > 0 && ", "}
              {i > 0 ? l.label.replace("Before", "before") : l.label} {pct(l.share)}
            </span>
          ))}
          .
        </>
      ),
      to: "#new",
      link: "New templates",
    });
  }

  const rowsOf = (key: Trait["key"]) => traits.find((t) => t.key === key)?.rows ?? [];
  const pays = { to: "#pays", link: "What pays" };
  const by = <>paid by day <Fig>{FAIR_CHANCE_DAYS}</Fig></>;

  const kinds = rowsOf("kind").filter((r) => r.paid != null && r.label !== "Unsorted");
  if (kinds.length >= 2) {
    const [top, last] = [kinds[0], kinds[kinds.length - 1]];
    out.push({
      key: "kind",
      say: apart(top, last) ? `${top.label} pay most often, ${mid(last.label)} least.` : "No kind stands out yet.",
      why: <>{shares(kinds)} {by}.</>,
      ...pays,
    });
  }
  const demand = rowsOf("demand");
  const [most, none] = [demand[0], demand[demand.length - 1]];
  if (demand.length >= 2 && most.paid != null && none.paid != null)
    out.push({
      key: "demand",
      say: !apart(most, none)
        ? "Demand for the app makes little difference."
        : most.paid > none.paid
          ? "Apps people already deploy pay more often."
          : "Apps nobody else sells pay more often.",
      why: (
        <>
          Where others&apos; listings of the app drew <Fig>100</Fig> or more new projects in <Fig>90</Fig> days, {pct(most.paid)} {by}. Where they drew none, {pct(none.paid)}.
        </>
      ),
      ...pays,
    });
  const [first, second] = rowsOf("origin");
  if (first?.paid != null && second?.paid != null)
    out.push({
      key: "origin",
      say: apart(first, second) ? `${first.label} templates pay more often than ${mid(second.label)} ones.` : "Original or competitive makes little difference.",
      why: <>{shares([first, second])} {by}.</>,
      ...pays,
    });
  const sizes = rowsOf("size").filter((r) => r.paid != null);
  if (sizes.length >= 2) {
    const ranked = [...sizes].sort((a, b) => b.paid! - a.paid!);
    out.push({
      key: "size",
      say: apart(ranked[0], ranked[ranked.length - 1])
        ? `Templates of ${ranked[0].label} pay most often, ${ranked[ranked.length - 1].label} least.`
        : "Size makes little difference.",
      why: <>{shares(sizes)} {by}.</>,
      ...pays,
    });
  }
  const early = rowsOf("early");
  const [two, zero] = [early[0], early[early.length - 1]];
  if (early.length >= 2 && two.paid != null && zero.paid != null)
    out.push({
      key: "early",
      say: apart(two, zero) && two.paid > zero.paid ? "New projects in the first two weeks are a good sign." : "The first two weeks say little.",
      why: <>With two or more, {pct(two.paid)} {by}. With none, {pct(zero.paid)}.</>,
      ...pays,
    });

  const [quiet, , frequent] = model.frequency;
  if (quiet.count >= 5 && frequent.count >= 5) {
    const stronger = frequent.paid / frequent.count > quiet.paid / quiet.count;
    out.push({
      key: "deployment-days",
      say: stronger && differ(frequent.paid, frequent.count, quiet.paid, quiet.count)
        ? "Templates deployed on several days paid more often."
        : "Compare deployment days before the first payment.",
      why: (
        <>
          Among templates still unpaid after two weeks, <Fig>{frequent.paid} of {frequent.count}</Fig> with deployments on at least two days earned by day 45,
          compared with <Fig>{quiet.paid} of {quiet.count}</Fig> with none.
        </>
      ),
      to: "#deployment-days",
      link: "Deployment days",
    });
  }

  if (payers) {
    const s = payerStats(payers);
    if (s.due > 0 && s.keptDue > 0) {
      const [second, later] = [s.returned / s.due, s.kept / s.keptDue];
      out.push({
        key: "payers",
        say: later > second && differ(s.returned, s.due, s.kept, s.keptDue) ? "Payers who come back once are likelier to stay." : "Payers drop off at a steady rate.",
        why: <>{pct(second)} pay a second invoice on time. After that, {pct(later)} of invoices are paid on time.</>,
        to: "#payers",
        link: "Payers",
      });
    }
  }

  const now = Date.parse(data.sampledAt);
  const noneTried = data.templates.filter((t) => notTakenUp(t, now)).length;
  const tried = data.templates.filter((t) => triedThenIdle(t, now)).length;
  if (noneTried || tried) {
    out.push({
      key: "idle",
      say: `${fmtNum(noneTried + tried)} idle templates have never paid.`,
      why: (
        <>
          At least <Fig>{FAIR_CHANCE_DAYS}</Fig> days old. <Fig>{fmtNum(noneTried)}</Fig> have no recorded projects.
          Another <Fig>{fmtNum(tried)}</Fig> had projects but none are active now.
        </>
      ),
      to: "#idle",
      link: "Idle templates",
    });
  }
  return out;
}

/** What the page's figures add up to, a sentence each with the numbers
 * behind it and the section that shows them. */
export function Findings(props: { data: TimelineResponse; model: StrategyModel; traits: Trait[]; payers: PayerChain[] | null }) {
  return (
    <Section
      id="findings"
      title="What the catalog shows"
      text="Read from today's figures, and rewritten when they change. These go together so far; none of it proves a cause."
    >
      <ul className="divide-y border-b">
        {findingsOf(props.data, props.model, props.traits, props.payers).map((f) => (
          <li key={f.key} className="grid gap-x-6 gap-y-0.5 py-2.5 text-sm md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)_7rem]">
            <p className="text-base leading-snug font-semibold">{f.say}</p>
            <p className="max-w-[80ch] md:pt-0.5">{f.why}</p>
            <p className="md:pt-0.5 md:text-right">
              <Link to={f.to} className="text-primary underline underline-offset-3">{f.link}</Link>
            </p>
          </li>
        ))}
      </ul>
    </Section>
  );
}
