import { Tabs } from "@base-ui/react/tabs";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Fig, PageHeader, useUrlState } from "~/components/page";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "~/components/ui/table";
import { fmtDayTime, fmtNum } from "~/lib/format";
import { type Popular, type PopularTemplate, popularQuery } from "~/queries/popular";
import type { Route } from "./+types/popular";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Popular templates · Dispatcher" }];
}

export default function PopularPage() {
  const [params, set] = useUrlState();
  const category = params.get("category") ?? "";
  const q = params.get("q") ?? "";
  const page = Number(params.get("page"));
  const [search, setSearch] = useState(q);
  const results = useRef<HTMLDivElement>(null);
  const { data, isPending, isError, isFetching, isPlaceholderData, refetch } = useQuery(
    popularQuery(category, q, Number.isSafeInteger(page) && page > 0 ? page : 1),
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

  const categories = data?.categories ?? [];
  const tabs = [{ category: "", count: categories.reduce((n, c) => n + c.count, 0) }, ...categories];
  const known = tabs.some((tab) => tab.category === category);

  return (
    <main className="viz shell space-y-3 py-4 sm:space-y-5 sm:py-6">
      <PageHeader title="Popular templates" sub="Ranked by projects created in the last 90 days.">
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
            {!isPlaceholderData && data.total > 0 && <Pager data={data} onPage={changePage} />}
          </div>
          <div ref={results} tabIndex={-1} className="outline-none" aria-busy={isPlaceholderData}>
            {isPlaceholderData ? (
              <Skeleton role="status" aria-label="Loading popular templates" className="h-96 w-full" />
            ) : !known ? (
              <p role="status" className="text-sm">
                Railway no longer lists this category.{" "}
                <Button variant="link" onClick={() => set({ category: null, page: null })}>View all categories</Button>
              </p>
            ) : (
              <Tabs.Panel key={category} value={category} className="space-y-3 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {data.total === 0 ? (
                  <p role="status" className="text-sm">
                    No matching templates{category && ` in ${category}`}.
                    <Button variant="link" onClick={() => setSearch("")}>Clear search</Button>
                  </p>
                ) : (
                  <Rankings templates={data.templates} />
                )}
                {data.total > data.pageSize && <Pager data={data} onPage={changePage} />}
              </Tabs.Panel>
            )}
          </div>
        </Tabs.Root>
      )}
    </main>
  );
}

function Pager({ data, onPage }: { data: Popular; onPage: (page: number) => void }) {
  const { page, pageSize, total, templates } = data;
  const start = (page - 1) * pageSize;
  return (
    <div className="flex items-center justify-end gap-3 text-sm text-muted-foreground max-sm:w-full max-sm:justify-between">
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

function Rankings({ templates }: { templates: PopularTemplate[] }) {
  return (
    <Table className="table-fixed">
      <caption className="sr-only">Railway templates by recent projects. Equal counts share a rank. Search keeps the rank in the selected category.</caption>
      <TableHeader>
        <TableRow>
          <TableHead
            className="w-10 text-right sm:w-12"
            hint="Position in the selected tab. Tied templates share a rank. Searching keeps those positions."
          >
            Rank
          </TableHead>
          <TableHead>Template</TableHead>
          <TableHead className="hidden w-1/5 md:table-cell">Creator</TableHead>
          <TableHead className="hidden w-1/6 md:table-cell">Category</TableHead>
          <TableHead numeric aria-sort="descending" className="w-28 text-foreground sm:w-36">
            <span className="inline-flex items-end gap-1 whitespace-normal">
              Recent projects <ArrowDown aria-hidden className="mb-0.5 size-3 shrink-0" />
            </span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {templates.map((t) => (
          <TableRow key={t.id}>
            <TableCell numeric className="text-muted-foreground">{fmtNum(t.rank)}</TableCell>
            <TableRowHead className="wrap-anywhere">
              <a
                href={`https://railway.com/deploy/${encodeURIComponent(t.code)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex max-w-full items-start gap-0.5 align-top font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t.name || <code className="tabular-nums">{t.code}</code>}
                <ArrowUpRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              </a>
              <span className="block text-xs text-muted-foreground md:hidden">
                {t.category}{t.creator && ` · ${t.creator}`}
              </span>
              {t.description && <span className="hidden truncate text-xs text-muted-foreground md:block" title={t.description}>{t.description}</span>}
            </TableRowHead>
            <TableCell className="hidden wrap-anywhere md:table-cell">{t.creator || "—"}</TableCell>
            <TableCell className="hidden wrap-anywhere md:table-cell">{t.category}</TableCell>
            <TableCell numeric className="font-semibold">{fmtNum(t.recentProjects)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
