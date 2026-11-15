import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ArrowRightIcon, BugIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, InboxIcon, KeyRoundIcon, ListTreeIcon, MessageCircleQuestionIcon, MessageSquareTextIcon, SendIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ConfirmDialog, EmptyState, Field, LoadingButton, Notice, toast } from '@/components/app/kit';
import { TellAgent } from '@/components/tell-agent';
import { AccessRequestCard } from '@/components/session/access';
import { RelTime } from '@/components/session/rel-time';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { AccessRequest, JobDetail } from '@/components/session/use-job-session';
import { invalidateRouters, orpc } from '@/lib/api';
import { openAssistant } from '@/lib/assistant';
import { useAuth } from '@/lib/auth';
import { describeRequest } from '@/components/job/activity-panel';
import { TERMINAL_STATES } from '@/lib/format';
import { checkpointDomId, checkpointStateSummary, debugDuration, planApproval, requestDomId, type CheckpointLike } from '@/lib/hitl';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

type CapabilityRequest = InferContractRouterOutputs<AppContract>['capabilities']['overview']['requests'][number];

export type InboxItem = { kind: 'access'; request: AccessRequest } | { kind: 'capability'; request: CapabilityRequest } | { kind: 'approval'; request: CapabilityRequest };

/**
 * Every decision this job is waiting on: repository access, capability asks and explicit approvals, in one ordered list.
 * Also returns `decideFirst` so the page's y/n shortcuts act on the same top item.
 */
export function useInbox(jobId: string, accessRequests: AccessRequest[]) {
    const { isMember, isAdmin, canWrite } = useAuth();
    const queryClient = useQueryClient();
    const overview = useQuery({
        ...orpc.capabilities.overview.queryOptions({ input: {} }),
        enabled: isMember,
        refetchInterval: 30_000,
        select: (data) => data.requests.filter((request) => request.jobId === jobId && request.status === 'pending'),
    });
    const decideAccess = useMutation(
        orpc.projects.decideAccessRequest.mutationOptions({
            onSuccess: (_, variables) => toast.success(variables.approve ? 'Access approved' : 'Access denied'),
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'projects', 'agentJobs'),
        }),
    );
    const decideCapability = useMutation(
        orpc.capabilities.decide.mutationOptions({
            onSuccess: (_, variables) => toast.success(variables.approve ? 'Request approved' : 'Request denied'),
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'capabilities', 'agentJobs'),
        }),
    );
    const requests = overview.data ?? [];
    const pending = useMemo<InboxItem[]>(
        () => [
            ...requests.filter((request) => request.kind === 'approval').map((request) => ({ kind: 'approval' as const, request })),
            ...requests.filter((request) => request.kind !== 'approval').map((request) => ({ kind: 'capability' as const, request })),
            ...accessRequests.filter((request) => request.status === 'pending').map((request) => ({ kind: 'access' as const, request })),
        ],
        [requests, accessRequests],
    );
    const decide = (entry: InboxItem, approve: boolean) => {
        if (!canWrite) return;
        if (entry.kind === 'access') decideAccess.mutate({ id: entry.request.id, approve, remember: false });
        else decideCapability.mutate({ id: entry.request.id, approve, duration: 'job', note: '' });
    };
    return {
        pending,
        canWrite,
        isAdmin,
        isLoading: overview.isLoading,
        decide,
        decideFirst: (approve: boolean) => {
            const first = pending[0];
            if (first) decide(first, approve);
        },
    };
}

/** The approval inbox: access, capabilities and approvals with inline decisions and a jump to the transcript. */
export function InboxPanel({ jobId, session, accessRequests, controller }: { jobId: string; session: Session; accessRequests: AccessRequest[]; controller: TranscriptController }) {
    const inbox = useInbox(jobId, accessRequests);
    if (inbox.isLoading) return <p className="text-sm text-muted-foreground">Checking what is waiting…</p>;
    if (!inbox.pending.length) return <EmptyState icon={<InboxIcon />} title="Nothing waiting for a decision">Repository access, capability requests and approvals for this job appear here.</EmptyState>;
    const approvals = inbox.pending.filter((entry): entry is Extract<InboxItem, { kind: 'approval' }> => entry.kind === 'approval');
    const capabilities = inbox.pending.filter((entry): entry is Extract<InboxItem, { kind: 'capability' }> => entry.kind === 'capability');
    const access = inbox.pending.filter((entry): entry is Extract<InboxItem, { kind: 'access' }> => entry.kind === 'access');
    return (
        <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <InboxIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Waiting for a decision</h3>
                <Badge variant="destructive">{inbox.pending.length}</Badge>
            </div>
            {!inbox.isAdmin ? <Notice tone="info">Only administrators can decide. You can see what is waiting.</Notice> : null}
            {approvals.length ? <Section title="Approval before acting" count={approvals.length}>{approvals.map((entry) => <CapabilityRequestRow key={entry.request.id} request={entry.request} onJump={() => jump(session, controller, entry.request.id)} />)}</Section> : null}
            {capabilities.length ? <Section title="Capabilities" count={capabilities.length}>{capabilities.map((entry) => <CapabilityRequestRow key={entry.request.id} request={entry.request} onJump={() => jump(session, controller, entry.request.id)} />)}</Section> : null}
            {access.length ? (
                <Section title="Repository access" count={access.length}>
                    {access.map((entry) => (
                        <div key={entry.request.id}>
                            <AccessRequestCard request={entry.request} />
                            <JumpButton target={requestDomId(session.items, entry.request.id)} controller={controller} />
                        </div>
                    ))}
                </Section>
            ) : null}
        </div>
    );
}

function jump(session: Session, controller: TranscriptController, requestId: string) {
    const target = requestDomId(session.items, requestId);
    if (target) controller.jumpTo(target);
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
    return (
        <section className="grid gap-2">
            <h4 className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}<Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px]">{count}</Badge></h4>
            <div className="grid gap-2">{children}</div>
        </section>
    );
}

function JumpButton({ target, controller }: { target: string | null; controller: TranscriptController }) {
    return <Button type="button" size="xs" variant="link" className="h-auto justify-self-start p-0" disabled={!target} onClick={() => target && controller.jumpTo(target)}>Show in the session <ArrowRightIcon /></Button>;
}

function CapabilityRequestRow({ request, onJump }: { request: CapabilityRequest; onJump: () => void }) {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const decide = useMutation(
        orpc.capabilities.decide.mutationOptions({
            onSuccess: ({ request: decided }) => toast[decided.status === 'denied' ? 'info' : 'success'](decided.status === 'denied' ? 'Request denied' : 'Request approved for this job'),
            onError: (error) => toast.error(error.message),
            onSettled: () => void invalidateRouters(queryClient, 'capabilities', 'agentJobs'),
        }),
    );
    const risky = request.kind === 'approval' || request.kind === 'action' || request.kind === 'secret';
    return (
        <div className={cn('grid gap-2 rounded-md border bg-card p-3', risky && 'border-warning/40')}>
            <div className="flex flex-wrap items-center gap-2">
                {request.kind === 'approval' ? <ShieldAlertIcon className="size-4 text-warning" aria-hidden="true" /> : <KeyRoundIcon className="size-4 text-muted-foreground" aria-hidden="true" />}
                <span className="min-w-0 flex-1 break-words text-sm font-medium">{describeRequest(request.kind, request.payload)}</span>
                <RelTime iso={request.createdAt} className="text-[11px] text-muted-foreground" />
            </div>
            {request.kind === 'approval' && request.payload.risk ? <p className="text-xs text-warning">Risk: {request.payload.risk}</p> : null}
            {request.reason ? <blockquote className="border-l-2 pl-3 text-xs italic text-muted-foreground">{request.reason}</blockquote> : null}
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="xs" variant="link" className="h-auto p-0" onClick={onJump}>Show in the session <ArrowRightIcon /></Button>
                {isAdmin ? (
                    <span className="flex flex-wrap gap-2">
                        <LoadingButton size="sm" loading={decide.isPending} disabled={decide.isPending} onClick={() => decide.mutate({ id: request.id, approve: true, duration: 'job', note: '' })}><CheckIcon />Approve</LoadingButton>
                        <ConfirmDialog title="Deny this request?" description="The agent is told it was refused and carries on without it." confirmLabel="Deny" destructive onConfirm={() => decide.mutate({ id: request.id, approve: false, duration: 'job', note: '' })}>
                            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={decide.isPending}><XIcon />Deny</Button>
                        </ConfirmDialog>
                    </span>
                ) : null}
            </div>
        </div>
    );
}

/** Approve the plan the agent put up, or send a change request. A waiting question uses the answer API; a card is steered. */
export function PlanApproval({ job, session, controller }: { job: JobDetail; session: Session; controller: TranscriptController }) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const approval = useMemo(() => (TERMINAL_STATES.includes(job.state) ? null : planApproval(session, job.state)), [session, job.state]);
    const [changesOpen, setChangesOpen] = useState(false);
    const [changes, setChanges] = useState('');
    const steer = useMutation(
        orpc.agentJobs.steer.mutationOptions({
            onSuccess: () => {
                toast.success('Sent. The agent reads it when it next asks for context.');
                setChanges('');
                setChangesOpen(false);
                void invalidateRouters(queryClient, 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const answer = useMutation(
        orpc.agentJobs.answer.mutationOptions({
            onSuccess: () => {
                toast.success('Answer sent — the agent continues with it');
                setChanges('');
                setChangesOpen(false);
                void invalidateRouters(queryClient, 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!approval) return null;
    const send = (text: string) => {
        const body = text.trim().slice(0, approval.awaitingAnswer ? 10000 : 1000);
        if (!body) return;
        if (approval.awaitingAnswer) answer.mutate({ jobId: job.id, answer: body });
        else steer.mutate({ jobId: job.id, text: body, kind: 'note' });
    };
    const busy = steer.isPending || answer.isPending;
    return (
        <section className="grid gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3" aria-label="Plan approval">
            <div className="flex flex-wrap items-center gap-2">
                <ListTreeIcon className="size-4 text-primary" aria-hidden="true" />
                <h3 className="min-w-0 flex-1 text-sm font-medium">{approval.title}</h3>
                <Button type="button" size="xs" variant="link" className="h-auto p-0" onClick={() => controller.jumpTo(approval.domId)}>Show in the session</Button>
            </div>
            {approval.summary ? <p className="line-clamp-3 break-words text-xs text-muted-foreground">{approval.summary}</p> : null}
            <p className="text-xs text-muted-foreground">{approval.awaitingAnswer ? 'The agent is waiting for your answer; approving resumes the job.' : 'The agent is still working. Your approval is a steering note it reads on its next context check, not a live push.'}</p>
            <div className="flex flex-wrap gap-2">
                <ConfirmDialog title="Approve this plan?" description="The agent is told to proceed with the plan as written." confirmLabel="Approve" onConfirm={() => send('I approve this plan. Proceed with it.')}>
                    <LoadingButton size="sm" disabled={!canWrite || busy} loading={busy}><ShieldCheckIcon />Approve</LoadingButton>
                </ConfirmDialog>
                <Button size="sm" variant="outline" disabled={!canWrite || busy} onClick={() => setChangesOpen((value) => !value)}>Request changes</Button>
            </div>
            {changesOpen ? (
                <div className="grid gap-2">
                    <Field label="What should change?" hint="Kept to 1,000 characters for a steering note.">
                        <Textarea rows={3} maxLength={1000} value={changes} disabled={!canWrite} placeholder="For example: keep the existing migration helper and add tests before touching the API." onChange={(event) => setChanges(event.target.value)} />
                    </Field>
                    <ConfirmDialog title="Send this change request?" description={changes.trim() || 'Describe what should change first.'} confirmLabel="Send" onConfirm={() => send(`Please revise the plan. ${changes.trim()}`)}>
                        <LoadingButton size="sm" disabled={!canWrite || busy || !changes.trim()} loading={busy}><SendIcon />Send change request</LoadingButton>
                    </ConfirmDialog>
                </div>
            ) : null}
        </section>
    );
}

/** Takeover/pair mode: write to the agent and say plainly that it is read later, never pushed live. */
export function PairModePanel({ jobId }: { jobId: string }) {
    const { canWrite } = useAuth();
    return (
        <section className="grid gap-2" aria-label="Takeover and pair mode">
            <h3 className="flex items-center gap-2 text-sm font-medium"><MessageSquareTextIcon className="size-4" />Takeover or pair mode</h3>
            <p className="text-xs text-muted-foreground">Write an instruction or correction. It is stored as a coordination note and the agent reads it the next time it asks for context; nothing is pushed live, so expect a delay.</p>
            <TellAgent jobId={jobId} canWrite={canWrite} bare />
        </section>
    );
}

/** Paste review comments; they are sent as one steering note the agent treats as instructions. */
export function ReviewCommentsPanel({ jobId }: { jobId: string }) {
    const { canWrite } = useAuth();
    const [text, setText] = useState('');
    const send = useMutation(
        orpc.agentJobs.steer.mutationOptions({
            onSuccess: () => {
                toast.success('Review comments sent as instructions');
                setText('');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const body = `Review comments to address as instructions:\n${text.trim()}`.slice(0, 1000);
    return (
        <section className="grid gap-2" aria-label="Review comments as instructions">
            <h3 className="text-sm font-medium">Review comments as instructions</h3>
            <Field hint="Paste comments from a review; the agent reads them on its next context check.">
                <Textarea rows={4} maxLength={900} value={text} disabled={!canWrite} placeholder="Paste review comments here…" aria-label="Review comments" onChange={(event) => setText(event.target.value)} />
            </Field>
            <LoadingButton size="sm" className="justify-self-start" loading={send.isPending} disabled={!canWrite || !text.trim()} onClick={() => send.mutate({ jobId, text: body, kind: 'note' })}><SendIcon />Send as instructions</LoadingButton>
        </section>
    );
}

/** Checkpoints stored by the controller (`agentJobs.checkpoints`). Metadata only: no files are restored from them. */
export function StoredCheckpointsPanel({ jobId, session, controller }: { jobId: string; session: Pick<Session, 'items' | 'turns'>; controller: TranscriptController }) {
    const { isMember } = useAuth();
    const query = useQuery({ ...orpc.agentJobs.checkpoints.queryOptions({ input: { jobId } }), enabled: isMember, refetchInterval: 30_000 });
    const checkpoints = query.data?.checkpoints ?? [];
    return (
        <section className="grid gap-2" aria-label="Stored checkpoints">
            <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium">Checkpoints</h3>
                {checkpoints.length ? <span className="text-[11px] tabular-nums text-muted-foreground">{checkpoints.length}</span> : null}
            </div>
            {query.isLoading ? <p className="text-sm text-muted-foreground">Loading checkpoints…</p> : query.isError ? <Notice tone="err" title="Could not load checkpoints">{query.error.message}</Notice> : !checkpoints.length ? (
                <EmptyState icon={<ListTreeIcon />} title="No checkpoints recorded">
                    Checkpoints are metadata only: the worker does not write or restore file state yet, so replay starts from the task. When one exists, its step is listed here.
                </EmptyState>
            ) : (
                <ol className="grid gap-1">
                    {checkpoints.map((checkpoint) => {
                        const target = checkpointDomId(checkpoint as CheckpointLike, session);
                        return (
                            <li key={checkpoint.id} className="flex items-start gap-2 rounded-md border bg-card px-2 py-1.5 text-sm">
                                <Badge variant="outline" className="shrink-0 font-mono text-[11px]">step {checkpoint.step}</Badge>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-xs text-muted-foreground">{checkpointStateSummary(checkpoint.state)}</span>
                                    <RelTime iso={checkpoint.createdAt} className="text-[10px] text-muted-foreground" />
                                </span>
                                <Button type="button" size="xs" variant="ghost" disabled={!target} onClick={() => target && controller.jumpTo(target)} aria-label={`Show checkpoint ${checkpoint.step} in the session`}>Show</Button>
                            </li>
                        );
                    })}
                </ol>
            )}
        </section>
    );
}

/** The run debugger: every step with tool, duration and error, walked with previous/next or the [ ] keys. */
export function RunDebugger({ controller }: { controller: TranscriptController }) {
    const steps = controller.debugSteps;
    const at = controller.stepAt >= 0 && controller.stepAt < steps.length ? controller.stepAt : -1;
    const current = at >= 0 ? steps[at] : null;
    return (
        <section className="grid gap-2" aria-label="Run debugger">
            <div className="flex items-center gap-2">
                <BugIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="min-w-0 flex-1 text-sm font-medium">Run debugger</h3>
                <span className="text-[11px] tabular-nums text-muted-foreground">{steps.length ? `${at + 1}/${steps.length}` : '0'}</span>
                <Button type="button" size="icon-xs" variant="outline" aria-label="Previous step ([)" title="Previous step ([)" disabled={!steps.length} onClick={() => controller.nextStep(-1)}><ChevronLeftIcon /></Button>
                <Button type="button" size="icon-xs" variant="outline" aria-label="Next step (])" title="Next step (])" disabled={!steps.length} onClick={() => controller.nextStep(1)}><ChevronRightIcon /></Button>
            </div>
            {current ? <p className="truncate rounded bg-muted px-2 py-1 text-xs">{current.label} · {debugDuration(current.durationMs)}{current.error ? ` · ${current.error}` : ''}</p> : null}
            {!steps.length ? <p className="text-sm text-muted-foreground">No steps yet. Tool calls and errors appear here as the agent works.</p> : (
                <ol className="grid gap-0.5">
                    {steps.map((step, index) => (
                        <li key={step.id}>
                            <button
                                type="button"
                                aria-current={index === at ? 'step' : undefined}
                                className={cn('flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring', index === at && 'bg-muted')}
                                onClick={() => controller.nextStepTo(index)}
                            >
                                <span className="w-7 shrink-0 tabular-nums text-muted-foreground">{index + 1}</span>
                                <span className="min-w-0 flex-1 truncate">{step.label}</span>
                                <span className="hidden max-w-24 shrink-0 truncate font-mono text-[10px] text-muted-foreground sm:block">{step.tool}</span>
                                <span className="w-10 shrink-0 text-right tabular-nums text-muted-foreground">{debugDuration(step.durationMs)}</span>
                                <span className={cn('w-3 shrink-0 text-center', step.error ? 'text-destructive' : 'text-success')}>{step.error ? '!' : '·'}</span>
                            </button>
                        </li>
                    ))}
                </ol>
            )}
        </section>
    );
}

/** A small button that opens the assistant with a prompt about one transcript step. Stops the click from toggling a row. */
export function ExplainStep({ prompt, label = 'Explain this step' }: { prompt: string; label?: string }) {
    return (
        <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="shrink-0 text-muted-foreground"
            aria-label={label}
            title={label}
            onClick={(event) => {
                event.stopPropagation();
                openAssistant({ prompt });
            }}
        >
            <MessageCircleQuestionIcon />
        </Button>
    );
}

/** The Debug tab: stored checkpoints and the step-by-step run debugger. */
export function RunPanel({ jobId, session, controller }: { jobId: string; session: Session; controller: TranscriptController }) {
    return (
        <div className="grid gap-5">
            <RunDebugger controller={controller} />
            <StoredCheckpointsPanel jobId={jobId} session={session} controller={controller} />
        </div>
    );
}
