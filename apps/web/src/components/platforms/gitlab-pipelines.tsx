import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PlayIcon, ScrollTextIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice, SelectField, StatusBadge } from '@/components/app/kit';
import { DataSourceBadge, runsSource } from '@/components/app/data-source';
import { relativeTime } from '@/lib/format';
import { formatDuration, pluginJson, statusTone } from './plugin-api';
import type { HostStatus } from './types';

type Pipeline = {
    id: number;
    status: string;
    ref: string | null;
    sha: string | null;
    url: string;
    createdAt: string | null;
    updatedAt: string | null;
    duration: number | null;
    author: string | null;
};

type Job = {
    id: number | null;
    name: string;
    stage: string | null;
    status: string;
    duration: number | null;
    startedAt: string | null;
    finishedAt: string | null;
    url: string | null;
    logUrl: string | null;
    failureReason: string | null;
};

/** Recent GitLab pipelines and, for the one picked, its jobs with status, duration and a log link. */
export function GitlabPipelines({ status }: { status: HostStatus }) {
    const [scope, setScope] = useState(status.scopes[0]?.id ?? '');
    const [pipeline, setPipeline] = useState<number | null>(null);
    const pipelines = useQuery({
        queryKey: ['gitlab-pipelines', scope],
        enabled: Boolean(scope),
        retry: false,
        staleTime: 20_000,
        queryFn: () => pluginJson<{ ok: true; pipelines: Pipeline[] }>('gitlab', `pipelines?${new URLSearchParams({ scope, limit: '10' })}`),
    });
    const jobs = useQuery({
        queryKey: ['gitlab-pipeline-jobs', scope, pipeline],
        enabled: Boolean(scope) && pipeline !== null,
        retry: false,
        queryFn: () => pluginJson<{ ok: true; jobs: Job[] }>('gitlab', `pipelines/${pipeline}/jobs?${new URLSearchParams({ scope })}`),
    });
    if (!status.configured) return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PlayIcon className="size-4" />Pipelines</CardTitle>
                <CardDescription>Recent GitLab pipelines and the jobs of the one you open.</CardDescription>
            </CardHeader>
            <CardContent>
                <Notice tone="info" title="GitLab is not connected">Add the GitLab address and access token on the Platforms page to read pipelines, jobs and their logs.</Notice>
            </CardContent>
        </Card>
    );
    if (!status.scopes.length) return null;
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PlayIcon className="size-4" />Pipelines{pipelines.data ? <DataSourceBadge source={runsSource(pipelines.data.pipelines.length)} detail={`${pipelines.data.pipelines.length} pipeline(s) reported by GitLab. At most the ten newest are read.`} /> : null}</CardTitle>
                <CardDescription>The ten newest pipelines of a project, and the jobs of the one you open. The log link points at the job's raw trace; “—” duration means GitLab did not measure it.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <SelectField
                    label="Project"
                    value={scope}
                    options={status.scopes.map((entry) => ({ value: entry.id, label: entry.label }))}
                    onChange={(value) => { setScope(String(value)); setPipeline(null); }}
                />
                {pipelines.isLoading ? (
                    <ListSkeleton rows={3} />
                ) : pipelines.isError ? (
                    <Notice tone="warn" title="Could not read the pipelines">{pipelines.error.message}</Notice>
                ) : pipelines.data?.pipelines.length ? (
                    <ul className="grid gap-1">
                        {pipelines.data.pipelines.map((entry) => (
                            <li key={entry.id} className="rounded-md border">
                                <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-sm">
                                    <StatusBadge tone={statusTone(entry.status)}>{entry.status}</StatusBadge>
                                    <span className="font-mono text-xs">#{entry.id}</span>
                                    <span className="min-w-0 flex-1 break-all">{entry.ref ?? 'unknown ref'}{entry.author ? ` · ${entry.author}` : ''}</span>
                                    <span className="text-xs text-muted-foreground">{entry.createdAt ? relativeTime(entry.createdAt) : '—'} · {formatDuration(entry.duration)}</span>
                                    <a href={entry.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                    <Button size="sm" variant="ghost" onClick={() => setPipeline(pipeline === entry.id ? null : entry.id)}>
                                        {pipeline === entry.id ? 'Hide jobs' : 'Jobs'}
                                    </Button>
                                </div>
                                {pipeline === entry.id ? (
                                    <div className="border-t px-2.5 py-2">
                                        {jobs.isLoading ? (
                                            <ListSkeleton rows={2} />
                                        ) : jobs.isError ? (
                                            <Notice tone="warn" title="Could not read the jobs">{jobs.error.message}</Notice>
                                        ) : jobs.data?.jobs.length ? (
                                            <ul className="grid gap-1">
                                                {jobs.data.jobs.map((job) => (
                                                    <li key={`${job.id}-${job.name}`} className="flex flex-wrap items-center gap-2 text-xs">
                                                        <StatusBadge tone={statusTone(job.status)}>{job.status}</StatusBadge>
                                                        <span className="min-w-0 break-all font-mono">{job.stage ? `${job.stage} · ` : ''}{job.name}</span>
                                                        <span className="text-muted-foreground">{formatDuration(job.duration)}</span>
                                                        {job.failureReason ? <span className="text-destructive">{job.failureReason}</span> : null}
                                                        <span className="min-w-0 flex-1" />
                                                        {job.logUrl ? (
                                                            <a href={job.logUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4"><ScrollTextIcon className="size-3" />Log</a>
                                                        ) : <span className="text-muted-foreground">no log link</span>}
                                                        {job.url ? <a href={job.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Job</a> : null}
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : (
                                            <p className="text-xs text-muted-foreground">This pipeline has no job.</p>
                                        )}
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyState title="No pipeline yet">Nothing has run in this project since the bot can see it.</EmptyState>
                )}
                {pipelines.data && pipelines.data.pipelines.length >= 10 ? <p className="text-xs text-muted-foreground">Showing the ten newest pipelines; older runs are not read.</p> : null}
            </CardContent>
        </Card>
    );
}
