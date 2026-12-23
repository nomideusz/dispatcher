import { Section } from "~/components/page";
import { Table, TableBody, TableCell, TableHeader, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import type { ImpactTemplate } from "~/queries/impact";

type PauseSort = "template" | "metric" | "days" | "previous28" | "expected" | "health";

/** Templates that stopped gaining. `onOpen` shows one's daily chart. */
export function ImpactQuiet({ templates, stale, onOpen }: {
  templates: ImpactTemplate[]; stale: boolean; onOpen: (t: ImpactTemplate) => void;
}) {
  const pauses = templates.flatMap(t => [
    ...(t.quiet ? [{ t, pause: t.quiet, metric: "New projects" }] : []),
    ...(t.quietDeployments ? [{ t, pause: t.quietDeployments, metric: "Deployments" }] : []),
  ]);
  const { rows, head } = useSort(pauses, ({ t, pause, metric }, key: PauseSort) => {
    if (key === "template") return t.name;
    if (key === "metric") return metric;
    if (key === "health") return t.health;
    return pause[key];
  }, "expected", ["template", "metric"]);
  return (
    <Section id="quiet" title="Unusually quiet"
      text="No gains for two or more days when the previous four weeks suggest at least three.">
      {stale ? <p role="status" className="bg-muted p-3 text-sm">The latest sample is over 150 minutes old. Refresh the data to check for pauses.</p>
        : !rows.length ? <p className="text-sm">No unusual pauses among templates with enough history.</p>
        : <Table aria-label="Templates with unexpected pauses" rows={rows.length} limit={50}
            className="[&_thead_button]:min-h-7 [&_thead_button]:items-center">
            <TableHeader><TableRow>
              {head("template", "Template")}
              {head("metric", "No increase in", { className: "hidden sm:table-cell" })}
              {head("days", "Quiet for", { numeric: true })}
              {head("previous28", "Prior 28 days", { numeric: true, className: "hidden md:table-cell" })}
              {head("expected", "Expected", { numeric: true, hint: "At the rate observed over the 28 days before the pause" })}
              {head("health", "Health", { numeric: true })}
            </TableRow></TableHeader>
            <TableBody>{rows.map(({ t, pause, metric }) => <TableRow key={t.code + metric}>
              <TableRowHead className="wrap-anywhere">
                <button type="button" className="min-h-6 text-left font-medium text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => onOpen(t)}>{t.name}</button>
                <span className="block text-xs text-muted-foreground sm:hidden">{metric}</span>
              </TableRowHead>
              <TableCell className="hidden sm:table-cell">{metric}</TableCell>
              <TableCell numeric>{pause.days}d</TableCell>
              <TableCell numeric className="hidden md:table-cell">{pause.previous28}</TableCell>
              <TableCell numeric>{pause.expected.toFixed(1)}</TableCell>
              <TableCell numeric className={t.health != null && t.health < 75 ? "text-destructive" : ""}>
                {t.health == null ? "—" : Math.round(t.health) + "%"}
              </TableCell>
            </TableRow>)}</TableBody>
          </Table>}
    </Section>
  );
}
