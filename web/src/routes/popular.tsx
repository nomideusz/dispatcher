import { Tabs } from "@base-ui/react/tabs";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronLeft, ChevronRight, CodeXml } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Fig, PageHeader, useUrlState } from "~/components/page";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead, TableSortHead } from "~/components/ui/table";
import { HEALTH_FLOOR } from "~/lib/catalog";
import { fmtDay, fmtDayTime, fmtNum } from "~/lib/format";
import { type Popular, type PopularTemplate, popularQuery } from "~/queries/popular";
import type { Route } from "./+types/popular";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Popular templates · Dispatcher" }];
}

const sortKeys = [
  "rank", "previousRank", "name", "creator", "category", "categoryRank", "health",
  "recentProjects", "previousRecentProjects", "recentProjectsChange",
] as const;
type SortKey = (typeof sortKeys)[number];
const defaultSort = "-recentProjects";

export default function PopularPage() {
  const [params, set] = useUrlState();
  const category = params.get("category") ?? "";
  const q = params.get("q") ?? "";
  const language = params.get("language") ?? "";
  const ours = params.get("ours") === "1";
  const railway = params.get("source") === "railway";
  const page = Number(params.get("page"));
  const requestedSort = params.get("sort") ?? defaultSort;
  const sort = sortKeys.includes(requestedSort.replace(/^-/, "") as SortKey) ? requestedSort : defaultSort;
  const [search, setSearch] = useState(q);
  const results = useRef<HTMLDivElement>(null);
  const { data, isPending, isError, isFetching, isPlaceholderData, refetch } = useQuery(
    popularQuery({
      category, q, language, ours: ours ? "1" : "", source: railway ? "railway" : "",
      page: Number.isSafeInteger(page) && page > 0 ? page : 1, sort,
    }),
  );

  // Follow links back to a different search on the same route.
  useEffect(() => setSearch(q), [q]);

  useEffect(() => {
    if (search === q) return;
    const timer = setTimeout(() => set({ q: search || null, source: null, page: null }), 250);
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
  const selectedLanguage = data?.languages.find((l) => l.language.toLowerCase() === language.toLowerCase());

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
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <input
              type="search"
              aria-label="Find a template or creator"
              placeholder="Find a template or creator"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 w-full border border-input bg-background px-3 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:w-60 sm:text-sm"
            />
            <select
              aria-label="Detected language"
              value={selectedLanguage?.language ?? language}
              onChange={(e) => set({ language: e.target.value || null, page: null })}
              className="h-9 min-w-0 flex-[1_0_10rem] cursor-pointer border border-input bg-background px-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-52 sm:flex-none sm:text-sm"
            >
              <option value="">All languages</option>
              <option value="none">None reported</option>
              {language && language !== "none" && !selectedLanguage && <option value={language}>{language} (0)</option>}
              {data.languages.map((l) => <option key={l.language} value={l.language}>{l.language} ({fmtNum(l.count)})</option>)}
            </select>
            <label className="flex h-9 cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={ours}
                onChange={(e) => set({ ours: e.target.checked ? "1" : null, page: null })}
                className="size-4 accent-primary focus-visible:ring-2 focus-visible:ring-ring"
              />
              Ours only
            </label>
            {data.search.length > 0 && (
              <div role="group" aria-label="Match source" className="flex border bg-muted p-0.5">
                {([["Catalog matches", false], ["Railway results", true]] as const).map(([label, measured]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={railway === measured}
                    onClick={() => set({ source: measured ? "railway" : null, page: null })}
                    className="h-7 cursor-pointer px-2 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-border pointer-coarse:h-9"
                  >
                    {label}{measured && <> <Fig>{data.search.length}</Fig></>}
                  </button>
                ))}
              </div>
            )}
            {data.total > 0 && (
              <div className={data.total > data.pageSize ? "ml-auto max-sm:w-full" : "ml-auto"}>
                <Pager data={data} onPage={changePage} pending={isPlaceholderData} />
              </div>
            )}
          </div>
          {!isPlaceholderData && (q.trim() || language) && <CategoryComparison data={data} />}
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
                {railway && !data.search.length ? (
                  <p role="status" className="text-sm">
                    No saved Railway results for this keyword.{" "}
                    <Button variant="link" onClick={() => set({ source: null, page: null })}>Show catalog matches</Button>
                  </p>
                ) : data.total === 0 ? (
                  <p role="status" className="text-sm">
                    No matching templates{category && ` in ${category}`}.
                    <Button variant="link" onClick={() => {
                      setSearch("");
                      set({ q: null, language: null, ours: null, source: null, page: null });
                    }}>Clear filters</Button>
                  </p>
                ) : (
                  <Rankings data={data} language={selectedLanguage?.language} all={!category} sort={sort} onSort={changeSort} pending={isPlaceholderData} />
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

function CategoryComparison({ data }: { data: Popular }) {
  const recent = data.categories.map((c) => [c.category, c.topByRecent] as const).filter(([, n]) => n > 0);
  const search = new Map<string, number>();
  for (const { category, position } of data.search) {
    if (position <= 10) search.set(category, (search.get(category) ?? 0) + 1);
  }
  if (!recent.length && !search.size) return null;

  function mix(counts: (readonly [string, number])[]) {
    const total = counts.reduce((sum, [, count]) => sum + count, 0);
    return counts.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([category, count]) => (
      <span key={category} className="whitespace-nowrap">{category} <Fig>{count}/{total}</Fig></span>
    ));
  }

  return (
    <div role="status" className="grid items-baseline gap-x-5 gap-y-1 border-y py-2 text-sm sm:grid-cols-[auto_1fr]">
      <span className="font-medium sm:row-span-2">Top categories · All creators</span>
      {recent.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-muted-foreground sm:w-40">Matches by recent projects</span>
          {mix(recent)}
        </div>
      )}
      {search.size > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-muted-foreground sm:w-40">Unfiltered Railway search</span>
          {mix([...search])}
          <time className="text-xs text-muted-foreground sm:ml-auto" dateTime={data.search[0].sampledAt}>
            Search as of {fmtDayTime(data.search[0].sampledAt)} UTC
          </time>
        </div>
      )}
    </div>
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

function Languages({ languages, selected }: { languages: string[] | null; selected?: string }) {
  const [expanded, setExpanded] = useState(false);
  if (!languages) return <span className="text-muted-foreground">Awaiting snapshot</span>;
  if (!languages.length) {
    return <><span aria-hidden className="text-muted-foreground">—</span><span className="sr-only">No languages reported</span></>;
  }
  const preview = languages.slice(0, 3);
  if (selected && languages.indexOf(selected) >= 3) preview[2] = selected;
  return (
    <>
      {(expanded ? languages : preview).join(", ")}
      {languages.length > 3 && (
        <button
          type="button"
          className="ml-1 cursor-pointer whitespace-nowrap text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer" : <><Fig>+{languages.length - 3}</Fig> more</>}
          <span className="sr-only"> languages</span>
        </button>
      )}
    </>
  );
}

function Rankings({ data, language, all, sort, onSort, pending }: {
  data: Popular;
  language?: string;
  all: boolean;
  sort: string;
  onSort: (sort: string) => void;
  pending: boolean;
}) {
  const positions = new Map(data.search.map((s) => [s.templateId, s.position]));
  const active = all ? sort : sort.replace("categoryRank", "rank");
  function head(key: SortKey, label: React.ReactNode, className?: string, hint?: string) {
    const numeric = key === "health" || key === "recentProjects" || key === "previousRecentProjects" || key === "recentProjectsChange";
    const direction = active === key ? "ascending" : active === `-${key}` ? "descending" : undefined;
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
      <caption className="sr-only">Railway templates ranked by recent projects. Equal counts share a rank. Filters and sorting preserve the full marketplace and category ranks.</caption>
      <TableHeader className="pointer-coarse:[&_button]:py-2">
        <TableRow>
          {head("rank", "Rank", "w-11 text-right sm:w-12", "Position by recent projects in this tab. Tied templates share a rank.")}
          {head("previousRank", "Prev. rank", "hidden w-22 text-right sm:table-cell", "Previous rank in this tab. Arrows show how the current rank moved. A dash means no prior rank.")}
          {head("name", "Template", "max-sm:pl-1.5")}
          {head("creator", "Creator", "hidden w-[12%] lg:table-cell")}
          <TableHead className="hidden w-[14%] xl:table-cell" hint="Languages Railway reports for this listing. A dash means none reported.">Detected languages</TableHead>
          {head("category", "Category", "hidden w-28 lg:table-cell")}
          {all && head("categoryRank", <>Category<br />rank</>, "hidden w-20 text-right lg:table-cell", "Rank by recent projects in the full category. Ties share a rank.")}
          {head("health", "Health", "w-14 max-sm:pl-1 sm:w-19", "Deploy health. Dash = unscored.")}
          {head("recentProjects", <>Recent{" "}<br className="2xl:hidden" />projects</>, "w-17 max-sm:pl-1 sm:w-22 2xl:w-32")}
          {head("previousRecentProjects", <>Previous{" "}<br className="2xl:hidden" />count</>, "hidden w-23 md:table-cell 2xl:w-32", "Recent projects in the previous snapshot, even if the category changed.")}
          {head("recentProjectsChange", <>Net{" "}<br className="2xl:hidden" />change</>, "w-15 max-sm:pl-1 sm:w-21 2xl:w-28", "Change in the 90-day count. Older projects can leave the window as new ones enter. A dash means no previous count.")}
        </TableRow>
      </TableHeader>
      <TableBody>
        {pending ? (
          <TableRow>
            <TableCell colSpan={all ? 11 : 10}><Skeleton role="status" aria-label="Loading popular templates" className="h-96 w-full" /></TableCell>
          </TableRow>
        ) : data.templates.map((t) => (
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
                {all && <><Fig>#{fmtNum(t.categoryRank)}</Fig> in </>}{t.category}{t.creator && ` · ${t.creator}`}
              </span>
              {!!t.languages?.length && (
                <span className="block text-xs text-muted-foreground xl:hidden">
                  <CodeXml aria-hidden className="mr-1 inline size-3.5" />
                  <span className="sr-only">Languages </span>
                  <Languages languages={t.languages} selected={language} />
                </span>
              )}
              {positions.has(t.id) && (
                <span className="block text-xs">Railway search <Fig>#{positions.get(t.id)}</Fig></span>
              )}
              <span className="block text-xs text-muted-foreground sm:hidden">
                Prev. rank <PreviousRank template={t} />
              </span>
              {t.description && <span className="hidden truncate text-xs text-muted-foreground md:block" title={t.description}>{t.description}</span>}
            </TableRowHead>
            <TableCell className="hidden wrap-anywhere lg:table-cell">{t.creator || "—"}</TableCell>
            <TableCell className="hidden wrap-anywhere xl:table-cell"><Languages languages={t.languages} selected={language} /></TableCell>
            <TableCell className="hidden wrap-anywhere lg:table-cell">{t.category}</TableCell>
            {all && <TableCell numeric className="hidden lg:table-cell">{fmtNum(t.categoryRank)}</TableCell>}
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
