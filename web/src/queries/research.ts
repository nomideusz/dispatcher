import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "~/lib/api";

/** A research report from docs/research in the repo: public, read-only. */
export interface ResearchDoc {
  slug: string;
  title: string;
  /** The report's first paragraph. */
  summary: string;
  /** Its second-level headings. */
  sections: string[];
  body?: string;
}

export type NoteKind = "finding" | "experiment" | "observation" | "idea";
export type NoteStatus = "" | "open" | "running" | "settled" | "dropped";

/** A note kept in Dispatcher's database: private, editable here and with
 * `dispatcherctl note`. */
export interface ResearchNote {
  id: number;
  kind: NoteKind;
  topic: string;
  status: NoteStatus;
  title: string;
  /** Markdown. */
  body: string;
  createdAt: string;
  updatedAt: string;
}

export type NoteInput = Pick<ResearchNote, "kind" | "topic" | "status" | "title" | "body">;

export const researchQuery = queryOptions({
  queryKey: ["research"],
  queryFn: ({ signal }) =>
    api.get("research", { signal }).json<{ docs: ResearchDoc[]; notes: ResearchNote[]; kinds: NoteKind[]; statuses: NoteStatus[] }>(),
});

export const researchDocQuery = (slug: string) =>
  queryOptions({
    queryKey: ["research", "doc", slug],
    queryFn: ({ signal }) => api.get(`research/docs/${encodeURIComponent(slug)}`, { signal }).json<ResearchDoc>(),
    staleTime: Infinity,
  });

export function useSaveNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: NoteInput & { id?: number }) =>
      (id ? api.put(`research/notes/${id}`, { json: body }) : api.post("research/notes", { json: body })).json<ResearchNote>(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["research"], exact: true }),
  });
}

export function useDeleteNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete(`research/notes/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["research"], exact: true }),
  });
}

/** One marketplace workspace, as of the daily market read. */
export interface Creator {
  workspaceId: string;
  name: string;
  ours: boolean;
  watched: boolean;
  note: string;
  listings: number;
  /** Active projects, over all listings. */
  active: number;
  /** Recent projects (made in the last 90 days), over all listings. */
  recent: number;
  projects: number;
  firstAt: string;
  lastAt: string;
  new30: number;
  new90: number;
  at100: number;
  at75: number;
  unscored: number;
  low: number;
  /** Listings named for the app alone: no tagline, version or "by". */
  plain: number;
  /** Listings with a recent project (made in the last 90 days). */
  pulling: number;
  verified: number;
  /** Tracked keywords where a listing is #1, or in the first four. */
  ones: number;
  top4: number;
  categories: { category: string; listings: number }[];
}

export interface Creators {
  fetchedAt: string | null;
  /** The first day a market read was kept, so changes can be seen. */
  historySince: string | null;
  searchedAt: string | null;
  creators: Creator[];
}

export interface CreatorListing {
  id: string;
  name: string;
  code: string;
  category: string;
  description: string;
  active: number;
  recent: number;
  projects: number;
  health: number | null;
  verified: boolean;
  plain: boolean;
  createdAt: string;
  slots: { query: string; position: number }[];
}

export interface CreatorChange {
  day: string;
  kind: "new" | "gone" | "renamed" | "reslugged" | "health";
  templateId: string;
  name: string;
  from?: string;
  to?: string;
}

export interface CreatorDetail {
  creator: Creator;
  listings: CreatorListing[];
  months: { month: string; listings: number }[];
  changes: CreatorChange[];
  historySince: string | null;
}

export const creatorsQuery = queryOptions({
  queryKey: ["research", "creators"],
  queryFn: ({ signal }) => api.get("research/creators", { signal }).json<Creators>(),
});

export const creatorQuery = (workspaceId: string) =>
  queryOptions({
    queryKey: ["research", "creators", workspaceId],
    queryFn: ({ signal }) => api.get(`research/creators/${encodeURIComponent(workspaceId)}`, { signal }).json<CreatorDetail>(),
  });

export function useWatchCreator() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ workspaceId, watch, note = "" }: { workspaceId: string; watch: boolean; note?: string }) =>
      watch
        ? api.put(`research/creators/${encodeURIComponent(workspaceId)}/watch`, { json: { note } })
        : api.delete(`research/creators/${encodeURIComponent(workspaceId)}/watch`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["research", "creators"] }),
  });
}

export interface CorrColumn {
  key: string;
  label: string;
  numeric?: boolean;
  hint?: string;
  format?: "count" | "decimal" | "pct" | "signed" | "rho";
}

/** One study: a question asked of our data, its table, and what it says. */
export interface Correlation {
  id: string;
  title: string;
  source: "ours" | "market";
  question: string;
  takeaway: string;
  caveat: string;
  columns: CorrColumn[];
  rows: Record<string, string | number | undefined>[];
  error?: string;
}

export const correlationsQuery = queryOptions({
  queryKey: ["research", "correlations"],
  queryFn: ({ signal }) => api.get("research/correlations", { signal }).json<{ computedAt: string; studies: Correlation[] }>(),
  staleTime: 10 * 60_000,
});
