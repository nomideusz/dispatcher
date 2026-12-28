import { Tabs } from "@base-ui/react/tabs";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Fig, PageHeader, useUrlState } from "~/components/page";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHeader, TableRow, TableRowHead, TableSortHead } from "~/components/ui/table";
import { HEALTH_FLOOR } from "~/lib/catalog";
import { fmtDay, fmtDayTime, fmtNum } from "~/lib/format";
import { type Popular, type PopularTemplate, popularQuery } from "~/queries/popular";
import type { Route } from "./+types/popular";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Popular templates · Dispatcher" }];
}

const sortKeys = [
  "rank", "previousRank", "name", "creator", "category", "health",
  "recentProjects", "previousRecentProjects", "recentProjectsChange",
] as const;
type SortKey = (typeof sortKeys)[number];
const defaultSort = "-recentProjects";

export default function PopularPage() {
  const [params, set] = useUrlState();
  const category = params.get("category") ?? "";
  const q = params.get("q") ?? "";
  const page = Number(params.get("page"));
  const requestedSort = params.get("sort") ?? defaultSort;
  const sort = sortKeys.includes(requestedSort.replace(/^-/, "") as SortKey) ? requestedSort : defaultSort;
  const [search, setSearch] = useState(q);
  const results = useRef<HTMLDivElement>(null);
  const { data, isPending, isError, isFetching, isPlaceholderData, refetch } = useQuery(
    popularQuery(category, q, Number.isSafeInteger(page) && page > 0 ? page : 1, sort),
  );

  // Follow links back to a different search on the same route.
  useEffect(() => setSearch(q), [q]);

  useEffect(() => {
    if (search === q) return;
    const timer = setTimeout(() => set({ q: search || null, page: null }), 250);
    return () => clearTimeout(timer);
  }, [search, q]);

  function changePage(next: number) {
    set({ page: next === 1 ? null : String(next) });
    results.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function changeSort(next: string) {
    set({ sort: next === defaultSort ? null : next, page: null });
    // A sticky header can be clicked far down the page.
    if (results.current && results.current.getBoundingClientRect().top < 0) results.current.scrollIntoView();
  }

  const categories = data?.categories ?? [];
  const tabs = [{ category: "", count: categories.reduce((n, c) => n + c.count, 0) }, ...categories];
  const known = tabs.some((tab) => tab.category === category);

  return (
    <main className="viz shell space-y-3 py-4 sm:space-y-5 sm:py-6">
      <PageHeader
        title="Popular templates"
        sub={`Ranked by projects created in the last 90 days.${data?.previousDay ? ` Previous ranks and counts are from ${fmtDay(data.previousDay)}.` : ""}`}
      >
        {data?.fetchedAt && (
          <p className="text-sm text-muted-foreground">
            Railway data as of <time dateTime={data.fetchedAt} className="tabular-nums">{fmtDayTime(data.fetchedAt)} UTC</time>
          </p>
        )}
      </PageHeader>

      {isPending && <Skeleton role="status" aria-label="Loading popular templates" className="h-96 w-full" />}
      {isError && (
        <p role="alert" className="flex items-center gap-2 text-sm text-(--viz-critical)">
          Couldn&apos;t load Railway&apos;s marketplace.
          <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>
            {isFetching ? "Loading…" : "Try again"}
          </Button>
        </p>
      )}
      {data && !data.fetchedAt && (
        <p className="text-sm text-muted-foreground">
          Waiting for the first marketplace snapshot. Dispatcher checks Railway daily at 06:20 UTC.
        </p>
      )}
      {data?.fetchedAt && (
        <Tabs.Root
          value={known ? category : null}
          onValueChange={(value) => set({ category: value || null, page: null })}
          className="space-y-3 sm:space-y-4"
        >
          <Tabs.List aria-label="Railway categories" className="flex flex-wrap gap-0.5 border bg-muted p-0.5">
            {tabs.map((tab) => (
              <Tabs.Tab
                key={tab.category}
                value={tab.category}
                className="flex h-8 cursor-pointer items-center justify-center gap-1.5 px-2 text-sm font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-foreground aria-selected:text-background pointer-coarse:h-11"
              >
                {tab.category || "All"}
                <span className="hidden text-xs font-normal tabular-nums lg:inline">{fmtNum(tab.count)}</span>
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="search"
              aria-label="Find a template or creator"
              placeholder="Find a template or creator"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 w-full border border-input bg-background px-3 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:w-72 sm:text-sm"
            />
            {data.total > 0 && <Pager data={data} onPage={changePage} pending={isPlaceholderData} />}
          </div>
          <div ref={results} tabIndex={-1} className="scroll-mt-14 outline-none" aria-busy={isPlaceholderData}>
            {isPlaceholderData && data.total === 0 ? (
              <Skeleton role="status" aria-label="Loading popular templates" className="h-96 w-full" />
            ) : !known ? (
              <p role="status" className="text-sm">
                Railway no longer lists this category.{" "}
                <Button variant="link" onClick={() => set({ category: null, page: null })}>View all categories</Button>
              </p>
            ) : (
              <Tabs.Panel key={category} value={category} className="space-y-3 outline-none focus-visible:ring-2 focus-visible:ring-ring max-[380px]:[&>[data-slot=table-box]]:-mx-2">
                {data.total === 0 ? (
                  <p role="status" className="text-sm">
                    No matching templates{category && ` in ${category}`}.
                    <Button variant="link" onClick={() => setSearch("")}>Clear search</Button>
                  </p>
                ) : (
                  <Rankings templates={data.templates} sort={sort} onSort={changeSort} pending={isPlaceholderData} />
                )}
                {!isPlaceholderData && data.total > data.pageSize && <Pager data={data} onPage={changePage} />}
              </Tabs.Panel>
            )}
          </div>
        </Tabs.Root>
      )}
    </main>
  );
}

function Pager({ data, onPage, pending }: { data: Popular; onPage: (page: number) => void; pending?: boolean }) {
  const { page, pageSize, total, templates } = data;
  const start = (page - 1) * pageSize;
  return (
    <div inert={pending} className="flex items-center justify-end gap-3 text-sm text-muted-foreground max-sm:w-full max-sm:justify-between inert:invisible">
      <span role="status">
        {total > pageSize ? (
          <><Fig>{fmtNum(start + 1)}–{fmtNum(start + templates.length)}</Fig> of <Fig>{fmtNum(total)}</Fig></>
        ) : (
          <><Fig>{fmtNum(total)}</Fig> {total === 1 ? "template" : "templates"}</>
        )}
      </span>
      {total > pageSize && (
        <div className="flex gap-1 text-foreground">
          <Button variant="outline" size="sm" disabled={page === 1} onClick={() => onPage(page - 1)}>
            <ChevronLeft /> Previous
          </Button>
          <Button variant="outline" size="sm" disabled={start + templates.length >= total} onClick={() => onPage(page + 1)}>
            Next <ChevronRight />
          </Button>
        </div>
      )}
    </div>
  );
}

function PreviousRank({ template: { rank, previousRank } }: { template: PopularTemplate }) {
  if (previousRank == null) return <span aria-label="No previous rank">—</span>;
  const change = previousRank - rank;
  const Arrow = change > 0 ? ArrowUp : ArrowDown;
  const movement = change === 0 ? "Unchanged" : `${change > 0 ? "Up" : "Down"} ${fmtNum(Math.abs(change))}`;
  return (
    <span className="inline-flex items-center gap-1 align-middle tabular-nums" title={movement}>
      {change !== 0 && <Arrow aria-hidden className="size-3.5" />}
      {fmtNum(previousRank)}
      <span className="sr-only">, {movement}</span>
    </span>
  );
}

function ProjectChange({ change }: { change: number | null }) {
  if (change == null) return <span className="text-muted-foreground">—</span>;
  if (change === 0) return <span className="text-muted-foreground">0</span>;
  return (
    <span className={change > 0 ? "text-(--viz-up)" : "text-(--viz-down)"}>
      {change > 0 ? "+" : "−"}{fmtNum(Math.abs(change))}
    </span>
  );
}

function Rankings({ templates, sort, onSort, pending }: {
  templates: PopularTemplate[];
  sort: string;
  onSort: (sort: string) => void;
  pending: boolean;
}) {
  function head(key: SortKey, label: React.ReactNode, className?: string, hint?: string) {
    const numeric = key === "health" || key === "recentProjects" || key === "previousRecentProjects" || key === "recentProjectsChange";
    const direction = sort === key ? "ascending" : sort === `-${key}` ? "descending" : undefined;
    const desc = direction ? direction === "ascending" : numeric;
    return (
      <TableSortHead
        numeric={numeric}
        className={className}
        hint={hint}
        sort={direction}
        onSort={() => onSort(desc ? `-${key}` : key)}
      >
        {label}
      </TableSortHead>
    );
  }

  return (
    <Table className="table-fixed">
      <caption className="sr-only">Railway templates ranked by recent projects. Equal counts share a rank. Searching and sorting keep the rank in the selected category.</caption>
      <TableHeader className="pointer-coarse:[&_button]:py-2">
        <TableRow>
          {head("rank", "Rank", "w-11 text-right sm:w-12", "Position by recent projects in this tab. Tied templates share a rank.")}
          {head("previousRank", "Prev. rank", "hidden w-22 text-right sm:table-cell", "Previous rank in this tab. Arrows show how the current rank moved. A dash means no prior rank.")}
          {head("name", "Template", "max-sm:pl-1.5")}
          {head("creator", "Creator", "hidden w-1/6 lg:table-cell")}
          {head("category", "Category", "hidden w-1/8 lg:table-cell")}
          {head("health", "Health", "w-14 max-sm:pl-1 sm:w-20", "Deploy health. Dash = unscored.")}
          {head("recentProjects", <>Recent{" "}<br className="xl:hidden" />projects</>, "w-17 max-sm:pl-1 sm:w-22 xl:w-32")}
          {head("previousRecentProjects", <>Previous{" "}<br className="xl:hidden" />count</>, "hidden w-23 md:table-cell xl:w-32", "Recent projects in the previous snapshot, even if the category changed.")}
          {head("recentProjectsChange", <>Net{" "}<br className="xl:hidden" />change</>, "w-15 max-sm:pl-1 sm:w-21 xl:w-28", "Change in the 90-day count. Older projects can leave the window as new ones enter. A dash means no previous count.")}
        </TableRow>
      </TableHeader>
      <TableBody>
        {pending ? (
          <TableRow>
            <TableCell colSpan={9}><Skeleton role="status" aria-label="Loading popular templates" className="h-96 w-full" /></TableCell>
          </TableRow>
        ) : templates.map((t) => (
          <TableRow key={t.id} className={t.ours ? "*:bg-chart-3/15" : undefined}>
            <TableCell numeric className="text-muted-foreground">
              {fmtNum(t.rank)}
              {t.ours && (
                <span className="mt-0.5 ml-auto block w-fit bg-foreground px-1 font-sans text-xs font-semibold text-background">
                  Ours
                </span>
              )}
            </TableCell>
            <TableCell numeric className="hidden text-muted-foreground sm:table-cell">
              <PreviousRank template={t} />
            </TableCell>
            <TableRowHead className="wrap-anywhere max-sm:pl-1.5">
              <a
                href={`https://railway.com/deploy/${encodeURIComponent(t.code)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex max-w-full items-start gap-0.5 align-top font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t.name || <code className="tabular-nums">{t.code}</code>}
                <ArrowUpRight aria-hidden className="mt-0.5 size-3.5 shrink-0 max-[360px]:hidden" />
              </a>
              <span className="block text-xs text-muted-foreground lg:hidden">
                {t.category}{t.creator && ` · ${t.creator}`}
              </span>
              <span className="block text-xs text-muted-foreground sm:hidden">
                Prev. rank <PreviousRank template={t} />
              </span>
              {t.description && <span className="hidden truncate text-xs text-muted-foreground md:block" title={t.description}>{t.description}</span>}
            </TableRowHead>
            <TableCell className="hidden wrap-anywhere lg:table-cell">{t.creator || "—"}</TableCell>
            <TableCell className="hidden wrap-anywhere lg:table-cell">{t.category}</TableCell>
            <TableCell numeric className="max-sm:pl-1">
              {t.health == null ? (
                <><span aria-hidden className="text-muted-foreground">—</span><span className="sr-only">Unscored</span></>
              ) : (
                <span className={t.health < HEALTH_FLOOR ? "text-(--viz-critical)" : undefined}>{Math.round(t.health)}%</span>
              )}
            </TableCell>
            <TableCell numeric className="max-sm:pl-1">
              <span className="font-semibold">{fmtNum(t.recentProjects)}</span>
              <span className="block text-xs text-muted-foreground md:hidden">
                <span className="font-sans">was </span>{t.previousRecentProjects == null ? "—" : fmtNum(t.previousRecentProjects)}
              </span>
            </TableCell>
            <TableCell numeric className="hidden text-muted-foreground md:table-cell">
              {t.previousRecentProjects == null ? "—" : fmtNum(t.previousRecentProjects)}
            </TableCell>
            <TableCell numeric className="font-medium max-sm:pl-1">
              <ProjectChange change={t.recentProjectsChange} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
