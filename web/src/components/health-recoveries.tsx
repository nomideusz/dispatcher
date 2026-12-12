import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { detailLink } from "~/components/health-watch";
import { DOCKET, DocketCell } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { fmtDay, fmtNum, shortNames } from "~/lib/format";
import { SCORE_WINDOW_DAYS, SCORED_DEPLOYS } from "~/lib/health";
import { cn } from "~/lib/utils";
import { type Recovery, recoveriesQuery } from "~/queries/analytics";

/** What most likely cleared the failures, from what happened inside the dip. */
type Way = "fix" | "upgrade" | "replaced" | "quiet" | "mixed";

// Most of the 25 scored deploys: enough new ones to push the failing ones out.
const REPLACED = 15;
// At most this many new projects: the failing deploys cleared without new ones.
const QUIET = 2;
// At most this many active projects: the score is a few people's deploys,
// so the way back says more about them than about the template.
const FEW = 2;

function wayOf(r: Recovery): Way {
  if (r.fixedOn && r.fixTaken) return "fix";
  if (r.upgradedOn && r.upgradeTaken) return "upgrade";
  if (r.newProjects >= REPLACED) return "replaced";
  if (r.newProjects <= QUIET) return "quiet";
  return "mixed";
}

const WAYS: Record<Way, { label: string; text: string }> = {
  fix: { label: "After a fix", text: "a recorded health fix went out during the dip and a deploy came within hours of the return" },
  upgrade: { label: "After an upgrade", text: "an upgrade went out during the dip and a deploy came within hours of the return, with no taken fix" },
  replaced: {
    label: "New projects",
    text: `${REPLACED}+ new projects from the low to the return: their deploys pushed the failing ones out of the scored ${SCORED_DEPLOYS}`,
  },
  quiet: {
    label: "On its own",
    text: `${QUIET} or fewer new projects: failing deploys came back, were deleted, or turned ${SCORE_WINDOW_DAYS} days old and left the score`,
  },
  mixed: { label: "Some of each", text: "a few new projects, not enough alone to replace the failing ones" },
};

function hours(fromIso: string, toIso: string) {
  return (new Date(toIso).getTime() - new Date(fromIso).getTime()) / 3_600_000;
}

function fmtSpan(h: number) {
  if (h < 48) return `${Math.max(1, Math.round(h))}h`;
  return `${Math.round(h / 24)}d`;
}

function cause(r: Recovery) {
  const parts: string[] = [];
  if (r.fixedOn) parts.push(`fix ${fmtDay(r.fixedOn)}${r.fixTaken ? "" : ", not taken"}`);
  if (r.upgradedOn) parts.push(`upgrade ${fmtDay(r.upgradedOn)}${r.upgradeTaken ? "" : ", not taken"}`);
  parts.push(`${fmtNum(r.newProjects)} new project${r.newProjects === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** Templates that came back to exactly 100 and stayed there a while: what
 * cleared their failures is the pattern to try on the ones still down. */
export function HealthRecoveries() {
  const q = useQuery(recoveriesQuery);
  const now = new Date().toISOString();
  const all = q.data?.recoveries ?? [];
  const name = shortNames(all.map((r) => r.name));
  const { rows, head } = useSort(
    all,
    (r, key: "name" | "active" | "low" | "under" | "back" | "held" | "way" | "now") =>
      ({
        name: name(r.name),
        active: r.activeProjects,
        low: r.low,
        under: hours(r.fellAt, r.recoveredAt),
        back: r.recoveredAt,
        held: hours(r.recoveredAt, r.heldUntil ?? now),
        way: WAYS[wayOf(r)].label,
        now: r.healthNow,
      })[key],
    "back",
    ["name", "way"],
  );

  if (q.isPending) return <Skeleton className="h-64 w-full" />;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-(--viz-critical)">
        Couldn&apos;t load the recoveries. Reload to try again.
      </p>
    );
  if (all.length === 0)
    return <p className="text-sm text-muted-foreground">No template has come back to 100 from {q.data.depth}% or lower yet.</p>;

  const counts = all.reduce<Record<Way, number>>(
    (c, r) => ({ ...c, [wayOf(r)]: c[wayOf(r)] + 1 }),
    { fix: 0, upgrade: 0, replaced: 0, quiet: 0, mixed: 0 },
  );
  const stillAt100 = all.filter((r) => !r.heldUntil).length;
  const few = all.filter((r) => r.activeProjects <= FEW).length;

  return (
    <div className="space-y-3">
      <div className={cn(DOCKET, "grid-cols-2 lg:grid-cols-5")}>
        {(Object.keys(WAYS) as Way[]).map((w) => (
          <DocketCell key={w} small label={WAYS[w].label} value={fmtNum(counts[w])}>
            <p>{WAYS[w].text}</p>
          </DocketCell>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        {fmtNum(all.length)} returns to 100, {fmtNum(stillAt100)} of them still at 100. {fmtNum(few)} rest on {FEW} or fewer
        active projects (dimmed): there the score is a few people&apos;s deploys and the way back is mostly what they did,
        so they say little about what fixes a template. A fix or upgrade counts only when a deploy after it came within
        hours of the return. Press a name for its hour-by-hour detail below.
      </p>
      <Table rows={rows.length} limit={50} className="min-w-[56rem]">
        <TableHeader>
          <TableRow>
            {head("name", "Template")}
            {head("active", "Active projects", { numeric: true, hint: "Active projects at the return. With one or two, the score is a few people's deploys" })}
            {head("low", "Low", { numeric: true, hint: "The lowest reading in the dip, and its day" })}
            {head("under", "Under 100", { numeric: true, hint: "From the first reading under 100 to the first back at 100; ≥ when it was already down when our snapshots begin" })}
            {head("back", "Back at 100")}
            {head("held", "Held", { numeric: true, hint: "How long it stayed at 100 after coming back, until the next dip that counts (6+ hours under 100, down to 92% or lower). Shorter or shallower flaps don't end it" })}
            {head("way", "Way back", { hint: "What most likely cleared the failures: a fix or upgrade in the dip with a deploy close to the return, else the new projects from the low to the return" })}
            <TableHead>In the dip</TableHead>
            {head("now", "Now", { numeric: true })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={`${r.templateId}-${r.recoveredAt}`} className={cn(r.activeProjects <= FEW && "text-muted-foreground")}>
              <TableRowHead>
                <Link to={detailLink(r.templateId)} preventScrollReset className="underline decoration-current/40 underline-offset-3 hover:decoration-current">
                  {name(r.name)}
                </Link>
              </TableRowHead>
              <TableCell numeric>{fmtNum(r.activeProjects)}</TableCell>
              <TableCell numeric>
                {fmtNum(r.low)}%<span className="block text-xs text-muted-foreground">{fmtDay(r.lowAt)}</span>
              </TableCell>
              <TableCell numeric>
                {r.fellBeforeRecords ? "≥ " : ""}
                {fmtSpan(hours(r.fellAt, r.recoveredAt))}
              </TableCell>
              <TableCell className="tabular-nums">{fmtDay(r.recoveredAt)}</TableCell>
              <TableCell numeric>
                {r.heldUntil ? fmtSpan(hours(r.recoveredAt, r.heldUntil)) : <span className="text-(--viz-up)">still</span>}
              </TableCell>
              <TableCell>{WAYS[wayOf(r)].label}</TableCell>
              <TableCell className="text-muted-foreground">{cause(r)}</TableCell>
              <TableCell numeric className={cn(r.healthNow === 100 && "text-(--viz-up)")}>
                {r.healthNow == null ? "–" : `${fmtNum(r.healthNow)}%`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
