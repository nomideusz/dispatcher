import { useQuery } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { tick, Tip } from "~/components/chart-kit";
import { DOCKET, DocketCell, Section, useUrlState } from "~/components/page";
import { Button } from "~/components/ui/button";
import { ChartContainer } from "~/components/ui/chart";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableMeter, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { fmtAgo, fmtDay, fmtNum } from "~/lib/format";
import { SCORE_WINDOW_DAYS } from "~/lib/health";
import { cn } from "~/lib/utils";
import { type Creator, type CreatorChange, type CreatorListing, creatorQuery, creatorsQuery, useWatchCreator } from "~/queries/research";

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
const perListing = (c: Creator) => (c.listings ? c.recent / c.listings : 0);
const monthFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const fmtMonth = (iso: string) => monthFmt.format(new Date(iso.length === 7 ? `${iso}-01T00:00:00Z` : iso));
const YEAR = 365 * 24 * 3600 * 1000;

type View = "watched" | "established" | "all";
type SortKey = "name" | "listings" | "recent" | "per" | "pulling" | "at100" | "plain" | "ones" | "first" | "new90";

const sortValue = (c: Creator, k: SortKey) =>
  ({
    name: c.name.toLowerCase(),
    listings: c.listings,
    recent: c.recent,
    per: perListing(c),
    pulling: c.listings ? c.pulling / c.listings : 0,
    at100: c.listings ? c.at100 / c.listings : 0,
    plain: c.listings ? c.plain / c.listings : 0,
    ones: c.ones,
    first: c.firstAt,
    new90: c.new90,
  })[k];

/** Established creators on the marketplace and the ones we watch: how big
 * their catalogs are, how much they pull, and the habits behind it, read
 * from the daily market read. Nothing here touches their listings. */
export function Creators() {
  const q = useQuery(creatorsQuery);
  const [params, set] = useUrlState();
  const chosen = params.get("creator");
  const creators = q.data?.creators ?? [];
  const watchedCount = creators.filter((c) => c.watched).length;
  const view: View = (params.get("view") as View | null) ?? (watchedCount ? "watched" : "established");
  const [search, setSearch] = useState("");
  const now = q.data?.fetchedAt ? Date.parse(q.data.fetchedAt) : Date.now();
  const us = creators.find((c) => c.ours);

  const inView = creators.filter((c) => {
    if (search && !c.name.toLowerCase().includes(search.toLowerCase())) return false;
    if (view === "watched") return c.watched || c.ours;
    if (view === "established") return c.ours || (now - Date.parse(c.firstAt) >= YEAR && c.listings >= 5);
    return true;
  });
  const { rows, head } = useSort(inView, sortValue, "recent", ["name", "first"]);
  const maxRecent = Math.max(1, ...inView.map((c) => c.recent));

  if (q.isPending) return <Skeleton className="h-96 w-full" />;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-(--viz-critical)">
        Couldn&apos;t load creators. Reload to try again.
      </p>
    );
  if (!q.data.fetchedAt) return <p className="text-sm text-muted-foreground">The market hasn&apos;t been read yet. It is read daily at 06:20 UTC.</p>;

  return (
    <div className="space-y-6">
      {chosen && <CreatorDetail workspaceId={chosen} us={us} onClose={() => set({ creator: null })} />}
      <Section
        id="creators"
        title="Creators"
        text={`Every workspace that publishes on Railway, by recent projects: those made in the last 90 days. Star the ones to follow. Market read ${fmtAgo(q.data.fetchedAt, new Date().toISOString())} ago.`}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Which creators" className="inline-flex border bg-muted p-0.5">
            {(
              [
                ["watched", `Watched ${watchedCount}`],
                ["established", "Established"],
                ["all", "Top 150"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => set({ view: v })}
                title={v === "established" ? "First listing over a year ago, five or more listings" : undefined}
                className={cn(
                  "h-7 px-2.5 text-xs font-medium outline-none pointer-coarse:h-9 focus-visible:ring-2 focus-visible:ring-ring",
                  view === v ? "bg-background text-foreground ring-1 ring-foreground/25" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find a creator"
            aria-label="Find a creator"
            className="h-8 w-56 border bg-background px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <Table rows={rows.length} limit={50} className="min-w-[64rem]">
          <TableHeader>
            <TableRow>
              <TableHead>
                <span className="sr-only">Watch</span>
              </TableHead>
              {head("name", "Creator")}
              {head("listings", "Listings", { numeric: true })}
              {head("recent", "Recent projects", { hint: "Projects made from all their listings in the last 90 days" })}
              {head("per", "Per listing", { numeric: true })}
              {head("pulling", "Pulling", { numeric: true, hint: "Share of listings with a recent project" })}
              {head("at100", "At 100", { numeric: true, hint: "Share of listings at health exactly 100, the top search band" })}
              {head("plain", "Plain names", { numeric: true, hint: "Share named for the app alone: no tagline, version or 'by'" })}
              {head("ones", "#1s", { numeric: true, hint: "Tracked keywords where one of their listings is #1 in the latest search run; first four in brackets" })}
              {head("first", "Since", { numeric: true, hint: "Their first listing still on the marketplace" })}
              {head("new90", "New listings", { numeric: true, hint: "Listings published in the last 90 days" })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((c) => (
              <CreatorRow key={c.workspaceId} c={c} maxRecent={maxRecent} chosen={c.workspaceId === chosen} onOpen={() => set({ creator: c.workspaceId })} />
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={11} className="py-6 text-center text-muted-foreground">
                  {view === "watched" ? "Nobody watched yet. Star creators under Established or Top 150." : "No creators match."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Section>
    </div>
  );
}

function WatchStar({ c }: { c: Creator }) {
  const watch = useWatchCreator();
  if (c.ours) return <span className="text-xs text-muted-foreground">Us</span>;
  const on = watch.isPending ? !c.watched : c.watched;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? `Stop watching ${c.name}` : `Watch ${c.name}`}
      title={on ? "Stop watching" : "Watch"}
      disabled={watch.isPending}
      onClick={(e) => {
        e.stopPropagation();
        watch.mutate({ workspaceId: c.workspaceId, watch: !c.watched, note: c.note });
      }}
      className="grid size-7 cursor-pointer place-items-center outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Star className={cn("size-4", on ? "fill-(--viz-caution) text-(--viz-caution)" : "text-muted-foreground")} />
    </button>
  );
}

function CreatorRow({ c, maxRecent, chosen, onOpen }: { c: Creator; maxRecent: number; chosen: boolean; onOpen: () => void }) {
  return (
    <TableRow data-marked={chosen ? "" : undefined} className={cn(c.ours && "font-medium")}>
      <TableCell className="w-8">
        <WatchStar c={c} />
      </TableCell>
      <TableRowHead className="max-w-64">
        <button type="button" onClick={onOpen} className="cursor-pointer text-left text-primary hover:underline">
          {c.name || <span className="text-muted-foreground">(no name)</span>}
        </button>
        {c.note && <span className="block truncate text-xs text-muted-foreground">{c.note}</span>}
        {!c.note && c.categories.length > 0 && (
          <span className="block truncate text-xs text-muted-foreground">{c.categories.map((k) => k.category).join(", ")}</span>
        )}
      </TableRowHead>
      <TableCell numeric>{fmtNum(c.listings)}</TableCell>
      <TableCell>
        <span className="flex items-center justify-end gap-2 tabular-nums">
          {fmtNum(c.recent)}
          <TableMeter value={c.recent / maxRecent} color="var(--chart-3)" className="w-20" />
        </span>
      </TableCell>
      <TableCell numeric>{perListing(c).toFixed(1)}</TableCell>
      <TableCell numeric>{pct(c.pulling, c.listings)}</TableCell>
      <TableCell numeric>{pct(c.at100, c.listings)}</TableCell>
      <TableCell numeric>{pct(c.plain, c.listings)}</TableCell>
      <TableCell numeric>
        {fmtNum(c.ones)} <span className="text-xs text-muted-foreground">({fmtNum(c.top4)})</span>
      </TableCell>
      <TableCell numeric className="text-xs text-muted-foreground">
        {fmtMonth(c.firstAt)}
      </TableCell>
      <TableCell numeric>{fmtNum(c.new90)}</TableCell>
    </TableRow>
  );
}

const CHANGE_LABEL: Record<CreatorChange["kind"], string> = {
  new: "Published",
  gone: "Removed",
  renamed: "Renamed",
  reslugged: "New slug",
  health: "Health band",
};
const BAND: Record<string, string> = { "100": "100", "75-99": "75–99", unscored: "unscored", low: "under 75" };

function CreatorDetail({ workspaceId, us, onClose }: { workspaceId: string; us?: Creator; onClose: () => void }) {
  const q = useQuery(creatorQuery(workspaceId));
  const ref = useRef<HTMLElement>(null);
  const watch = useWatchCreator();
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "start" });
  }, [workspaceId]);

  if (q.isPending) return <Skeleton className="h-96 w-full" />;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-(--viz-critical)">
        Couldn&apos;t load this creator: it may have no listings in the last market read.{" "}
        <button type="button" onClick={onClose} className="cursor-pointer text-primary underline">
          Close
        </button>
      </p>
    );
  const { creator: c, listings, months, changes, historySince } = q.data;
  const cmp = (v: (x: Creator) => string) => (us && !c.ours ? <p>Us: {v(us)}</p> : null);
  const editing = note != null;
  // Whole days since the first kept read: under one, there is nothing to compare yet.
  const days = historySince ? Math.floor((Date.now() - Date.parse(`${historySince}T00:00:00Z`)) / 86_400_000) : 0;

  return (
    <section ref={ref} aria-labelledby="creator-title" className="scroll-mt-4 space-y-5 lg:scroll-mt-20">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-foreground pb-2">
        <div>
          <h2 id="creator-title" className="text-xl font-semibold">
            {c.name || "(no name)"} {c.ours && <span className="text-sm font-normal text-muted-foreground">· us</span>}
          </h2>
          <p className="text-sm text-muted-foreground">
            {fmtNum(c.listings)} listings since {fmtMonth(c.firstAt)}, the latest {fmtDay(c.lastAt)} ·{" "}
            {c.categories.map((k) => `${k.category} ${k.listings}`).join(", ")} · workspace <code className="font-mono text-xs">{c.workspaceId.slice(0, 8)}</code>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <WatchStar c={c} />
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {!c.ours && (
        <div className="flex max-w-[78ch] flex-wrap items-center gap-2 text-sm">
          {editing ? (
            <form
              className="flex w-full gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                watch.mutate({ workspaceId, watch: true, note: note.trim() }, { onSuccess: () => setNote(null) });
              }}
            >
              <input
                autoFocus
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Why watch them: what they do that we don't"
                aria-label="Why we watch this creator"
                className="h-8 flex-1 border bg-background px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button type="submit" size="sm" variant="secondary" disabled={watch.isPending}>
                Save
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setNote(null)}>
                Cancel
              </Button>
            </form>
          ) : (
            <>
              <span className={cn(!c.note && "text-muted-foreground")}>{c.note || "No note on why we watch them."}</span>
              <button type="button" onClick={() => setNote(c.note)} className="cursor-pointer text-xs text-primary underline underline-offset-3">
                {c.note ? "Edit note" : c.watched ? "Add a note" : "Watch with a note"}
              </button>
            </>
          )}
        </div>
      )}

      <div className={cn(DOCKET, "grid-cols-2 sm:grid-cols-3 xl:grid-cols-6")}>
        <DocketCell small label="Recent projects" value={fmtNum(c.recent)}>
          {cmp((x) => fmtNum(x.recent))}
        </DocketCell>
        <DocketCell small label="Per listing" value={perListing(c).toFixed(1)}>
          {cmp((x) => perListing(x).toFixed(1))}
        </DocketCell>
        <DocketCell small label="Pulling" value={pct(c.pulling, c.listings)}>
          {cmp((x) => pct(x.pulling, x.listings))}
        </DocketCell>
        <DocketCell small label="At health 100" value={pct(c.at100, c.listings)}>
          <p>
            {pct(c.at75, c.listings)} at 75–99, {pct(c.unscored, c.listings)} unscored
          </p>
          {cmp((x) => pct(x.at100, x.listings))}
        </DocketCell>
        <DocketCell small label="Plain names" value={pct(c.plain, c.listings)}>
          {cmp((x) => pct(x.plain, x.listings))}
        </DocketCell>
        <DocketCell small label="#1 on keywords" value={fmtNum(c.ones)}>
          <p>{fmtNum(c.top4)} in the first four</p>
          {cmp((x) => `${fmtNum(x.ones)}, ${fmtNum(x.top4)} in four`)}
        </DocketCell>
      </div>

      <div className="grid gap-x-10 gap-y-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-2">
          <h3 className="text-base font-semibold">Listings published by month</h3>
          <p className="text-xs text-muted-foreground">Listings still up, by the month they went up: how they pace themselves, and whether they publish in bursts.</p>
          <ChartContainer config={{}} className="aspect-auto h-44 w-full">
            <BarChart data={months} margin={{ top: 6, right: 4, left: 0, bottom: 0 }} aria-label="Listings published by month">
              <CartesianGrid vertical={false} />
              <XAxis dataKey="month" {...tick} tickMargin={6} minTickGap={24} tickFormatter={fmtMonth} />
              <YAxis width={32} {...tick} allowDecimals={false} />
              <Tooltip isAnimationActive={false} cursor={{ fill: "var(--foreground)", fillOpacity: 0.05 }} content={(p) => <Tip {...p} title={(l) => fmtMonth(String(l))} format={(v) => `${fmtNum(v)} listings`} />} />
              <Bar dataKey="listings" name="Listings" fill="var(--chart-1)" isAnimationActive={false} />
            </BarChart>
          </ChartContainer>
        </div>
        <div className="min-w-0 space-y-2">
          <h3 className="text-base font-semibold">What changed</h3>
          {days < 1 ? (
            <p className="text-sm text-muted-foreground">
              Kept market reads start {historySince ? fmtDay(historySince) : "with the next read"}; renames, removals and health moves show from the day after.
            </p>
          ) : changes.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing changed in {days === 1 ? "the last day" : `the ${fmtNum(Math.min(days, 90))} days`} of kept reads.
            </p>
          ) : (
            <ul className="max-h-72 divide-y overflow-y-auto border-y text-sm">
              {changes.map((ch, i) => (
                <li key={`${ch.day}-${ch.templateId}-${ch.kind}-${i}`} className="flex gap-3 py-1.5">
                  <span className="w-12 shrink-0 text-xs text-muted-foreground tabular-nums">{fmtDay(ch.day)}</span>
                  <span className="min-w-0">
                    <span className="font-medium">{CHANGE_LABEL[ch.kind]}</span> {ch.kind === "renamed" ? <>&ldquo;{ch.from}&rdquo; → &ldquo;{ch.to}&rdquo;</> : ch.name}
                    {ch.kind === "reslugged" && (
                      <span className="text-muted-foreground">
                        {" "}
                        {ch.from} → {ch.to}
                      </span>
                    )}
                    {ch.kind === "health" && (
                      <span className="text-muted-foreground">
                        {" "}
                        {BAND[ch.from ?? ""]} → {BAND[ch.to ?? ""]}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-base font-semibold">Listings</h3>
        <ListingsTable listings={listings} />
      </div>
    </section>
  );
}

type ListingKey = "name" | "created" | "health" | "active" | "recent" | "slots";

function ListingsTable({ listings }: { listings: CreatorListing[] }) {
  const { rows, head } = useSort(
    listings,
    (l, k: ListingKey) =>
      ({
        name: l.name.toLowerCase(),
        created: l.createdAt,
        health: l.health,
        active: l.active,
        recent: l.recent,
        slots: l.slots.length ? 10 - l.slots[0].position + l.slots.length / 100 : null,
      })[k],
    "recent",
    ["name"],
  );
  return (
    <Table rows={rows.length} limit={50} className="min-w-[56rem]">
      <TableHeader>
        <TableRow>
          {head("name", "Listing")}
          {head("created", "Published", { numeric: true })}
          {head("health", "Health", { numeric: true, hint: `Blank: unscored, no deploy of the last ${SCORE_WINDOW_DAYS} days counts toward a score` })}
          {head("active", "Active projects", { numeric: true, hint: "Projects made from it that are still up" })}
          {head("recent", "Recent projects", { numeric: true, hint: "Projects made from it in the last 90 days" })}
          {head("slots", "Search", { hint: "Tracked keywords where it is in the first four, best first" })}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((l) => (
          <TableRow key={l.id}>
            <TableRowHead className="max-w-96">
              <a href={`https://railway.com/deploy/${l.code}`} target="_blank" rel="noreferrer" className="hover:underline">
                {l.name}
              </a>
              {!l.plain && <span className="sr-only"> (tagline)</span>}
              <span className="block truncate text-xs text-muted-foreground" title={l.description}>
                <code className="font-mono">{l.code}</code> · {l.category || "Other"}
                {l.verified && " · verified"}
                {l.description && ` · ${l.description}`}
              </span>
            </TableRowHead>
            <TableCell numeric className="text-xs text-muted-foreground">
              {fmtDay(l.createdAt)} {new Date(l.createdAt).getUTCFullYear() !== new Date().getUTCFullYear() && new Date(l.createdAt).getUTCFullYear()}
            </TableCell>
            <TableCell numeric className={cn(l.health != null && l.health < 75 && "text-(--viz-critical)")}>
              {l.health == null ? "" : Math.round(l.health)}
            </TableCell>
            <TableCell numeric>{fmtNum(l.active)}</TableCell>
            <TableCell numeric>{fmtNum(l.recent)}</TableCell>
            <TableCell className="max-w-72 text-xs">
              {l.slots.slice(0, 4).map((s, i) => (
                <span key={s.query}>
                  {i > 0 && ", "}
                  <span className={cn(s.position === 1 && "font-medium")}>#{s.position}</span> {s.query}
                </span>
              ))}
              {l.slots.length > 4 && <span className="text-muted-foreground"> +{l.slots.length - 4}</span>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
