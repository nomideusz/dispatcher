import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "~/lib/api";

export interface PopularTemplate {
  id: string;
  name: string;
  code: string;
  description: string;
  creator: string;
  ours: boolean;
  category: string;
  categoryRank: number;
  languages: string[] | null;
  health: number | null;
  recentProjects: number;
  previousRecentProjects: number | null;
  recentProjectsChange: number | null;
  /** Position in the selected category before search, shared across ties. */
  rank: number;
  previousRank: number | null;
}

export interface Popular {
  fetchedAt: string | null;
  previousDay: string | null;
  categories: { category: string; count: number; topByRecent: number }[];
  languages: { language: string; count: number }[];
  /** Latest measured positions for the exact keyword, before any table filters. */
  search: { sampledAt: string; position: number; templateId: string; category: string }[];
  total: number;
  page: number;
  pageSize: number;
  templates: PopularTemplate[];
}

export const popularQuery = (filters: {
  category: string; q: string; language: string; ours: string; source: string; page: number; sort: string;
}) =>
  queryOptions({
    queryKey: ["popular", filters],
    queryFn: ({ signal }) =>
      api.get("popular", { signal, searchParams: filters }).json<Popular>(),
    // Keep the tabs mounted while a different page of results loads.
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
