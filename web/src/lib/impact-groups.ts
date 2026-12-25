import type { ImpactChange, ImpactTemplate } from "~/queries/impact";

export type Entry = { template: ImpactTemplate; event: ImpactChange };
/** One template in the list: `event` is the change its row shows. */
export type Group = Entry & { result: Exclude<Show, "all"> };

/** A date picked by hand can fall on a change's own day. */
export const entryId = ({ template, event }: Entry) =>
  template.code + "/" + (event.change === "Selected date" ? "on" : event.date);

export const SHOWS = ["moved", "early", "flat", "all"] as const;
export type Show = (typeof SHOWS)[number];
export function outcome({ search, moved, short }: ImpactChange): Exclude<Show, "all"> {
  if (search?.up || search?.down || moved.newProjects || moved.deployments || moved.health) return "moved";
  return short ? "early" : "flat";
}

/** The changes merged into one row per template. A template counts once: under
 * "moved" if any of its changes moved something, else under "early" if one is
 * still too young. Its row shows the latest change with that result, or simply
 * the latest when all are shown. Figures are never added up: the days compared
 * around neighbouring changes overlap. */
export function groupChanges(templates: ImpactTemplate[], show: Show, matches: (template: ImpactTemplate, event: ImpactChange) => boolean) {
  const count: Record<Show, number> = { moved: 0, early: 0, flat: 0, all: 0 };
  const groups: Group[] = [];
  for (const template of templates) {
    const events = template.changes.filter(e => matches(template, e)).sort((a, b) => b.date.localeCompare(a.date));
    if (!events.length) continue;
    const result = (["moved", "early"] as const).find(r => events.some(e => outcome(e) === r)) ?? "flat";
    count.all++;
    count[result]++;
    if (show === "all") groups.push({ template, event: events[0], result });
    else if (show === result) groups.push({ template, event: events.find(e => outcome(e) === result)!, result });
  }
  return { groups, count };
}
