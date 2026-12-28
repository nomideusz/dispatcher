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
  categories: { category: string; count: number }[];
  total: number;
  page: number;
  pageSize: number;
  templates: PopularTemplate[];
}

export const popularQuery = (category: string, q: string, page: number, sort: string) =>
  queryOptions({
    queryKey: ["popular", category, q, page, sort],
    queryFn: ({ signal }) =>
      api.get("popular", { signal, searchParams: { category, q, page, sort } }).json<Popular>(),
    // Keep the tabs mounted while a different page of results loads.
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
