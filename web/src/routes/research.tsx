import { PageHeader, useUrlState } from "~/components/page";
import { Correlations } from "~/components/research-correlations";
import { Creators } from "~/components/research-creators";
import { Notebook } from "~/components/research-notebook";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/research";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Research · Dispatcher" }];
}

const TABS = [
  ["notebook", "Notebook", "Reports, findings, experiments and ideas"],
  ["creators", "Creators", "How established creators publish, from the daily market read"],
  ["correlations", "Correlations", "Our health, search and project data cut together"],
] as const;
type Tab = (typeof TABS)[number][0];

/** What we've learned and are still learning: the research notebook, the
 * creators we watch, and correlations across the data the other pages hold. */
export default function ResearchPage() {
  const [params, set] = useUrlState();
  const tab: Tab = TABS.find(([t]) => t === params.get("tab"))?.[0] ?? "notebook";
  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader
        title="Research"
        sub="What we've learned about Railway's marketplace, how other creators work, and what our own data says when it's cut together."
      />
      <nav aria-label="Research" className="flex gap-6 border-b text-sm">
        {TABS.map(([t, label, hint]) => (
          <button
            key={t}
            type="button"
            title={hint}
            aria-current={t === tab ? "page" : undefined}
            // A tab keeps nothing of another's state in the URL.
            onClick={() => set({ tab: t === "notebook" ? null : t, open: null, kind: null, creator: null, view: null, data: null })}
            className={cn(
              "-mb-px cursor-pointer border-b-[3px] border-transparent pb-2 font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              t === tab && "border-b-current text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === "notebook" && <Notebook />}
      {tab === "creators" && <Creators />}
      {tab === "correlations" && <Correlations />}
    </main>
  );
}
