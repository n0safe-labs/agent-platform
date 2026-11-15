import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CopyIcon, RefreshCwIcon, SearchXIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { StatusBadge, toast } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { orpc } from '@/lib/api';
import { ActionButton, Tip } from './tip';

/** Possible duplicates across this and the linked repositories. The search runs when the popover opens. */
export function SimilarAction({ job }: { job: JobDetail }) {
    const [open, setOpen] = useState(false);
    const similar = useMutation(orpc.agentJobs.similar.mutationOptions({ onError: (error) => toast.error(error.message) }));
    const run = () => similar.mutate({ platform: job.sourcePlugin, repositoryFullName: job.sourceScope, title: job.issueTitle ?? job.sourceRef, excludeNumber: job.issueNumber, limit: 8, includeScopedRepositories: true });
    const rows = similar.data?.similar ?? [];
    return (
        <Popover
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (next) run();
            }}
        >
            <Tip label="Find similar issues">
                <PopoverTrigger asChild>
                    <ActionButton icon={<SearchXIcon />} label="Similar issues" />
                </PopoverTrigger>
            </Tip>
            <PopoverContent align="end" className="w-[min(26rem,calc(100vw-2rem))] gap-3">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <p className="text-sm font-medium">Similar issues</p>
                        <p className="text-xs text-muted-foreground">Possible duplicates across this and linked repositories.</p>
                    </div>
                    <Button size="xs" variant="outline" disabled={similar.isPending} onClick={run}><RefreshCwIcon className={similar.isPending ? 'animate-spin motion-reduce:animate-none' : undefined} />Search again</Button>
                </div>
                {similar.isPending ? (
                    <div className="grid gap-2" role="status" aria-label="Searching">
                        {[0, 1, 2].map((index) => <Skeleton key={index} className="h-10" />)}
                    </div>
                ) : similar.isError ? (
                    <p className="text-sm text-destructive" role="alert">The search failed: {similar.error.message}</p>
                ) : !similar.data ? null : !rows.length ? (
                    <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">No similar open issues found{similar.data.scanned ? ` among ${similar.data.scanned} scanned` : ''}.</p>
                ) : (
                    <ul className="grid max-h-80 gap-1.5 overflow-y-auto">
                        {rows.map((issue) => {
                            const ref = `${issue.repositoryFullName}#${issue.number}`;
                            return (
                                <li key={ref} className="flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                    <span className="min-w-0 flex-1">
                                        <span className="line-clamp-2 break-words font-medium">{issue.title}</span>
                                        <span className="block truncate text-xs text-muted-foreground">{ref}{issue.state ? ` · ${issue.state}` : ''}</span>
                                    </span>
                                    <StatusBadge tone={issue.score > 0.6 ? 'warn' : 'plain'} className="shrink-0">{Math.round(issue.score * 100)}%</StatusBadge>
                                    <Button type="button" variant="ghost" size="icon-xs" aria-label={`Copy ${ref}`} title={`Copy ${ref}`} onClick={() => void navigator.clipboard?.writeText(ref).then(() => toast.success('Reference copied'), () => toast.error('Could not copy'))}><CopyIcon /></Button>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </PopoverContent>
        </Popover>
    );
}
