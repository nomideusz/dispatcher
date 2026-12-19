import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { DOCKET, DocketCell, Fig, Section } from "~/components/page";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableMeter, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { fmtAgo, fmtDay, fmtDayTime, fmtNum, fmtUsd, shortNames } from "~/lib/format";
import { cn } from "~/lib/utils";
import type { TimelineTemplate } from "~/queries/analytics";
import { type CandidateGroup, candidatesQuery, type MarketCopy, type MarketRival, useMarkCandidate } from "~/queries/candidates";

/** Databases, boilerplates and queues top the marketplace and are not apps
 * anyone pays kickback on for long. */
const PLUMBING = new Set(["Storage", "Starters", "Queues"]);
const monthFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

type View = "shortlist" | "market" | "behind" | "skip";

type SortKey = "app" | "recent" | "active" | "rivals" | "leader" | "newest";
/** Recent projects a row stands for: under Ours behind, an app of ours
 * carries its look-alikes' too, so n8n is one row, not nine. */
const recentOf = (g: CandidateGroup, view: View) => g.recent + (view === "behind" ? g.similarRecent : 0);
const sortValue = (view: View) => (g: CandidateGroup, key: SortKey) =>
  ({
    app: (g.leader.name || g.key).toLowerCase(),
    recent: recentOf(g, view),
    active: g.active,
    rivals: g.rivals,
    leader: g.leader.name ? g.leader.health : null,
    newest: g.newest,
  })[key];

/** What people deploy on Railway, one row per app, against what we publish:
 * a shortlist to build from, the market to find more, and our own
 * templates that have no rival at all. */
export function Candidates({ templates }: { templates: TimelineTemplate[] }) {
  const q = useQuery(candidatesQuery);
  // Unset until picked: opens on the shortlist, or on Market while nothing
  // is shortlisted. The first move pins it, so shortlisting the first app
  // doesn't jump the page to Shortlist.
  const [view, setView] = useState<View | null>(null);
  const [search, setSearch] = useState("");
  const [hidePlumbing, setHidePlumbing] = useState(true);
  const [hideOurs, setHideOurs] = useState(true);
  // The last move between views, so a misplaced Remove or Skip is one press
  // to take back: the row leaves the view, and its own status line with it.
  const [undo, setUndo] = useState<{ before: CandidateGroup; done: string } | null>(null);
  const mark = useMarkCandidate();

  const groups = q.data?.groups ?? [];
  const inView = (g: CandidateGroup, v: View) => {
    // Apps we publish (or something like them) where others take most of
    // the recent projects: a listing to fix is cheaper than a template to build.
    if (v === "behind") return g.ours.length > 0 && g.ourRecent * 2 < recentOf(g, v);
    if (v !== "market") return g.status === v;
    if (g.status) return false;
    if (hidePlumbing && PLUMBING.has(g.category)) return false;
    if (hideOurs && (g.ours.length > 0 || g.similar)) return false;
    return true;
  };
  const counts = {
    shortlist: groups.filter((g) => inView(g, "shortlist")).length,
    market: groups.filter((g) => inView(g, "market")).length,
    behind: groups.filter((g) => inView(g, "behind")).length,
    skip: groups.filter((g) => inView(g, "skip")).length,
  };
  const current: View = view ?? (counts.shortlist > 0 ? "shortlist" : "market");
  const needle = search.trim().toLowerCase();
  const { rows, head } = useSort(
    groups.filter((g) => inView(g, current) && (!needle || g.key.includes(needle) || g.leader.name.toLowerCase().includes(needle))),
    sortValue(current),
    "recent",
    ["app"],
  );
  const maxRecent = Math.max(1, ...rows.map((g) => recentOf(g, current)));
  // Market hides apps we have by default, which would leave "We have" a
  // column of dashes.
  const third =
    current === "market" ? (hideOurs ? null : "We have") : current === "behind" ? "We get" : "Note";

  if (q.isPending) return <Skeleton className="h-64 w-full" />;
  if (q.isError) {
    return (
      <p role="alert" className="flex items-center gap-2 text-sm text-(--viz-critical)">
        Couldn&apos;t load Railway&apos;s marketplace.
        <Button size="xs" variant="ghost" disabled={q.isFetching} onClick={() => q.refetch()}>
          {q.isFetching ? "Loading…" : "Try again"}
        </Button>
      </p>
    );
  }
  if (!q.data.fetchedAt) {
    return <p className="text-sm text-muted-foreground">Railway&apos;s marketplace hasn&apos;t been read yet. It&apos;s read daily at 06:20 UTC and on startup.</p>;
  }

  return (
    <>
      <Section
        id="apps"
        title="Apps on Railway"
        text={`What people deploy, one row per app, from Railway's marketplace read ${fmtAgo(q.data.fetchedAt, new Date().toISOString())} ago. Ours behind: apps we publish where others take most of the recent projects.`}
      >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Candidates view" className="flex gap-1">
          {(
            [
              ["shortlist", "Shortlist", counts.shortlist],
              ["market", "Market", counts.market],
              ["behind", "Ours behind", counts.behind],
              ["skip", "Skipped", counts.skip],
            ] as const
          ).map(([v, label, n]) => (
            <Button
              key={v}
              size="xs"
              aria-pressed={current === v}
              variant={current === v ? "secondary" : "ghost"}
              onClick={() => setView(v)}
            >
              {label}
              <span className="tabular-nums text-muted-foreground">{fmtNum(n)}</span>
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          {current === "market" && (
            <>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={hidePlumbing} onChange={(e) => setHidePlumbing(e.target.checked)} />
                Hide databases and starters
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={hideOurs} onChange={(e) => setHideOurs(e.target.checked)} />
                Hide apps we have
              </label>
            </>
          )}
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search apps"
            aria-label="Search apps"
            className="h-7 w-40 border bg-background px-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </div>

      {undo && (
        <p role="status" className="text-xs text-muted-foreground">
          {undo.done}{" "}
          <button
            type="button"
            className="cursor-pointer text-primary underline underline-offset-3 disabled:opacity-50"
            disabled={mark.isPending}
            onClick={() =>
              mark.mutate({ key: undo.before.key, status: undo.before.status, note: undo.before.note }, { onSuccess: () => setUndo(null) })
            }
          >
            Undo
          </button>
          {mark.isError && <span className="text-(--viz-critical)"> Not undone, try again.</span>}
        </p>
      )}
      <Table rows={rows.length} limit={50} className="min-w-[56rem]">
        <TableHeader>
          <TableRow>
            {head("app", "App")}
            {head("recent", "Recent projects", {
              hint: `Projects made in the last 90 days. ${current === "behind" ? "Look-alike apps (n8n with postgres, simple n8n) count in the app's row" : "Same-name templates count as one app"}`,
            })}
            {head("active", "Active projects", { numeric: true, hint: "Projects still up, over all the app's templates" })}
            {head("rivals", "Templates", { numeric: true, hint: "Other creators' templates of this app" })}
            {head("leader", "Leading template", { hint: "Its creator and age; deploy health shows when under 70%. Sorted by health" })}
            {head("newest", "Newest", { numeric: true, hint: "When the latest template of this app went up" })}
            {third && <TableHead>{third}</TableHead>}
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((g) => (
            <CandidateRow key={g.key} g={g} view={current} third={!!third} maxRecent={maxRecent} onMove={(done) => (setView(current), setUndo({ before: g, done }))} />
          ))}
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={third ? 8 : 7} className="py-6 text-center text-muted-foreground">
                {current === "shortlist" ? "Nothing shortlisted. Pick from Market." : "No apps match."}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      </Section>

      <Originals groups={groups} templates={templates} />
    </>
  );
}

function CandidateRow({
  g,
  view,
  third,
  maxRecent,
  onMove,
}: {
  g: CandidateGroup;
  view: View;
  /** Whether the row has the We have / We get / Note column. */
  third: boolean;
  maxRecent: number;
  /** Called once a move to another view saved, with what was done. */
  onMove: (done: string) => void;
}) {
  const mark = useMarkCandidate();
  const set = (status: CandidateGroup["status"], note = g.note) => mark.mutate({ key: g.key, status, note });
  const l = g.leader;
  const app = l.name || g.key;
  const move = (status: CandidateGroup["status"], done: string) =>
    mark.mutate({ key: g.key, status, note: g.note }, { onSuccess: () => onMove(done) });
  const weak = l.health != null && l.health < 70;
  return (
    <TableRow>
      <TableRowHead className="max-w-60">
        {l.code ? (
          <a
            href={`https://railway.com/deploy/${l.code}`}
            target="_blank"
            rel="noreferrer"
            className="block truncate font-medium hover:underline"
            title={l.name}
          >
            {l.name}
          </a>
        ) : (
          <div className="truncate font-medium">{g.key}</div>
        )}
        <div className="truncate text-xs text-muted-foreground">
          {g.key}
          {g.category && g.category !== "Other" ? ` · ${g.category}` : ""}
        </div>
      </TableRowHead>
      <TableCell>
        <div className="flex items-center gap-2">
          <span className="w-12 text-right tabular-nums">{fmtNum(recentOf(g, view))}</span>
          <TableMeter value={recentOf(g, view) / maxRecent} color="var(--chart-3)" className="w-24" />
        </div>
      </TableCell>
      <TableCell numeric>{fmtNum(g.active)}</TableCell>
      <TableCell numeric className="text-muted-foreground">{fmtNum(g.rivals)}</TableCell>
      <TableCell className="max-w-56 text-xs whitespace-nowrap text-muted-foreground">
        {l.name ? (
          <div className="truncate">
            <div className="truncate text-foreground">{l.creator || "unknown creator"}</div>
            since {monthFmt.format(new Date(l.createdAt))}
            {weak && (
              <span className="font-medium text-(--viz-caution)">
                {" "}· health <Fig>{Math.round(l.health!)}%</Fig>
              </span>
            )}
          </div>
        ) : (
          "Only ours"
        )}
      </TableCell>
      <TableCell numeric className="text-xs text-muted-foreground">{fmtDay(g.newest)}</TableCell>
      {third && (
      <TableCell className="max-w-64 text-xs text-muted-foreground">
        {view === "market" ? (
          g.ours.length > 0 ? "Yes" : (g.similar ?? "—")
        ) : view === "behind" ? (
          <>
            <span className="tabular-nums text-foreground">{fmtNum(g.ourRecent)}</span> of {fmtNum(recentOf(g, view))}
            {g.similarRecent > 0 && <div className="truncate">{fmtNum(g.similarRecent)} from look-alike apps</div>}
          </>
        ) : (
          // Grows to its text, so a long note reads in full.
          <textarea
            rows={1}
            defaultValue={g.note}
            aria-label={`Note on ${g.key}`}
            placeholder="Add a note"
            onBlur={(e) => e.target.value.trim() !== g.note && set(g.status, e.target.value)}
            className="field-sizing-content block w-full min-w-40 resize-none border-b border-dashed border-border bg-transparent px-1 py-0.5 text-foreground outline-none placeholder:text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
        {(view === "shortlist" || view === "skip") && (
          <span role="status" className={cn("block", mark.isError && "text-(--viz-critical)")}>
            {mark.isPending ? "Saving…" : mark.isError ? "Not saved, try again" : mark.isSuccess ? "Saved" : ""}
          </span>
        )}
      </TableCell>
      )}
      <TableCell className="text-right whitespace-nowrap">
        {view === "shortlist" ? (
          <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={mark.isPending} aria-label={`Remove ${app} from the shortlist`} onClick={() => move("", `Removed ${app} from the shortlist.`)}>
            Remove
          </Button>
        ) : view === "skip" ? (
          <Button size="xs" variant="ghost" disabled={mark.isPending} aria-label={`Unskip ${app}`} onClick={() => move("", `Moved ${app} back to Market.`)}>
            Unskip
          </Button>
        ) : view === "behind" ? null : (
          <>
            <Button size="xs" variant="ghost" disabled={mark.isPending} aria-label={`Shortlist ${app}`} onClick={() => move("shortlist", `Shortlisted ${app}.`)}>
              Shortlist
            </Button>
            <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={mark.isPending} aria-label={`Skip ${app}`} onClick={() => move("skip", `Skipped ${app}.`)}>
              Skip
            </Button>
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

/** Our templates nobody else publishes against the ones in a crowded app:
 * the case for building something new (Laya was the first decision API on
 * Railway) instead of the hundredth copy of an app. */
function Originals({ groups, templates }: { groups: CandidateGroup[]; templates: TimelineTemplate[] }) {
  const stats = useMemo(() => {
    const alone = new Set(groups.filter((g) => g.ours.length > 0 && g.rivals === 0).flatMap((g) => g.ours));
    // Counts, not a per-active-project ratio: a handful of originals earn
    // almost all of it, so a ratio swings on one template's month.
    const tally = (ts: TimelineTemplate[]) => ({
      n: ts.length,
      earning: ts.filter((t) => (t.earned30d ?? 0) > 0).length,
      earned: ts.reduce((s, t) => s + (t.earned30d ?? 0), 0),
    });
    const mine = templates.filter((t) => alone.has(t.templateId));
    const rest = templates.filter((t) => !alone.has(t.templateId));
    const name = shortNames(templates.map((t) => t.name));
    const earners = mine
      .filter((t) => (t.earned30d ?? 0) > 0)
      .sort((a, b) => (b.earned30d ?? 0) - (a.earned30d ?? 0))
      .map((t) => `${name(t.name)} ${fmtUsd(t.earned30d ?? 0)}`);
    return { alone: tally(mine), rest: tally(rest), earners };
  }, [groups, templates]);
  const { alone, rest, earners } = stats;
  if (alone.n === 0) return null;

  return (
    <Section
      id="originals"
      title="Originals"
      text="Our templates of apps no one else publishes on Railway. Market data only covers apps already here; an original has no leader to beat."
    >
      <div className={cn(DOCKET, "grid-cols-2 sm:max-w-xl")}>
        <DocketCell label="Alone on Railway" value={fmtNum(alone.n)} small>
          of our <Fig>{fmtNum(alone.n + rest.n)}</Fig> templates
        </DocketCell>
        <DocketCell label="Earning, 30 days" value={`${fmtNum(alone.earning)} of ${fmtNum(alone.n)}`} small>
          <Fig>{fmtUsd(alone.earned)}</Fig> total · with rivals: <Fig>{fmtNum(rest.earning)}</Fig> of{" "}
          <Fig>{fmtNum(rest.n)}</Fig>
        </DocketCell>
      </div>
      {earners.length > 0 && (
        <p className="text-sm">
          Earning: {earners.slice(0, 5).join(" · ")}
          {earners.length > 5 ? ` · +${earners.length - 5} more` : ""}
        </p>
      )}
    </Section>
  );
}

const copyLink = "inline-block min-h-6 font-medium text-primary underline underline-offset-3 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2";
const listingUrl = (code: string) => `https://railway.com/deploy/${encodeURIComponent(code)}`;

export function Copies({ copies, suspected }: { copies: MarketCopy[]; suspected: MarketCopy[] }) {
  if (!copies.length && !suspected.length) {
    return <p className="text-sm">No direct reuse or suspected copies in this check.</p>;
  }
  return (
    <div className="space-y-6">
      <CopyList rows={copies} direct />
      <CopyList rows={suspected} />
    </div>
  );
}

function CopyList({ rows, direct = false }: { rows: MarketCopy[]; direct?: boolean }) {
  if (!rows.length) return null;
  const active = rows.reduce((sum, row) => sum + row.activeProjects, 0);
  return (
    <div>
      <h3 className="flex flex-wrap items-baseline gap-x-3 font-semibold">
        {direct ? "Direct reuse" : "Suspected copies"}
        <span className="text-sm font-normal text-muted-foreground">
          <Fig>{fmtNum(rows.length)}</Fig> {rows.length === 1 ? "listing" : "listings"} ·{" "}
          <Fig>{fmtNum(active)}</Fig> active {active === 1 ? "project" : "projects"}
        </span>
      </h3>
      <p className="mb-1 text-sm text-muted-foreground">
        {direct
          ? "These listings use our repositories or images. A fixed tag can keep an older build in use."
          : "Compare these newer listings with ours. Matching settings or README text alone can’t prove copying."}
      </p>
      <ul className="divide-y border-y text-sm">
        {rows.map((c) => (
          <li key={c.id} className="grid items-baseline gap-x-4 gap-y-1 py-2 wrap-anywhere md:grid-cols-12">
            <div className="md:col-span-4">
              <a href={listingUrl(c.code)} target="_blank" rel="noreferrer" className={copyLink}>{c.name || c.code}</a>
              <span className="ml-2 text-muted-foreground">by {c.creator || "unknown creator"}</span>
              <div className="text-xs text-muted-foreground">
                Created <Fig>{fmtDayTime(c.createdAt)} UTC</Fig>
              </div>
            </div>
            <div className="md:col-span-6">
              {direct ? (
                (c.sources ?? [c.repo]).map((source) => <div className="tabular-nums" key={source}>{source}</div>)
              ) : (
                <div>
                  {c.sameReadme && "Same README text"}
                  {c.variables && <><Fig>{c.variables}</Fig> matching variable names · <Fig>{c.defaults}</Fig> identical defaults</>}
                  {c.readmeRepo && <> · README cites <Fig>{c.readmeRepo}</Fig></>}
                </div>
              )}
              {c.original && (
                <div className="text-xs text-muted-foreground">
                  Ours · <a href={listingUrl(c.original)} target="_blank" rel="noreferrer" className={cn(copyLink, "tabular-nums")}>{c.original}</a>
                  {direct && c.ourSources?.map((source) => (
                    <span key={source}> · {c.sources?.includes(source) ? "same source" : <Fig>{source}</Fig>}</span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex gap-x-3 text-muted-foreground md:col-span-2 md:flex-col md:text-right">
              <span className="text-foreground"><Fig>{fmtNum(c.activeProjects)}</Fig> active</span>
              <span><Fig>{fmtNum(c.recentProjects)}</Fig> recent</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Listings of a rival shown before "+N more". */
const RIVAL_SHOWN = 8;

/** Creators publishing apps we publish, from the last 14 days of the market
 * read: a burst on our keywords shows here the morning after. */
export function Rivals() {
  const { data } = useQuery(candidatesQuery);
  const rivals: MarketRival[] = data?.rivals ?? [];
  return (
    <Section
      id="rivals"
      title="Rivals"
      text="Creators who published two or more templates of apps we publish in the 14 days before the market read, most overlap first."
    >
      {rivals.length === 0 ? (
        <p className="text-sm text-muted-foreground">No creator published two or more of our apps in those 14 days.</p>
      ) : (
        <ul className="space-y-4">
          {rivals.map((r) => (
            <li key={r.creator} className="space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{r.creator}</span>
                <span className="text-xs text-muted-foreground">
                  {fmtNum(r.listings.length)} of our apps · {fmtNum(r.new)} new templates in all · most in a day{" "}
                  <span className={cn(r.busiest > 3 && "font-medium text-(--viz-caution)")}>
                    {fmtNum(r.busiest)} on {fmtDay(r.busiestDay)}
                  </span>
                </span>
              </div>
              <p className="text-sm">
                {r.listings.slice(0, RIVAL_SHOWN).map((l, i) => (
                  <span key={l.code}>
                    {i > 0 && " · "}
                    <a href={`https://railway.com/deploy/${l.code}`} target="_blank" rel="noreferrer" className="hover:underline">
                      {l.name}
                    </a>
                    <span className="text-xs text-muted-foreground">
                      {" "}
                      ({l.ours}, {fmtDay(l.createdAt)}
                      {l.health != null ? `, health ${Math.round(l.health)}` : ""})
                    </span>
                  </span>
                ))}
                {r.listings.length > RIVAL_SHOWN && (
                  <span className="text-xs text-muted-foreground"> · +{fmtNum(r.listings.length - RIVAL_SHOWN)} more</span>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
