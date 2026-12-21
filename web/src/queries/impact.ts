import { queryOptions } from "@tanstack/react-query";
import { api } from "~/lib/api";

export type Rank = { first: number; last: number };
export type ImpactDay = {
  date: string;
  newProjects: number | null;
  deployments: number | null;
  health: number | null;
  complete: boolean;
  shortGap?: boolean;
  catalog: Rank | null;
  popular: Rank | null;
  search: number | null;
};
type Period = Pick<ImpactDay, "newProjects" | "deployments" | "shortGap">;
type Wording = { before: string; after: string };
export type ImpactEdit = {
  time?: string;
  name?: Wording;
  description?: Wording;
  noteId?: number;
};
export type ImpactChange = {
  edits?: ImpactEdit[];
  date: string;
  change: string;
  noteId?: number;
  query?: string;
  before: Period | null;
  after: Period | null;
  overlap: boolean;
};
type Pause = { days: number; previous28: number; expected: number };
export type ImpactTemplate = {
  templateId: string;
  code: string;
  name: string;
  health: number | null;
  quiet: Pause | null;
  quietDeployments: Pause | null;
  changes: ImpactChange[];
  days?: ImpactDay[];
  keywords?: string[];
  searchQuery?: string;
};
type Report = { sampledAt: string; stale: boolean; templates: ImpactTemplate[] };

export const impactQuery = (window: number, template = "", query = "", on = "") =>
  queryOptions({
    queryKey: ["analytics", "impact", window, template, query, on],
    queryFn: ({ signal }) =>
      api.get("analytics/impact", { signal, searchParams: { window, template, query, on } })
        .json<Report | null>(),
    staleTime: 60_000,
    refetchInterval: 15 * 60_000,
  });
