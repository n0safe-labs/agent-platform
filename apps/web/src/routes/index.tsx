import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { GitForkIcon, InboxIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@n0safe-labs/ui/components/shadcn/table';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { EmptyState, Field, LoadingButton, Notice, PageHeader, SelectField, Stat, StatusBadge, UserAvatar, toast } from '@/components/app/kit';
import { orpc, invalidateRouters } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { FAILURE_LABEL, ROLE_LABEL, STATE_META, stateMeta, TERMINAL_STATES, TRIGGER_LABEL, duration, relativeTime } from '@/lib/format';

export const Route = createFileRoute('/')({
    head: () => ({ meta: [{ title: 'Jobs · Agent Platform' }] }),
    component: JobsPage,
});

const STATE_OPTIONS = (['QUEUED', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'] as const).map((value) => ({
    value,
    label: STATE_META[value].label,
}));

const PAGE_SIZE = 25;

type JobRow = InferContractRouterOutputs<AppContract>['agentJobs']['list']['jobs'][number];

function JobsPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { canWrite, isMember } = useAuth();
    const [state, setState] = useState('');
    const [repository, setRepository] = useState('');
    const [offset, setOffset] = useState(0);
    const [assignOpen, setAssignOpen] = useState(false);

    const ready = mounted && isMember;
    // There is no primary platform: the bots are those of every enabled platform, and the filter lists the configured projects.
    const host = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: ready });
    const configured = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready });
    const bots = (host.data?.platforms ?? []).flatMap((platform) => (platform.enabled && platform.bot ? [{ platform: platform.name, ...platform.bot }] : []));
    const health = useQuery({ ...orpc.agentJobs.runtimeHealth.queryOptions({ input: {} }), enabled: ready, refetchInterval: 30_000 });

    const filters = { ...(state ? { state: state as never } : {}), ...(repository ? { repositoryFullName: repository } : {}) };
    // Live updates arrive over SSE (`/agent-events/stream`); the interval is only a safety net.
    const jobs = useQuery({
        ...orpc.agentJobs.list.queryOptions({ input: { ...filters, limit: PAGE_SIZE, offset } }),
        enabled: ready,
        refetchInterval: 30_000,
    });
    const recent = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 100 } }), enabled: ready, refetchInterval: 60_000 });

    const stats = useMemo(() => {
        const all = recent.data?.jobs ?? [];
        return {
            active: all.filter((job) => !TERMINAL_STATES.includes(job.state) && job.state !== 'QUEUED').length,
            queued: all.filter((job) => job.state === 'QUEUED').length,
            succeeded: all.filter((job) => job.state === 'SUCCEEDED').length,
            failed: all.filter((job) => job.state === 'FAILED' || job.state === 'TIMED_OUT').length,
        };
    }, [recent.data]);

    // Sub-agents per parent, from the jobs already loaded (no extra request): a parent far outside them may undercount.
    const childCounts = useMemo(() => {
        const seen = new Map<string, JobRow>();
        for (const job of [...(recent.data?.jobs ?? []), ...(jobs.data?.jobs ?? [])]) seen.set(job.id, job);
        const counts = new Map<string, number>();
        for (const job of seen.values()) if (job.parentJobId) counts.set(job.parentJobId, (counts.get(job.parentJobId) ?? 0) + 1);
        return counts;
    }, [recent.data, jobs.data]);

    const repositories = [...new Set((configured.data?.repositories ?? []).map((entry) => entry.repositoryFullName))].sort().map((fullName) => ({ fullName }));
    const total = jobs.data?.total ?? 0;
    const filtered = Boolean(state || repository);

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Jobs"
                description={bots.length ? `Everything ${bots.map((bot) => bot.handle).join(', ')} ${bots.length > 1 ? 'are' : 'is'} working on, or has worked on.` : 'Work the bot picks up from your platforms shows up here.'}
                actions={
                    <>
                        {health.data ? (
                            <span title={health.data.workerRuntime.detail ?? undefined}>
                                <StatusBadge tone={health.data.workerRuntime.ok ? 'ok' : 'err'}>
                                    {health.data.workerRuntime.ok ? `Runtime: ${health.data.workerRuntime.name}` : `Runtime down: ${health.data.workerRuntime.name}`}
                                </StatusBadge>
                            </span>
                        ) : null}
                        <Button disabled={!canWrite || !bots.length} title={canWrite ? undefined : 'Read-only access'} onClick={() => setAssignOpen(true)}>
                            Assign work
                        </Button>
                    </>
                }
            />

            {host.isError ? (
                <Notice tone="err" title="Cannot reach the platform">
                    {host.error.message} <Button size="xs" variant="outline" onClick={() => void host.refetch()}>Retry</Button>
                </Notice>
            ) : !host.isLoading && !bots.length ? (
                <Notice tone="info" title="No bot yet">
                    Turn on a platform and connect its bot, then tag it where your work lives, or hand it work from here.{' '}
                    <Link to="/bot" className="underline underline-offset-4">Set up a platform →</Link>
                </Notice>
            ) : null}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label="Active now" value={stats.active} tone="info" />
                <Stat label="Queued" value={stats.queued} />
                <Stat label="Succeeded (recent)" value={stats.succeeded} tone="ok" />
                <Stat label="Failed (recent)" value={stats.failed} tone="err" />
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>All jobs</CardTitle>
                    <CardDescription>{total} total</CardDescription>
                    <CardAction className="flex flex-wrap gap-2">
                        <SelectField
                            small
                            className="w-40"
                            value={state}
                            options={STATE_OPTIONS}
                            clearLabel="All states"
                            onChange={(value) => { setState(value); setOffset(0); }}
                        />
                        <SelectField
                            small
                            className="w-48"
                            value={repository}
                            options={repositories.map((repo) => ({ value: repo.fullName, label: repo.fullName }))}
                            clearLabel="All repositories"
                            onChange={(value) => { setRepository(value); setOffset(0); }}
                        />
                    </CardAction>
                </CardHeader>
                <CardContent>
                    {jobs.isLoading || !mounted ? (
                        <div className="grid gap-3">
                            <Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" />
                        </div>
                    ) : jobs.isError ? (
                        <Notice tone="err" title="Could not load jobs">
                            {jobs.error.message} <Button size="xs" variant="outline" onClick={() => void jobs.refetch()}>Retry</Button>
                        </Notice>
                    ) : !jobs.data?.jobs.length ? (
                        <EmptyState icon={<InboxIcon />} title={filtered ? 'No jobs match these filters' : 'No jobs yet'}>
                            {filtered ? 'Try clearing a filter.' : bots.length ? `Mention ${bots[0].handle} on an item, apply its label, or use Assign work.` : 'Once a bot exists, mentions, labels and assignments create jobs.'}
                        </EmptyState>
                    ) : (
                        <JobsTable jobs={jobs.data.jobs} childCounts={childCounts} />
                    )}
                </CardContent>
                {total > PAGE_SIZE ? (
                    <CardFooter className="justify-between">
                        <span className="text-sm text-muted-foreground">{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}</span>
                        <div className="flex gap-2">
                            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
                            <Button size="sm" variant="outline" disabled={!jobs.data?.hasMore} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
                        </div>
                    </CardFooter>
                ) : null}
            </Card>

            {assignOpen ? <AssignWorkDialog onClose={() => setAssignOpen(false)} /> : null}
        </div>
    );
}

function JobsTable({ jobs, childCounts }: { jobs: JobRow[]; childCounts: Map<string, number> }) {
    const navigate = useNavigate();
    return (
        <Table>
            <TableHeader>
                <TableRow>
                    <TableHead>Status</TableHead>
                    <TableHead>Work</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Started by</TableHead>
                    <TableHead>When</TableHead>
                    <TableHead>Took</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {jobs.map((job) => {
                    const meta = stateMeta(job);
                    const open = () => void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
                    const failed = job.state === 'FAILED' || job.state === 'TIMED_OUT';
                    return (
                        <TableRow
                            key={job.id}
                            className="cursor-pointer"
                            // A clickable row must also be reachable and openable from the keyboard.
                            tabIndex={0}
                            role="link"
                            onClick={open}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    open();
                                }
                            }}
                        >
                            <TableCell className="align-top">
                                <StatusBadge tone={meta.tone === 'accent' ? 'info' : meta.tone} pulse={meta.live}>{meta.label}</StatusBadge>
                                {failed ? (
                                    <p className="mt-1 max-w-[28ch] truncate text-xs text-muted-foreground" title={job.failureMessage ?? undefined}>
                                        {job.failureMessage ?? FAILURE_LABEL[job.failureKind ?? ''] ?? 'Failed'}
                                    </p>
                                ) : null}
                            </TableCell>
                            <TableCell className="max-w-[40ch] whitespace-normal align-top">
                                <p className="flex items-center gap-2 font-medium">
                                    <span className="truncate">{job.issueTitle ?? `${job.targetType === 'pull_request' ? 'Pull request' : 'Issue'} ${job.sourceRef}`}</span>
                                    {job.parentJobId ? <Badge variant="secondary" className="shrink-0 gap-1 font-normal"><GitForkIcon className="size-3" />Sub-agent</Badge> : null}
                                    {childCounts.get(job.id) ? <Badge variant="outline" className="shrink-0 font-normal" title="Sub-agents it started">{childCounts.get(job.id)} sub-agent{childCounts.get(job.id) === 1 ? '' : 's'}</Badge> : null}
                                </p>
                                <p className="truncate text-xs text-muted-foreground" title={`${job.sourceRef}${job.agentProvider ? ` · ${job.agentProvider} ${job.agentModel ?? ''}` : ''}`}>
                                    {job.sourceRef}{job.targetType === 'pull_request' ? ' · pull/merge request' : ''}
                                    {job.agentProvider ? ` · ${job.agentProvider}${job.agentModel ? ` ${job.agentModel}` : ''}` : ''}
                                    {job.sourcePlugin !== job.codePlugin || job.sourceScope !== job.repositoryFullName ? ` → code in ${job.codePlugin}: ${job.repositoryFullName}` : ''}
                                </p>
                            </TableCell>
                            <TableCell className="align-top"><Badge variant="secondary">{ROLE_LABEL[job.role] ?? job.role}</Badge></TableCell>
                            <TableCell className="align-top">
                                <div className="flex items-center gap-2">
                                    {/* The actor can come from any platform (a Jira display name is not a GitHub login). */}
                                    {job.triggerActor && job.triggerActor !== 'setup' && !job.triggerActor.startsWith('token:') ? <UserAvatar name={job.triggerActor} className="size-6" /> : null}
                                    <div>
                                        <p>{job.triggerActor ?? '—'}</p>
                                        <p className="text-xs text-muted-foreground">{TRIGGER_LABEL[job.trigger] ?? job.trigger}</p>
                                    </div>
                                </div>
                            </TableCell>
                            <TableCell className="align-top" title={job.createdAt}>{relativeTime(job.startedAt ?? job.createdAt)}</TableCell>
                            <TableCell className="align-top" title={job.startedAt ?? undefined}>
                                {job.durationMs !== null
                                    ? duration(job.durationMs)
                                    : job.startedAt && !TERMINAL_STATES.includes(job.state)
                                      ? duration(Date.now() - new Date(job.startedAt).getTime())
                                      : '—'}
                            </TableCell>
                        </TableRow>
                    );
                })}
            </TableBody>
        </Table>
    );
}

const ROLE_TEXT: Record<string, string> = { issue_solver: 'Solve it', code_reviewer: 'Review it', issue_triage: 'Triage it', qa_tester: 'Test it' };

/**
 * Hand work to the bot from the dashboard: pick a repository, then a real open issue or PR (no typing).
 * Every choice is filtered by policy (repositories, kinds, roles, items); the server enforces the same rules.
 */
function AssignWorkDialog({ onClose }: { onClose: () => void }) {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const options = useQuery(orpc.agentJobs.assignOptions.queryOptions({ input: {} }));
    // A place is a repository or project on one platform: the two are chosen together.
    const [placeKey, setPlaceKey] = useState('');
    const [kind, setKind] = useState<'issue' | 'pull_request'>('issue');
    const [number, setNumber] = useState<number | ''>('');
    const [role, setRole] = useState('');
    const [showBlocked, setShowBlocked] = useState(false);

    const repos = options.data?.repositories ?? [];
    const placeOf = (repo: { platform: string; repositoryFullName: string }) => `${repo.platform}\u0000${repo.repositoryFullName}`;
    const policy = repos.find((repo) => placeOf(repo) === placeKey);
    const repository = policy?.repositoryFullName ?? '';
    const platform = policy?.platform;
    const severalPlatforms = new Set(repos.map((repo) => repo.platform)).size > 1;
    const kinds = policy?.kinds ?? [];
    // The kind follows the policy: if the chosen one is not allowed here, fall back to one that is.
    const activeKind = kinds.includes(kind) ? kind : (kinds[0] ?? kind);

    const items = useQuery({
        ...orpc.agentJobs.assignItems.queryOptions({ input: { platform, repositoryFullName: repository, kind: activeKind } }),
        enabled: Boolean(repository) && kinds.includes(activeKind) && Boolean(policy?.codeTarget),
    });
    const create = useMutation(
        orpc.agentJobs.create.mutationOptions({
            onSuccess: ({ job }) => {
                void invalidateRouters(queryClient, 'agentJobs');
                toast.success('The bot is on it');
                onClose();
                void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const all = items.data?.items ?? [];
    const eligible = all.filter((item) => item.eligible);
    const blocked = all.filter((item) => !item.eligible);
    const chosen = eligible.find((item) => item.number === number);
    const roles = chosen?.roles ?? [];
    const effectiveRole = roles.includes(role as never) ? role : (roles[0] ?? '');
    const noun = activeKind === 'issue' ? 'issues' : 'pull/merge requests';

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>Assign work to the bot</DialogTitle>
                    <DialogDescription>Only what the policies allow is offered here.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    {options.isLoading ? (
                        <Skeleton className="h-9" />
                    ) : !repos.length ? (
                        <Notice tone="info" title="Nothing can be assigned yet">
                            Turn the bot on for a repository under <Link to="/repositories" className="underline underline-offset-4">Policies</Link>, and allow it to work on issues or pull/merge requests.
                        </Notice>
                    ) : (
                        <SelectField
                            label="Where"
                            value={placeKey}
                            placeholder="Choose a repository or project…"
                            options={repos.map((repo) => ({ value: placeOf(repo), label: severalPlatforms ? `${repo.platformName} · ${repo.repositoryFullName}` : repo.repositoryFullName }))}
                            onChange={(value) => { setPlaceKey(value); setNumber(''); }}
                            hint={
                                policy
                                    ? `Uses ${policy.provider}${policy.model ? ` · ${policy.model}` : ''}${policy.codeTarget ? `, working in ${policy.codeTarget.plugin}: ${policy.codeTarget.repository}` : ''}.`
                                    : undefined
                            }
                        />
                    )}
                    {policy && !policy.codeTarget ? (
                        <Notice tone="warn" title="No code repository yet">
                            {policy.repositoryFullName} has nowhere to apply the work. Bind it to a repository under <Link to="/repositories" className="underline underline-offset-4">Policies</Link>.
                        </Notice>
                    ) : null}
                    {policy?.codeTarget ? (
                        <Field label="What kind of work?">
                            <ToggleGroup
                                type="single"
                                variant="outline"
                                value={activeKind}
                                onValueChange={(value) => {
                                    if (value) { setKind(value as 'issue' | 'pull_request'); setNumber(''); }
                                }}
                            >
                                {kinds.map((value) => (
                                    <ToggleGroupItem key={value} value={value}>{value === 'issue' ? 'Issue' : 'Pull/merge request'}</ToggleGroupItem>
                                ))}
                            </ToggleGroup>
                        </Field>
                    ) : null}
                    {policy?.codeTarget ? (
                        items.isLoading ? (
                            <Skeleton className="h-9" />
                        ) : items.error ? (
                            <Notice tone="err">{items.error.message}</Notice>
                        ) : !all.length ? (
                            <Notice tone="info">No open {noun} in {repository}.</Notice>
                        ) : (
                            <>
                                {eligible.length ? (
                                    <SelectField
                                        label={activeKind === 'issue' ? 'Issue' : 'Pull/merge request'}
                                        value={number}
                                        placeholder="Choose one…"
                                        options={eligible.map((item) => ({ value: item.number, label: `${item.ref} · ${item.title}` }))}
                                        onChange={setNumber}
                                        hint={chosen ? `Opened by ${chosen.author ?? 'someone'} · updated ${relativeTime(chosen.updatedAt)}${chosen.projects.length ? ` · project ${chosen.projects.join(', ')}` : ''}` : undefined}
                                    />
                                ) : (
                                    <Notice tone="warn" title="Nothing here is allowed right now">Open {noun} exist, but the policies keep the bot off all of them.</Notice>
                                )}
                                {roles.length > 1 ? (
                                    <SelectField label="What should it do?" value={effectiveRole} options={roles.map((value) => ({ value, label: ROLE_LABEL[value] ?? value }))} onChange={(value) => setRole(value)} />
                                ) : null}
                                {blocked.length ? (
                                    <div className="grid gap-2">
                                        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setShowBlocked(!showBlocked)}>
                                            {showBlocked ? 'Hide' : 'Show'} {blocked.length} kept out by policy
                                        </Button>
                                        {showBlocked ? (
                                            <ul className="grid max-h-48 gap-2 overflow-y-auto rounded-md border p-2">
                                                {blocked.map((item) => (
                                                    <li key={item.number} className="text-sm">
                                                        <p className="font-medium">#{item.number} · {item.title}</p>
                                                        <p className="text-xs text-muted-foreground">{item.reason}</p>
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : null}
                                    </div>
                                ) : null}
                            </>
                        )
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton
                        loading={create.isPending}
                        disabled={!repository || !chosen || !effectiveRole}
                        onClick={() =>
                            chosen &&
                            create.mutate({
                                platform,
                                repositoryFullName: repository,
                                issueNumber: chosen.number,
                                issueTitle: chosen.title,
                                issueUrl: chosen.url,
                                targetType: activeKind,
                                role: effectiveRole as never,
                            })
                        }
                    >
                        {ROLE_TEXT[effectiveRole] ?? 'Hand it over'}
                    </LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
