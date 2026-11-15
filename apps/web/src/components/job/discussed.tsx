import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { MessageSquareIcon } from 'lucide-react';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

/**
 * Conversations that asked about this job (the id is part of the question the dashboard sends). A quiet way back from a
 * run to the discussion that led to it; nothing renders when there is none, and the API only searches the person's own chats.
 */
export function DiscussedInAssistant({ jobId }: { jobId: string }) {
    const search = useQuery({
        ...orpc.assistant.search.queryOptions({ input: { query: jobId, limit: 6 } }),
        staleTime: 60_000,
        retry: false,
    });
    const hits = search.data?.hits ?? [];
    if (!hits.length) return null;
    return (
        <section className="grid gap-2" aria-label="Conversations about this job">
            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                <MessageSquareIcon className="size-3.5" aria-hidden="true" />Discussed in the assistant
            </h3>
            <ul className="grid gap-1.5">
                {hits.map((hit) => (
                    <li key={hit.messageId}>
                        <Link
                            to="/chat"
                            search={{ c: hit.conversationId, m: hit.messageId }}
                            className="block rounded-md border bg-card px-2.5 py-2 text-sm transition-colors hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                            <span className="flex items-center gap-2">
                                <span className="min-w-0 flex-1 truncate font-medium">{hit.conversationTitle}</span>
                                <span className="shrink-0 text-[11px] text-muted-foreground">{relativeTime(hit.createdAt)}</span>
                            </span>
                            <span className="mt-0.5 block line-clamp-2 text-xs text-muted-foreground">{hit.snippet}</span>
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    );
}
