import type { SearchKeyword } from "~/queries/search";

/** Databases, boilerplates and queues top the demand and are not apps we
 * build; same set as Candidates. */
const PLUMBING = new Set(["Storage", "Starters", "Queues"]);

export type View = "names" | "words" | "added" | "gaps" | "all";

export interface ViewOptions {
  hidePlumbing: boolean;
  /** One word also lists our templates' names of more than one word. */
  withNames: boolean;
}

/** Whether a keyword belongs in one of the Search page's lists. */
export function inView(k: Pick<SearchKeyword, "query" | "source" | "exact" | "category" | "demand" | "best">, view: View, { hidePlumbing, withNames }: ViewOptions) {
  if (view === "names") return k.source === "ours";
  if (view === "added") return k.source === "manual";
  if (view === "words") {
    if (k.query.includes(" ") && !(withNames && k.exact)) return false;
    // Our own names stay, whatever the first result is.
    if (k.source === "ours") return true;
  }
  if (hidePlumbing && PLUMBING.has(k.category)) return false;
  // A gap: people deploy what this finds, and we aren't in the top three.
  if (view === "gaps") return k.demand > 0 && (k.best == null || k.best > 3);
  return true;
}
