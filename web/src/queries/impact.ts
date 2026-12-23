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
/** 1 rose, -1 fell, 0 within ordinary swings. The server decides. */
export type Moved = -1 | 0 | 1;
/** Positions; 0 is outside the results Railway returns. */
export type SearchMove = { query: string; before: number; after: number; moved: Moved };
export type ImpactChange = {
  edits?: ImpactEdit[];
  date: string;
  /** Kinds joined with ", " when several happened that day. */
  change: string;
  noteId?: number;
  query?: string;
  /** Full days compared on each side, and why it's fewer than the window. */
  days: number;
  short?: "running" | "baseline" | "gap";
  before: Period | null;
  after: Period | null;
  search: { up: number; down: number; total: number; moves: SearchMove[]; unread?: string[] } | null;
  health: { before: number; after: number } | null;
  moved: { search: Moved; newProjects: Moved; deployments: Moved; health: Moved };
  overlap: boolean;
  nearby?: { date: string; change: string }[];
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
export type KindSum = { compared: number; before: number; after: number; expected: number; moved: Moved };
export type ImpactKind = {
  kind: string;
  changes: number;
  search: { compared: number; keywords: number; up: number; down: number; moved: Moved };
  newProjects: KindSum;
  deployments: KindSum;
  health: { compared: number; before: number; after: number };
};
export type CatalogDay = {
  date: string;
  newProjects: number | null;
  deployments: number | null;
  complete: boolean;
  green: number | null;
  scored: number;
  top: number | null;
  searched: number;
  changes?: Record<string, number>;
};
type Report = {
  sampledAt: string;
  stale: boolean;
  templates: ImpactTemplate[];
  kinds?: ImpactKind[];
  days?: CatalogDay[];
};

export const impactQuery = (window: number, template = "", query = "", on = "") =>
  queryOptions({
    queryKey: ["analytics", "impact", window, template, query, on],
    queryFn: ({ signal }) =>
      api.get("analytics/impact", { signal, searchParams: { window, template, query, on } })
        .json<Report | null>(),
    staleTime: 60_000,
    refetchInterval: 15 * 60_000,
  });
