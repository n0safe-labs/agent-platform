import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BookOpenIcon, BrainIcon, ExternalLinkIcon, PinIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { orpc } from '@/lib/api';

/** A memory the run was given, as recorded in its `agent.memory_context` event. */
export interface CitedMemory {
    id: string;
    title: string;
    kind: string;
    scope: string;
    pinned: boolean;
}

/** A knowledge page named in `agent.knowledge_context`: the excerpt offered to the run came from it. */
export interface CitedPage {
    uri: string;
    title: string;
    url: string | null;
    sourceName: string;
}

export interface RunCitations {
    memories: CitedMemory[];
    pages: CitedPage[];
}

type EventLike = { type: string; payload: Record<string, unknown> | null };

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * Which memories and knowledge pages the run was actually offered, read from its events. Deduplicated across events (a
 * retried run records them again) and bounded, so the panel stays a summary rather than a dump.
 */
export function parseCitations(events: readonly EventLike[], limit = 12): RunCitations {
    const memories = new Map<string, CitedMemory>();
    const pages = new Map<string, CitedPage>();
    for (const event of events) {
        const payload = event.payload;
        if (!payload) continue;
        if (event.type === 'agent.memory_context') {
            const list = Array.isArray(payload.memories) ? payload.memories : [];
            for (const raw of list) {
                if (!raw || typeof raw !== 'object') continue;
                const entry = raw as Record<string, unknown>;
                const id = text(entry.id, 80);
                const title = text(entry.title, 200);
                if (!id || !title || memories.has(id)) continue;
                memories.set(id, { id, title, kind: text(entry.kind, 40) || 'fact', scope: text(entry.scope, 200), pinned: entry.pinned === true });
            }
        }
        if (event.type === 'agent.knowledge_context') {
            const list = Array.isArray(payload.pages) ? payload.pages : [];
            for (const raw of list) {
                if (!raw || typeof raw !== 'object') continue;
                const entry = raw as Record<string, unknown>;
                const uri = text(entry.uri, 500);
                const title = text(entry.title, 200) || uri;
                if (!uri || pages.has(uri)) continue;
                pages.set(uri, {
                    uri,
                    title,
                    url: typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url) ? entry.url : null,
                    sourceName: text(entry.sourceName, 120),
                });
            }
        }
    }
    return { memories: [...memories.values()].slice(0, limit), pages: [...pages.values()].slice(0, limit) };
}

/**
 * "Used this run": the shared memories and knowledge pages the worker put in the prompt. Read from the job's own events, so
 * it shows what really happened instead of what the retrieval would have chosen today.
 */
export function MemoryCitations({ jobId }: { jobId: string }) {
    const query = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: { jobId, limit: 500, tail: true } }), staleTime: 30_000 });
    const { memories, pages } = parseCitations(query.data?.events ?? []);
    if (!memories.length && !pages.length) return null;
    return (
        <section className="grid gap-2 rounded-md border bg-muted/20 p-2.5" aria-label="Used this run">
            <h3 className="flex items-center gap-1.5 text-sm font-medium">
                <BrainIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                Used this run
            </h3>
            {memories.length ? (
                <div className="grid gap-1">
                    <p className="text-[11px] font-medium text-muted-foreground">Memories offered ({memories.length})</p>
                    <ul className="grid gap-1">
                        {memories.map((memory) => (
                            <li key={memory.id} className="flex min-w-0 items-baseline gap-1.5 text-xs">
                                {memory.pinned ? <PinIcon className="size-3 shrink-0 text-muted-foreground" aria-label="Pinned" /> : null}
                                <Link to="/knowledge" className="min-w-0 flex-1 truncate underline-offset-4 hover:underline" title={memory.scope}>
                                    {memory.title}
                                </Link>
                                <Badge variant="outline" className="shrink-0 text-[10px]">{memory.kind}</Badge>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
            {pages.length ? (
                <div className="grid gap-1 border-t pt-1.5">
                    <p className="text-[11px] font-medium text-muted-foreground">Knowledge pages ({pages.length})</p>
                    <ul className="grid gap-1">
                        {pages.map((page) => (
                            <li key={page.uri} className="flex min-w-0 items-baseline gap-1.5 text-xs">
                                <BookOpenIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <Link to="/knowledge" className="min-w-0 flex-1 truncate underline-offset-4 hover:underline" title={page.uri}>
                                    {page.title}
                                    {page.sourceName ? <span className="text-muted-foreground"> · {page.sourceName}</span> : null}
                                </Link>
                                {page.url ? (
                                    <a href={page.url} target="_blank" rel="noreferrer noopener" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label={`Open ${page.title}`}>
                                        <ExternalLinkIcon className="size-3" aria-hidden="true" />
                                    </a>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </section>
    );
}
