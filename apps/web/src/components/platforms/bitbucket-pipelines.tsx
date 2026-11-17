import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PlayIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice, SelectField, StatusBadge } from '@/components/app/kit';
import { DataSourceBadge, runsSource } from '@/components/app/data-source';
import { relativeTime } from '@/lib/format';
import { formatDuration, pluginJson, statusTone } from './plugin-api';
import type { HostStatus } from './types';

type Pipeline = {
    uuid: string;
    buildNumber: number;
    status: string | null;
    result: string | null;
    ref: string | null;
    sha: string | null;
    createdAt: string | null;
    completedAt: string | null;
    duration: number | null;
    url: string;
};

type Step = {
    uuid: string;
    name: string | null;
    status: string | null;
    result: string | null;
    startedAt: string | null;
    completedAt: string | null;
    duration: number | null;
};

/** Recent Bitbucket pipeline runs and, for the one picked, its steps with status and duration. */
export function BitbucketPipelines({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [pipeline, setPipeline] = useState<string | null>(null);
    const runs = useQuery({
        queryKey: ['bitbucket-pipelines', scope],
        enabled: Boolean(scope),
        retry: false,
        staleTime: 20_000,
        queryFn: () => pluginJson<{ ok: true; pipelines: Pipeline[] }>('bitbucket', `pipelines?${new URLSearchParams({ scope, limit: '10' })}`),
    });
    const steps = useQuery({
        queryKey: ['bitbucket-pipeline-steps', scope, pipeline],
        enabled: Boolean(scope) && Boolean(pipeline),
        retry: false,
        queryFn: () => pluginJson<{ ok: true; steps: Step[] }>('bitbucket', `pipelines/${encodeURIComponent(pipeline ?? '')}/steps?${new URLSearchParams({ scope })}`),
    });
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PlayIcon className="size-4" />Pipelines</CardTitle>
                <CardDescription>Recent Bitbucket pipeline runs and their steps.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="Bitbucket is not connected">Add the Bitbucket credentials on the Platforms page to read pipeline runs and their steps.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PlayIcon className="size-4" />Pipelines{runs.data ? <DataSourceBadge source={runsSource(runs.data.pipelines.length)} detail={`${runs.data.pipelines.length} pipeline run(s) reported by Bitbucket. At most the ten newest are read.`} /> : null}</CardTitle>
                <CardDescription>The ten newest pipeline runs of a repository, and the steps of the one you open. “—” duration means Bitbucket did not measure it; Bitbucket reports no per-step log URL here, so open the run to read logs.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <SelectField
                    label="Repository"
                    value={scope}
                    options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))}
                    onChange={(value) => { setScope(String(value)); setPipeline(null); }}
                />
                {runs.isLoading ? (
                    <ListSkeleton rows={3} />
                ) : runs.isError ? (
                    <Notice tone="warn" title="Could not read the pipeline runs">{runs.error.message}</Notice>
                ) : runs.data?.pipelines.length ? (
                    <ul className="grid gap-1">
                        {runs.data.pipelines.map((run) => (
                            <li key={run.uuid} className="rounded-md border">
                                <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-sm">
                                    <StatusBadge tone={statusTone(run.result ?? run.status)}>{run.result ?? run.status ?? 'unknown'}</StatusBadge>
                                    <span className="font-mono text-xs">#{run.buildNumber}</span>
                                    <span className="min-w-0 flex-1 break-all">{run.ref ?? 'unknown ref'}{run.sha ? ` · ${run.sha.slice(0, 8)}` : ''}</span>
                                    <span className="text-xs text-muted-foreground">{run.createdAt ? relativeTime(run.createdAt) : '—'} · {formatDuration(run.duration)}</span>
                                    <a href={run.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                    <Button size="sm" variant="ghost" onClick={() => setPipeline(pipeline === run.uuid ? null : run.uuid)}>
                                        {pipeline === run.uuid ? 'Hide steps' : 'Steps'}
                                    </Button>
                                </div>
                                {pipeline === run.uuid ? (
                                    <div className="border-t px-2.5 py-2">
                                        {steps.isLoading ? (
                                            <ListSkeleton rows={2} />
                                        ) : steps.isError ? (
                                            <Notice tone="warn" title="Could not read the steps">{steps.error.message}</Notice>
                                        ) : steps.data?.steps.length ? (
                                            <ul className="grid gap-1">
                                                {steps.data.steps.map((step) => (
                                                    <li key={step.uuid} className="flex flex-wrap items-center gap-2 text-xs">
                                                        <StatusBadge tone={statusTone(step.result ?? step.status)}>{step.result ?? step.status ?? 'unknown'}</StatusBadge>
                                                        <span className="min-w-0 flex-1 break-all">{step.name ?? step.uuid}</span>
                                                        <span className="text-muted-foreground">{formatDuration(step.duration)}</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : (
                                            <p className="text-xs text-muted-foreground">This run has no step yet.</p>
                                        )}
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyState title="No pipeline yet">Nothing has run in this repository since the bot can see it.</EmptyState>
                )}
                {runs.data && runs.data.pipelines.length >= 10 ? <p className="text-xs text-muted-foreground">Showing the ten newest runs; older runs are not read.</p> : null}
            </CardContent>
        </Card>
    );
}
