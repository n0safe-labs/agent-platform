import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute } from '@tanstack/react-router';
import { ExternalLinkIcon } from 'lucide-react';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@n0safe-labs/ui/components/shadcn/breadcrumb';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { KeyValue, LoadingButton, Notice, PageHeader, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { orpc, invalidateRouters } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { JobOutcome } from '@/components/job-outcome';
import { SessionView } from '@/components/session-chat';
import { PanelFrame } from '@/components/extensions/panel-frame';
import { TellAgent } from '@/components/tell-agent';
import { RetryDialog } from '@/components/session/retry-dialog';
import { toTone } from '@/components/session/summary';
import { useJobSession, type JobDetail } from '@/components/session/use-job-session';
import { FAILURE_LABEL, stateMeta, TERMINAL_STATES, TRIGGER_LABEL, relativeTime } from '@/lib/format';

export const Route = createFileRoute('/jobs/$jobId')({
    head: () => ({ meta: [{ title: 'Job · Agent Platform' }] }),
    component: JobDetailPage,
});

function JobDetailPage() {
    const { jobId } = Route.useParams();
    const queryClient = useQueryClient();
    const { canWrite } = useAuth();
    const [mounted, setMounted] = useState(false);
    const [sessionOpen, setSessionOpen] = useState(false);
    useEffect(() => {
        setMounted(true);
        // `#session` makes the transcript linkable and survives a reload.
        if (window.location.hash === '#session') setSessionOpen(true);
    }, []);
    const openSession = () => {
        setSessionOpen(true);
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#session`);
    };
    const closeSession = () => {
        setSessionOpen(false);
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    };

    const data = useJobSession(jobId, mounted);
    const { jobQuery, eventsQuery, session, sessionLive, accessRequests, parent } = data;

    const onError = (error: Error) => toast.error(error.message);
    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: orpc.agentJobs.get.queryKey({ input: { jobId } }) });
        void invalidateRouters(queryClient, 'agentJobs');
    };
    const cancel = useMutation(orpc.agentJobs.cancel.mutationOptions({ onSuccess: () => { toast.success('Cancelling…'); refresh(); }, onError }));

    if (!mounted || jobQuery.isLoading) return <div className="grid gap-4"><Skeleton className="h-8 w-80 max-w-full" /><Skeleton className="h-36" /></div>;
    if (jobQuery.error) {
        return (
            <Notice tone="err" title="Could not load this job">
                {jobQuery.error.message}
                <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => void jobQuery.refetch()}>Retry</Button>
                    <Button asChild size="sm" variant="outline"><Link to="/">Back to jobs</Link></Button>
                </div>
            </Notice>
        );
    }
    const job = jobQuery.data?.job;
    if (!job) return <Notice tone="err" title="Job not found">This job does not exist, or it was removed. <Link to="/" className="underline underline-offset-4">Back to jobs →</Link></Notice>;

    const meta = stateMeta(job);
    const finished = TERMINAL_STATES.includes(job.state);
    const title = job.issueTitle ?? `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`;
    // The request and the code can be on different platforms (a Jira ticket solved in a GitHub repository).
    const split = job.sourcePlugin !== job.codePlugin || job.sourceScope !== job.repositoryFullName;
    const waitingForAccess = job.state === 'WAITING_FOR_INPUT' && accessRequests.some((request) => request.status === 'pending');
    const publication = (job.validation as { publicationReason?: string } | null)?.publicationReason;

    return (
        <div className="grid gap-6">
            <PageHeader
                back={
                    <Breadcrumb>
                        <BreadcrumbList>
                            <BreadcrumbItem><BreadcrumbLink asChild><Link to="/">Jobs</Link></BreadcrumbLink></BreadcrumbItem>
                            {parent ? (
                                <>
                                    <BreadcrumbSeparator />
                                    <BreadcrumbItem>
                                        <BreadcrumbLink asChild><Link to="/jobs/$jobId" params={{ jobId: parent.id }}>Sub-agent of {parent.sourceRef}{parent.issueTitle ? ` · ${parent.issueTitle}` : ''}</Link></BreadcrumbLink>
                                    </BreadcrumbItem>
                                </>
                            ) : null}
                            <BreadcrumbSeparator />
                            <BreadcrumbItem><BreadcrumbPage>{job.sourceRef}</BreadcrumbPage></BreadcrumbItem>
                        </BreadcrumbList>
                    </Breadcrumb>
                }
                title={
                    <span className="flex flex-wrap items-center gap-3">
                        {title} <StatusBadge tone={toTone(meta.tone)} pulse={meta.live}>{meta.label}</StatusBadge>
                        <Badge variant="outline">{job.sourcePlugin}</Badge>
                        {parent ? <Badge variant="secondary">Sub-agent</Badge> : null}
                    </span>
                }
                description={
                    <>
                        {job.issueUrl ? <a href={job.issueUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">{job.sourceRef} on {job.sourcePlugin} ↗</a> : job.sourceRef}
                        {split ? <> · the code is in <strong>{job.codePlugin}: {job.repositoryFullName}</strong></> : null}
                    </>
                }
                actions={
                    <>
                        {job.pullRequestUrl ? (
                            <Button asChild>
                                <a href={job.pullRequestUrl} target="_blank" rel="noreferrer">Open draft pull/merge request <ExternalLinkIcon /></a>
                            </Button>
                        ) : null}
                        {!finished ? <LoadingButton variant="destructive" disabled={!canWrite} loading={cancel.isPending} onClick={() => cancel.mutate({ jobId })}>Cancel</LoadingButton> : null}
                        {finished ? <RetryDialog jobId={jobId} /> : null}
                    </>
                }
            />

            {job.state === 'FAILED' || job.state === 'TIMED_OUT' ? (
                <Notice tone="err" title={FAILURE_LABEL[job.failureKind ?? ''] ?? 'This job failed'}>{job.failureMessage}</Notice>
            ) : null}
            {job.state === 'SUCCEEDED' ? (
                <Notice tone="ok" title={job.pullRequestUrl ? 'Done: a draft pull/merge request is ready for review' : job.role === 'code_reviewer' ? 'Done: the review is on the pull/merge request' : 'Done'}>
                    {job.pullRequestUrl ? (
                        <a href={job.pullRequestUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">Review the draft pull/merge request ↗</a>
                    ) : (
                        String(publication ?? 'Nothing needed to be published.')
                    )}
                </Notice>
            ) : null}
            {waitingForAccess ? (
                <Notice tone="warn" title="The agent needs access to more repositories">
                    An administrator must decide before it continues. The requests are in the session below (Access tab).
                </Notice>
            ) : job.state === 'WAITING_FOR_INPUT' ? (
                <Notice tone="warn" title="The agent needs more information">Answer in the session below and the job continues with a fresh worker.</Notice>
            ) : null}

            <Card>
                <CardContent>
                    <KeyValue
                        items={[
                            ['Started by', <>{job.triggerActor ?? '—'} <span className="text-muted-foreground">· {TRIGGER_LABEL[job.trigger] ?? job.trigger}</span></>],
                            ['Started', relativeTime(job.startedAt ?? job.createdAt)],
                            ['Branch', job.branchName ? <code>{job.branchName}</code> : '—'],
                            ['Base', job.baseRef ? <code>{job.baseRef}{job.baseSha ? `@${job.baseSha.slice(0, 7)}` : ''}</code> : '—'],
                        ]}
                    />
                </CardContent>
            </Card>

            {!finished ? <TellAgent jobId={jobId} canWrite={canWrite} /> : null}

            <JobOutcome job={job} session={session} live={sessionLive} onOpenSession={openSession} />

            {eventsQuery.isError ? (
                <Notice tone="err" title="Could not load the session">
                    {eventsQuery.error.message} <Button size="xs" variant="outline" onClick={() => void eventsQuery.refetch()}>Retry</Button>
                </Notice>
            ) : (
                <SessionView data={data} job={job} />
            )}

            <div className="grid gap-6 lg:grid-cols-2">
                <SimilarIssues job={job} />
                <SpawnSubAgent job={job} canWrite={canWrite} />
            </div>

            <JobPanels jobId={jobId} />

            <Sheet open={sessionOpen} onOpenChange={(open) => (open ? openSession() : closeSession())}>
                <SheetContent className="w-full gap-0 p-0 data-[side=right]:sm:max-w-3xl">
                    <SheetHeader className="border-b pr-12">
                        <SheetTitle>Agent session</SheetTitle>
                        <SheetDescription>{job.sourceRef} · {meta.label}</SheetDescription>
                    </SheetHeader>
                    <div className="min-h-0 flex-1 overflow-y-auto p-3">
                        {sessionOpen ? <SessionView data={data} job={job} variant="stacked" /> : null}
                    </div>
                </SheetContent>
            </Sheet>
        </div>
    );
}

/** Pages that extensions add to a job, one card each. Nothing is shown when no extension adds any. */
function JobPanels({ jobId }: { jobId: string }) {
    const panels = useQuery({ ...orpc.extensions.panels.queryOptions({ input: {} }), select: (data) => data.panels.filter((panel) => panel.placement === 'job') });
    if (!panels.data?.length) return null;
    return (
        <div className="grid gap-6">
            {panels.data.map((panel) => (
                <Card key={`${panel.extensionId}:${panel.id}`}>
                    <CardHeader>
                        <CardTitle>{panel.title}</CardTitle>
                        <CardDescription>From the extension {panel.extensionName}, shown in a sandbox.</CardDescription>
                    </CardHeader>
                    <CardContent>
                        <PanelFrame extensionId={panel.extensionId} panelId={panel.id} jobId={jobId} title={`${panel.extensionName}: ${panel.title}`} className="h-[70svh]" />
                    </CardContent>
                </Card>
            ))}
        </div>
    );
}

function SimilarIssues({ job }: { job: JobDetail }) {
    const similar = useMutation(orpc.agentJobs.similar.mutationOptions({ onError: (error) => toast.error(error.message) }));
    return (
        <Card>
            <CardHeader>
                <CardTitle>Similar issues</CardTitle>
                <CardDescription>Possible duplicates across this and linked repositories.</CardDescription>
                <CardAction>
                    <LoadingButton size="sm" variant="outline" loading={similar.isPending} onClick={() => similar.mutate({ platform: job.sourcePlugin, repositoryFullName: job.sourceScope, title: job.issueTitle ?? job.sourceRef, excludeNumber: job.issueNumber, limit: 8, includeScopedRepositories: true })}>
                        Find
                    </LoadingButton>
                </CardAction>
            </CardHeader>
            <CardContent>
                {!similar.data ? (
                    <p className="text-sm text-muted-foreground">Press Find to look for related issues.</p>
                ) : !similar.data.similar.length ? (
                    <p className="text-sm text-muted-foreground">No similar open issues found.</p>
                ) : (
                    <ul className="grid gap-2">
                        {similar.data.similar.map((issue) => (
                            <li key={`${issue.repositoryFullName}#${issue.number}`} className="flex items-start justify-between gap-3 text-sm">
                                <span className="min-w-0"><strong>#{issue.number}</strong> {issue.title}<span className="text-muted-foreground"> · {issue.repositoryFullName}</span></span>
                                <StatusBadge tone={issue.score > 0.6 ? 'warn' : 'plain'} className="shrink-0">{Math.round(issue.score * 100)}% match</StatusBadge>
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}

/** Start a sub-agent on a real issue picked from this repository or the ones it may read. */
function SpawnSubAgent({ job, canWrite }: { job: JobDetail; canWrite: boolean }) {
    const queryClient = useQueryClient();
    const configs = useQuery(orpc.agentJobs.listRepositories.queryOptions({ input: {} }));
    // Follow-up items are created on the platform the request came from, in its own scope (or the extra ones the policy allows).
    const config = configs.data?.repositories.find((entry) => entry.sourcePlugin === job.sourcePlugin && entry.repositoryFullName === job.sourceScope);
    const allowed = [job.sourceScope, ...(config?.scopeRepositories ?? [])];
    const [repository, setRepository] = useState(job.sourceScope);
    const [number, setNumber] = useState<number | ''>('');
    const items = useQuery(orpc.agentJobs.assignItems.queryOptions({ input: { platform: job.sourcePlugin, repositoryFullName: repository, kind: 'issue' } }));
    const spawn = useMutation(
        orpc.agentJobs.spawn.mutationOptions({
            onSuccess: (result) => {
                if (result.spawned) { toast.success('Sub-agent started'); void invalidateRouters(queryClient, 'agentJobs'); }
                else toast.error(result.reason ?? 'Not started');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const enabled = Boolean(config?.createSubAgents) && !job.parentJobId;
    // Only what the target repository's policies allow (the server checks again).
    const eligible = (items.data?.items ?? []).filter((item) => item.eligible);
    const chosen = eligible.find((item) => item.number === number);

    return (
        <Card>
            <CardHeader>
                <CardTitle>Start a sub-agent</CardTitle>
                <CardDescription>Delegate another issue to a separate agent.</CardDescription>
            </CardHeader>
            <CardContent>
                {!enabled ? (
                    <p className="text-sm text-muted-foreground">{job.parentJobId ? 'A sub-agent cannot start sub-agents.' : <>Sub-agents are off for this repository. Turn them on under <Link to="/repositories" className="underline underline-offset-4">Policies</Link>.</>}</p>
                ) : (
                    <div className="grid gap-4">
                        <SelectField label="Where" value={repository} options={allowed.map((name) => ({ value: name, label: name }))} onChange={(value) => { setRepository(value || job.sourceScope); setNumber(''); }} />
                        {items.isLoading ? <Skeleton className="h-9" /> : !eligible.length ? (
                            <p className="text-sm text-muted-foreground">{items.data?.items.length ? 'The policies keep the bot off every open issue there.' : 'No open issues there.'}</p>
                        ) : (
                            <SelectField label="Issue" value={number} placeholder="Choose an issue…" options={eligible.map((item) => ({ value: item.number, label: `${item.ref} · ${item.title}` }))} onChange={setNumber} />
                        )}
                        <div>
                            <LoadingButton disabled={!canWrite || !chosen} loading={spawn.isPending} onClick={() => chosen && spawn.mutate({ parentJobId: job.id, repositoryFullName: repository, issueNumber: chosen.number, title: chosen.title })}>
                                Start sub-agent
                            </LoadingButton>
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
