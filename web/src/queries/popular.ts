import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "~/lib/api";

export interface PopularTemplate {
  id: string;
  name: string;
  code: string;
  description: string;
  creator: string;
  category: string;
  recentProjects: number;
  /** Position in the selected category before search, shared across ties. */
  rank: number;
}

export interface Popular {
  fetchedAt: string | null;
  categories: { category: string; count: number }[];
  total: number;
  page: number;
  pageSize: number;
  templates: PopularTemplate[];
}

export const popularQuery = (category: string, q: string, page: number) =>
  queryOptions({
    queryKey: ["popular", category, q, page],
    queryFn: ({ signal }) =>
      api.get("popular", { signal, searchParams: { category, q, page } }).json<Popular>(),
    // Keep the tabs mounted while a different page of results loads.
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
