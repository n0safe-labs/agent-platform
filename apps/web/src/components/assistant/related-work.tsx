import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRightIcon, GitForkIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import type { RelatedJob } from '@/lib/assistant';
import { orpc } from '@/lib/api';
import { stateMeta, TERMINAL_STATES } from '@/lib/format';
import { cn } from '@/lib/utils';

const DOT: Record<string, string> = { ok: 'bg-success', err: 'bg-destructive', warn: 'bg-warning', info: 'bg-info', accent: 'bg-info', plain: 'bg-muted-foreground' };

/**
 * The jobs a conversation looked at or started, in the chat header: the bridge between talking about work and watching it.
 * A client-side view of what the tool cards already returned, so nothing extra is fetched.
 */
export function RelatedWork({ jobs, conversationId }: { jobs: RelatedJob[]; conversationId?: string | null }) {
    // The card is a snapshot; the jobs list is kept current by the dashboard's SSE invalidation, and the jobs page shares this exact query.
    const states = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }),
        enabled: jobs.length > 0,
        select: (data) => new Map(data.jobs.map((job) => [job.id, job] as const)),
    });
    // Jobs the assistant started are linked in the database: they stay in the list even when their card scrolled out of the messages.
    const linked = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { conversationId: conversationId ?? '', limit: 20 } }),
        enabled: Boolean(conversationId),
        select: (data) => data.jobs,
    });
    const durable = linked.data ?? [];
    const all = [...jobs];
    for (const job of durable) {
        if (all.some((entry) => entry.id === job.id)) continue;
        all.push({ id: job.id, title: job.issueTitle ?? job.sourceRef, state: job.state, repository: job.repositoryFullName, href: `/jobs/${job.id}` });
    }
    if (!all.length) return null;
    const stateOf = (job: RelatedJob) => durable.find((entry) => entry.id === job.id)?.state || states.data?.get(job.id)?.state || job.state;
    const live = all.filter((job) => {
        const state = stateOf(job);
        return state && !TERMINAL_STATES.includes(state);
    }).length;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" className="shrink-0 gap-1.5" aria-label={`Work in this conversation: ${all.length} job${all.length === 1 ? '' : 's'}`}>
                    <GitForkIcon className="size-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{all.length} job{all.length === 1 ? '' : 's'}</span>
                    {live ? <span className="size-1.5 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-label={`${live} running`} /> : null}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[min(22rem,calc(100vw-2rem))]">
                <DropdownMenuLabel>Work from this conversation</DropdownMenuLabel>
                {all.map((job) => {
                    const state = stateOf(job);
                    const meta = state ? stateMeta({ state }) : null;
                    return (
                        <DropdownMenuItem key={job.id} asChild>
                            <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="flex items-start gap-2.5">
                                <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', DOT[meta?.tone ?? 'plain'])} aria-hidden="true" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">{job.title}</span>
                                    <span className="block truncate text-xs text-muted-foreground">{job.repository ?? 'Agent job'}{meta ? ` · ${meta.label}` : ''}</span>
                                </span>
                                <ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </Link>
                        </DropdownMenuItem>
                    );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                    <Link to="/" className="justify-between">
                        All jobs
                        <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
                    </Link>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
