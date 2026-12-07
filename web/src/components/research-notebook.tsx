import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useUrlState } from "~/components/page";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { fmtDay } from "~/lib/format";
import { cn } from "~/lib/utils";
import {
  type NoteInput,
  type NoteKind,
  type NoteStatus,
  type ResearchNote,
  researchDocQuery,
  researchQuery,
  useDeleteNote,
  useSaveNote,
} from "~/queries/research";

const KIND_LABEL: Record<NoteKind, string> = {
  finding: "Finding",
  experiment: "Experiment",
  observation: "Observation",
  idea: "Idea",
};
const KIND_HINT: Record<NoteKind, string> = {
  finding: "Settled: we know this and act on it",
  experiment: "A change made to learn something, and what it did",
  observation: "Seen, not yet explained",
  idea: "A question still to study",
};
const STATUS_LABEL: Record<Exclude<NoteStatus, "">, string> = {
  open: "Open",
  running: "Running",
  settled: "Settled",
  dropped: "Dropped",
};
const STATUS_CLASS: Record<Exclude<NoteStatus, "">, string> = {
  open: "text-primary",
  running: "text-(--viz-caution)",
  settled: "text-(--viz-up)",
  dropped: "text-muted-foreground line-through",
};

type Filter = "all" | "reports" | NoteKind;

/** A heading's anchor: its words, lowercased and hyphenated. */
function slugify(children: ReactNode): string {
  const text = (function flat(n: ReactNode): string {
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(flat).join("");
    if (n && typeof n === "object" && "props" in n) return flat((n as { props: { children?: ReactNode } }).props.children);
    return "";
  })(children);
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Reading-width Markdown: headings step down one level so a report's own
 * h1 sits under the page's. */
const md: Components = {
  h1: ({ node, ...p }) => <h2 className="mt-8 text-xl font-semibold first:mt-0" {...p} />,
  h2: ({ node, children, ...p }) => (
    <h3 id={slugify(children)} className="mt-8 scroll-mt-20 border-b border-foreground pb-1 text-lg font-semibold first:mt-0" {...p}>
      {children}
    </h3>
  ),
  h3: ({ node, children, ...p }) => (
    <h4 id={slugify(children)} className="mt-6 scroll-mt-20 text-base font-semibold" {...p}>
      {children}
    </h4>
  ),
  h4: ({ node, ...p }) => <h5 className="mt-4 font-semibold" {...p} />,
  p: ({ node, ...p }) => <p className="my-3" {...p} />,
  ul: ({ node, ...p }) => <ul className="my-3 list-disc space-y-1.5 pl-5" {...p} />,
  ol: ({ node, ...p }) => <ol className="my-3 list-decimal space-y-1.5 pl-5" {...p} />,
  a: ({ node, ...p }) => <a className="text-primary underline underline-offset-3" target="_blank" rel="noreferrer" {...p} />,
  code: ({ node, ...p }) => <code className="bg-muted px-1 py-0.5 font-mono text-[0.8125rem]" {...p} />,
  pre: ({ node, ...p }) => <pre className="my-3 overflow-x-auto bg-muted p-3 font-mono text-xs [&_code]:bg-transparent [&_code]:p-0" {...p} />,
  table: ({ node, ...p }) => (
    <div className="my-4 overflow-x-auto">
      <table className="w-full border-collapse text-left text-[0.8125rem]" {...p} />
    </div>
  ),
  th: ({ node, ...p }) => <th className="border-b border-foreground px-2 py-1 align-bottom font-semibold first:pl-0" {...p} />,
  td: ({ node, ...p }) => <td className="border-b px-2 py-1.5 align-top first:pl-0" {...p} />,
  blockquote: ({ node, ...p }) => <blockquote className="my-3 border-l-2 pl-3 text-muted-foreground" {...p} />,
  hr: () => <hr className="my-6" />,
};

function Prose({ children }: { children: string }) {
  return (
    <div className="max-w-[78ch] text-[0.9375rem] leading-relaxed">
      <Markdown remarkPlugins={[remarkGfm]} components={md}>
        {children}
      </Markdown>
    </div>
  );
}

/** The research notebook: the repo's reports, then our own notes by topic.
 * `?open=doc:slug`, `?open=note:7` or `?open=new` picks what the reader
 * shows; `?kind=` filters the index. */
export function Notebook() {
  const q = useQuery(researchQuery);
  const [params, set] = useUrlState();
  const filter = (params.get("kind") ?? "all") as Filter;
  const open = params.get("open") ?? "";
  const docs = q.data?.docs ?? [];
  const notes = q.data?.notes ?? [];

  if (q.isPending) return <Skeleton className="h-96 w-full" />;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-(--viz-critical)">
        Couldn&apos;t load the notebook. Reload to try again.
      </p>
    );

  const shownNotes = notes.filter((n) => filter === "all" || n.kind === filter);
  const topics = [...new Set(notes.map((n) => n.topic || "General"))];
  const byTopic = topics
    .map((t) => [t, shownNotes.filter((n) => (n.topic || "General") === t)] as const)
    .filter(([, ns]) => ns.length > 0);
  // Nothing chosen: the first report.
  const current = open || (docs[0] ? `doc:${docs[0].slug}` : "");
  const count = (k: Filter) => (k === "all" ? notes.length + docs.length : k === "reports" ? docs.length : notes.filter((n) => n.kind === k).length);

  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <aside className="space-y-4 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {(["all", "reports", "finding", "experiment", "observation", "idea"] as Filter[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={filter === k}
              onClick={() => set({ kind: k === "all" ? null : k })}
              className={cn(
                "h-7 cursor-pointer border px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filter === k ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {k === "all" ? "All" : k === "reports" ? "Reports" : `${KIND_LABEL[k]}s`}
              <span className="ml-1 tabular-nums opacity-70">{count(k)}</span>
            </button>
          ))}
        </div>
        <Button size="sm" variant="secondary" className="w-full" onClick={() => set({ open: "new" })}>
          New note
        </Button>
        {(filter === "all" || filter === "reports") && docs.length > 0 && (
          <IndexGroup title="Reports">
            {docs.map((d) => (
              <IndexItem key={d.slug} active={current === `doc:${d.slug}`} onClick={() => set({ open: `doc:${d.slug}` })} title={d.title} meta={`Report · ${d.sections.length} sections`} />
            ))}
          </IndexGroup>
        )}
        {filter !== "reports" &&
          byTopic.map(([topic, ns]) => (
            <IndexGroup key={topic} title={topic}>
              {ns.map((n) => (
                <IndexItem
                  key={n.id}
                  active={current === `note:${n.id}`}
                  onClick={() => set({ open: `note:${n.id}` })}
                  title={n.title}
                  meta={
                    <>
                      {KIND_LABEL[n.kind]}
                      {n.status && (
                        <>
                          {" · "}
                          <span className={STATUS_CLASS[n.status]}>{STATUS_LABEL[n.status]}</span>
                        </>
                      )}
                      {" · "}
                      {fmtDay(n.updatedAt)}
                    </>
                  }
                />
              ))}
            </IndexGroup>
          ))}
        {filter !== "reports" && shownNotes.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {notes.length === 0 ? "No notes yet. Add findings, experiments and ideas with New note, or from an agent with dispatcherctl note." : "No notes of this kind."}
          </p>
        )}
      </aside>
      {/* On a phone, whatever was opened comes before the index. */}
      <article className={cn("min-w-0", open && "max-lg:order-first")}>
        {current === "new" ? (
          <NoteEditor topics={topics} onDone={(id) => set({ open: id ? `note:${id}` : null })} />
        ) : current.startsWith("doc:") ? (
          <DocReader slug={current.slice(4)} />
        ) : current.startsWith("note:") ? (
          <NoteReader note={notes.find((n) => String(n.id) === current.slice(5))} topics={topics} onGone={() => set({ open: null })} />
        ) : (
          <p className="text-sm text-muted-foreground">Nothing to read yet.</p>
        )}
      </article>
    </div>
  );
}

function IndexGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h2 className="border-b pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      <ul>{children}</ul>
    </section>
  );
}

function IndexItem({ active, onClick, title, meta }: { active: boolean; onClick: () => void; title: string; meta: ReactNode }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "true" : undefined}
        className={cn(
          "w-full cursor-pointer border-l-[3px] border-transparent py-1.5 pl-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          active && "border-foreground bg-muted",
        )}
      >
        <span className="block text-sm leading-snug font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{meta}</span>
      </button>
    </li>
  );
}

function DocReader({ slug }: { slug: string }) {
  const q = useQuery(researchDocQuery(slug));
  if (q.isPending) return <Skeleton className="h-96 w-full" />;
  if (q.isError)
    return (
      <p role="alert" className="text-sm text-(--viz-critical)">
        Couldn&apos;t load this report.
      </p>
    );
  const d = q.data;
  // The title is shown above; the body's own "# " line would repeat it.
  const body = (d.body ?? "").replace(/^# .*\r?\n/, "");
  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">
          Report · <code className="font-mono">docs/research/{d.slug}.md</code> · public, ships with the repo
        </p>
        <h2 className="text-[1.75rem] leading-tight font-semibold">{d.title}</h2>
      </header>
      {d.sections.length > 2 && (
        <nav aria-label="Contents" className="max-w-[78ch] border-y py-2 text-sm">
          <ol className="columns-1 gap-8 sm:columns-2">
            {d.sections.map((s) => (
              <li key={s} className="break-inside-avoid py-0.5">
                <a href={`#${slugify(s)}`} className="text-primary hover:underline">
                  {s}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      )}
      <Prose>{body}</Prose>
    </div>
  );
}

function NoteMeta({ n }: { n: ResearchNote }) {
  return (
    <p className="text-xs font-medium text-muted-foreground">
      <span title={KIND_HINT[n.kind]}>{KIND_LABEL[n.kind]}</span>
      {n.status && (
        <>
          {" · "}
          <span className={STATUS_CLASS[n.status]}>{STATUS_LABEL[n.status]}</span>
        </>
      )}
      {" · "}
      {n.topic || "General"} · added {fmtDay(n.createdAt)}
      {n.updatedAt.slice(0, 10) !== n.createdAt.slice(0, 10) && `, edited ${fmtDay(n.updatedAt)}`}
    </p>
  );
}

function NoteReader({ note, topics, onGone }: { note?: ResearchNote; topics: string[]; onGone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const del = useDeleteNote();
  if (!note) return <p className="text-sm text-muted-foreground">That note no longer exists.</p>;
  if (editing) return <NoteEditor key={note.id} note={note} topics={topics} onDone={() => setEditing(false)} />;
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <NoteMeta n={note} />
          <h2 className="text-[1.75rem] leading-tight font-semibold">{note.title}</h2>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
          {confirm ? (
            <Button size="sm" variant="destructive" disabled={del.isPending} onClick={() => del.mutate(note.id, { onSuccess: onGone })}>
              {del.isPending ? "Deleting…" : "Delete for good"}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
              Delete
            </Button>
          )}
        </div>
      </header>
      {del.isError && (
        <p role="alert" className="text-xs text-(--viz-critical)">
          Not deleted. Try again.
        </p>
      )}
      {note.body ? <Prose>{note.body}</Prose> : <p className="text-sm text-muted-foreground">No text.</p>}
    </div>
  );
}

const FIELD =
  "border bg-background px-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring";

function NoteEditor({ note, topics, onDone }: { note?: ResearchNote; topics: string[]; onDone: (id?: number) => void }) {
  const [v, setV] = useState<NoteInput>(
    note ? { kind: note.kind, topic: note.topic, status: note.status, title: note.title, body: note.body } : { kind: "observation", topic: "", status: "", title: "", body: "" },
  );
  const [preview, setPreview] = useState(false);
  const save = useSaveNote();
  const tracked = v.kind === "experiment" || v.kind === "idea";
  const submit = () =>
    save.mutate({ ...v, status: tracked ? v.status || "open" : v.status, id: note?.id }, { onSuccess: (saved) => onDone(saved.id) });
  return (
    <form
      className="max-w-[78ch] space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h2 className="text-xl font-semibold">{note ? "Edit note" : "New note"}</h2>
      <label className="block space-y-1">
        <span className="text-xs font-medium">Title</span>
        <input
          autoFocus={!note}
          required
          value={v.title}
          maxLength={200}
          onChange={(e) => setV({ ...v, title: e.target.value })}
          placeholder="What was learned, tried or seen"
          className={cn(FIELD, "h-9 w-full")}
        />
      </label>
      <fieldset className="space-y-1">
        <legend className="text-xs font-medium">Kind</legend>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(KIND_LABEL) as NoteKind[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={v.kind === k}
              title={KIND_HINT[k]}
              onClick={() => setV({ ...v, kind: k })}
              className={cn(
                "h-8 cursor-pointer border px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                v.kind === k ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{KIND_HINT[v.kind]}</p>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-xs font-medium">Topic</span>
          <input
            list="research-topics"
            value={v.topic}
            maxLength={40}
            onChange={(e) => setV({ ...v, topic: e.target.value })}
            placeholder="Search, Health, Creators…"
            className={cn(FIELD, "h-9 w-full")}
          />
          <datalist id="research-topics">
            {[...new Set([...topics.filter((t) => t !== "General"), "Search", "Health", "Creators", "Money", "Publishing"])].map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium">Status</span>
          <select value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as NoteStatus })} className={cn(FIELD, "h-9 w-full")}>
            <option value="">{tracked ? "Open" : "None"}</option>
            {(Object.keys(STATUS_LABEL) as Exclude<NoteStatus, "">[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="space-y-1">
        <div className="flex items-baseline justify-between">
          <span className="text-xs font-medium" id="note-body-label">
            Text <span className="font-normal text-muted-foreground">· Markdown</span>
          </span>
          <button type="button" onClick={() => setPreview(!preview)} className="cursor-pointer text-xs text-primary underline underline-offset-3">
            {preview ? "Write" : "Preview"}
          </button>
        </div>
        {preview ? (
          <div className="min-h-64 border px-3 py-1">{v.body.trim() ? <Prose>{v.body}</Prose> : <p className="py-2 text-sm text-muted-foreground">Nothing yet.</p>}</div>
        ) : (
          <textarea
            aria-labelledby="note-body-label"
            value={v.body}
            onChange={(e) => setV({ ...v, body: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                if (v.title.trim()) submit();
              }
            }}
            placeholder={"What happened, the evidence, and how to apply it.\n\n**Why:** …\n**How to apply:** …"}
            className={cn(FIELD, "field-sizing-content block min-h-64 w-full resize-y py-2 font-mono text-[0.8125rem] leading-relaxed")}
          />
        )}
      </div>
      {save.isError && (
        <p role="alert" className="text-xs text-(--viz-critical)">
          Not saved. Check the title, then try again.
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending || !v.title.trim()}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => onDone(note?.id)}>
          Cancel
        </Button>
        <span className="self-center text-xs text-muted-foreground">Ctrl+Enter saves</span>
      </div>
    </form>
  );
}
