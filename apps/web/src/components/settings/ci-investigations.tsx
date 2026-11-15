import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLinkIcon, SearchIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

interface Entry {
    at: string;
    title: string;
    jobId?: string;
    runUrl?: string | null;
    reason?: string;
}

/** Recent automatic investigations for one project, and the failures that were deliberately not investigated. */
export function CiInvestigations({ scope }: { scope: string }) {
    const cut = scope.indexOf(':');
    const platform = cut === -1 ? '' : scope.slice(0, cut);
    const repository = cut === -1 ? '' : scope.slice(cut + 1);

    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { repositoryFullName: repository, limit: 50 } }),
        enabled: Boolean(repository),
        refetchInterval: 30_000,
    });
    const deliveries = useQuery({
        ...orpc.codeHost.deliveries.queryOptions({ input: { platform, limit: 100 } }),
        enabled: Boolean(platform),
        refetchInterval: 30_000,
    });

    const investigations = (jobs.data?.jobs ?? []).filter(
        (job) => job.repositoryFullName === repository && job.trigger === 'manual' && job.triggerActor === 'ci' && job.role === 'investigator',
    );
    const skips = (deliveries.data?.deliveries ?? []).filter(
        (row) =>
            row.repositoryFullName === repository &&
            (row.event === 'workflow_run' || row.event === 'check_suite') &&
            row.outcome === 'ignored' &&
            Boolean(row.reason?.startsWith('CI investigation skipped')),
    );

    const entries: Entry[] = [
        ...investigations.map((job) => ({
            at: job.createdAt,
            title: job.issueTitle?.trim() || `Investigation ${job.id.slice(0, 8)}`,
            jobId: job.id,
            runUrl: job.issueUrl,
        })),
        ...skips.map((row) => ({
            at: row.receivedAt,
            title: 'A failing run was not investigated',
            reason: row.reason ?? 'No reason recorded',
        })),
    ]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, 8);

    const loading = jobs.isLoading || deliveries.isLoading;
    const failed = jobs.isError || deliveries.isError;

    return (
        <Card>
            <CardHeader>
                <CardTitle>Automatic investigations</CardTitle>
                <CardDescription>Failing runs on the default branch that started an investigator, and the ones that were skipped with the reason. Turn it on above.</CardDescription>
            </CardHeader>
            <CardContent>
                {loading ? (
                    <ListSkeleton rows={3} />
                ) : failed ? (
                    <Notice tone="err" title="Could not load the investigations">
                        {(jobs.error ?? deliveries.error) instanceof Error ? (jobs.error ?? deliveries.error)?.message : 'Try again in a moment.'}
                    </Notice>
                ) : !entries.length ? (
                    <EmptyState icon={<SearchIcon />} title="Nothing has been investigated yet">
                        A failed workflow on the default branch shows up here once the setting above is on.
                    </EmptyState>
                ) : (
                    <ul className="grid gap-3">
                        {entries.map((entry, index) => (
                            <li key={`${entry.at}-${index}`} className="grid gap-0.5 text-sm">
                                <span className="font-medium">
                                    {entry.jobId ? (
                                        <Link to="/jobs/$jobId" params={{ jobId: entry.jobId }} className="break-words underline-offset-4 hover:underline">
                                            {entry.title}
                                        </Link>
                                    ) : (
                                        <span className="break-words text-muted-foreground">{entry.title}</span>
                                    )}
                                </span>
                                {entry.reason ? <span className="text-muted-foreground">{entry.reason}</span> : null}
                                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                    <span>{relativeTime(entry.at)}</span>
                                    {entry.jobId ? <span>· job {entry.jobId.slice(0, 8)}</span> : <span>· not investigated</span>}
                                    {entry.runUrl ? (
                                        <a href={entry.runUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
                                            run <ExternalLinkIcon className="size-3" aria-hidden="true" />
                                        </a>
                                    ) : null}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}
