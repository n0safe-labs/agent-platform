import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { RefreshCwIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { StatusBadge, toast } from '@/components/app/kit';
import { actionsApi } from './action-api';

const toneOf = (state: string) => (state === 'SUCCEEDED' ? 'ok' : state === 'FAILED' || state === 'TIMED_OUT' ? 'err' : state === 'CANCELLED' ? 'plain' : 'info');

/** One compact column of project health, honest about a project that has never run and about stale knowledge. */
export function ProjectHealthCell({ project }: { project: string }) {
    const queryClient = useQueryClient();
    const health = useQuery({ ...actionsApi.health.queryOptions({ input: { project } }), staleTime: 30_000, refetchInterval: 60_000 });
    const refresh = useMutation(
        actionsApi.run.mutationOptions({
            onSuccess: () => {
                toast.success('Knowledge refresh started');
                void queryClient.invalidateQueries({ queryKey: actionsApi.health.queryKey({ input: { project } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    if (health.isLoading) return <span className="text-xs text-muted-foreground">…</span>;
    if (health.isError) return <span className="text-xs text-muted-foreground" title={health.error.message}>—</span>;
    const value = health.data;
    if (!value) return null;
    const freshness = value.knowledgeFreshness;
    const stale = freshness?.status === 'stale';

    return (
        <div className="grid gap-1 text-xs">
            <div className="flex flex-wrap items-center gap-1">
                {value.lastJob ? (
                    <Link to="/jobs/$jobId" params={{ jobId: value.lastJob.id }} title={`Last job · ${value.lastJob.title ?? 'no title'} · ${value.lastJob.at.slice(0, 10)}`}>
                        <StatusBadge tone={toneOf(value.lastJob.state)}>{value.lastJob.state.toLowerCase().replace(/_/g, ' ')}</StatusBadge>
                    </Link>
                ) : (
                    <span className="text-muted-foreground">No runs yet</span>
                )}
                {value.successRate30d !== null ? (
                    <span className="text-muted-foreground" title={`${value.jobs30d} finished ${value.jobs30d === 1 ? 'job' : 'jobs'} in the last 30 days`}>
                        {Math.round(value.successRate30d * 100)}% · 30d
                    </span>
                ) : null}
            </div>
            <div className="flex flex-wrap gap-1">
                {value.activeJobs > 0 ? <Badge variant="secondary">{value.activeJobs} active</Badge> : null}
                {value.pendingApprovals > 0 ? <Badge variant="outline">{value.pendingApprovals} approval{value.pendingApprovals === 1 ? '' : 's'}</Badge> : null}
                {value.overdueSchedules > 0 ? <Badge variant="destructive">{value.overdueSchedules} overdue</Badge> : null}
                {stale ? (
                    <span className="inline-flex items-center gap-1">
                        <Badge variant="destructive" title={freshness.commitsBehind === null ? 'The profile is older than the recent history' : `The profile is ${freshness.commitsBehind} commits behind HEAD`}>
                            knowledge stale{freshness.commitsBehind === null ? '' : ` · ${freshness.commitsBehind}`}
                        </Badge>
                        <Button size="icon-sm" variant="ghost" aria-label="Refresh project knowledge" title="Refresh now" disabled={refresh.isPending} onClick={() => refresh.mutate({ action: 'refresh_knowledge', project })}>
                            <RefreshCwIcon />
                        </Button>
                    </span>
                ) : null}
            </div>
            <div className="text-[11px] text-muted-foreground" title={`${value.memories.project} project memories, ${value.memories.repository} repository memories`}>
                {value.notesPages} note{value.notesPages === 1 ? '' : 's'} · {value.memories.total} memor{value.memories.total === 1 ? 'y' : 'ies'}
            </div>
        </div>
    );
}
