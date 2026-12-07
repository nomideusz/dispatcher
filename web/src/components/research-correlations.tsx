import { useQuery } from "@tanstack/react-query";
import { useUrlState } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "~/components/ui/table";
import { fmtAgo, fmtNum } from "~/lib/format";
import { cn } from "~/lib/utils";
import { type CorrColumn, type Correlation, correlationsQuery } from "~/queries/research";

function fmtCell(v: string | number | undefined, col: CorrColumn) {
  if (v == null || v === "") return "–";
  if (typeof v === "string") return v;
  switch (col.format) {
    case "count":
      return fmtNum(v);
    case "decimal":
      return v.toFixed(Math.abs(v) >= 100 ? 0 : 1);
    case "pct":
      return `${Math.round(v * 100)}%`;
    case "signed":
      return `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v))}%`;
    case "rho":
      return `${v >= 0 ? "" : "−"}${Math.abs(v).toFixed(2)}`;
    default:
      return String(v);
  }
}

/** A figure that carries direction gets its color: a change, or a rho
 * past the "weakly" line. */
function tone(v: string | number | undefined, col: CorrColumn) {
  if (typeof v !== "number") return undefined;
  if (col.format === "signed" && Math.abs(v) >= 10) return v > 0 ? "text-(--viz-up)" : "text-(--viz-critical)";
  if (col.format === "rho" && Math.abs(v) >= 0.3) return "font-semibold";
  return undefined;
}

const SOURCE = { ours: "Our templates", market: "Whole marketplace" } as const;

/** Questions asked of the data Health, Patterns and Search already hold,
 * cut in ways those pages don't. Each study is a Go function in
 * correlations.go; ideas for new ones go in the Notebook. */
export function Correlations() {
  const q = useQuery(correlationsQuery);
  const [params, set] = useUrlState();
  const source = params.get("data") as keyof typeof SOURCE | null;
  if (q.isPending)
    return (
      <div className="space-y-6">
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-(--viz-critical)">
        Couldn&apos;t compute the correlations. Reload to try again.
      </p>
    );
  const studies = q.data.studies.filter((s) => !source || s.source === source);
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Studies" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {q.data.studies.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="text-primary hover:underline">
              {s.title}
            </a>
          ))}
        </nav>
        <div role="group" aria-label="Data" className="inline-flex border bg-muted p-0.5">
          {([null, "ours", "market"] as const).map((v) => (
            <button
              key={v ?? "all"}
              type="button"
              aria-pressed={source === v}
              onClick={() => set({ data: v })}
              className={cn(
                "h-7 px-2.5 text-xs font-medium outline-none pointer-coarse:h-9 focus-visible:ring-2 focus-visible:ring-ring",
                source === v ? "bg-background text-foreground ring-1 ring-foreground/25" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {v ? SOURCE[v] : "All"}
            </button>
          ))}
        </div>
      </div>
      {studies.map((s) => (
        <Study key={s.id} s={s} />
      ))}
      <p className="max-w-[78ch] text-xs text-muted-foreground">
        Computed {fmtAgo(q.data.computedAt, new Date().toISOString())} ago from the hourly template snapshots, the daily search runs and the daily market
        read; kept for 30 minutes. A study to add is an idea in the Notebook first.
      </p>
    </div>
  );
}

function Study({ s }: { s: Correlation }) {
  return (
    <section id={s.id} aria-labelledby={`${s.id}-title`} className="scroll-mt-4 space-y-3 lg:scroll-mt-20">
      <div className="border-b border-foreground pb-2">
        <p className="text-xs font-medium text-muted-foreground">{SOURCE[s.source]}</p>
        <h2 id={`${s.id}-title`} className="text-xl font-semibold">
          {s.title}
        </h2>
        <p className="max-w-[78ch] text-sm text-muted-foreground">{s.question}</p>
      </div>
      {s.error ? (
        <p role="alert" className="text-sm text-(--viz-critical)">
          This study failed: {s.error}
        </p>
      ) : (
        <>
          {s.takeaway && <p className="max-w-[78ch] text-base font-medium">{s.takeaway}</p>}
          {s.rows.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  {s.columns.map((c) => (
                    <TableHead key={c.key} numeric={c.numeric} hint={c.hint}>
                      {c.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.rows.map((r, i) => (
                  <TableRow key={i}>
                    {s.columns.map((c, j) =>
                      j === 0 ? (
                        <TableRowHead key={c.key}>{fmtCell(r[c.key], c)}</TableRowHead>
                      ) : (
                        <TableCell key={c.key} numeric={c.numeric} className={tone(r[c.key], c)}>
                          {fmtCell(r[c.key], c)}
                        </TableCell>
                      ),
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="max-w-[78ch] text-xs leading-relaxed text-muted-foreground">{s.caveat}</p>
        </>
      )}
    </section>
  );
}
