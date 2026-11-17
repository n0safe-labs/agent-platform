import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ActivityIcon, ChevronDownIcon, ChevronRightIcon, FileTextIcon, FlagIcon, GitBranchIcon, GitMergeIcon, GitPullRequestIcon, ListChecksIcon, MessageSquareIcon, PlusIcon, RocketIcon, RotateCwIcon, SearchIcon, ShieldAlertIcon, TagIcon, UserPlusIcon, XCircleIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, LoadingButton, Notice, SelectField, StatusBadge, toast } from '@/components/app/kit';
import { DataSourceBadge, runsSource } from '@/components/app/data-source';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import type { HostStatus } from './types';
import { GithubProjects } from './github-projects';
import { GithubPermissions } from './github-permissions';
import { GithubRelationships } from './github-relationships';
import { GithubReviewers } from './github-reviewers';
import { GithubReviewThreads } from './github-review-threads';
import { GithubPullRequests, GithubTriageWork } from './github-work';

/** Jobs and steps of one run: loaded lazily, only once the row is expanded. */
function RunJobs({ repository, runId }: { repository: string; runId: number }) {
    const query = useQuery({
        ...orpc.codeHost.runJobs.queryOptions({ input: { platform: 'github', repositoryFullName: repository, runId } }),
        staleTime: 30_000,
        retry: false,
    });
    if (query.isLoading) return <Skeleton className="h-12" />;
    if (query.isError) return <Notice tone="warn" title="Could not read the run jobs">{query.error.message}</Notice>;
    if (!query.data) return <p className="text-xs text-muted-foreground">This platform does not expose the jobs of a run.</p>;
    if (!query.data.jobs.length) return <p className="text-xs text-muted-foreground">No job reported for this run.</p>;
    return (
        <ul className="grid gap-1">
            {query.data.jobs.map((job) => (
                <li key={job.id} className="rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={stateTone(job.conclusion ?? job.status)}>{job.conclusion ?? job.status}</StatusBadge>
                        <span className="min-w-0 flex-1 truncate">{job.name}</span>
                        {job.url ? <a href={job.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open job</a> : null}
                    </div>
                    {job.steps.length ? (
                        <ol className="mt-1 grid gap-0.5 border-l ps-2">
                            {job.steps.map((step) => (
                                <li key={step.number} className="flex items-center gap-2 text-muted-foreground">
                                    <span className="tabular-nums">{step.number}.</span>
                                    <span className="min-w-0 flex-1 truncate">{step.name}</span>
                                    <StatusBadge tone={stateTone(step.conclusion ?? step.status)}>{step.conclusion ?? step.status}</StatusBadge>
                                </li>
                            ))}
                        </ol>
                    ) : null}
                </li>
            ))}
        </ul>
    );
}

const stateTone = (state: string | null): 'ok' | 'err' | 'warn' | 'plain' =>
    state === 'success' ? 'ok' : state === 'failure' || state === 'timed_out' || state === 'cancelled' ? 'err' : state === 'skipped' ? 'plain' : 'warn';

/** Bounded log excerpt of the failed job, with the action that hands it to the investigator. */
function RunLogs({ repository, runId, onInvestigate }: { repository: string; runId: number; onInvestigate: (excerpt: string) => void }) {
    const query = useQuery({
        ...orpc.codeHost.runLogs.queryOptions({ input: { platform: 'github', repositoryFullName: repository, runId, maxChars: 6000 } }),
        staleTime: 60_000,
        retry: false,
    });
    if (query.isLoading) return <Skeleton className="h-16" />;
    if (query.isError) return <Notice tone="warn" title="Could not read the job log">{query.error.message}</Notice>;
    if (!query.data) return <p className="text-xs text-muted-foreground">This platform does not expose job logs.</p>;
    const logs = query.data;
    if (!logs.jobId) return <p className="text-xs text-muted-foreground">No failed job to read.</p>;
    return (
        <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="secondary" className="font-normal">{logs.jobName ?? `job ${logs.jobId}`}</Badge>
                {logs.truncated ? <Badge variant="outline" className="font-normal">tail only</Badge> : null}
                {logs.jobUrl ? <a href={logs.jobUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open job</a> : null}
                <Button size="xs" variant="outline" disabled={!logs.excerpt} onClick={() => onInvestigate(logs.excerpt)}><SearchIcon />Investigate with logs</Button>
            </div>
            <pre className="max-h-56 overflow-auto rounded-md bg-muted/50 p-2 text-[11px] whitespace-pre-wrap">{logs.excerpt}</pre>
            <p className="text-xs text-muted-foreground">Bounded tail: at most the last 6,000 characters of the job log. The full log stays on GitHub.</p>
            {logs.notes.map((note) => <p key={note} className="text-xs text-muted-foreground">{note}</p>)}
        </div>
    );
}

/** Inline annotations of one check run: file, line, level and message. */
function CheckAnnotations({ repository, checkRunId }: { repository: string; checkRunId: number }) {
    const query = useQuery({
        ...orpc.codeHost.checkAnnotations.queryOptions({ input: { platform: 'github', repositoryFullName: repository, checkRunId } }),
        staleTime: 60_000,
        retry: false,
    });
    if (query.isLoading) return <Skeleton className="h-8" />;
    if (query.isError) return <Notice tone="warn" title="Could not read the annotations">{query.error.message}</Notice>;
    if (!query.data) return <p className="text-xs text-muted-foreground">This platform does not expose annotations.</p>;
    if (!query.data.annotations.length) return <p className="text-xs text-muted-foreground">No annotation on this check run.</p>;
    return (
        <div className="grid gap-1">
            <ul className="grid gap-1">
                {query.data.annotations.map((annotation, index) => (
                    <li key={`${annotation.file}-${annotation.line}-${index}`} className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 px-2 py-1 text-xs">
                        <StatusBadge tone={annotation.level === 'failure' ? 'err' : annotation.level === 'warning' ? 'warn' : 'plain'}>{annotation.level}</StatusBadge>
                        <span className="min-w-0 break-all font-mono">{annotation.file}:{annotation.line}{annotation.endLine > annotation.line ? `-${annotation.endLine}` : ''}</span>
                        <span className="min-w-0 flex-1 truncate" title={annotation.message}>{annotation.title ? `${annotation.title}: ` : ''}{annotation.message}</span>
                    </li>
                ))}
                {query.data.notes.map((note) => <li key={note} className="text-xs text-muted-foreground">{note}</li>)}
            </ul>
            <p className="text-xs text-muted-foreground">Annotations are read one page at a time (100 maximum): when GitHub keeps more, only the first page is shown.</p>
        </div>
    );
}

/** Optional GitHub surfaces, only when the App has the permissions for them. Failures are shown, never hidden. */
export function GithubOperations({ status }: { status: HostStatus }) {
    const isGithub = status.plugin.id === 'github';
    const [repository, setRepository] = useState(status.repositories[0]?.fullName ?? '');
    const [expandedRun, setExpandedRun] = useState<number | null>(null);
    const [replyTarget, setReplyTarget] = useState<{ number: number; title: string } | null>(null);
    const [replyBody, setReplyBody] = useState('');
    const [composing, setComposing] = useState(false);
    const [newTitle, setNewTitle] = useState('');
    const [newBody, setNewBody] = useState('');
    const [categoryId, setCategoryId] = useState('');
    const [checkRef, setCheckRef] = useState(status.repositories[0]?.defaultBranch ?? '');
    const [logsRun, setLogsRun] = useState<{ id: number; name: string } | null>(null);
    const [annotationsFor, setAnnotationsFor] = useState<number | null>(null);
    const [releaseOpen, setReleaseOpen] = useState(false);
    const [releaseTag, setReleaseTag] = useState('');
    const [releaseName, setReleaseName] = useState('');
    const [releaseBody, setReleaseBody] = useState('');
    const [releaseDraft, setReleaseDraft] = useState(false);
    const [releasePrerelease, setReleasePrerelease] = useState(false);
    const [issueNumber, setIssueNumber] = useState('');
    const [issueLabel, setIssueLabel] = useState('');
    const [itemKind, setItemKind] = useState<'issue' | 'pull_request'>('issue');
    const [assignee, setAssignee] = useState('');
    const [milestone, setMilestone] = useState('');
    const [stateTarget, setStateTarget] = useState<'open' | 'closed' | null>(null);
    const [mergeOpen, setMergeOpen] = useState(false);
    const [mergeMethod, setMergeMethod] = useState<'merge' | 'squash' | 'rebase'>('merge');
    const [mergeTitle, setMergeTitle] = useState('');
    const [mergeMessage, setMergeMessage] = useState('');
    const [reviewOpen, setReviewOpen] = useState(false);
    const [reviewNumber, setReviewNumber] = useState('');
    const [reviewEvent, setReviewEvent] = useState<'approve' | 'request_changes' | 'comment'>('comment');
    const [reviewBody, setReviewBody] = useState('');
    const [reviewResult, setReviewResult] = useState<{ state: string | null; url: string | null } | null>(null);
    const [cancelTarget, setCancelTarget] = useState<{ id: number; name: string } | null>(null);
    const [workflowId, setWorkflowId] = useState('');
    const [workflowRef, setWorkflowRef] = useState(status.repositories[0]?.defaultBranch ?? 'main');
    const [workflowInputs, setWorkflowInputs] = useState('');
    const [transferTarget, setTransferTarget] = useState('');
    const [transferOpen, setTransferOpen] = useState(false);
    const [closeComment, setCloseComment] = useState('');
    const [closeCommentOpen, setCloseCommentOpen] = useState(false);
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const operations = useQuery({
        ...orpc.codeHost.operations.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const checks = useQuery({
        ...orpc.codeHost.checks.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository, ref: checkRef.trim() } }),
        enabled: isGithub && Boolean(repository) && Boolean(checkRef.trim()),
        staleTime: 30_000,
        retry: false,
    });
    const reviews = useQuery({
        ...orpc.codeHost.pullRequestReviews.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository, limit: 5 } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const labels = useQuery({
        ...orpc.codeHost.labels.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const workflows = useQuery({
        ...orpc.codeHost.workflows.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const releases = useQuery({
        ...orpc.codeHost.releases.queryOptions({ input: { platform: 'github', repositoryFullName: repository, limit: 10 } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const deployments = useQuery({
        ...orpc.codeHost.deployments.queryOptions({ input: { platform: 'github', repositoryFullName: repository, limit: 10 } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const assignable = useQuery({
        ...orpc.codeHost.assignableUsers.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 300_000,
        retry: false,
    });
    const milestones = useQuery({
        ...orpc.codeHost.milestones.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const dismiss = useMutation(
        orpc.codeHost.dismissDependabotAlert.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the dismissal');
                else toast.success('Dependabot alert dismissed');
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.operations.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const investigate = useMutation(
        orpc.codeHost.investigateRun.mutationOptions({
            onSuccess: (result) => {
                toast.success(result.created ? 'Investigator job started' : 'This run already has an investigator job');
                void navigate({ to: '/jobs/$jobId', params: { jobId: result.jobId } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const createRelease = useMutation(
        orpc.codeHost.createRelease.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the release');
                else {
                    toast.success(`${result.release?.draft ? 'Draft release' : 'Release'} ${result.release?.tag} created`);
                    setReleaseOpen(false);
                    setReleaseTag('');
                    setReleaseName('');
                    setReleaseBody('');
                    setReleaseDraft(false);
                    setReleasePrerelease(false);
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.releases.queryKey({ input: { platform: 'github', repositoryFullName: repository, limit: 10 } }) });
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.operations.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const discussions = useQuery({
        ...orpc.codeHost.discussions.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const discussionTriage = useQuery({
        ...orpc.codeHost.discussionTriage.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository, olderThanDays: 7 } }),
        enabled: isGithub && Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const draftReply = useMutation(
        orpc.codeHost.draftDiscussionReply.mutationOptions({
            onSuccess: (result, variables) => {
                setReplyTarget({ number: variables.discussionNumber, title: discussions.data?.discussions.find((entry) => entry.number === variables.discussionNumber)?.title ?? `discussion #${variables.discussionNumber}` });
                setReplyBody(result.draft);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const categories = useQuery({
        ...orpc.codeHost.discussionCategories.queryOptions({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }),
        enabled: isGithub && composing && Boolean(repository),
        retry: false,
    });
    const createDiscussion = useMutation(
        orpc.codeHost.createDiscussion.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the discussion');
                else {
                    toast.success('Discussion started');
                    setComposing(false);
                    setNewTitle('');
                    setNewBody('');
                    setCategoryId('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.discussions.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const reply = useMutation(
        orpc.codeHost.replyToDiscussion.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the reply');
                else {
                    toast.success('Reply posted');
                    setReplyTarget(null);
                    setReplyBody('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.discussions.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const resolveSecret = useMutation(
        orpc.codeHost.resolveSecretScanningAlert.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the resolution');
                else toast.success('Secret-scanning alert resolved');
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.operations.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const dismissCode = useMutation(
        orpc.codeHost.dismissCodeScanningAlert.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the dismissal');
                else toast.success('Code-scanning alert dismissed');
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.operations.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const act = useMutation(
        orpc.codeHost.operationAction.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the action');
                else {
                    toast.success('GitHub accepted the action');
                    setCancelTarget(null);
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.operations.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const dispatch = useMutation(
        orpc.codeHost.dispatchWorkflow.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the dispatch');
                else {
                    toast.success(result.runId ? `Workflow dispatched (run ${result.runId})` : 'Workflow dispatched');
                    setWorkflowInputs('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.operations.queryKey({ input: { platform: 'github', repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const transfer = useMutation(
        orpc.codeHost.transferIssue.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the transfer');
                else {
                    toast.success('Issue transferred');
                    setTransferOpen(false);
                    setTransferTarget('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const closeWithComment = useMutation(
        orpc.codeHost.closeIssueWithComment.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused to close the item');
                else {
                    toast.success('Closed with a comment');
                    setCloseCommentOpen(false);
                    setCloseComment('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const labelAction = useMutation(
        orpc.codeHost.issueLabel.mutationOptions({
            onSuccess: (result, variables) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the label change');
                else {
                    toast.success(`Label ${variables.action === 'add' ? 'added' : 'removed'}`);
                    setIssueNumber('');
                    setIssueLabel('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.labels.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const mergeAction = useMutation(
        orpc.codeHost.mergePullRequest.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the merge');
                else {
                    toast.success('Pull request merged');
                    setMergeOpen(false);
                    setMergeTitle('');
                    setMergeMessage('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const stateAction = useMutation(        orpc.codeHost.setItemState.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the change');
                else {
                    toast.success(stateTarget === 'closed' ? 'Closed' : 'Reopened');
                    setStateTarget(null);
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const assignAction = useMutation(
        orpc.codeHost.assignItem.mutationOptions({
            onSuccess: (result, variables) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the assignment');
                else toast.success(`${variables.login} ${variables.action === 'add' ? 'assigned' : 'unassigned'}`);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const milestoneAction = useMutation(
        orpc.codeHost.setItemMilestone.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the milestone change');
                else toast.success('Milestone updated');
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.milestones.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const submitReview = useMutation(
        orpc.codeHost.submitPullRequestReview.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the review');
                else {
                    toast.success('Review submitted');
                    setReviewResult({ state: result.state, url: result.url });
                    setReviewOpen(false);
                    setReviewBody('');
                }
                void queryClient.invalidateQueries({ queryKey: orpc.codeHost.pullRequestReviews.queryKey({ input: { platform: isGithub ? 'github' : status.plugin.id, repositoryFullName: repository, limit: 5 } }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!isGithub || !status.repositories.length) return null;
    const data = operations.data;
    const actionsUnreported = Boolean(data?.security.notes.some((note) => note.startsWith('Actions')));
    const securityCounts = data ? [data.security.dependabot, data.security.codeScanning, data.security.secretScanning] : [];
    const securityReported = securityCounts.length > 0 && securityCounts.every((value) => value !== null);
    const issueNumberValue = Number(issueNumber);
    const itemReady = Number.isInteger(issueNumberValue) && issueNumberValue > 0;
    const canChangeLabel = itemReady && Boolean(issueLabel) && !labelAction.isPending;
    const canAssign = itemReady && Boolean(assignee) && !assignAction.isPending;
    const canSetMilestone = itemReady && Boolean(milestone) && !milestoneAction.isPending;
    return (
        <Card>
            <CardHeader>
                <CardTitle>Operational surfaces</CardTitle>
                <CardDescription>Actions, deployments, releases and security alerts reported by the App for one repository. Lists are bounded: Actions, deployments and releases show the 8 most recent entries, and the log excerpt is a tail.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <SelectField label="Repository" value={repository} options={status.repositories.map((repo) => ({ value: repo.fullName, label: repo.fullName }))} onChange={setRepository} />
                {operations.isLoading ? <Skeleton className="h-28" /> : operations.isError ? (
                    <Notice tone="err" title="Could not read the repository operations">{operations.error.message}</Notice>
                ) : !data ? (
                    <EmptyState icon={<ActivityIcon />} title="Not available">This platform does not expose operational surfaces.</EmptyState>
                ) : (
                    <div className="grid gap-4 lg:grid-cols-2">
                        <section className="grid gap-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ActivityIcon className="size-3.5" />Actions<DataSourceBadge source={data.actions.length ? runsSource(data.actions.length) : actionsUnreported ? 'unreported' : 'empty'} detail={actionsUnreported ? 'GitHub did not report Actions runs (the App may lack Actions read).' : 'Workflow runs reported by GitHub, at most the 8 most recent.'} /></h3>
                            {data.actions.length ? (
                                <ul className="grid gap-1.5">
                                    {data.actions.map((run) => (
                                        <li key={run.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <StatusBadge tone={run.conclusion === 'success' ? 'ok' : run.conclusion === 'failure' ? 'err' : 'info'}>{run.conclusion ?? run.status}</StatusBadge>
                                            <Badge variant="outline" className="font-normal tabular-nums" title="Attempt">#{run.attempt}</Badge>
                                            <span className="min-w-0 flex-1 truncate">{run.name}</span>
                                            <Button size="icon-xs" variant="ghost" aria-expanded={expandedRun === run.id} aria-label={`${expandedRun === run.id ? 'Hide' : 'Show'} jobs of ${run.name}`} title="Jobs and steps" onClick={() => setExpandedRun(expandedRun === run.id ? null : run.id)}>{expandedRun === run.id ? <ChevronDownIcon /> : <ChevronRightIcon />}</Button>
                                            {run.status === 'completed' ? (
                                                <>
                                                    <Button size="icon-xs" variant="ghost" aria-label={`Re-run ${run.name}`} title="Re-run all jobs" disabled={act.isPending} onClick={() => act.mutate({ platform: 'github', repositoryFullName: repository, action: 'rerun', runId: run.id })}><RocketIcon /></Button>
                                                    {run.conclusion === 'failure' ? (
                                                        <>
                                                            <Button size="icon-xs" variant="ghost" aria-label={`Re-run failed jobs of ${run.name}`} title="Re-run failed jobs" disabled={act.isPending} onClick={() => act.mutate({ platform: 'github', repositoryFullName: repository, action: 'rerun_failed', runId: run.id })}><RotateCwIcon /></Button>
                                                            <Button size="xs" variant="ghost" aria-expanded={logsRun?.id === run.id} title="Read the failed job log" onClick={() => setLogsRun(logsRun?.id === run.id ? null : { id: run.id, name: run.name })}><FileTextIcon />Logs</Button>
                                                            <Button size="xs" variant="ghost" title="Start an investigator job for this run" disabled={investigate.isPending} onClick={() => investigate.mutate({ platform: 'github', repositoryFullName: repository, runId: run.id, name: run.name, ...(run.url ? { url: run.url } : {}) })}><SearchIcon />Investigate</Button>
                                                        </>
                                                    ) : null}
                                                </>
                                            ) : (
                                                <Button size="icon-xs" variant="ghost" aria-label={`Cancel ${run.name}`} title="Cancel run" disabled={act.isPending} onClick={() => setCancelTarget({ id: run.id, name: run.name })}><ShieldAlertIcon /></Button>
                                            )}
                                            {run.url ? <a href={run.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a> : null}
                                            {expandedRun === run.id ? <div className="basis-full"><RunJobs repository={repository} runId={run.id} /></div> : null}
                                            {logsRun?.id === run.id ? (
                                                <div className="basis-full">
                                                    <RunLogs
                                                        repository={repository}
                                                        runId={run.id}
                                                        onInvestigate={(excerpt) => investigate.mutate({ platform: 'github', repositoryFullName: repository, runId: run.id, name: run.name, ...(run.url ? { url: run.url } : {}), logExcerpt: excerpt })}
                                                    />
                                                </div>
                                            ) : null}
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-muted-foreground">No workflow run visible{data.security.notes.some((note) => note.startsWith('Actions')) ? ' (permission missing)' : ''}.</p>}
                            {data.actions.length >= 8 ? <p className="text-xs text-muted-foreground">Showing the 8 most recent runs; older runs are not listed here.</p> : null}
                            <div className="grid gap-2 rounded-md border border-dashed p-2.5">
                                <p className="text-xs font-medium text-muted-foreground">Run a workflow</p>
                                {workflows.isError ? <Notice tone="warn" title="Could not list workflows">{workflows.error.message}</Notice> : null}
                                <div className="flex flex-wrap items-end gap-2">
                                    <Field label="Workflow" htmlFor="workflow-id">
                                        <select id="workflow-id" className="h-9 min-w-44 rounded-md border bg-background px-2 text-sm" value={workflowId} onChange={(event) => setWorkflowId(event.target.value)}>
                                            <option value="">Pick a workflow…</option>
                                            {(workflows.data?.workflows ?? []).map((workflow) => <option key={workflow.id} value={String(workflow.id)} disabled={workflow.state !== 'active'}>{workflow.name}{workflow.state !== 'active' ? ' (disabled)' : ''}</option>)}
                                        </select>
                                    </Field>
                                    <Field label="Ref" htmlFor="workflow-ref">
                                        <Input id="workflow-ref" className="w-40" value={workflowRef} onChange={(event) => setWorkflowRef(event.target.value)} placeholder="main or a branch" />
                                    </Field>
                                </div>
                                <Field label="Inputs (optional)" htmlFor="workflow-inputs" hint="One key=value per line.">
                                    <Textarea id="workflow-inputs" rows={2} className="font-mono text-xs" value={workflowInputs} onChange={(event) => setWorkflowInputs(event.target.value)} placeholder="channel=beta" />
                                </Field>
                                <div>
                                    <LoadingButton
                                        size="sm"
                                        loading={dispatch.isPending}
                                        disabled={!workflowId || !workflowRef.trim()}
                                        onClick={() => {
                                            const inputs = Object.fromEntries(
                                                workflowInputs
                                                    .split('\n')
                                                    .map((line) => line.split('='))
                                                    .filter(([key, value]) => key?.trim() && value !== undefined)
                                                    .map(([key, ...rest]) => [key.trim(), rest.join('=').trim()]),
                                            );
                                            dispatch.mutate({ platform: 'github', repositoryFullName: repository, workflowId, ref: workflowRef.trim(), ...(Object.keys(inputs).length ? { inputs } : {}) });
                                        }}
                                    >
                                        <RocketIcon />Dispatch
                                    </LoadingButton>
                                </div>
                                <p className="text-xs text-muted-foreground">Dispatching needs the App&apos;s actions-write and workflows-write permissions; a refusal is reported above.</p>
                            </div>
                        </section>
                        <section className="grid gap-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><GitBranchIcon className="size-3.5" />Deployments</h3>
                            {deployments.isError ? <Notice tone="warn" title="Could not read the deployments">{deployments.error.message}</Notice> : null}
                            {deployments.data?.deployments.length ? (
                                <ul className="grid gap-1.5">
                                    {deployments.data.deployments.map((deployment) => (
                                        <li key={deployment.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <Badge variant="secondary" className="font-normal">{deployment.environment}</Badge>
                                            <StatusBadge tone={deployment.state === 'success' ? 'ok' : deployment.state === 'failure' || deployment.state === 'error' ? 'err' : deployment.state === 'pending' || deployment.state === 'in_progress' || deployment.state === 'queued' ? 'info' : 'plain'}>{deployment.state}</StatusBadge>
                                            <span className="min-w-0 flex-1 break-all font-mono text-xs">{deployment.ref}</span>
                                            {deployment.url ? <a href={deployment.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a> : null}
                                            <span className="text-xs text-muted-foreground">{relativeTime(deployment.createdAt)}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-muted-foreground">No deployment visible.</p>}
                            {deployments.data && deployments.data.deployments.length >= 8 ? <p className="text-xs text-muted-foreground">Showing the 8 most recent deployments; older ones are not listed here.</p> : null}
                        </section>
                        <section className="grid gap-2">
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><RocketIcon className="size-3.5" />Releases</h3>
                                <Button size="xs" variant="outline" onClick={() => setReleaseOpen(true)}><PlusIcon />New release…</Button>
                            </div>
                            {releases.isError ? <Notice tone="warn" title="Could not read the releases">{releases.error.message}</Notice> : null}
                            {releases.data?.releases.length ? (
                                <ul className="grid gap-1.5">
                                    {releases.data.releases.map((release) => (
                                        <li key={release.tag} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <Badge variant="outline" className="font-normal">{release.tag}</Badge>
                                            {release.draft ? <Badge variant="secondary" className="font-normal">draft</Badge> : release.prerelease ? <Badge variant="secondary" className="font-normal">pre-release</Badge> : null}
                                            <span className="min-w-0 flex-1 truncate">{release.name}</span>
                                            <span className="text-xs text-muted-foreground">{release.publishedAt ? relativeTime(release.publishedAt) : 'unpublished'}</span>
                                            <a href={release.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-muted-foreground">No release visible.</p>}
                            {releases.data && releases.data.releases.length >= 8 ? <p className="text-xs text-muted-foreground">Showing the 8 most recent releases; older ones are not listed here.</p> : null}
                            {createRelease.data?.release ? (
                                <Notice tone="ok" title={`Release ${createRelease.data.release.tag} created`}>
                                    <a href={createRelease.data.release.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open it on GitHub</a>
                                </Notice>
                            ) : null}
                        </section>
                        <section className="grid gap-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ShieldAlertIcon className="size-3.5" />Security alerts<DataSourceBadge source={securityReported ? 'measured' : 'unreported'} detail="Open alert counts reported by GitHub. A dash is a count GitHub did not report, not zero." /></h3>
                            <dl className="grid grid-cols-3 gap-2 text-center">
                                {([['Dependabot', data.security.dependabot], ['Code scanning', data.security.codeScanning], ['Secret scanning', data.security.secretScanning]] as const).map(([label, value]) => <div key={label} className="rounded-md border px-2 py-2"><dt className="text-[11px] text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums"><span title={value === null ? 'GitHub did not report this count; it is not zero' : `${value} open alert(s)`}>{value ?? '—'}</span></dd></div>)}
                            </dl>
                            {data.security.secretScanningAlerts.length ? (
                                <ul className="grid gap-1.5">
                                    {data.security.secretScanningAlerts.map((alert) => (
                                        <li key={alert.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                                            <Badge variant={alert.validity === 'active' ? 'destructive' : 'secondary'} className="font-normal">{alert.validity}</Badge>
                                            <span className="min-w-0 flex-1 truncate">{alert.secretType}</span>
                                            {alert.url ? <a href={alert.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open</a> : null}
                                            <select aria-label={`Resolve alert ${alert.number}`} className="h-7 rounded-md border bg-background px-1 text-xs" value="" disabled={resolveSecret.isPending} onChange={(event) => event.target.value && resolveSecret.mutate({ platform: 'github', repositoryFullName: repository, alertNumber: alert.number, resolution: event.target.value as 'false_positive' | 'wont_fix' | 'revoked' | 'used_in_tests' })}>
                                                <option value="">Resolve…</option>
                                                <option value="revoked">Revoked</option>
                                                <option value="false_positive">False positive</option>
                                                <option value="wont_fix">Won&apos;t fix</option>
                                                <option value="used_in_tests">Used in tests</option>
                                            </select>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {data.security.codeScanningAlerts.length ? (
                                <ul className="grid gap-1.5">
                                    {data.security.codeScanningAlerts.map((alert) => (
                                        <li key={alert.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                                            <Badge variant={alert.severity === 'critical' || alert.severity === 'high' ? 'destructive' : 'secondary'} className="font-normal">{alert.severity}</Badge>
                                            <span className="min-w-0 flex-1 truncate" title={alert.description}>{alert.rule} · {alert.description}</span>
                                            {alert.url ? <a href={alert.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open</a> : null}
                                            <select aria-label={`Dismiss alert ${alert.number}`} className="h-7 rounded-md border bg-background px-1 text-xs" value="" disabled={dismissCode.isPending} onChange={(event) => event.target.value && dismissCode.mutate({ platform: 'github', repositoryFullName: repository, alertNumber: alert.number, reason: event.target.value as 'false positive' | "won't fix" | 'used in tests' })}>
                                                <option value="">Dismiss…</option>
                                                <option value="false positive">False positive</option>
                                                <option value="won't fix">Won&apos;t fix</option>
                                                <option value="used in tests">Used in tests</option>
                                            </select>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {data.security.dependabotAlerts.length ? (
                                <ul className="grid gap-1.5">
                                    {data.security.dependabotAlerts.map((alert) => (
                                        <li key={alert.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                                            <Badge variant={alert.severity === 'critical' || alert.severity === 'high' ? 'destructive' : 'secondary'} className="font-normal">{alert.severity}</Badge>
                                            <span className="min-w-0 flex-1 truncate" title={alert.summary}>{alert.packageName} · {alert.summary}</span>
                                            {alert.url ? <a href={alert.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open</a> : null}
                                            <select aria-label={`Dismiss alert ${alert.number}`} className="h-7 rounded-md border bg-background px-1 text-xs" value="" disabled={dismiss.isPending} onChange={(event) => event.target.value && dismiss.mutate({ platform: 'github', repositoryFullName: repository, alertNumber: alert.number, reason: event.target.value as 'fix_started' | 'inaccurate' | 'no_bandwidth' | 'not_used' | 'tolerable_risk' })}>
                                                <option value="">Dismiss…</option>
                                                <option value="fix_started">Fixed</option>
                                                <option value="no_bandwidth">No bandwidth</option>
                                                <option value="not_used">Not used</option>
                                                <option value="tolerable_risk">Tolerable risk</option>
                                                <option value="inaccurate">Inaccurate</option>
                                            </select>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            {data.security.notes.length ? <ul className="grid gap-0.5 text-xs text-muted-foreground">{data.security.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
                        </section>
                        <section className="grid gap-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><ListChecksIcon className="size-3.5" />Check runs</h3>
                            <Field label="Ref" htmlFor="checks-ref">
                                <Input id="checks-ref" value={checkRef} onChange={(event) => setCheckRef(event.target.value)} placeholder="main, a tag, a commit SHA or refs/pull/12/head" />
                            </Field>
                            {!checkRef.trim() ? (
                                <p className="text-sm text-muted-foreground">Type a branch, tag, commit or pull-request head to read its checks.</p>
                            ) : checks.isLoading ? (
                                <Skeleton className="h-12" />
                            ) : checks.isError ? (
                                <Notice tone="warn" title="Could not read the check runs">{checks.error.message}</Notice>
                            ) : !checks.data ? (
                                <p className="text-sm text-muted-foreground">This platform does not expose check runs.</p>
                            ) : checks.data.checks.length ? (
                                <ul className="grid gap-1.5">
                                    {checks.data.checks.map((check) => (
                                        <li key={check.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <StatusBadge tone={stateTone(check.conclusion ?? check.state)}>{check.conclusion ?? check.state}</StatusBadge>
                                            <span className="min-w-0 flex-1 truncate">{check.name}</span>
                                            {check.summary ? <span className="max-w-48 truncate text-xs text-muted-foreground" title={check.summary}>{check.summary}</span> : null}
                                            <Button size="xs" variant="ghost" aria-expanded={annotationsFor === check.id} onClick={() => setAnnotationsFor(annotationsFor === check.id ? null : check.id)}><ListChecksIcon />Annotations</Button>
                                            {check.url ? <a href={check.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a> : null}
                                            {annotationsFor === check.id ? <div className="basis-full"><CheckAnnotations repository={repository} checkRunId={check.id} /></div> : null}
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-muted-foreground">No check run on {checks.data.ref}.</p>}
                        </section>
                        <section className="grid gap-2">
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><GitPullRequestIcon className="size-3.5" />Pull-request reviews</h3>
                                <Button size="xs" variant="outline" onClick={() => { setReviewResult(null); setReviewOpen(true); }}>Write a review…</Button>
                            </div>
                            {reviews.isLoading ? <Skeleton className="h-12" /> : reviews.isError ? (
                                <Notice tone="warn" title="Could not read the reviews">{reviews.error.message}</Notice>
                            ) : !reviews.data ? (
                                <p className="text-sm text-muted-foreground">This platform does not expose reviews.</p>
                            ) : reviews.data.reviews.length ? (
                                <ul className="grid gap-1.5">
                                    {reviews.data.reviews.map((review) => (
                                        <li key={`${review.url}-${review.state}`} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <Badge variant="secondary" className="font-normal">#{review.number}</Badge>
                                            <StatusBadge tone={review.state === 'APPROVED' ? 'ok' : review.state === 'CHANGES_REQUESTED' ? 'err' : 'plain'}>{review.state.toLowerCase().replace('_', ' ')}</StatusBadge>
                                            <span className="text-xs text-muted-foreground">{review.author}</span>
                                            <span className="min-w-0 flex-1 truncate" title={review.body || review.title}>{review.body || review.title}</span>
                                            <span className="text-xs text-muted-foreground">{review.submittedAt ? relativeTime(review.submittedAt) : 'pending'}</span>
                                            <a href={review.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-muted-foreground">No review on a recent pull request.</p>}
                            {reviewResult ? (
                                <Notice tone="ok" title={`Review submitted: ${reviewResult.state?.toLowerCase().replace('_', ' ') ?? 'saved'}`}>
                                    {reviewResult.url ? <a href={reviewResult.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">Open the review on GitHub</a> : 'GitHub accepted the review.'}
                                </Notice>
                            ) : null}
                            <p className="text-xs text-muted-foreground">Approving or requesting changes needs the App&apos;s pull-requests-write permission, and the bot cannot approve its own pull request.</p>
                        </section>
                        <section className="grid gap-2 lg:col-span-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><TagIcon className="size-3.5" />Labels</h3>
                            <div className="flex flex-wrap items-end gap-2">
                                <Field label="Issue or PR number" htmlFor="issue-number">
                                    <Input id="issue-number" className="w-32" inputMode="numeric" value={issueNumber} onChange={(event) => setIssueNumber(event.target.value)} placeholder="42" />
                                </Field>
                                <Field label="Label" htmlFor="issue-label">
                                    <select id="issue-label" className="h-9 min-w-48 rounded-md border bg-background px-2 text-sm" value={issueLabel} onChange={(event) => setIssueLabel(event.target.value)}>
                                        <option value="">Pick a label…</option>
                                        {(labels.data?.labels ?? []).map((label) => <option key={label} value={label}>{label}</option>)}
                                    </select>
                                </Field>
                                <Button size="sm" disabled={!canChangeLabel} onClick={() => labelAction.mutate({ platform: 'github', repositoryFullName: repository, issueNumber: issueNumberValue, label: issueLabel, action: 'add' })}>Add</Button>
                                <Button size="sm" variant="outline" disabled={!canChangeLabel} onClick={() => labelAction.mutate({ platform: 'github', repositoryFullName: repository, issueNumber: issueNumberValue, label: issueLabel, action: 'remove' })}>Remove</Button>
                            </div>
                            {labels.isError ? <Notice tone="warn" title="Could not list the repository labels">{labels.error.message}</Notice> : null}
                            {labelAction.data && !labelAction.data.ok ? <Notice tone="err" title="GitHub refused the label change">{labelAction.data.message}</Notice> : null}
                            <p className="text-xs text-muted-foreground">Changing labels needs the App&apos;s issues-write permission; a missing label or permission is reported above.</p>
                        </section>
                        <section className="grid gap-2 lg:col-span-2">
                            <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><GitPullRequestIcon className="size-3.5" />Issues and pull requests</h3>
                            <div className="flex flex-wrap items-end gap-2">
                                <Field label="Number" htmlFor="item-number">
                                    <Input id="item-number" className="w-28" inputMode="numeric" value={issueNumber} onChange={(event) => setIssueNumber(event.target.value)} placeholder="42" />
                                </Field>
                                <Field label="Kind" htmlFor="item-kind">
                                    <select id="item-kind" className="h-9 rounded-md border bg-background px-2 text-sm" value={itemKind} onChange={(event) => setItemKind(event.target.value as 'issue' | 'pull_request')}>
                                        <option value="issue">Issue</option>
                                        <option value="pull_request">Pull request</option>
                                    </select>
                                </Field>
                                <Field label="Assignee" htmlFor="item-assignee">
                                    <select id="item-assignee" className="h-9 min-w-40 rounded-md border bg-background px-2 text-sm" value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                                        <option value="">Pick a person…</option>
                                        {(assignable.data?.users ?? []).map((user) => <option key={user.login} value={user.login}>{user.login}</option>)}
                                    </select>
                                </Field>
                                <Button size="sm" disabled={!canAssign} onClick={() => assignAction.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, login: assignee, action: 'add' })}><UserPlusIcon />Assign</Button>
                                <Button size="sm" variant="outline" disabled={!canAssign} onClick={() => assignAction.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, login: assignee, action: 'remove' })}>Unassign</Button>
                            </div>
                            <div className="flex flex-wrap items-end gap-2">
                                <Field label="Milestone" htmlFor="item-milestone">
                                    <select id="item-milestone" className="h-9 min-w-48 rounded-md border bg-background px-2 text-sm" value={milestone} onChange={(event) => setMilestone(event.target.value)}>
                                        <option value="">Pick a milestone…</option>
                                        {(milestones.data?.milestones ?? []).map((entry) => <option key={entry.number} value={entry.number}>{entry.title}{entry.state === 'closed' ? ' (closed)' : ''}</option>)}
                                    </select>
                                </Field>
                                <Button size="sm" disabled={!canSetMilestone} onClick={() => milestoneAction.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, kind: itemKind, milestone: Number(milestone) })}><FlagIcon />Set milestone</Button>
                                <Button size="sm" variant="outline" disabled={!itemReady || milestoneAction.isPending} onClick={() => milestoneAction.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, kind: itemKind, milestone: null })}>Clear</Button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button size="sm" variant="outline" disabled={!itemReady} onClick={() => setStateTarget('closed')}><XCircleIcon />Close…</Button>
                                <Button size="sm" variant="outline" disabled={!itemReady} onClick={() => setCloseCommentOpen(true)}><XCircleIcon />Close with comment…</Button>
                                <Button size="sm" variant="outline" disabled={!itemReady || itemKind !== 'issue'} onClick={() => setTransferOpen(true)}><FlagIcon />Transfer issue…</Button>
                                <Button size="sm" variant="outline" disabled={!itemReady} onClick={() => setStateTarget('open')}><RotateCwIcon />Reopen…</Button>
                                <Button size="sm" disabled={!itemReady || itemKind !== 'pull_request'} onClick={() => setMergeOpen(true)}><GitMergeIcon />Merge pull request…</Button>
                            </div>
                            {assignable.isError ? <Notice tone="warn" title="Could not list the assignable people">{assignable.error.message}</Notice> : null}
                            {milestones.isError ? <Notice tone="warn" title="Could not list the milestones">{milestones.error.message}</Notice> : null}
                            <p className="text-xs text-muted-foreground">Assigning, closing and setting a milestone need the App&apos;s issues-write permission; merging needs pull-requests-write. A refusal from GitHub (conflicts, failing checks) is reported.</p>
                        </section>
                        <GithubProjects repository={repository} />
                        <GithubPermissions repository={repository} />
                        <GithubRelationships repository={repository} />
                        <GithubPullRequests repository={repository} />
                        <GithubTriageWork repository={repository} />
                        <GithubReviewThreads repository={repository} />
                        <GithubReviewers repository={repository} />
                        <section className="grid gap-2 lg:col-span-2">
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><MessageSquareIcon className="size-3.5" />Discussions</h3>
                                <Button size="xs" variant="outline" onClick={() => setComposing(true)}><PlusIcon />New discussion</Button>
                            </div>
                            {discussionTriage.data?.discussions.length ? (
                                <div className="grid gap-1 rounded-md border border-dashed p-2">
                                    <p className="text-xs font-medium text-muted-foreground">Needs attention (unanswered or old)</p>
                                    <ul className="grid gap-1">
                                        {discussionTriage.data.discussions.slice(0, 6).map((entry) => (
                                            <li key={entry.number} className="flex flex-wrap items-center gap-2 text-xs">
                                                <Badge variant={entry.answered ? 'outline' : 'secondary'} className="font-normal">{entry.answered ? `${entry.ageDays}d old` : `${entry.ageDays}d unanswered`}</Badge>
                                                <a href={entry.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">{entry.isQuestion ? 'Q&A · ' : ''}{entry.title}</a>
                                                <Button size="xs" variant="ghost" disabled={draftReply.isPending} onClick={() => draftReply.mutate({ platform: 'github', repositoryFullName: repository, discussionNumber: entry.number })}>Draft reply</Button>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ) : null}
                            {discussions.isLoading ? <Skeleton className="h-12" /> : discussions.isError ? <Notice tone="warn" title="Could not read discussions">{discussions.error.message}</Notice> : !discussions.data ? <p className="text-sm text-muted-foreground">This platform has no discussions.</p> : discussions.data.discussions.length ? (
                                <ul className="grid gap-1.5">
                                    {discussions.data.discussions.map((discussion) => (
                                        <li key={discussion.number} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                            <Badge variant="secondary" className="font-normal">{discussion.category}</Badge>
                                            <span className="min-w-0 flex-1 truncate">{discussion.title}</span>
                                            <span className="text-xs text-muted-foreground">{discussion.comments} comments{ discussion.answered ? ' · answered' : ''} · {relativeTime(discussion.updatedAt)}</span>
                                            <a href={discussion.url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">Open</a>
                                            <Button size="xs" variant="ghost" onClick={() => { setReplyTarget({ number: discussion.number, title: discussion.title }); setReplyBody(''); }}><MessageSquareIcon />Reply</Button>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-muted-foreground">No discussion yet.</p>}
                        </section>
                    </div>
                )}
            </CardContent>
            <Dialog open={Boolean(replyTarget)} onOpenChange={(open) => { if (!open) setReplyTarget(null); }}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Reply to #{replyTarget?.number}</DialogTitle>
                        <DialogDescription>{replyTarget?.title} · the reply is posted as the bot.</DialogDescription>
                    </DialogHeader>
                    <Field label="Reply" htmlFor="discussion-reply"><Textarea id="discussion-reply" rows={6} value={replyBody} onChange={(event) => setReplyBody(event.target.value)} /></Field>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setReplyTarget(null)}>Cancel</Button>
                        <LoadingButton loading={reply.isPending} disabled={!replyBody.trim() || !replyTarget} onClick={() => replyTarget && reply.mutate({ platform: 'github', repositoryFullName: repository, discussionNumber: replyTarget.number, body: replyBody.trim() })}>Reply</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={composing} onOpenChange={(open) => { if (!open) setComposing(false); }}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Start a discussion</DialogTitle>
                        <DialogDescription>{repository} · the discussion is created as the bot.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Category" htmlFor="discussion-category">
                            <select id="discussion-category" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={categoryId || categories.data?.categories?.[0]?.id || ''} onChange={(event) => setCategoryId(event.target.value)}>
                                {(categories.data?.categories ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                            </select>
                        </Field>
                        <Field label="Title" htmlFor="discussion-title"><Input id="discussion-title" value={newTitle} onChange={(event) => setNewTitle(event.target.value)} maxLength={300} /></Field>
                        <Field label="Body" htmlFor="discussion-body"><Textarea id="discussion-body" rows={6} value={newBody} onChange={(event) => setNewBody(event.target.value)} /></Field>
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setComposing(false)}>Cancel</Button>
                        <LoadingButton loading={createDiscussion.isPending} disabled={!newTitle.trim() || !newBody.trim() || !(categoryId || categories.data?.categories?.[0]?.id)} onClick={() => createDiscussion.mutate({ platform: 'github', repositoryFullName: repository, categoryId: categoryId || categories.data?.categories?.[0]?.id || '', title: newTitle.trim(), body: newBody.trim() })}>Create</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={Boolean(cancelTarget)} onOpenChange={(open) => { if (!open) setCancelTarget(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Cancel this run?</DialogTitle>
                        <DialogDescription>{cancelTarget?.name} · GitHub stops the jobs still running; completed jobs keep their result.</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setCancelTarget(null)}>Keep running</Button>
                        <LoadingButton loading={act.isPending} onClick={() => cancelTarget && act.mutate({ platform: 'github', repositoryFullName: repository, action: 'cancel', runId: cancelTarget.id })}>Cancel run</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={stateTarget !== null} onOpenChange={(open) => { if (!open) setStateTarget(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{stateTarget === 'open' ? 'Reopen' : 'Close'} #{issueNumberValue}?</DialogTitle>
                        <DialogDescription>
                            {stateTarget === 'open'
                                ? `The ${itemKind === 'pull_request' ? 'pull request' : 'issue'} becomes open again.`
                                : `The ${itemKind === 'pull_request' ? 'pull request' : 'issue'} stops accepting work until it is reopened; nothing is deleted.`}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setStateTarget(null)}>Cancel</Button>
                        <LoadingButton loading={stateAction.isPending} onClick={() => stateAction.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, kind: itemKind, state: stateTarget ?? 'closed' })}>
                            {stateTarget === 'open' ? 'Reopen' : 'Close'}
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={mergeOpen} onOpenChange={setMergeOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Merge pull request #{issueNumberValue}</DialogTitle>
                        <DialogDescription>GitHub refuses the merge when required checks fail or the branch conflicts; the reason is reported.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Method" htmlFor="merge-method">
                            <select id="merge-method" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={mergeMethod} onChange={(event) => setMergeMethod(event.target.value as 'merge' | 'squash' | 'rebase')}>
                                <option value="merge">Create a merge commit</option>
                                <option value="squash">Squash and merge</option>
                                <option value="rebase">Rebase and merge</option>
                            </select>
                        </Field>
                        <Field label="Title (optional)" htmlFor="merge-title"><Input id="merge-title" value={mergeTitle} onChange={(event) => setMergeTitle(event.target.value)} maxLength={300} placeholder="Defaults to the pull request title" /></Field>
                        <Field label="Message (optional)" htmlFor="merge-message"><Textarea id="merge-message" rows={3} value={mergeMessage} onChange={(event) => setMergeMessage(event.target.value)} /></Field>
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setMergeOpen(false)}>Cancel</Button>
                        <LoadingButton loading={mergeAction.isPending} disabled={!itemReady} onClick={() => mergeAction.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, method: mergeMethod, ...(mergeTitle.trim() ? { title: mergeTitle.trim() } : {}), ...(mergeMessage.trim() ? { message: mergeMessage.trim() } : {}) })}>Merge</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Review a pull request</DialogTitle>
                        <DialogDescription>The review is submitted as the bot; GitHub refuses it when the bot cannot review that pull request.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Pull request number" htmlFor="review-number"><Input id="review-number" className="w-32" inputMode="numeric" value={reviewNumber} onChange={(event) => setReviewNumber(event.target.value)} placeholder="42" /></Field>
                        <Field label="Decision" htmlFor="review-event">
                            <select id="review-event" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={reviewEvent} onChange={(event) => setReviewEvent(event.target.value as 'approve' | 'request_changes' | 'comment')}>
                                <option value="comment">Comment</option>
                                <option value="approve">Approve</option>
                                <option value="request_changes">Request changes</option>
                            </select>
                        </Field>
                        <Field label="Body" htmlFor="review-body" hint="A comment or a change request needs a body; an approval can leave it empty."><Textarea id="review-body" rows={6} value={reviewBody} onChange={(event) => setReviewBody(event.target.value)} /></Field>
                        {submitReview.data && !submitReview.data.ok ? <Notice tone="err" title="GitHub refused the review">{submitReview.data.message}</Notice> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setReviewOpen(false)}>Cancel</Button>
                        <LoadingButton
                            loading={submitReview.isPending}
                            disabled={!Number.isInteger(Number(reviewNumber)) || Number(reviewNumber) <= 0 || (reviewEvent !== 'approve' && !reviewBody.trim())}
                            onClick={() => submitReview.mutate({ platform: 'github', repositoryFullName: repository, number: Number(reviewNumber), event: reviewEvent, ...(reviewBody.trim() ? { body: reviewBody.trim() } : {}) })}
                        >
                            Submit review
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={transferOpen} onOpenChange={setTransferOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Transfer issue #{issueNumberValue}</DialogTitle>
                        <DialogDescription>GitHub moves the issue, its comments and its labels to another repository of the same owner. People watching the old one lose it; the transfer cannot be undone here.</DialogDescription>
                    </DialogHeader>
                    <Field label="Target repository" htmlFor="transfer-target" hint="owner/name, under the same owner.">
                        <Input id="transfer-target" value={transferTarget} onChange={(event) => setTransferTarget(event.target.value)} placeholder="acme/core" />
                    </Field>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setTransferOpen(false)}>Cancel</Button>
                        <LoadingButton loading={transfer.isPending} disabled={!transferTarget.includes('/')} onClick={() => transfer.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, targetRepository: transferTarget.trim() })}>Transfer</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={closeCommentOpen} onOpenChange={setCloseCommentOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Close #{issueNumberValue} with a comment</DialogTitle>
                        <DialogDescription>The {itemKind === 'pull_request' ? 'pull request' : 'issue'} is closed, then the comment is posted so whoever reads it knows why.</DialogDescription>
                    </DialogHeader>
                    <Field label="Comment" htmlFor="close-comment">
                        <Textarea id="close-comment" rows={5} value={closeComment} onChange={(event) => setCloseComment(event.target.value)} placeholder="Closing: fixed in #8" />
                    </Field>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setCloseCommentOpen(false)}>Cancel</Button>
                        <LoadingButton loading={closeWithComment.isPending} disabled={!closeComment.trim()} onClick={() => closeWithComment.mutate({ platform: 'github', repositoryFullName: repository, number: issueNumberValue, kind: itemKind, body: closeComment.trim() })}>Close and comment</LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <Dialog open={releaseOpen} onOpenChange={setReleaseOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Publish a release</DialogTitle>
                        <DialogDescription>{repository} · the tag is created at the current default branch when it does not exist. Needs the App&apos;s contents-write permission.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <Field label="Tag" htmlFor="release-tag" hint="For example v2.0.0."><Input id="release-tag" value={releaseTag} onChange={(event) => setReleaseTag(event.target.value)} maxLength={200} /></Field>
                        <Field label="Name (optional)" htmlFor="release-name"><Input id="release-name" value={releaseName} onChange={(event) => setReleaseName(event.target.value)} maxLength={300} placeholder="Defaults to the tag" /></Field>
                        <Field label="Notes (optional)" htmlFor="release-body"><Textarea id="release-body" rows={5} value={releaseBody} onChange={(event) => setReleaseBody(event.target.value)} /></Field>
                        <div className="flex flex-wrap gap-4">
                            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={releaseDraft} onChange={(event) => setReleaseDraft(event.target.checked)} />Draft</label>
                            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={releasePrerelease} onChange={(event) => setReleasePrerelease(event.target.checked)} />Pre-release</label>
                        </div>
                        {createRelease.data && !createRelease.data.ok ? <Notice tone="err" title="GitHub refused the release">{createRelease.data.message}</Notice> : null}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setReleaseOpen(false)}>Cancel</Button>
                        <LoadingButton
                            loading={createRelease.isPending}
                            disabled={!releaseTag.trim()}
                            onClick={() =>
                                createRelease.mutate({
                                    platform: 'github',
                                    repositoryFullName: repository,
                                    tag: releaseTag.trim(),
                                    ...(releaseName.trim() ? { name: releaseName.trim() } : {}),
                                    ...(releaseBody.trim() ? { body: releaseBody.trim() } : {}),
                                    draft: releaseDraft,
                                    prerelease: releasePrerelease,
                                })
                            }
                        >
                            {releaseDraft ? 'Create draft' : 'Publish'}
                        </LoadingButton>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
