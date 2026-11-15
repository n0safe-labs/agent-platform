import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ActivityIcon, ArrowUpRightIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { orpc } from '@/lib/api';
import { duration, stateMeta, TERMINAL_STATES } from '@/lib/format';
import { cn } from '@/lib/utils';

/** The jobs that keep running while the person is elsewhere: one quiet dock, present on every page. */
export function BackgroundDock() {
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { limit: 50 } }),
        refetchInterval: 20_000,
    });
    const active = (jobs.data?.jobs ?? []).filter((job) => !TERMINAL_STATES.includes(job.state));
    if (!active.length) return null;
    const running = active.filter((job) => job.state !== 'QUEUED').length;
    return (
        <div className="fixed bottom-4 left-4 z-40 max-lg:bottom-16">
            <Popover>
                <PopoverTrigger asChild>
                    <Button size="sm" variant="outline" className="gap-2 rounded-full bg-background/95 shadow-lg backdrop-blur" aria-label={`Background tasks: ${active.length} active`}>
                        <ActivityIcon className={cn('size-3.5', running ? 'text-info' : 'text-muted-foreground')} aria-hidden="true" />
                        <span className="tabular-nums">{active.length}</span>
                        <span className="hidden sm:inline">background</span>
                        {running ? <span className="size-1.5 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-hidden="true" /> : null}
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="start" side="top" className="w-[min(24rem,calc(100vw-2rem))] gap-2 p-2">
                    <div className="flex items-center justify-between px-1 py-0.5">
                        <p className="text-sm font-medium">Background tasks</p>
                        <Link to="/" className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">All jobs <ArrowUpRightIcon className="size-3" /></Link>
                    </div>
                    <ul className="grid max-h-72 gap-1 overflow-y-auto scrollbar-thin">
                        {active.slice(0, 12).map((job) => {
                            const meta = stateMeta(job);
                            const took = job.startedAt ? duration(Date.now() - new Date(job.startedAt).getTime()) : null;
                            return (
                                <li key={job.id}>
                                    <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                                        <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', meta.tone === 'err' ? 'bg-destructive' : meta.tone === 'warn' ? 'bg-warning' : meta.tone === 'ok' ? 'bg-success' : meta.live ? 'animate-pulse bg-info motion-reduce:animate-none' : 'bg-muted-foreground')} aria-hidden="true" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate font-medium">{job.issueTitle ?? job.sourceRef}</span>
                                            <span className="block truncate text-xs text-muted-foreground">{meta.label}{job.repositoryFullName ? ` · ${job.repositoryFullName}` : ''}{took ? ` · ${took}` : ''}</span>
                                        </span>
                                        <ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                                    </Link>
                                </li>
                            );
                        })}
                    </ul>
                    {active.length > 12 ? <p className="px-2 pb-1 text-xs text-muted-foreground">+{active.length - 12} more</p> : null}
                </PopoverContent>
            </Popover>
        </div>
    );
}
