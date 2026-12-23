import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { Fig, Section } from "~/components/page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "~/components/ui/table";
import { fmtDay, fmtNum } from "~/lib/format";
import { cn } from "~/lib/utils";
import type { ImpactKind, KindSum, Moved } from "~/queries/impact";

/** The mark for a move beyond ordinary swings. It keeps its place when there
 * is none, so figures stay in line. */
export function MoveMark({ moved }: { moved: Moved }) {
  const Icon = moved > 0 ? ArrowUpRight : ArrowDownRight;
  return <span className="ml-0.5 inline-block w-3.5 align-[-2px]">
    {moved !== 0 && <>
      <Icon aria-hidden className={cn("size-3.5", moved > 0 ? "text-(--viz-up)" : "text-(--viz-down)")} />
      <span className="sr-only">{moved > 0 ? "rose" : "fell"}</span>
    </>}
  </span>;
}

/** Before → after, in full ink only when it moved. */
export function Pair({ before, after, moved = 0 }: { before: ReactNode; after: ReactNode; moved?: Moved }) {
  return <span className={cn("whitespace-nowrap tabular-nums", moved ? "font-medium" : "text-muted-foreground")}>
    {before}<span aria-hidden> → </span><span className="sr-only"> to </span>{after}<MoveMark moved={moved} />
  </span>;
}

const MANY: Record<string, string> = {
  Name: "renames", Description: "description edits", Icon: "new icons", Upgrade: "upgrades", "Health fix": "health fixes",
};
export const kindLabel = (kind: string) => kind === "Name" ? "Rename" : kind;
/** "Name, Upgrade" as the server joins them, in the page's words. */
export const kindList = (change: string) =>
  change.split(", ").map((k, i) => i ? kindLabel(k).toLowerCase() : kindLabel(k)).join(", ");

/** The table in a sentence or two. It says what followed, not what caused. */
function findings(kinds: ImpactKind[]) {
  const out: ReactNode[] = [];
  for (const k of kinds) {
    const { up, down, keywords, moved } = k.search;
    if (moved) out.push(`Search ${moved > 0 ? "rose" : "fell"} after ${MANY[k.kind]}.`);
    else if (up + down >= 10 && (up + down) * 4 >= keywords) out.push(
      <>{MANY[k.kind][0].toUpperCase() + MANY[k.kind].slice(1)} moved <Fig>{fmtNum(up + down)}</Fig> of <Fig>{fmtNum(keywords)}</Fig> keywords, some up and some down.</>);
    if (k.newProjects.moved) out.push(`${k.newProjects.moved > 0 ? "More" : "Fewer"} new projects than expected followed ${MANY[k.kind]}.`);
    if (k.deployments.moved) out.push(`${k.deployments.moved > 0 ? "More" : "Fewer"} deployments than expected followed ${MANY[k.kind]}.`);
  }
  return out;
}

/** Below this many changes a total describes those templates, not the kind. */
const FEWEST = 5;

function Sum({ sum }: { sum: KindSum }) {
  return <TableCell numeric className="align-top">
    {sum.compared < FEWEST ? <span className="pr-4 font-sans text-xs text-muted-foreground">Too few</span> : <>
      <Pair before={fmtNum(sum.before)} after={fmtNum(sum.after)} moved={sum.moved} />
      <div className="pr-4 font-sans text-xs text-muted-foreground"><Fig>{fmtNum(Math.round(sum.expected))}</Fig> expected</div>
    </>}
  </TableCell>;
}

/** Shares of the keywords that moved. The figures stand beside it. */
function SearchBar({ up, down, keywords }: { up: number; down: number; keywords: number }) {
  const part = (n: number, color: string) => n > 0 && <span className="h-full" style={{ width: `${n / keywords * 100}%`, background: color }} />;
  return <span aria-hidden className="hidden h-2 w-36 shrink-0 gap-px bg-border md:flex xl:w-72">
    {part(up, "var(--viz-up)")}{part(down, "var(--viz-down)")}
  </span>;
}

export function ImpactKinds({ kinds, days, since, kind, onKind }: {
  kinds: ImpactKind[]; days: number; since?: string; kind: string; onKind: (kind: string) => void;
}) {
  const found = findings(kinds);
  return (
    <Section id="kinds" title="What each kind of change did"
      text="An arrow marks a move bigger than the usual ups and downs. Press a kind to see its changes.">
      {found.length > 0 && <p className="max-w-prose text-base text-pretty">
        {found.map((f, i) => <span key={i}>{f} </span>)}Nothing else moved more than usual.
      </p>}
      <Table aria-label="Results by kind of change">
        <TableHeader><TableRow>
          <TableHead>Change</TableHead>
          <TableHead numeric className="hidden sm:table-cell" hint={`${since ? "Since " + fmtDay(since) + ". " : ""}An upgrade or health fix counts once per template, at its latest date.`}>Made</TableHead>
          <TableHead className="sm:pl-8" hint="Keywords that moved, comparing up to three daily readings on each side. Changes with another listing edit within five days are left out.">
            <span className="sm:hidden">Search</span><span className="hidden sm:inline">Search keywords</span></TableHead>
          <TableHead numeric hint={`Totals over up to ${days} full days on each side. Expected is the pace of templates with no change over the same days. Changes close to another one are left out, and a kind needs five.`}>
            <span className="sm:hidden">Projects</span><span className="hidden sm:inline">New projects</span></TableHead>
          <TableHead numeric hint="Includes redeploys. Counted the same way as new projects.">
            <span className="sm:hidden">Deploys</span><span className="hidden sm:inline">Deployments</span></TableHead>
          <TableHead numeric className="hidden md:table-cell" hint="Templates scoring 75 or more, before and after">Healthy</TableHead>
        </TableRow></TableHeader>
        <TableBody>{kinds.map(k => {
          const { up, down, keywords } = k.search;
          const on = kind === k.kind;
          return <TableRow key={k.kind} data-open={on || undefined} className={on ? "bg-muted" : undefined}>
            <TableRowHead className="align-top">
              <button type="button" aria-pressed={on} onClick={() => onKind(k.kind)}
                className="-my-0.5 min-h-6 text-left font-medium text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                {kindLabel(k.kind)}
              </button>
              <div className="text-xs text-muted-foreground sm:hidden"><Fig>{k.changes}</Fig> made</div>
            </TableRowHead>
            <TableCell numeric className="hidden align-top sm:table-cell">{k.changes}</TableCell>
            <TableCell className="align-top sm:pl-8">
              {!keywords ? "—" : <div className="flex items-center gap-3">
                <SearchBar up={up} down={down} keywords={keywords} />
                <div>
                  <span className={k.search.moved ? "font-medium" : "text-muted-foreground"}>
                    <span className="whitespace-nowrap"><Fig>{up}</Fig> up,</span>{" "}
                    <span className="whitespace-nowrap"><Fig>{down}</Fig> down{k.search.moved !== 0 && <MoveMark moved={k.search.moved} />}</span>
                  </span>
                  <div className="text-xs text-muted-foreground">of <Fig>{fmtNum(keywords)}</Fig></div>
                </div>
              </div>}
            </TableCell>
            <Sum sum={k.newProjects} />
            <Sum sum={k.deployments} />
            <TableCell numeric className="hidden align-top md:table-cell">
              {k.health.compared < FEWEST ? <span className="pr-4 font-sans text-xs text-muted-foreground">Too few</span> : <>
                <Pair before={k.health.before} after={k.health.after} />
                <div className="pr-4 font-sans text-xs text-muted-foreground">of <Fig>{k.health.compared}</Fig></div>
              </>}
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </Section>
  );
}
