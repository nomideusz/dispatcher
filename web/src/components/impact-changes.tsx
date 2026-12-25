import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { Link } from "react-router";
import { kindList, Pair } from "~/components/impact-kinds";
import { Fig } from "~/components/page";
import { Table, TableBody, TableCell, TableHeader, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { fmtDay } from "~/lib/format";
import { type Entry, entryId, type Group } from "~/lib/impact-groups";
import { cn } from "~/lib/utils";
import type { ImpactChange, SearchMove } from "~/queries/impact";

const place = (p: number) => p ? "#" + p : "out";
const link = "font-medium text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring";

function Renamed({ event }: { event: ImpactChange }) {
  const renames = event.edits?.flatMap(e => e.name ?? []) ?? [];
  return renames.length > 0 && <span className="block text-xs text-muted-foreground">
    {renames[0].before} → <span className="text-foreground">{renames.at(-1)!.after}</span>
  </span>;
}

/** What the change was, with a rename spelled out. */
const What = ({ event }: { event: ImpactChange }) => <>{kindList(event.change)}<Renamed event={event} /></>;

function Move({ move }: { move: SearchMove }) {
  return <span className="flex items-baseline justify-between gap-2">
    <span className="min-w-0 wrap-anywhere">{move.query}</span>
    <Pair before={place(move.before)} after={place(move.after)} moved={move.moved} />
  </span>;
}

function SearchMoves({ event }: { event: ImpactChange }) {
  const s = event.search;
  if (!s?.total) return <span className="text-muted-foreground">—</span>;
  const moves = s.moves.filter(m => m.moved).slice(0, 2);
  const more = s.up + s.down - moves.length;
  if (!moves.length) return <span className="text-xs text-muted-foreground"><Fig>{s.total}</Fig> {s.total === 1 ? "keyword" : "keywords"}, steady</span>;
  return <div className="space-y-0.5">
    {moves.map(m => <Move key={m.query} move={m} />)}
    {more > 0 && <span className="text-xs text-muted-foreground"><Fig>{more}</Fig> more moved</span>}
  </div>;
}

function Compared({ event, window }: { event: ImpactChange; window: number }) {
  return <>
    <span className="tabular-nums">{event.days === window ? event.days + "d" : event.days + " of " + window + "d"}</span>
    {event.nearby?.map(n => <span key={n.date + n.change} className="block text-xs text-muted-foreground">
      also {kindList(n.change).toLowerCase()} {fmtDay(n.date)}
    </span>)}
  </>;
}

const SHORT = {
  running: "The days after are still being counted.",
  baseline: "The template has too few full days before the change.",
  gap: "A gap in the readings cuts the comparison.",
};

/** What the row leaves out: the full wording, every keyword and the source. */
export function ChangeDetail({ event, window }: { event: ImpactChange; window: number }) {
  const moves = event.search?.moves ?? [];
  const moved = moves.filter(m => m.moved);
  const steady = moves.filter(m => !m.moved);
  const notes = [...new Set([event.noteId, ...(event.edits ?? []).map(e => e.noteId)])].filter(Boolean);
  return <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
    <div className="space-y-3">
      {event.edits?.map((edit, i) => (["name", "description"] as const).map(field => edit[field] &&
        <dl key={i + field} className="grid grid-cols-[3.5rem_1fr] gap-x-2 gap-y-1 wrap-anywhere">
          <dt className="col-span-2 font-semibold">{field === "name" ? "Name" : "Description"}
            {edit.time && <span className="ml-2 text-xs font-normal text-muted-foreground">seen <Fig>{edit.time}</Fig> UTC</span>}</dt>
          {(["before", "after"] as const).map(side => <Fragment key={side}>
            <dt className="text-xs leading-5 text-muted-foreground">{side === "before" ? "Before" : "After"}</dt>
            <dd className="whitespace-pre-wrap">{edit[field]![side] || <em>Empty</em>}</dd>
          </Fragment>)}
        </dl>))}
      <p className="max-w-prose text-muted-foreground">
        {event.days > 0 ? <>Projects and deployments compare <Fig>{event.days}</Fig> full {event.days === 1 ? "day" : "days"} on each side, without the day itself. </>
          : "No full days to compare yet. "}
        {event.health && <span className="sm:hidden">Health went from <Fig>{Math.round(event.health.before)}</Fig> to <Fig>{Math.round(event.health.after)}</Fig>. </span>}
        {event.short && event.days < window && SHORT[event.short] + " "}
        {!!event.nearby?.length && <>Also changed: {event.nearby.map((n, i) => <span key={n.date + n.change}>{i > 0 && ", "}{kindList(n.change).toLowerCase()} <Fig>{fmtDay(n.date)}</Fig></span>)}. Either could be behind a move. </>}
        {(event.before?.shortGap || event.after?.shortGap) && "A sampling gap inside a day may hide a change that reversed."}
      </p>
      {notes.length > 0 && <p className="flex flex-wrap gap-x-4">{notes.map(id =>
        <Link key={id} className={link} to={"/research?open=note:" + id}>Research note <Fig>{id}</Fig></Link>)}</p>}
    </div>
    <div className="space-y-2">
      <h3 className="font-semibold">Search keywords</h3>
      {!moves.length && <p className="text-muted-foreground">No keyword was read on both sides of this day.</p>}
      {moved.length > 0 && <ul className="max-w-md">{moved.map(m =>
        <li key={m.query} className="border-b border-border/60 py-1 last:border-0"><Move move={m} /></li>)}</ul>}
      {steady.length > 0 && <p className="max-w-prose text-muted-foreground">
        Steady: {steady.map((m, i) => <span key={m.query}>{i > 0 && ", "}{m.query} <Fig>{place(m.after)}</Fig></span>)}
      </p>}
      {!!event.search?.unread?.length && <p className="text-muted-foreground">No longer searched: {event.search.unread.join(", ")}</p>}
    </div>
  </div>;
}

type SortKey = "template" | "change" | "date" | "search" | "newProjects" | "deployments" | "health" | "days";

function sortValue({ template, event }: Entry, key: SortKey) {
  switch (key) {
    case "template": return template.name;
    case "change": return event.change;
    case "date": return event.date;
    case "days": return event.days;
    case "search": return event.search?.total ? event.search.up - event.search.down : null;
    case "health": return event.health && event.health.after - event.health.before;
    default: {
      const before = event.before?.[key], after = event.after?.[key];
      return before != null && after != null ? after - before : null;
    }
  }
}

const FIRST = 10;

/** Search to Compared, the same in the list and inside an opened template. */
function resultHeads(head: (key: SortKey, label: ReactNode, props?: { numeric?: boolean; hint?: string; className?: string }) => ReactNode) {
  return <>
    {head("search", "Search", { className: "hidden md:table-cell md:pl-8", hint: "Position before and after. “Out” is outside the first 20 results. Sorts by keywords up minus keywords down." })}
    {head("newProjects", <><span className="sm:hidden">Projects</span><span className="hidden sm:inline">New projects</span></>,
      { numeric: true, hint: "Total before and after. Sorts by the difference." })}
    {head("deployments", <><span className="sm:hidden">Deploys</span><span className="hidden sm:inline">Deployments</span></>,
      { numeric: true, hint: "Total before and after, redeploys included. Sorts by the difference." })}
    {head("health", "Health", { numeric: true, className: "hidden sm:table-cell", hint: "Last score before and after" })}
    {head("days", "Compared", { numeric: true, className: "hidden pl-8 lg:table-cell", hint: "Full days on each side, and other changes within them" })}
  </>;
}

function ResultCells({ event, window }: { event: ImpactChange; window: number }) {
  const total = (key: "newProjects" | "deployments") => {
    const before = event.before?.[key], after = event.after?.[key];
    return before == null || after == null ? <span className="pr-4">—</span> : <Pair before={before} after={after} moved={event.moved[key]} />;
  };
  return <>
    <TableCell className="hidden md:table-cell md:w-56 md:pl-8 lg:w-72"><SearchMoves event={event} /></TableCell>
    <TableCell numeric>{total("newProjects")}</TableCell>
    <TableCell numeric>{total("deployments")}</TableCell>
    <TableCell numeric className="hidden sm:table-cell">{!event.health ? <span className="pr-4">—</span>
      : <Pair before={Math.round(event.health.before)} after={Math.round(event.health.after)} moved={event.moved.health} />}</TableCell>
    <TableCell className="hidden pl-8 text-right lg:table-cell"><Compared event={event} window={window} /></TableCell>
  </>;
}

/** Every change of an opened template. Pressing one shows its wording,
 * keywords and place on the chart below. */
export function TemplateChanges({ entries, selected, window, onSelect }: {
  entries: Entry[]; selected: string; window: number; onSelect: (entry: Entry) => void;
}) {
  const { rows, head } = useSort(entries, sortValue, "date", ["change"]);
  return <Table aria-label={"All changes to " + entries[0].template.name} className="[&_thead_button]:min-h-7 [&_thead_button]:items-center">
    {/* Not sticky: it would cover the list's own header. */}
    <TableHeader className="[&_th]:bg-background xl:[&_th]:static"><TableRow>
      {head("change", "Change", { className: "first:pl-2" })}
      {head("date", "Date", { className: "hidden sm:table-cell" })}
      {resultHeads(head)}
    </TableRow></TableHeader>
    <TableBody banded={false}>{rows.map(entry => {
      const { event } = entry;
      const on = entryId(entry) === selected;
      return <TableRow key={entryId(entry)} className={cn("align-top", on && "bg-muted")}>
        <TableRowHead className="w-full pl-2 first:pl-2 wrap-anywhere md:w-auto md:max-w-72 md:min-w-44">
          <button type="button" aria-pressed={on} onClick={() => onSelect(entry)}
            className={cn(link, "-my-0.5 min-h-6 py-0.5 text-left")}>
            {kindList(event.change)}<span className="sr-only">, {fmtDay(event.date)}</span>
          </button>
          <Renamed event={event} />
          <span className="block text-xs text-muted-foreground tabular-nums sm:hidden">{fmtDay(event.date)}</span>
          <div className="mt-1 md:hidden"><SearchMoves event={event} /></div>
        </TableRowHead>
        <TableCell className="hidden whitespace-nowrap tabular-nums sm:table-cell">{fmtDay(event.date)}</TableCell>
        <ResultCells event={event} window={window} />
      </TableRow>;
    })}</TableBody>
  </Table>;
}

export function ChangesTable({ groups, open, panel, onToggle, window, empty }: {
  groups: Group[];
  /** The code of the opened template. */
  open?: string; panel: ReactNode; onToggle: (group: Group) => void; window: number; empty: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const { rows, head } = useSort(groups, sortValue, "date", ["template", "change"]);
  // A row opened by a link shows even past the first rows.
  const visible = rows.filter((r, i) => all || i < FIRST || r.template.code === open);
  if (!visible.length) return <p className="text-sm">{empty}</p>;
  return <>
    <Table aria-label="Changed templates and what followed" className="[&_thead_button]:min-h-7 [&_thead_button]:items-center">
      <TableHeader><TableRow>
        {head("template", "Template")}
        {head("change", "Change", { className: "hidden lg:table-cell" })}
        {head("date", "Date", { className: "hidden sm:table-cell" })}
        {resultHeads(head)}
      </TableRow></TableHeader>
      <TableBody>{visible.map(group => {
        const { template, event } = group;
        const on = open === template.code;
        const more = template.changes.filter(c => c !== event).length;
        const others = more > 0 && <span className="block text-xs text-muted-foreground"><Fig>{more}</Fig> more {more === 1 ? "change" : "changes"}</span>;
        return <Fragment key={template.code}>
          <TableRow data-open={on || undefined} rule={on ? "none" : "bottom"} className={cn("scroll-mt-28 align-top", on && "bg-muted")}>
            <TableRowHead className="w-full wrap-anywhere md:w-auto md:max-w-64 md:min-w-44">
              <button type="button" className={cn(link, "-my-0.5 flex min-h-6 items-start gap-1 py-0.5 text-left")}
                aria-expanded={on} aria-controls={on ? "change-detail" : undefined} onClick={() => onToggle(group)}>
                <ChevronRight className={cn("mt-0.5 size-4 shrink-0", on && "rotate-90")} aria-hidden />
                <span>{template.name}<span className="sr-only">, {kindList(event.change)} {fmtDay(event.date)}</span></span>
              </button>
              <div className="pl-5 lg:hidden">
                <span className="text-xs text-muted-foreground tabular-nums sm:hidden">{fmtDay(event.date)} </span><What event={event} />{others}
              </div>
              <div className="mt-1 pl-5 md:hidden"><SearchMoves event={event} /></div>
            </TableRowHead>
            <TableCell className="hidden max-w-72 wrap-anywhere lg:table-cell"><What event={event} />{others}</TableCell>
            <TableCell className="hidden whitespace-nowrap tabular-nums sm:table-cell">{fmtDay(event.date)}</TableCell>
            <ResultCells event={event} window={window} />
          </TableRow>
          {on && <TableRow data-panel>
            <TableCell colSpan={8} className="bg-background py-4"><div id="change-detail">{panel}</div></TableCell>
          </TableRow>}
        </Fragment>;
      })}</TableBody>
    </Table>
    {rows.length > FIRST && <button type="button" className={cn(link, "min-h-7 text-sm")} aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? "Show fewer" : <>Show all <Fig>{rows.length}</Fig></>}
    </button>}
  </>;
}
