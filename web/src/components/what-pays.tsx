import { Fragment } from "react";
import { Section } from "~/components/page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableMeter, TableRow, TableRowHead } from "~/components/ui/table";
import { FAIR_CHANCE_DAYS } from "~/lib/catalog";
import { fmtNum, fmtUsd } from "~/lib/format";
import type { Trait } from "~/lib/traits";

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** What the templates that pay have in common: one table, every cut on the
 * same columns, so a kind compares with a size or an early sign. */
export function WhatPays({ traits }: { traits: Trait[] }) {
  const rows = traits.flatMap((t) => t.rows);
  const most = Math.max(0.01, ...rows.map((r) => r.paid ?? 0));
  const wide = "max-md:hidden";
  return (
    <Section
      id="pays"
      title="What pays"
      text={`The share paid by day ${FAIR_CHANCE_DAYS} is an estimate. Younger templates contribute the days observed. The count below each estimate shows how many reached day ${FAIR_CHANCE_DAYS}.`}
    >
      <Table className="md:min-w-[56rem]">
        <TableHeader>
          <TableRow>
            <TableHead className="md:w-[24%]">Group</TableHead>
            <TableHead numeric>Templates</TableHead>
            <TableHead className="md:w-[26%]" hint={`Share that earned any kickback within ${FAIR_CHANCE_DAYS} days of publishing. Young templates count for the days they've been live`}>
              Paid by day {FAIR_CHANCE_DAYS}
            </TableHead>
            <TableHead numeric className={wide} hint={`Average kickback in a template's first ${FAIR_CHANCE_DAYS} days, over those at least that old, the top earner left out`}>
              First {FAIR_CHANCE_DAYS} days
            </TableHead>
            <TableHead numeric hint="All kickback in the last 30 days">Kickback, 30 days</TableHead>
            <TableHead numeric className={wide} hint="Service instances running now, whoever deployed them">Running</TableHead>
            <TableHead numeric className={wide} hint="Payers who paid a second invoice, of those whose second fell due">Come back</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody banded={false}>
          {traits.map((t) => (
            <Fragment key={t.key}>
              <TableRow rule="none">
                <th scope="colgroup" colSpan={7} className="pt-5 pb-1 text-left text-sm font-semibold">
                  {t.title}
                  {t.hint && <span className="block text-xs font-normal text-muted-foreground">{t.hint}</span>}
                </th>
              </TableRow>
              {t.rows.map((r) => (
                <TableRow key={r.label}>
                  <TableRowHead>{r.label}</TableRowHead>
                  <TableCell numeric className="text-muted-foreground">{fmtNum(r.templates)}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <span className="shrink-0 text-right tabular-nums">
                        <span className="font-medium">{r.paid == null ? "—" : pct(r.paid)}</span>
                        <span className="block text-xs text-muted-foreground">{fmtNum(r.old)} at 45d</span>
                      </span>
                      <TableMeter value={(r.paid ?? 0) / most} className="hidden w-auto min-w-8 flex-1 sm:block" />
                    </div>
                  </TableCell>
                  <TableCell numeric className={wide}>{r.typical == null ? "—" : fmtUsd(r.typical)}</TableCell>
                  <TableCell numeric>{fmtUsd(r.earned)}</TableCell>
                  <TableCell numeric className={wide}>{fmtNum(r.running)}</TableCell>
                  <TableCell numeric className={wide}>
                    {r.due > 0 ? (
                      <>
                        {pct(r.returned / r.due)} <span className="text-xs text-muted-foreground">of {fmtNum(r.due)}</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </Fragment>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}
