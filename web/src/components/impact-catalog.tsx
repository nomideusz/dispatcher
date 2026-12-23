import { useState } from "react";
import { DayTracks, type Track } from "~/components/day-tracks";
import { fmtDay } from "~/lib/format";
import type { CatalogDay } from "~/queries/impact";

const share = (n: number | null, of: number) => n == null || !of ? null : n / of;
const plural = (n: number, kind: string) => n + " " + (kind === "Name" ? "rename" : kind.toLowerCase()) + (n === 1 ? "" : kind === "Health fix" ? "es" : "s");
const made = (d: CatalogDay) => Object.entries(d.changes ?? {});

const tracks: Track<CatalogDay>[] = [
  { title: "Changes", hint: "All kinds", bars: true, color: "var(--viz-caution)",
    value: d => made(d).reduce((sum, [kind, n]) => sum + (kind === "New template" ? 0 : n), 0),
    label: d => String(made(d).reduce((sum, [kind, n]) => sum + (kind === "New template" ? 0 : n), 0)) },
  { title: "New projects", hint: "Daily gains", bars: true, color: "var(--chart-1)",
    value: d => d.newProjects, label: d => String(d.newProjects ?? "—") },
  { title: "Deployments", hint: "Includes redeploys", bars: true, color: "var(--viz-down)",
    value: d => d.deployments, label: d => d.deployments?.toLocaleString("en-US") ?? "—" },
  { title: "Search top 3", hint: "Share of keywords", fit: true, color: "var(--chart-3)",
    value: d => share(d.top, d.searched), label: d => d.top == null ? "—" : Math.round(d.top / d.searched * 100) + "%" },
  { title: "Healthy", hint: "Share scoring 75 or more", fit: true, color: "var(--chart-2)",
    value: d => share(d.green, d.scored), label: d => d.green == null ? "—" : Math.round(d.green / d.scored * 100) + "%" },
];

/** The whole catalog, day by day, with the changes on the same axis. */
export function ImpactCatalog({ days: history, range, onDay }: {
  days: CatalogDay[]; range: number; onDay: (date: string) => void;
}) {
  const [picked, pick] = useState<number | null>(null);
  const days = history.slice(-range);
  const cursor = Math.min(days.length - 1, picked ?? days.length - 1);
  const current = days[cursor];
  const list = made(current).map(([kind, n]) => plural(n, kind));
  const changes = made(current).some(([kind]) => kind !== "New template");
  return <div>
    <DayTracks days={days} tracks={tracks} cursor={cursor} marks={new Set()} onPick={pick} onLatest={() => pick(null)}
      reading={[fmtDay(current.date), ...list, ...tracks.slice(1).map(t => t.title + " " + t.label(current))].join(", ")} />
    <div className="flex min-h-10 flex-wrap items-baseline justify-between gap-2 border-t pt-2 text-sm">
      <p><span className="font-medium tabular-nums">{fmtDay(current.date)}</span>
        {cursor === days.length - 1 && " · Today so far"} · {list.join(", ") || "No changes"}
        {current.top != null && <span className="text-muted-foreground"> · {current.top} of {current.searched} keywords in the top 3 · {current.green ?? 0} of {current.scored} templates healthy</span>}
      </p>
      {changes && <button type="button" className="min-h-7 text-primary underline underline-offset-3" onClick={() => onDay(current.date)}>
        Show the changes of {fmtDay(current.date)}
      </button>}
    </div>
  </div>;
}
